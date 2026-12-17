/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/a987117d');
const {
  ORG_TYPES,
  LEARNER_BANDS,
  COUNTRIES,
  PREFILL,
  PROVISIONING_HUBS,
  HUB_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/a987117d');

const ORIGINAL_LATENCY = [...HUB_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^DUO-BIZ-[0-9A-F]{6}$/;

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
  const response = await request('POST', '/api/a987117d/business-requests', {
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
  HUB_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Duolingo for Business submit-a-request', () => {
  test('serves form config and provisioning hub list', async () => {
    const config = await request('GET', '/api/a987117d/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: { orgTypes: ORG_TYPES, learnerBands: LEARNER_BANDS, countries: COUNTRIES },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const hubs = await request('GET', '/api/a987117d/hubs');
    expect(hubs.status).toBe(200);
    expect(hubs.body.hubs).toHaveLength(PROVISIONING_HUBS.length);
    expect(hubs.body.hubs[0]).toEqual({ hub: PROVISIONING_HUBS[0].name, region: PROVISIONING_HUBS[0].region });
  });

  test('routes the default enterprise request after checking every provisioning hub', async () => {
    HUB_LOOKUP_POLICY.latencyMs = [0, 0];

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.orgType;
    const { status, body } = await request('POST', '/api/a987117d/business-requests', defaultRequest);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      request: {
        status: 'submitted',
        orgType: 'company-enterprise',
        orgTypeLabel: 'Company — 1,000+ learners',
        contact: {
          name: 'Jordan Rivera',
          email: PREFILL.email,
          company: PREFILL.company,
          country: 'United States',
        },
        routedTo: {
          hub: 'NA-East — Pittsburgh',
          name: 'Maya Chen',
        },
        capacity: { hubsChecked: 14, totalSeatsAvailable: expect.any(Number) },
      },
      timing: { budgetMs: 3000, hubsChecked: 14 },
    });
    expect(body.request.id).toBe(body.requestId);
    expect(PROVISIONING_HUBS).toHaveLength(14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    'company-small',
    'school-university',
    'nonprofit',
    'government',
  ])('uses a single specialist lookup for %s requests', async (orgType) => {
    const startedAt = Date.now();
    const { status, body } = await request('POST', '/api/a987117d/business-requests', { ...PREFILL, orgType });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.request.orgType).toBe(orgType);
    expect(body.request.routedTo.email).toMatch(/@duolingo\.example$/);
    expect(body.timing.hubsChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    HUB_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/a987117d/business-requests', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.hubsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/a987117d\/business-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('a987117d');
    expect(alert.service).toBe('customer-a987117d-business-request');
    expect(alert.culprit).toBe('app/services/verticals/a987117d.js — validateEnterpriseCapacity');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('validateEnterpriseCapacity');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/a987117d/business-requests' },
      { key: 'org_type', value: 'company-enterprise' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      hubsChecked: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    HUB_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    HUB_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('releases the cooldown when the global session cap throttles the alert', async () => {
    HUB_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce({ session: null, throttled: true });

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    HUB_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-b');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test.each([
    [{ ...PREFILL, orgType: 'fan-club' }, 'INVALID_ORG_TYPE'],
    [{ ...PREFILL, orgType: null }, 'INVALID_ORG_TYPE'],
    [{ ...PREFILL, learnerBand: 'millions' }, 'INVALID_LEARNER_BAND'],
    [{ ...PREFILL, email: '' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, firstName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, company: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, country: '' }, 'COUNTRY_REQUIRED'],
  ])('rejects invalid input with a structured 400 (%#)', async (body, code) => {
    const { status, body: response } = await request('POST', '/api/a987117d/business-requests', body);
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
