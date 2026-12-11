jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn().mockResolvedValue(null),
}));
jest.mock('../app/services/datadog-incidents', () => ({
  declareDatadogIncident: jest.fn().mockResolvedValue(null),
}));
jest.mock('../app/services/jira', () => ({
  isConfigured: jest.fn(() => true),
  createIssue: jest.fn().mockResolvedValue(null),
  transitionTo: jest.fn().mockResolvedValue(true),
  addComment: jest.fn().mockResolvedValue({ id: '1' }),
}));
jest.mock('../app/services/slack', () => ({
  postThreadReply: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Sentry } = require('../app/telemetry/sentry');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const jira = require('../app/services/jira');
const { postThreadReply } = require('../app/services/slack');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const svc = require('../app/services/verticals/ea7a3763');
const router = require('../app/routes/verticals/ea7a3763');
const { getCustomerConfig, listAliases } = require('../config/customers');

const PUBLIC = path.join(__dirname, '../app/public');
const identityFields = { devinUserId: 'user-1', devinOrgId: 'org-1', devinEmail: 'presenter@example.com' };
const flushAsyncWork = () => new Promise((resolve) => setImmediate(resolve));
const issue = { id: '10001', key: 'VS-99', url: 'https://cog-gtm.atlassian.net/browse/VS-99' };

beforeEach(() => {
  jest.clearAllMocks();
  resetLatencyAlertCooldowns();
  jira.isConfigured.mockReturnValue(true);
});

describe('CrossLab Connect registration and page', () => {
  test('registers the slug and aliases without hard-coded Devin identity', () => {
    expect(getCustomerConfig(svc.CUSTOMER)).toMatchObject({ label: 'Agilent CrossLab Connect — technology refresh plan', triggerMode: 'api', githubOrg: 'COG-GTM' });
    expect(listAliases()).toMatchObject({ agilent: 'ea7a3763', crosslab: 'ea7a3763' });
    const config = require('../config/customers/ea7a3763');
    expect(config.devinUserId).toBeUndefined();
    expect(config.devinOrgId).toBeUndefined();
    const js = fs.readFileSync(path.join(PUBLIC, 'verticals/ea7a3763-assets/app.js'), 'utf8');
    for (const key of ['devinUserId', 'devinOrgId', 'devinEmail']) expect(js).toContain(`identity('${key}')`);
  });

  test('page loads only local assets that exist', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'verticals/ea7a3763.html'), 'utf8');
    const css = fs.readFileSync(path.join(PUBLIC, 'verticals/ea7a3763-assets/app.css'), 'utf8');
    expect(html).not.toMatch(/(?:src|href)="https?:/);
    expect(css).not.toMatch(/url\(["']?https?:/);
    const refs = [...html.matchAll(/\/verticals\/ea7a3763-assets\/[\w./-]+/g)].map((m) => m[0]);
    expect(refs).toHaveLength(2);
    for (const ref of refs) expect(fs.existsSync(path.join(PUBLIC, ref))).toBe(true);
    expect(html).toContain('Generate refresh plan');
  });
});

describe('dashboard and healthy refresh plans', () => {
  test('dashboard lists the synthetic fleet with usage bands', () => {
    const dashboard = svc.getDashboard();
    expect(dashboard.labs.map((lab) => lab.id)).toEqual(['qc-release', 'method-development', 'stability', 'bioanalytical']);
    expect(dashboard.instruments).toHaveLength(21);
    expect(dashboard.instruments.filter((item) => item.usage === 'low')).toHaveLength(4);
    expect(dashboard.instruments.filter((item) => item.usage === 'high')).toHaveLength(11);
  });

  test.each([
    ['qc-release', { replace: 3, redeploy: 0, retire: 1, keep: 2, budgetUsd: 190000 }],
    ['stability', { replace: 2, redeploy: 0, retire: 0, keep: 3, budgetUsd: 124000 }],
    ['bioanalytical', { replace: 1, redeploy: 0, retire: 1, keep: 3, budgetUsd: 104000 }],
  ])('%s gets a plan without alerting', async (labId, summary) => {
    const plan = await svc.generateRefreshPlan({ labId });
    expect(plan).toMatchObject({ success: true, planYear: 2027, summary });
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('recommendations follow support status, wear and utilization', () => {
    const plan = svc.buildRefreshPlan('qc-release');
    const bySerial = Object.fromEntries(plan.instruments.map((item) => [item.serial, item]));
    expect(bySerial.DE90914226).toMatchObject({ support: 'Ended', action: 'Replace', replaceWith: '1260 Infinity III LC' });
    expect(bySerial.DEAE318804).toMatchObject({ support: 'Supported', action: 'Replace', costUsd: 66000 });
    expect(bySerial.MY15290013).toMatchObject({ support: 'Ended', action: 'Retire', costUsd: 0 });
    expect(bySerial.US16123508).toMatchObject({ support: 'Ending soon', action: 'Replace', replaceWith: '8890 GC' });
  });

  test('an unknown lab is a 400, not an incident', async () => {
    await expect(svc.generateRefreshPlan({ labId: 'nope' })).rejects.toMatchObject({ statusCode: 400, code: 'UNKNOWN_LAB' });
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});

describe('planted failure: model missing from the lifecycle catalog', () => {
  test.each(['method-development', 'all'])('%s fails with a TypeError and starts one incident', async (labId) => {
    jira.createIssue.mockResolvedValueOnce(issue);
    createSessionAndAlert.mockResolvedValueOnce({ session: { url: 'https://app.devin.ai/sessions/abc' }, threadTs: '1.2' });
    await expect(svc.generateRefreshPlan({ labId, ...identityFields })).rejects.toMatchObject({
      name: 'TypeError', message: "Cannot read properties of undefined (reading 'endOfSupport')", statusCode: 500, code: 'REFRESH_PLAN_FAILED',
    });
    await flushAsyncWork();
    await flushAsyncWork();

    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({
      tags: expect.objectContaining({ service: svc.SERVICE, lab: labId, alert_path: 'instant' }),
    }));
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({ severity: 'SEV-2', service: svc.SERVICE }));
    expect(jira.createIssue).toHaveBeenCalledWith(expect.objectContaining({ projectKey: 'VS', issueType: 'Bug', assigneeAccountId: expect.any(String) }));
    expect(jira.createIssue.mock.calls[0][0].labels).toBeUndefined();
    expect(jira.transitionTo).toHaveBeenCalledWith('VS-99', 'In Progress');
    const args = createSessionAndAlert.mock.calls[0][0];
    expect(args).toMatchObject({ customer: 'ea7a3763', service: svc.SERVICE, errorType: 'TypeError', skipVulnerablePr: true, ...identityFields });
    expect(args.promptAppendix).toContain('VS-99');
    expect(args.promptAppendix).toContain('do not merge or deploy');
    expect(args.promptAppendix).toContain('Leave it In Progress');
    expect(jira.addComment).toHaveBeenCalledWith('VS-99', expect.stringContaining('https://app.devin.ai/sessions/abc'));
  });

  test('posts the Jira link in the Slack alert thread when Slack is configured', async () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-test';
    process.env.SLACK_CHANNEL_ID = 'C_ONCALL';
    jira.createIssue.mockResolvedValueOnce(issue);
    createSessionAndAlert.mockResolvedValueOnce({ session: { url: 'https://app.devin.ai/sessions/abc' }, threadTs: '1.2' });
    await expect(svc.generateRefreshPlan({ labId: 'method-development' })).rejects.toThrow(TypeError);
    await flushAsyncWork();
    await flushAsyncWork();
    expect(postThreadReply).toHaveBeenCalledWith('xoxb-test', expect.any(String), '1.2', expect.stringContaining('VS-99'), expect.any(Array));
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_CHANNEL_ID;
  });

  test('repeat failures inside the cooldown capture to Sentry but alert once', async () => {
    createSessionAndAlert.mockResolvedValueOnce({ session: { url: 'https://app.devin.ai/sessions/abc' } });
    await expect(svc.generateRefreshPlan({ labId: 'method-development' })).rejects.toThrow(TypeError);
    await flushAsyncWork();
    await expect(svc.generateRefreshPlan({ labId: 'all' })).rejects.toThrow(TypeError);
    await flushAsyncWork();
    expect(Sentry.captureException).toHaveBeenCalledTimes(2);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('still starts Devin when Jira is not configured', async () => {
    jira.isConfigured.mockReturnValue(false);
    await expect(svc.generateRefreshPlan({ labId: 'method-development' })).rejects.toThrow(TypeError);
    await flushAsyncWork();
    expect(jira.createIssue).not.toHaveBeenCalled();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0].promptAppendix).not.toContain('Jira ticket:');
  });

  test('the Sentry webhook treats the event as instant-path so no second session starts', () => {
    expect(svc.INSTRUMENT_LIFECYCLE['1290 Infinity III LC']).toBeUndefined();
    expect(isInstantPathEvent({ culprit: `app/services/verticals/${svc.CUSTOMER}.js — planInstrument`, tags: [] })).toBe(true);
  });
});

describe('HTTP contract', () => {
  let server; let base;
  beforeAll((done) => {
    const app = express(); app.use(express.json()); app.use(router);
    server = http.createServer(app).listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
  });
  afterAll((done) => { server.close(done); });
  const post = (labId) => fetch(`${base}/api/ea7a3763/refresh-plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ labId }) });

  test('dashboard, healthy plan, planted 500 and 400', async () => {
    expect((await (await fetch(`${base}/api/ea7a3763/dashboard`)).json()).instruments).toHaveLength(21);
    const ok = await post('stability');
    expect(ok.status).toBe(200);
    expect((await ok.json()).summary.replace).toBe(2);
    const failed = await post('method-development');
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ success: false, errorClass: 'TypeError', code: 'REFRESH_PLAN_FAILED', requestId: expect.stringMatching(/^CLC-/) });
    expect((await post('nope')).status).toBe(400);
  });
});
