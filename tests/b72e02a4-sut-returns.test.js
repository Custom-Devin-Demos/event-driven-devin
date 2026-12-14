jest.mock('@sentry/node', () => ({ captureException: jest.fn() }));
jest.mock('../app/services/devin-session', () => ({
  ...jest.requireActual('../app/services/devin-session'),
  createSessionAndAlert: jest.fn(() => Promise.resolve({ sessionId: 'devin-test' })),
}));
jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const Sentry = require('@sentry/node');
const { createSessionAndAlert, buildPrompt } = require('../app/services/devin-session');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const { buildAlertBlocks } = require('../app/services/slack');
const svc = require('../app/services/verticals/b72e02a4');
const router = require('../app/routes/verticals/b72e02a4');
const { getCustomerConfig, listAliases } = require('../config/customers');

const NOV = '2026-11';
const OCT = '2026-10';
const novAll = () => Object.keys(svc.PERIODS[NOV].liabilities);
const novWithoutLa = () => novAll().filter(c => c !== 'LA-RSC');
beforeEach(() => { jest.clearAllMocks(); svc.resetAlertCooldown(); });

describe('Sovos sales & use tax demo registration', () => {
  test('registers the slug and /sovos-demo alias without operator impersonation', () => {
    expect(getCustomerConfig(svc.CUSTOMER)).toMatchObject({ triggerMode: 'api', githubOrg: 'COG-GTM' });
    expect(listAliases()['sovos-demo']).toBe('b72e02a4');
    const config = require('../config/customers/b72e02a4');
    expect(config.devinUserId).toBeUndefined(); expect(config.devinOrgId).toBeUndefined();
    const js = fs.readFileSync(path.join(__dirname, '../app/public/verticals/b72e02a4-assets/app.js'), 'utf8');
    for (const key of ['devinUserId', 'devinOrgId', 'devinEmail']) expect(js).toContain(`identity('${key}')`);
    expect(js).toContain('/api/b72e02a4/returns/file');
    expect(js).not.toMatch(/clerk-user_|org-[a-f0-9]{32}/);
  });
});

describe('filing schedule', () => {
  test('due dates fall in the month after the period', () => {
    expect(svc.dueDate(OCT, 20)).toBe('2026-11-20');
    expect(svc.dueDate(NOV, 25)).toBe('2026-12-25');
  });

  test('timely-filing discounts honour caps and minimums', () => {
    expect(svc.timelyDiscount(1344840, svc.FILING_CALENDAR.FL)).toBe(3000);
    expect(svc.timelyDiscount(1010998, svc.FILING_CALENDAR.IL)).toBe(17692);
    expect(svc.timelyDiscount(10000, svc.FILING_CALENDAR.IL)).toBe(500);
    expect(svc.timelyDiscount(2379630, svc.FILING_CALENDAR.TX)).toBe(11898);
    expect(svc.timelyDiscount(3559365, svc.FILING_CALENDAR.CA)).toBe(0);
  });

  test('October files every registration with server-computed totals', async () => {
    const codes = Object.keys(svc.PERIODS[OCT].liabilities);
    const result = await svc.fileReturns({ period: OCT, jurisdictions: codes });
    expect(result).toMatchObject({ success: true, period: OCT, filingId: expect.stringMatching(/^FIL-202610-[0-9A-F]{8}$/) });
    expect(result.returns).toHaveLength(7);
    expect(result.returns.find(r => r.jurisdiction === 'WA')).toMatchObject({ dueDate: '2026-11-25', form: 'Combined Excise Tax Return', status: 'filed', confirmation: expect.stringMatching(/^SOV-[0-9A-F]{10}$/) });
    expect(result.totalDue).toBe(result.returns.reduce((s, r) => s + r.taxCollected - r.discount, 0));
    expect(createSessionAndAlert).not.toHaveBeenCalled(); expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('November without the new Louisiana registration files', async () => {
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novWithoutLa() })).resolves.toMatchObject({ success: true });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    [{ period: '2026-12', jurisdictions: ['CA'] }, 404, 'PERIOD_NOT_FOUND'],
    [{ period: '__proto__', jurisdictions: ['CA'] }, 404, 'PERIOD_NOT_FOUND'],
    [{ period: NOV, jurisdictions: [] }, 400, 'INVALID_FILING'],
    [{ period: NOV, jurisdictions: 'CA' }, 400, 'INVALID_FILING'],
    [{ period: NOV, jurisdictions: ['CA', 'CA'] }, 400, 'INVALID_FILING'],
    [{ period: OCT, jurisdictions: ['LA-RSC'] }, 400, 'INVALID_FILING'],
    [{ period: NOV, jurisdictions: ['constructor'] }, 400, 'INVALID_FILING'],
  ])('invalid request %j is rejected without alerting', async (data, status, code) => {
    await expect(svc.fileReturns(data)).rejects.toMatchObject({ name: 'ValidationError', status, code });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});

describe('planted filing-calendar gap and incident flow', () => {
  test('filing November with Louisiana throws a TypeError with one Sentry capture and one instant alert', async () => {
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novAll(), devinUserId: 'user-test', devinOrgId: 'org-test', devinEmail: 'demo@example.com' })).rejects.toMatchObject({
      name: 'TypeError', status: 500, code: 'RETURN_FILING_FAILED', message: expect.stringContaining("reading 'dueDay'"),
    });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({ tags: expect.objectContaining({ customer: svc.CUSTOMER, alert_path: 'instant' }) }));
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert).toMatchObject({ skipVulnerablePr: true, customer: svc.CUSTOMER, service: svc.SERVICE, culprit: svc.CULPRIT, errorType: 'TypeError', devinUserId: 'user-test', devinOrgId: 'org-test', devinEmail: 'demo@example.com', extra: { period: NOV, newRegistrations: ['LA-RSC'] } });
    expect(isInstantPathEvent(alert)).toBe(true);
    expect(buildPrompt(alert)).toContain('b72e02a4');
    expect(alert.promptAppendix).toContain('pull request against main; do not merge or deploy');
    expect(JSON.stringify(buildAlertBlocks(alert))).toContain('Sovos');
  });

  test('a retry inside the cooldown still fails but does not start a second session', async () => {
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novAll() })).rejects.toMatchObject({ code: 'RETURN_FILING_FAILED' });
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novAll() })).rejects.toMatchObject({ code: 'RETURN_FILING_FAILED' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novAll(), devinUserId: 'another-presenter' })).rejects.toMatchObject({ code: 'RETURN_FILING_FAILED' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('an undelivered alert does not hold the cooldown', async () => {
    createSessionAndAlert.mockResolvedValueOnce(null);
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novAll() })).rejects.toMatchObject({ code: 'RETURN_FILING_FAILED' });
    await new Promise(resolve => setImmediate(resolve));
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novAll() })).rejects.toMatchObject({ code: 'RETURN_FILING_FAILED' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('alert delivery failures never replace the filing error', async () => {
    createSessionAndAlert.mockRejectedValueOnce(new Error('notification unavailable'));
    await expect(svc.fileReturns({ period: NOV, jurisdictions: novAll() })).rejects.toMatchObject({ code: 'RETURN_FILING_FAILED' });
    await new Promise(resolve => setImmediate(resolve));
    expect(require('../app/telemetry/logger').error).toHaveBeenCalledWith('Failed to create Devin session for Sovos sales & use tax demo', expect.objectContaining({ error: 'notification unavailable' }));
  });
});

describe('HTTP contract', () => {
  let server, port;
  beforeAll(done => {
    const app = express(); app.use(express.json()); app.use(router);
    server = app.listen(0, '127.0.0.1', () => { port = server.address().port; done(); });
  });
  afterAll(done => { server.close(done); });
  function request(method, url, body) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: url, method, headers: { 'Content-Type': 'application/json' } }, res => {
        let data = ''; res.on('data', c => { data += c; }); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
      });
      req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  test('returns list defaults to November and flags the new registration', async () => {
    const res = await request('GET', '/api/b72e02a4/returns');
    expect(res.status).toBe(200); expect(res.body.period).toBe(NOV); expect(res.body.returns).toHaveLength(8);
    expect(res.body.returns.find(r => r.jurisdiction === 'LA-RSC')).toMatchObject({ newRegistration: true });
    expect((await request('GET', '/api/b72e02a4/returns?period=2026-10')).body.returns).toHaveLength(7);
    expect((await request('GET', '/api/b72e02a4/returns?period=nope')).status).toBe(404);
  });
  test('500 on the planted defect, 200 on the healthy path, 400 on bad input', async () => {
    expect(await request('POST', '/api/b72e02a4/returns/file', { period: NOV, jurisdictions: novAll(), devinUserId: 'route-user', devinOrgId: 'route-org' })).toMatchObject({ status: 500, body: { success: false, code: 'RETURN_FILING_FAILED', errorClass: 'TypeError' } });
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ devinUserId: 'route-user', devinOrgId: 'route-org' }));
    expect(await request('POST', '/api/b72e02a4/returns/file', { period: NOV, jurisdictions: novWithoutLa() })).toMatchObject({ status: 200, body: { success: true } });
    expect(await request('POST', '/api/b72e02a4/returns/file', { period: NOV })).toMatchObject({ status: 400 });
  });
});
