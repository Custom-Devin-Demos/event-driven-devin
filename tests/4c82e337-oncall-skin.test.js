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
const vm = require('vm');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { incrementMetric } = require('../app/telemetry/datadog');
const { Sentry } = require('../app/telemetry/sentry');
const { getOncallSkin } = require('../config/oncall-skins');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const SLUG = '4c82e337';
const ORDER = '/api/oncall/walmartorders/orders';
const VALID = { items: [{ itemId: 'WM-58114027', quantity: 1, protectionPlan: null }], fulfillment: 'shipping', zip: '72712' };
let server;
let baseUrl;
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
  createDevinSession.mockResolvedValue({ sessionId: 'item-order', url: 'https://app.devin.ai/sessions/item-order' });
});
describe(`${SLUG} item page on-call skin`, () => {
  test('serves the item page with the order shim', async () => {
    const skin = getOncallSkin(SLUG);
    for (const url of [`/oncall/c/${SLUG}`, `/${SLUG}`]) {
      const response = await fetch(baseUrl + url);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(`<title>${skin.page.title}</title>`);
      expect(html.split(skin.disclaimer.split(' \u2014')[0])).toHaveLength(2);
      expect(html).toContain(`const oncallApiPath = "${ORDER}"`);
      expect(html).toContain('const alertOnStatus = [500]');
      expect(html).toContain('var skinAlertDestination = "slack"');
      for (const id of ['addToCart', 'toCheckout', 'placeOrder']) expect(html).toContain(`id="${id}"`);
      expect(html).toMatch(/id="orderError"[^>]*hidden/);
      expect(html).not.toContain('← All Demos');
      for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new vm.Script(script[1])).not.toThrow();
    }
    expect((await fetch(`${baseUrl}/oncall/c/${SLUG}/report`)).status).toBe(404);
  });
  test('alert card is metric-shaped and starts a scoped session without an incident', async () => {
    const skin = getOncallSkin(SLUG);
    expect(skin.paths).toBeUndefined();
    expect(skin.alertCard.symptom).toContain('Latency is normal');
    const response = await postOncallAlert('walmartorders', { skin, runRef: 'item-test' });
    expect(response.ok).toBe(true);
    const card = JSON.stringify(postMessage.mock.calls[0]);
    expect(card).toContain('walmart-cart-order-api');
    expect(card).not.toMatch(/TypeError|maxDiscountPct|\.js:/);
    expect(createDevinSession.mock.calls[0][0]).toContain('walmartorders.js');
    expect(declareDatadogIncident).not.toHaveBeenCalled();
  });
  test('the page order body fails with the customer-safe error', async () => {
    const response = await fetch(baseUrl + ORDER, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...VALID, gift: false }),
    });
    expect(response.status).toBe(500);
    const data = await response.json();
    expect(data).toMatchObject({ success: false, code: 'ORDER_NOT_PLACED', error: "We couldn't place your order. You haven't been charged." });
    expect(incrementMetric).toHaveBeenCalledWith('walmart.cart.order.failure', expect.any(Object));
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });
});
