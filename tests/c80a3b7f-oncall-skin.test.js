/* global afterAll, beforeAll, describe, expect, fetch, jest, test */
jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/telemetry/datadog', () => ({
  tracer: { trace: jest.fn((_name, _options, fn) => fn()) },
  incrementMetric: jest.fn(),
  recordTiming: jest.fn(),
}));
jest.mock('../app/services/slack', () => ({
  ownerRotation: jest.requireActual('../app/services/slack').ownerRotation,
  postMessage: jest.fn().mockResolvedValue('1700000000.000100'),
  postThreadReply: jest.fn().mockResolvedValue('1700000000.000200'),
  lookupSlackUserByEmail: jest.fn().mockResolvedValue(null),
}));
jest.mock('../app/services/devin-api', () => ({ createDevinSession: jest.fn() }));
jest.mock('../app/services/datadog-incidents', () => ({ declareDatadogIncident: jest.fn() }));
jest.mock('../app/services/datadog-incident-slack', () => ({ queueIncidentChannelInvites: jest.fn() }));

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const express = require('express');
const http = require('http');
const { Sentry } = require('../app/telemetry/sentry');
const { postMessage, postThreadReply } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { queueIncidentChannelInvites } = require('../app/services/datadog-incident-slack');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const SLUG = 'c80a3b7f';
const API = '/api/oncall/statestreet-mch';
const LEGACY = '/api/statestreet-mch';
const DEFAULT_FUND = 'SSGA-EM-0219';
const HEALTHY_FUND = 'SSGA-EQ-0042';
let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(require('../app/routes/oncall'));
  app.use(require('../app/routes/oncall-verticals'));
  app.use(require('../app/routes/verticals/statestreet-mch'));
  server = http.createServer(app).listen(0, '127.0.0.1', () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await stopGateway();
});

function post(path, body, headers) {
  return fetch(baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body || {}),
  });
}

describe('State Street MCH NAV Oversight skin', () => {
  test('serves all three native routes with the disclaimer and hidden alert ribbon', async () => {
    for (const path of [`/oncall/c/${SLUG}`, `/${SLUG}`, '/statestreet-mch-oncall']) {
      const response = await fetch(baseUrl + path);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('<title>State Street | eHorizon NAV Oversight</title>');
      expect(html).toContain('NOT ACTUALLY A STATE STREET SITE');
      expect(html).toContain('id="oncall-ribbon" style="display:none;');
      expect(html).toContain(`const oncallApiPath = "${API}/nav/strike"`);
      expect(html).not.toMatch(/PagerDuty|hrabbani|Incident raised to|All Demos/);
    }
    expect((await fetch(baseUrl + '/oncall/c/ffffffff')).status).toBe(404);
  });

  test('fails only the affected strike and isolates the cycle from the legacy console', async () => {
    const cycle = await (await fetch(baseUrl + API + '/cycle')).json();
    expect(cycle.defaultFund).toBe(DEFAULT_FUND);
    expect(cycle).not.toHaveProperty('onCall');
    const failed = await post(API + '/nav/strike', { fundId: cycle.defaultFund });
    expect(failed.status).toBe(500);
    const failure = await failed.json();
    expect(failure).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'NAV_STRIKE_FAILED', requestId: expect.any(String),
    });
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError),
      expect.objectContaining({ extra: { requestId: failure.requestId } }));
    expect((await post(API + '/nav/release', { fundId: DEFAULT_FUND })).status).toBe(409);
    expect(declareDatadogIncident).not.toHaveBeenCalled();
    const success = await post(API + '/nav/strike', { fundId: HEALTHY_FUND });
    expect(success.status).toBe(200);
    expect(await success.json()).toMatchObject({ status: 'STRUCK', strike: { fundId: HEALTHY_FUND, withinTolerance: true } });

    const legacy = await (await fetch(baseUrl + LEGACY + '/cycle')).json();
    expect(legacy.funds.find((fund) => fund.fundId === HEALTHY_FUND).status).toBe('PRICED');
    expect(legacy.funds.find((fund) => fund.fundId === DEFAULT_FUND).status).toBe('PRICED');
    expect((await post(API + '/sod-reset')).status).toBe(200);
    const reset = await (await fetch(baseUrl + API + '/cycle')).json();
    expect(reset.funds.every((fund) => fund.status === 'PRICED' && fund.strike === null)).toBe(true);
  });

  test('posts a metric-shaped Slack card and replies with a scoped investigation', async () => {
    const sessionUrl = 'https://app.devin.ai/sessions/mch-nav-test';
    createDevinSession.mockResolvedValue({ sessionId: 'mch-nav-test', url: sessionUrl });
    const response = await post('/api/oncall/trigger/statestreet-mch', { skin: SLUG, alertDestination: 'slack' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, channel: 'C0TEST', sessionUrl });
    expect(postMessage).toHaveBeenCalledTimes(1);
    const [, channel, text, blocks] = postMessage.mock.calls[0];
    expect(channel).toBe('C0TEST');
    const card = JSON.stringify(blocks);
    for (const line of [
      '5xx rate — eHorizon NAV strike', 'statestreet-mch-nav-strike-api', 'mch-nav-l2', 'ehorizon-nav@2026.12.1',
      '<0.1% (7-day)', 'NAV strike returns HTTP 500 for a subset of funds', 'no struck NAV to release', '<@U0BQZBHCNMA>',
    ]) {
      expect(text).toContain(line);
      expect(card).toContain(line);
    }
    expect(text + card).not.toMatch(/TypeError|reading 'mid'|app\/services|stack trace/);
    expect(createDevinSession).toHaveBeenCalledTimes(1);
    const [prompt] = createDevinSession.mock.calls[0];
    for (const line of [`/oncall/c/${SLUG}`, 'outbound credentials disabled', 'regression test', 'PR link in this alert thread', 'Do not merge or deploy']) {
      expect(prompt).toContain(line);
    }
    expect(postThreadReply).toHaveBeenCalledWith('xoxb-test', 'C0TEST', '1700000000.000100',
      expect.stringContaining(sessionUrl), expect.any(Array));
    expect(declareDatadogIncident).not.toHaveBeenCalled();
  });

  test('opens and reuses one SEV-1 when transfer-agent release is unavailable', async () => {
    postMessage.mockClear();
    createDevinSession.mockClear();
    declareDatadogIncident.mockResolvedValue({ id: 'mch-release-test', publicId: 123 });
    expect((await post(API + '/nav/strike', { fundId: HEALTHY_FUND })).status).toBe(200);
    const release = (headers) => post(API + '/nav/release', { fundId: HEALTHY_FUND }, headers);
    expect((await release({ 'X-Demo-Alerts': 'off' })).status).toBe(503);
    expect(declareDatadogIncident).not.toHaveBeenCalled();

    for (const response of await Promise.all([release(), release()])) {
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body).toMatchObject({ success: false, code: 'NAV_DISTRIBUTION_UNAVAILABLE', requestId: expect.any(String) });
      expect(body).not.toHaveProperty('incident');
    }
    expect((await release()).status).toBe(503);
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'SEV-1',
      service: 'statestreet-mch-nav-distribution',
      title: 'State Street: eHorizon transfer-agent NAV distribution unavailable',
      summary: expect.stringContaining('post findings and the PR link in the incident channel'),
    }));
    expect(queueIncidentChannelInvites).toHaveBeenCalledTimes(1);
    expect(queueIncidentChannelInvites).toHaveBeenCalledWith({ publicId: 123, userIds: ['U0BQZBHCNMA'] });
    expect(postMessage).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
    const cycle = await (await fetch(baseUrl + API + '/cycle')).json();
    expect(cycle.funds.find((fund) => fund.fundId === HEALTHY_FUND).status).toBe('STRUCK');

    const control = { fundId: 'SSGA-US-0311' };
    expect((await post(API + '/nav/strike', control)).status).toBe(200);
    expect(await (await post(API + '/nav/release', control)).json()).toMatchObject({ status: 'RELEASED' });
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
  });
});
