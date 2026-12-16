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
const { createSessionAndAlert } = require('../app/services/devin-session');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const svc = require('../app/services/verticals/b1052435');
const router = require('../app/routes/verticals/b1052435');
const { getCustomerConfig, listAliases } = require('../config/customers');

const PUBLIC = path.join(__dirname, '../app/public');
const identityFields = { devinUserId: 'user-1', devinOrgId: 'org-1', devinEmail: 'presenter@example.com' };
beforeEach(() => { jest.clearAllMocks(); require('../app/services/latency-alert-cooldown').resetLatencyAlertCooldowns(); });

describe('athenaOne claims workspace registration and page', () => {
  test('registers the slug and aliases without hard-coded Devin identity', () => {
    expect(getCustomerConfig(svc.CUSTOMER)).toMatchObject({ label: 'athenahealth — athenaOne Claims Workspace', triggerMode: 'api', githubOrg: 'COG-GTM' });
    expect(listAliases()).toMatchObject({ athenaone: 'b1052435', athenacollector: 'b1052435' });
    const config = require('../config/customers/b1052435');
    expect(config.devinUserId).toBeUndefined(); expect(config.devinOrgId).toBeUndefined();
    const js = fs.readFileSync(path.join(PUBLIC, 'verticals/b1052435-assets/app.js'), 'utf8');
    for (const key of ['devinUserId', 'devinOrgId', 'devinEmail']) expect(js).toContain(`identity('${key}')`);
  });

  test('page and stylesheet load only local assets that exist', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'verticals/b1052435.html'), 'utf8');
    const css = fs.readFileSync(path.join(PUBLIC, 'verticals/b1052435-assets/app.css'), 'utf8');
    expect(html).not.toMatch(/(?:src|href)="https?:/);
    expect(css).not.toMatch(/url\(["']?https?:/);
    const refs = [...`${html}${css}`.matchAll(/\/verticals\/b1052435-assets\/[\w./-]+/g)].map(m => m[0]);
    expect(refs.length).toBeGreaterThanOrEqual(5);
    for (const ref of refs) expect(fs.existsSync(path.join(PUBLIC, ref))).toBe(true);
  });
});

describe('rules engine', () => {
  test('worklist lists six held claims', () => {
    const { claims, practice } = svc.getWorklist();
    expect(claims.map(claim => claim.id)).toEqual(['10471', '10472', '10473', '10474', '10475', '10476']);
    expect(claims.every(claim => claim.status === 'HOLD')).toBe(true);
    expect(practice.department).toBeTruthy();
    expect(svc.getClaim('nope')).toBeNull();
  });

  test.each([['10472', 112.3], ['10473', 88.29], ['10476', 157.44]])('claim %s passes and is submitted', async (claimId, expectedAllowed) => {
    const result = await svc.scrubAndSubmitClaim({ claimId });
    expect(result).toMatchObject({ success: true, claimId, status: 'SUBMITTED', expectedAllowed });
    expect(result.batchId).toMatch(/^EDI-\d{8}-\d+$/);
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('adds modifier 25 when an E&M is billed with a same-day vaccine', async () => {
    const result = await svc.scrubAndSubmitClaim({ claimId: '10471' });
    expect(result.status).toBe('SUBMITTED');
    expect(result.charges[0].modifiers).toEqual(['25']);
    expect(result.rules.map(rule => [rule.id, rule.outcome])).toEqual([[1894, 'fix'], [1004, 'pass']]);
    expect(svc.getClaim('10471').charges[0].modifiers).toEqual([]);
  });

  test('holds a claim whose procedure has no diagnosis pointer without alerting', async () => {
    const result = await svc.scrubAndSubmitClaim({ claimId: '10475' });
    expect(result).toMatchObject({ success: true, status: 'HOLD', batchId: null });
    expect(result.rules).toContainEqual(expect.objectContaining({ id: 2071, outcome: 'hold' }));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('unknown claim is a 404, not an incident', async () => {
    await expect(svc.scrubAndSubmitClaim({ claimId: '999' })).rejects.toMatchObject({ status: 404, code: 'CLAIM_NOT_FOUND' });
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});

describe('planted failure: Medicare telehealth claim with place of service 10', () => {
  test('throws a TypeError, captures it in Sentry and starts the instant Devin flow', async () => {
    await expect(svc.scrubAndSubmitClaim({ claimId: '10474', ...identityFields })).rejects.toMatchObject({
      name: 'TypeError', message: "Cannot read properties of undefined (reading 'setting')", status: 500, code: 'CLAIM_SCRUB_FAILED',
    });
    const tags = { route: svc.ROUTE, service: svc.SERVICE, customer: 'b1052435', alert_path: 'instant' };
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), {
      tags, extra: expect.objectContaining({ claimId: '10474', payer: 'Medicare Part B', placeOfService: '10' }),
    });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const args = createSessionAndAlert.mock.calls[0][0];
    expect(args).toMatchObject({ customer: 'b1052435', service: svc.SERVICE, culprit: svc.CULPRIT, errorType: 'TypeError', skipVulnerablePr: true, ...identityFields });
    expect(args.tags).toContainEqual({ key: 'alert_path', value: 'instant' });
    expect(args.promptAppendix).toContain('place of service 10');
    expect(args.promptAppendix).toContain('do not merge or deploy');
  });

  test('repeat failures inside the cooldown capture to Sentry but alert once', async () => {
    createSessionAndAlert.mockResolvedValueOnce({ triggered: true, sessionId: 'devin-test' });
    await expect(svc.scrubAndSubmitClaim({ claimId: '10474', devinOrgId: 'org-a' })).rejects.toThrow(TypeError);
    await expect(svc.scrubAndSubmitClaim({ claimId: '10474', devinOrgId: 'org-b' })).rejects.toThrow(TypeError);
    expect(Sentry.captureException).toHaveBeenCalledTimes(2);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('the Sentry webhook treats the event as instant-path so no second session starts', () => {
    expect(svc.PLACE_OF_SERVICE['10']).toBeUndefined();
    expect(isInstantPathEvent({ culprit: svc.CULPRIT, tags: [] })).toBe(true);
  });
});

describe('HTTP contract', () => {
  let server; let base;
  beforeAll(done => {
    const app = express(); app.use(express.json()); app.use(router);
    server = http.createServer(app).listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
  });
  afterAll(done => { server.close(done); });
  const post = id => fetch(`${base}/api/b1052435/claims/${id}/scrub`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

  test('worklist, claim detail, healthy scrub, planted 500 and 404', async () => {
    expect((await (await fetch(`${base}/api/b1052435/worklist`)).json()).claims).toHaveLength(6);
    const detail = await (await fetch(`${base}/api/b1052435/claims/10474`)).json();
    expect(detail).toMatchObject({ id: '10474', placeOfService: '10', payer: 'Medicare Part B' });
    expect((await fetch(`${base}/api/b1052435/claims/1`)).status).toBe(404);
    const ok = await post('10472');
    expect(ok.status).toBe(200); expect((await ok.json()).status).toBe('SUBMITTED');
    const failed = await post('10474');
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ success: false, error: "Cannot read properties of undefined (reading 'setting')", errorClass: 'TypeError', code: 'CLAIM_SCRUB_FAILED' });
    expect((await post('nope')).status).toBe(404);
  });
});
