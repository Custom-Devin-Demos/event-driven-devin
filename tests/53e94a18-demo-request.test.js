/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/53e94a18');
const {
  COMPANY_TYPES,
  PREFILL,
  DISTRIBUTOR_DIVISIONS,
  DIVISION_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/53e94a18');

const ORIGINAL_LATENCY = [...DIVISION_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^VIP-DEMO-[0-9A-F]{6}$/;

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
      const req = http.request(
        { host: '127.0.0.1', port, path, method, headers },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => { raw += chunk; });
          res.on('end', () => {
            server.close(() => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
          });
        },
      );
      req.on('error', (error) => server.close(() => reject(error)));
      req.end(payload);
    });
  });
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function postLatencyBreach(devinOrgId = 'presenter-org') {
  const response = await request('POST', '/api/53e94a18/demo-requests', {
    ...PREFILL,
    devinUserId: 'presenter-user',
    devinOrgId,
    devinEmail: 'presenter@example.com',
  });
  await tick();
  return response;
}

beforeEach(() => resetLatencyAlertCooldowns());

afterEach(() => {
  DIVISION_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('VIP contact/demo requests', () => {
  test('serves form config and division list', async () => {
    const config = await request('GET', '/api/53e94a18/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: { companyTypes: COMPANY_TYPES },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const divisions = await request('GET', '/api/53e94a18/divisions');
    expect(divisions.status).toBe(200);
    expect(divisions.body.divisions).toHaveLength(DISTRIBUTOR_DIVISIONS.length);
    expect(divisions.body.divisions[0]).toEqual({
      office: 'Boston, MA',
      division: DISTRIBUTOR_DIVISIONS[0].name,
    });
  });

  test('routes the default supplier request through the chain-coverage check', async () => {
    DIVISION_LOOKUP_POLICY.latencyMs = [0, 0];

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.companyType;
    const { status, body } = await request('POST', '/api/53e94a18/demo-requests', defaultRequest);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      demoRequest: {
        status: 'submitted',
        companyType: 'supplier',
        companyTypeLabel: 'Supplier',
        contact: {
          name: 'Jordan Rivera',
          email: PREFILL.email,
          company: PREFILL.company,
        },
        routedTo: {
          office: 'Chicago, IL',
          desk: 'Great Lakes Distributing — Chicago',
          name: 'Kelsey Novak',
        },
      },
      timing: { budgetMs: 3000, divisionsChecked: 14 },
    });
    expect(body.demoRequest.id).toBe(body.requestId);
    expect(DISTRIBUTOR_DIVISIONS).toHaveLength(14);
    expect(body.timing.chainAccounts).toBeGreaterThan(0);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    'distributor',
    'retailer',
  ])('uses a single specialist lookup for %s requests', async (companyType) => {
    const startedAt = Date.now();
    const { status, body } = await request('POST', '/api/53e94a18/demo-requests', { ...PREFILL, companyType });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.demoRequest.companyType).toBe(companyType);
    expect(body.demoRequest.routedTo.email).toMatch(/@vip\.example$/);
    expect(body.timing.divisionsChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    DIVISION_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/53e94a18/demo-requests', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.divisionsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/53e94a18\/demo-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('53e94a18');
    expect(alert.service).toBe('customer-53e94a18-demo-request');
    expect(alert.culprit).toBe('app/services/verticals/53e94a18.js — checkChainCoverage');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('checkChainCoverage');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/53e94a18/demo-requests' },
      { key: 'company_type', value: 'supplier' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      divisionsChecked: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    DIVISION_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    DIVISION_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    DIVISION_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-b');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test.each([
    [{ ...PREFILL, companyType: 'broker' }, 'INVALID_COMPANY_TYPE'],
    [{ ...PREFILL, companyType: null }, 'INVALID_COMPANY_TYPE'],
    [{ ...PREFILL, email: '' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, firstName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, company: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, phone: '' }, 'PHONE_REQUIRED'],
  ])('rejects invalid input with a structured 400 (%#)', async (body, code) => {
    const { status, body: response } = await request('POST', '/api/53e94a18/demo-requests', body);
    expect(status).toBe(400);
    expect(response).toMatchObject({
      success: false,
      errorClass: 'ValidationError',
      code,
      requestId: expect.stringMatching(REQUEST_ID),
    });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});
