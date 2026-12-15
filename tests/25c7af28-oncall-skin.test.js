/* global afterAll, beforeAll, beforeEach, describe, expect, jest, test, fetch */
jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() }, initSentry: jest.fn() }));
jest.mock('../app/telemetry/datadog', () => ({ tracer: { trace: jest.fn((_name, _options, fn) => fn()) }, incrementMetric: jest.fn(), recordTiming: jest.fn() }));
jest.mock('../app/services/slack', () => ({
  ownerRotation: jest.requireActual('../app/services/slack').ownerRotation,
  postMessage: jest.fn().mockResolvedValue('1700000000.000100'),
  postThreadReply: jest.fn().mockResolvedValue('1700000000.000200'),
  lookupSlackUserByEmail: jest.fn().mockResolvedValue(null),
}));
jest.mock('../app/services/devin-api', () => ({ createDevinSession: jest.fn() }));
jest.mock('../app/services/sonar-pr-trigger', () => ({ scheduleVulnerablePR: jest.fn() }));
jest.mock('../app/services/datadog-incidents', () => ({ declareDatadogIncident: jest.fn() }));
jest.mock('../app/services/datadog-incident-slack', () => ({ queueIncidentChannelInvites: jest.fn() }));

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { postMessage, postThreadReply } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { incrementMetric } = require('../app/telemetry/datadog');
const { Sentry } = require('../app/telemetry/sentry');
const { getOncallSkin } = require('../config/oncall-skins');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const SLUG = '25c7af28';
const PAYMENTS = '/api/oncall/wealthpayments/payments';
const PAYMENT = { accountId: 'WM-CASH-4826', beneficiaryId: 'WM-BEN-3117', rail: 'fednow', currency: 'USD', amountCents: 1850000 };
const PAGE = path.join(__dirname, '../app/public/verticals/25c7af28.html');
let server;
let baseUrl;

const post = (url, body) => fetch(baseUrl + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(require('../app/routes/oncall'));
  app.use(require('../app/routes/oncall-verticals'));
  server = http.createServer(app).listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await stopGateway();
});

beforeEach(() => {
  jest.clearAllMocks();
  resetSkinAlertMemory();
  createDevinSession.mockResolvedValue({ sessionId: 'wm-payment-session', url: 'https://app.devin.ai/sessions/wm-payment-session' });
});

describe('Advisor Desk money movement on-call skin', () => {
  test('serves the shimmed page on the skin, anonymous and friendly URLs', async () => {
    for (const url of [`/oncall/c/${SLUG}`, `/${SLUG}`, '/morgan-stanley-payments']) {
      const response = await fetch(baseUrl + url);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('<title>Money Movement | Morgan Stanley Advisor Desk</title>');
      expect(html).toContain('NOT ACTUALLY A MORGAN STANLEY SITE');
      expect(html).toContain('const oncallApiPath = "/api/oncall/wealthpayments/payments"');
      expect(html).toContain('const alertOnStatus = [500]');
      expect(html).toContain('var skinAlertDestination = "slack"');
      expect(html).not.toContain('← All Demos');
      for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        expect(() => new vm.Script(script[1])).not.toThrow();
      }
    }
  });

  test('keeps the page free of mockup furniture, logos and personal data', () => {
    const html = fs.readFileSync(PAGE, 'utf8');
    expect(html).toContain("var PAYMENT_ENDPOINT = '/api/25c7af28/payments'");
    expect(html).not.toMatch(/<svg|<img|Cognition|demo replica|planted|humza|cognition\.ai|Slack|PagerDuty|on-call/i);
  });

  test('the pre-filled ticket is a valid instant payment', () => {
    const html = fs.readFileSync(PAGE, 'utf8');
    for (const value of [PAYMENT.accountId, PAYMENT.beneficiaryId, 'value="18,500.00"']) expect(html).toContain(value);
    expect(html.indexOf('value="fednow"')).toBeLessThan(html.indexOf('value="ach"'));
  });

  test('payment alert starts an investigation and replies with its session link, without declaring an incident', async () => {
    const skin = getOncallSkin(SLUG);
    expect(skin.datadogIncident).toBeUndefined();
    const response = await postOncallAlert('wealthpayments', { skin, runRef: 'wm-payment-test' });
    expect(response.ok).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
    const card = postMessage.mock.calls[0][2];
    expect(card).toContain('wm-money-movement-api');
    expect(card).toContain('POST /api/oncall/wealthpayments/payments');
    expect(card).not.toMatch(/order routing|TypeError|app\/services/);
    expect(declareDatadogIncident).not.toHaveBeenCalled();
    expect(createDevinSession).toHaveBeenCalledTimes(1);
    expect(createDevinSession.mock.calls[0][0]).toContain('wm-money-movement-api');
    expect(postThreadReply).toHaveBeenCalledWith('xoxb-test', 'C0TEST', '1700000000.000100',
      expect.stringContaining(response.sessionUrl), expect.any(Array));
  });

  test('instant payments fail in routing with a 500 and nothing is sent', async () => {
    const response = await post(PAYMENTS, PAYMENT);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      success: false, code: 'PAYMENT_ROUTING_FAILED', error: 'The payment could not be routed. No money was sent.',
    });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException.mock.calls[0][0].message).toMatch(/reading 'maxCents'/);
    expect(incrementMetric).toHaveBeenCalledWith('wm.money_movement.failure', expect.objectContaining({ service: 'wm-money-movement-api', rail: 'fednow' }));
    expect(postMessage).not.toHaveBeenCalled();
  });

  test('standard ACH for the same payment is queued', async () => {
    const response = await post(PAYMENTS, { ...PAYMENT, rail: 'ach' });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ success: true, status: 'QUEUED', rail: 'ach', currency: 'USD', amountCents: 1850000 });
    expect(data.confirmation).toMatch(/^WM-PMT-[0-9A-F]{8}$/);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test.each([
    {}, { ...PAYMENT, accountId: 'constructor' }, { ...PAYMENT, beneficiaryId: 'WM-BEN-0000' }, { ...PAYMENT, rail: 'wire' },
    { ...PAYMENT, currency: 'EUR' }, { ...PAYMENT, amountCents: 0 }, { ...PAYMENT, amountCents: 10.5 },
    { ...PAYMENT, amountCents: 8461251 }, { ...PAYMENT, rail: 'ach', amountCents: 2500001 },
  ])('invalid payment %j is rejected with a 400 before routing', async (body) => {
    const response = await post(PAYMENTS, body);
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('INVALID_PAYMENT');
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
