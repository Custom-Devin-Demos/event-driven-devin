let mockAlertDestination;
jest.mock('@sentry/node', () => ({ captureException: jest.fn() }));
jest.mock('../app/services/devin-session', () => ({
  ...jest.requireActual('../app/services/devin-session'),
  createSessionAndAlert: jest.fn(() => { mockAlertDestination = require('../app/services/alert-destination').currentAlertDestination(); return Promise.resolve({ sessionId: 'devin-test' }); }),
}));
jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const Sentry = require('@sentry/node');
const { createSessionAndAlert, buildPrompt } = require('../app/services/devin-session');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const svc = require('../app/services/verticals/70442bc5');
const router = require('../app/routes/verticals/70442bc5');
const { getCustomerConfig, listAliases } = require('../config/customers');

const ASSETS = path.join(__dirname, '../app/public/verticals/70442bc5-assets');
const TSP = { accountTypeId: 'tsp', consent: true };
beforeEach(() => { jest.clearAllMocks(); svc.resetAlertCooldown(); });

describe('registration and assets', () => {
  test('registers the slug, aliases and Slack routing without operator identity', () => {
    expect(getCustomerConfig(svc.CUSTOMER)).toMatchObject({ triggerMode: 'api', githubOrg: 'COG-GTM' });
    expect(require('../config/customers/70442bc5').slackChannelId).toBe('C0BNWUGCWBS');
    for (const alias of ['pontera', 'pontera-connect']) expect(listAliases()[alias]).toBe('70442bc5');
    const config = require('../config/customers/70442bc5');
    expect(config.devinUserId).toBeUndefined(); expect(config.devinOrgId).toBeUndefined();
  });

  test('page carries the mock banner and serves local assets only', () => {
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/70442bc5.html'), 'utf8');
    expect(html).toContain('THIS IS A MOCK');
    expect(html).toContain('data-testid="hero-connect"');
    expect(html).not.toMatch(/(src|href)="https?:/);
    const js = fs.readFileSync(path.join(ASSETS, 'connect.js'), 'utf8');
    for (const key of ['devinUserId', 'devinOrgId', 'devinEmail', 'localStorage']) expect(js).not.toContain(key);
    expect(js).toContain("'/api/70442bc5/connections'");
    expect(js).toContain("get('reports') !== 'off'");
    expect(js.match(/\$\('consent'\)\.checked = false/g)).toHaveLength(3);
    for (const f of ['SourceSerif4-Medium.woff2', 'inter-400.woff2', 'inter-500.woff2', 'inter-600.woff2']) {
      expect(fs.statSync(path.join(ASSETS, f)).size).toBeGreaterThan(1000);
    }
  });

  test('every image the page references exists, with one preview photo per account type', () => {
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/70442bc5.html'), 'utf8');
    const imgs = [...html.matchAll(/70442bc5-assets\/img\/([\w-]+\.jpg)/g)].map(m => m[1]);
    expect(imgs.length).toBeGreaterThan(5);
    for (const t of svc.ACCOUNT_TYPES) imgs.push(`acct-${t.id}.jpg`);
    imgs.push(path.basename(svc.ADVISOR.photo.split('?')[0]));
    for (const f of imgs) expect(fs.statSync(path.join(ASSETS, 'img', f)).size).toBeGreaterThan(20000);
  });

  test('TSP is the default (first) account type and only has a recordkeeper policy', () => {
    expect(svc.getCatalog().accountTypes[0]).toMatchObject({ id: 'tsp', isNew: true, recordkeepers: [{ id: 'frtib' }] });
    expect(svc.TRADING_POLICIES.tsp).toBeUndefined();
    expect(svc.RECORDKEEPER_POLICIES.frtib).toMatchObject({ maxTradesPerMonth: 2 });
  });
});

describe('account connections', () => {
  test.each([
    ['401k', 'fidelity', 241548],
    ['401k', 'vanguard', 241548],
    ['403b', 'tiaa', 187230.44],
    ['457b', 'nationwide', 96874.12],
  ])('%s at %s is connected', async (accountTypeId, recordkeeperId, balance) => {
    const c = await svc.connectAccount({ accountTypeId, recordkeeperId, inviteCode: 'HPW-4821', consent: true, suppressAlerts: true });
    expect(c).toMatchObject({
      success: true, status: 'CONNECTED', accountTypeId, recordkeeperId, balance,
      tradingPolicy: { source: 'account-type', maxTradesPerMonth: null }, connectionId: expect.stringMatching(/^CNX-\d{4}-\d{7}$/),
    });
    expect(c.permissions).not.toContain('Withdraw or transfer funds out');
    expect(c.allocation.reduce((s, a) => s + a.pct, 0)).toBe(100);
    expect(svc.getConnection(c.connectionId)).toBe(c);
  });

  test.each([
    [{ consent: true }, 'accountTypeId'],
    [{ accountTypeId: 'ira', consent: true }, 'accountTypeId'],
    [{ accountTypeId: '401k', recordkeeperId: 'frtib', consent: true }, 'recordkeeperId'],
    [{ accountTypeId: '401k', inviteCode: 'NOPE', consent: true }, 'inviteCode'],
    [{ accountTypeId: '401k' }, 'consent'],
  ])('invalid input %j is a 400', async (input, field) => {
    await expect(svc.connectAccount(input)).rejects.toMatchObject({ status: 400, field });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});

describe('TSP trading policy failure', () => {
  test('captures Sentry and fires one instant alert', async () => {
    await expect(svc.connectAccount({ ...TSP, devinUserId: 'user-test', devinOrgId: 'org-test', devinEmail: 'demo@example.com' })).rejects.toMatchObject({
      name: 'TypeError', message: "Cannot read properties of undefined (reading 'maxTradesPerMonth')", status: 500, code: 'PNT-CNX-5021', reference: expect.stringMatching(/^CNX-/),
    });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert).toMatchObject({ customer: '70442bc5', service: svc.SERVICE, culprit: svc.CULPRIT, skipVulnerablePr: true, extra: { accountTypeId: 'tsp', recordkeeperId: 'frtib' } });
    expect(alert).not.toHaveProperty('devinUserId');
    expect(mockAlertDestination).toBe('slack');
    expect(isInstantPathEvent(alert)).toBe(true);
    expect(isInstantPathEvent({ ...alert, tags: [] })).toBe(true);
    expect(buildPrompt(alert)).toContain('70442bc5');
    expect(alert.promptAppendix).toContain('COG-GTM/event-driven-devin');
    expect(alert.promptAppendix).toContain('never merge or deploy');
    expect(alert.promptAppendix).toContain('request Devin Review');
    expect(alert.promptAppendix).toContain('?reports=off');
    for (const env of ['1440x900', '390x844', '412x915']) expect(alert.promptAppendix).toContain(env);
    expect(alert.promptAppendix).toContain('Open the PR only after all three pass on the same final commit');
    expect(alert.promptAppendix).toContain('re-run all three QA children on the new final commit');
  });

  test('alerts stay on Slack when the hub picked Teams', async () => {
    const { runWithAlertDestination } = require('../app/services/alert-destination');
    await runWithAlertDestination('teams', () => expect(svc.connectAccount(TSP)).rejects.toMatchObject({ status: 500 }));
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(mockAlertDestination).toBe('slack');
  });

  test('a second failure inside the cooldown is captured but does not alert again', async () => {
    await expect(svc.connectAccount(TSP)).rejects.toBeInstanceOf(TypeError);
    await expect(svc.connectAccount(TSP)).rejects.toBeInstanceOf(TypeError);
    expect(Sentry.captureException).toHaveBeenCalledTimes(2);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('suppressed alerts keep the failure but skip alerting', async () => {
    await expect(svc.connectAccount({ ...TSP, suppressAlerts: true })).rejects.toBeInstanceOf(TypeError);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('an alert that was not delivered does not start the cooldown', async () => {
    createSessionAndAlert.mockResolvedValueOnce(null);
    await expect(svc.connectAccount(TSP)).rejects.toBeInstanceOf(TypeError);
    await new Promise(setImmediate);
    await expect(svc.connectAccount(TSP)).rejects.toBeInstanceOf(TypeError);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('alert delivery failures never replace the original error', async () => {
    createSessionAndAlert.mockRejectedValueOnce(new Error('notification unavailable'));
    await expect(svc.connectAccount(TSP)).rejects.toBeInstanceOf(TypeError);
    await new Promise(resolve => setImmediate(resolve));
    expect(require('../app/telemetry/logger').error).toHaveBeenCalledWith('Failed to create Devin session for account connection failure', expect.objectContaining({ error: 'notification unavailable' }));
  });
});

describe('HTTP contract', () => {
  let server; let port;
  beforeAll(done => {
    const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.requestId = 'req-test'; next(); }); app.use(router);
    server = app.listen(0, '127.0.0.1', () => { port = server.address().port; done(); });
  });
  afterAll(done => { server.close(done); });
  const call = (method, url, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method, headers: { 'Content-Type': 'application/json', ...headers } }, res => {
      let data = ''; res.on('data', c => { data += c; }); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });

  test('catalog exposes account types and the advisor but not the policy tables', async () => {
    const res = await call('GET', '/api/70442bc5/catalog');
    expect(res.status).toBe(200); expect(res.body.accountTypes).toHaveLength(4); expect(res.body.advisor.inviteCode).toBe('HPW-4821');
    expect(JSON.stringify(res.body)).not.toMatch(/maxTradesPerMonth|cutoff|G Fund/i);
  });

  test('500 on TSP, 200 otherwise, 400 on invalid input, 404 on unknown connections', async () => {
    expect(await call('POST', '/api/70442bc5/connections', { ...TSP, devinUserId: 'route-user', devinOrgId: 'route-org' }))
      .toMatchObject({ status: 500, body: { success: false, code: 'PNT-CNX-5021', errorClass: 'TypeError', reference: expect.stringMatching(/^CNX-/) } });
    expect(createSessionAndAlert.mock.calls[0][0]).not.toHaveProperty('devinUserId');
    expect(createSessionAndAlert.mock.calls[0][0]).not.toHaveProperty('devinOrgId');
    jest.clearAllMocks(); svc.resetAlertCooldown();
    expect(await call('POST', '/api/70442bc5/connections', { ...TSP, reports: 'off' })).toMatchObject({ status: 500 });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    const ok = await call('POST', '/api/70442bc5/connections', { accountTypeId: '401k', recordkeeperId: 'empower', inviteCode: 'HPW-4821', consent: true });
    expect(ok).toMatchObject({ status: 200, body: { success: true, recordkeeper: 'Empower', balance: 241548 } });
    expect(await call('GET', `/api/70442bc5/connections/${ok.body.connectionId}`)).toMatchObject({ status: 200, body: { connectionId: ok.body.connectionId } });
    expect(await call('GET', '/api/70442bc5/connections/CNX-0000-0000000')).toMatchObject({ status: 404, body: { code: 'CONNECTION_NOT_FOUND' } });
    expect(await call('POST', '/api/70442bc5/connections', { accountTypeId: 'ira', consent: true })).toMatchObject({ status: 400, body: { field: 'accountTypeId' } });
    expect(await call('POST', '/api/70442bc5/connections')).toMatchObject({ status: 400 });
  });
});
