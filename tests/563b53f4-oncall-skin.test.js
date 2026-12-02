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

describe('Brain Co. Mission Control on-call skin', () => {
  test('serves the shimmed page on the skin, anonymous and friendly URLs', async () => {
    for (const url of [`/oncall/c/${SLUG}`, `/${SLUG}`, '/brainco', '/brain-co']) {
      const response = await fetch(baseUrl + url);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('<title>Mission Control | Brain Co.</title>');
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
    expect(html).not.toMatch(/<svg|<img|Cognition|demo replica|planted|cognition\.ai|Knighthead|Tishman/i);
  });

  test('lists the eight-case review queue', async () => {
    const response = await fetch(`${baseUrl}/api/oncall/casedecisions/cases`);
    const { cases } = await response.json();
    expect(cases).toHaveLength(8);
    expect(cases[0]).toEqual(expect.objectContaining({ caseId: 'NB-240817', intake: 'esign' }));
  });

  test('digitally received cases decide with evidence-linked findings', async () => {
    for (const caseId of ['NB-240817', 'NB-240826', 'NB-240835', 'NB-240844']) {
      const response = await decide(caseId);
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toMatchObject({ success: true, caseId, model: 'extract-small-v4' });
      expect(data.findings).toHaveLength(4);
      expect(data.findings[0]).toEqual(expect.objectContaining({ ruleId: 'NIGO-01', evidence: expect.stringMatching(/^Transfer packet p\.\d+$/) }));
    }
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('faxed and mail-scanned cases fail with a 500 and never leak internals', async () => {
    for (const caseId of ['NB-240822', 'NB-240831', 'NB-240840', 'NB-240849']) {
      const response = await decide(caseId);
      expect(response.status).toBe(500);
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ success: false, code: 'DECISION_FAILED', errorClass: 'TypeError' });
      expect(text).not.toMatch(/reading|app\/services|route|docClass/);
    }
    expect(Sentry.captureException).toHaveBeenCalledTimes(4);
    expect(incrementMetric).toHaveBeenCalledWith('decision_engine.case.failure', expect.objectContaining({ service: 'decision-engine-api' }));
  });

  test('unknown cases are rejected as a 400, not a failure', async () => {
    const response = await decide('NB-000000');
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
    const response = await postOncallAlert('casedecisions', { skin, runRef: 'brainco-test' });
    expect(response.ok).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
    const card = postMessage.mock.calls[0][2];
    expect(card).toContain('decision-engine-api');
    expect(card).toContain('POST /api/oncall/casedecisions/decisions');
    expect(card).not.toMatch(/TypeError|app\/services|fax|scan|EXTRACTION_ROUTES/);
    expect(createDevinSession).not.toHaveBeenCalled();
    expect(declareDatadogIncident).not.toHaveBeenCalled();
  });
});
