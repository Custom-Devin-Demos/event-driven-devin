/* global describe, expect, test, jest, afterEach, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: { id: 'session_demo' } })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const routes = require('../app/routes/verticals/6f1c41ee');
const {
  sharePassports,
  WORKSPACE,
  PRODUCTS,
  NETWORK_PARTNERS,
  SHARE_AUDIENCES,
  PARTNER_API_POLICY,
  LATENCY_SLO,
  ALERT_POLICY,
  resetAlertCooldown,
} = require('../app/services/verticals/6f1c41ee');

const ORIGINAL_LATENCY = [...PARTNER_API_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const ORIGINAL_COOLDOWN = ALERT_POLICY.cooldownMs;

function request(method, path, body) {
  const app = express();
  app.use(express.json());
  app.use(routes);

  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      const payload = body === undefined ? '' : JSON.stringify(body);
      const headers = { 'Content-Length': Buffer.byteLength(payload) };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const req = http.request({
        host: '127.0.0.1', port, path, method, headers,
      }, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          server.close(() => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
        });
      });
      req.on('error', (error) => server.close(() => reject(error)));
      req.end(payload);
    });
  });
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

afterEach(() => {
  PARTNER_API_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  ALERT_POLICY.cooldownMs = ORIGINAL_COOLDOWN;
  resetAlertCooldown();
  createSessionAndAlert.mockClear();
});

describe('Altana product passport share', () => {
  test('shares all trade-ready passports with partners in network order', async () => {
    PARTNER_API_POLICY.latencyMs = [1, 3];

    const result = await sharePassports();

    expect(result.success).toBe(true);
    expect(result.shareId).toMatch(/^ALT-[0-9A-F]{8}$/);
    expect(result.workspace).toEqual({ id: WORKSPACE.id, name: WORKSPACE.name });
    expect(result.audience).toEqual({ key: 'all', label: SHARE_AUDIENCES.all.label });
    expect(result.scope).toBe('trade-ready');
    expect(result.passportsShared).toBe(1290);
    expect(result.partnersValidated).toBe(14);
    expect(result.partnerResults.map((partner) => partner.code)).toEqual(NETWORK_PARTNERS.map((p) => p.code));
    expect(result.totals).toMatchObject({ brokers: 8, regulators: 6 });
    expect(result.partnerResults.every((partner) => (
      partner.accepted + partner.flagged === partner.passportsShared
    ))).toBe(true);
    expect(result.totals.accepted + result.totals.flagged).toBe(1290 * 14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each(['cbp', 'maersk', 'expeditors', 'cbsa'])(
    'validates one partner for the %s audience',
    async (audience) => {
      PARTNER_API_POLICY.latencyMs = [1, 3];

      const { status, body } = await request('POST', '/api/6f1c41ee/passport-share', { audience });
      await tick();

      expect(status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.partnersValidated).toBe(1);
      expect(body.partnerResults.map((partner) => partner.code)).toEqual(SHARE_AUDIENCES[audience].partners);
      expect(createSessionAndAlert).not.toHaveBeenCalled();
    },
  );

  test('shares only the selected SKUs when supplied', async () => {
    PARTNER_API_POLICY.latencyMs = [1, 3];

    const skus = [PRODUCTS[0].sku, PRODUCTS[2].sku];
    const result = await sharePassports({ audience: 'cbp', skus });

    expect(result.scope).toBe('selected');
    expect(result.passportsShared).toBe(skus.length);
    expect(result.partnerResults[0].passportsShared).toBe(skus.length);
    expect(result.partnerResults[0].flagged).toBeLessThanOrEqual(skus.length);
  });

  test('flags the same passports regardless of selected SKU order', async () => {
    PARTNER_API_POLICY.latencyMs = [1, 3];

    const firstSelection = await sharePassports({ audience: 'cbp', skus: [PRODUCTS[0].sku, PRODUCTS[1].sku] });
    const reversedSelection = await sharePassports({ audience: 'cbp', skus: [PRODUCTS[1].sku, PRODUCTS[0].sku] });

    expect(reversedSelection.partnerResults).toEqual(firstSelection.partnerResults);
  });

  test('returns 200 and schedules a latency-budget alert with request context', async () => {
    PARTNER_API_POLICY.latencyMs = [8, 10];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/6f1c41ee/passport-share', {
      audience: 'cbp',
      devinUserId: 'clerk-user_demo',
      devinOrgId: 'org_demo',
      devinEmail: 'dana.ortiz@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.durationMs).toBeGreaterThan(LATENCY_SLO.budgetMs);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.customer).toBe('6f1c41ee');
    expect(alert.service).toBe('customer-6f1c41ee-passport-share');
    expect(alert.culprit).toBe('app/services/verticals/6f1c41ee.js — prevalidateWithPartners');
    expect(alert.verticalLabel).toBe('Altana Product Passport Share');
    expect(alert.level).toBe('warning');
    expect(alert.devinUserId).toBe('clerk-user_demo');
    expect(alert.devinOrgId).toBe('org_demo');
    expect(alert.devinEmail).toBe('dana.ortiz@example.com');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/6f1c41ee/passport-share' },
      { key: 'service', value: 'customer-6f1c41ee-passport-share' },
      { key: 'audience', value: 'cbp' },
      { key: 'duration_ms', value: String(body.durationMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.shareId,
      durationMs: body.durationMs,
      budgetMs: 1,
      partnersValidated: 1,
    }));
  });

  test('normalizes non-string Devin identity values before scheduling a breach alert', async () => {
    PARTNER_API_POLICY.latencyMs = [8, 10];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/6f1c41ee/passport-share', {
      audience: 'cbp',
      devinOrgId: { toString: 1 },
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0]).toMatchObject({
      devinOrgId: '',
      devinUserId: '',
      devinEmail: '',
    });
  });

  test('alerts once per cooldown window for repeated breaches', async () => {
    PARTNER_API_POLICY.latencyMs = [8, 10];
    LATENCY_SLO.budgetMs = 1;

    const first = await request('POST', '/api/6f1c41ee/passport-share', { audience: 'cbp', devinOrgId: 'org_demo' });
    const second = await request('POST', '/api/6f1c41ee/passport-share', { audience: 'cbp', devinOrgId: 'org_demo' });
    await tick();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test.each([
    [{ audience: 'nope' }, 'AUDIENCE_INVALID'],
    [{ skus: ['UNKNOWN-SKU'] }, 'SKU_UNKNOWN'],
    [{ skus: 'APX-BM-X2' }, 'SKU_UNKNOWN'],
    [{ note: 'x'.repeat(281) }, 'NOTE_TOO_LONG'],
  ])('rejects invalid share request %p', async (payload, code) => {
    const { status, body } = await request('POST', '/api/6f1c41ee/passport-share', payload);

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.errorClass).toBe('ValidationError');
    expect(body.code).toBe(code);
    expect(typeof body.error).toBe('string');
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('returns workspace metadata and partner audience counts', async () => {
    const { status, body } = await request('GET', '/api/6f1c41ee/workspace');

    expect(status).toBe(200);
    expect(body.workspace).toEqual(WORKSPACE);
    expect(body.products).toEqual(PRODUCTS);
    expect(body.partners).toEqual(NETWORK_PARTNERS);
    expect(body.audiences).toEqual(Object.entries(SHARE_AUDIENCES).map(([key, audience]) => ({
      key,
      label: audience.label,
      partners: audience.partners.length,
    })));
  });
});
