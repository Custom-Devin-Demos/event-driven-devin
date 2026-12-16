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
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { incrementMetric } = require('../app/telemetry/datadog');
const { Sentry } = require('../app/telemetry/sentry');
const { getOncallSkin } = require('../config/oncall-skins');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const SLUG = '563b53f4';
const DECISIONS = '/api/oncall/casedecisions/decisions';
const PAGE = path.join(__dirname, '../app/public/verticals/563b53f4.html');
let server;
let baseUrl;

const decide = (caseId) => fetch(baseUrl + DECISIONS, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId }),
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
});

describe('claims workspace on-call skin 563b53f4', () => {
  test('serves the shimmed page on the skin and anonymous URLs', async () => {
    for (const url of [`/oncall/c/${SLUG}`, `/${SLUG}`]) {
      const response = await fetch(baseUrl + url);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('<title>Claims workspace | Brain Co.</title>');
      expect(html).toContain('NOT ACTUALLY A BRAIN CO. SITE');
      expect(html).toContain('const oncallApiPath = "/api/oncall/casedecisions/decisions"');
      expect(html).toContain('const alertOnStatus = [500]');
      expect(html).toContain('var skinAlertDestination = "slack"');
      expect(html).not.toContain('← All Demos');
      for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        expect(() => new vm.Script(script[1])).not.toThrow();
      }
    }
  });

  test('keeps the page free of mockup furniture, logos and real customer names', () => {
    const html = fs.readFileSync(PAGE, 'utf8');
    expect(html).toContain("var DECISION_ENDPOINT = '/api/563b53f4/decisions'");
    expect(html).not.toMatch(/<svg|<img|Cognition|demo replica|planted|cognition\.ai|Knighthead|Tishman|Ardent|Ellis/i);
  });

  test('lists the eight open claims', async () => {
    const response = await fetch(`${baseUrl}/api/oncall/casedecisions/cases`);
    const { cases } = await response.json();
    expect(cases).toHaveLength(8);
    expect(cases[0]).toEqual(expect.objectContaining({ caseId: 'CLM-26-7103', intake: 'esign', policyForm: 'CRV-EPL-001' }));
  });

  test('claims with a digitally received policy draft with evidence-linked findings and a letter', async () => {
    for (const [caseId, expected] of [['CLM-26-7103', 'RESERVATION_RECOMMENDED'], ['CLM-26-7118', 'RESERVATION_RECOMMENDED'], ['CLM-26-7129', 'NO_RESERVATION_NEEDED'], ['CLM-26-7141', 'NO_RESERVATION_NEEDED']]) {
      const response = await decide(caseId);
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toMatchObject({ success: true, caseId, model: 'extract-small-v4' });
      expect(data.findings).toHaveLength(4);
      expect(data.findings[0]).toEqual(expect.objectContaining({ ruleId: 'COV-01', evidence: expect.stringMatching(/^[A-Z]+-[A-Z]+-\d+ p\.\d+$/) }));
      expect(data.recommendation).toBe(expected);
      if (expected === 'RESERVATION_RECOMMENDED') {
        expect(data.letter).toMatchObject({ status: 'Draft', title: expect.stringContaining('Reservation of Rights') });
        expect(data.letter.cites[0]).toEqual(expect.objectContaining({ form: expect.any(String), page: expect.any(Number) }));
      } else {
        expect(data.letter).toBeNull();
      }
    }
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('claims with a faxed or mail-scanned policy fail with a 500 and never leak internals', async () => {
    for (const caseId of ['CLM-26-7111', 'CLM-26-7124', 'CLM-26-7136', 'CLM-26-7147']) {
      const response = await decide(caseId);
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ success: false, code: 'DECISION_FAILED', errorClass: 'TypeError' });
      expect(text).not.toMatch(/reading|app\/services|route|docClass/);
    }
    expect(Sentry.captureException).toHaveBeenCalledTimes(4);
    expect(incrementMetric).toHaveBeenCalledWith('decision_engine.case.failure', expect.objectContaining({ service: 'decision-engine-api' }));
  });

  test('unknown claims are rejected as a 400, not a failure', async () => {
    const response = await decide('CLM-00-0000');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_DECISION_REQUEST' });
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('alert card is metric-shaped and leaves the session to the channel responder', async () => {
    const skin = getOncallSkin(SLUG);
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.devinSession.promptAppendix).toContain('Do not send test traffic to production');
    expect(skin.devinSession.promptAppendix).not.toMatch(/demo|audience|devindemos/i);
    expect(skin.devinSession.promptAppendix).toMatch(/Do not merge or deploy/);
    const response = await postOncallAlert('casedecisions', { skin, runRef: 'skin-test' });
    expect(response.ok).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
    const card = postMessage.mock.calls[0][2];
    expect(card).toContain('decision-engine-api');
    expect(card).toContain('<@U0CL0U33L4S>');
    expect(card).toContain('POST /api/oncall/casedecisions/decisions');
    expect(card).not.toMatch(/TypeError|app\/services|fax|scan|EXTRACTION_ROUTES/);
    expect(createDevinSession).not.toHaveBeenCalled();
    expect(declareDatadogIncident).not.toHaveBeenCalled();
  });
});
