/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/4a59074c');
const {
  PRODUCT_INTERESTS,
  DISTRICT_SIZES,
  PREFILL,
  INTEGRATION_SYSTEMS,
  INTEGRATION_CHECK_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/4a59074c');

const ORIGINAL_LATENCY = [...INTEGRATION_CHECK_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^RR-DEMO-[0-9A-F]{6}$/;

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
  const response = await request('POST', '/api/4a59074c/demo-requests', {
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
  INTEGRATION_CHECK_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Red Rover Book a Demo requests', () => {
  test('serves form config and routes the default full-platform request with ordered integration coverage', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/4a59074c/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: { productInterests: PRODUCT_INTERESTS, districtSizes: DISTRICT_SIZES },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.districtSize;
    delete defaultRequest.productInterest;
    const { status, body } = await request('POST', '/api/4a59074c/demo-requests', defaultRequest);
    const expectedCoverage = INTEGRATION_SYSTEMS.map(({ name, certified }) => ({
      system: name,
      certified,
    }));

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      request: {
        status: 'submitted',
        districtSize: '10000-25000',
        districtSizeLabel: '10,000–25,000 students',
        productInterest: 'full-hcm',
        productInterestLabel: 'Full K-12 HCM Platform',
        contact: {
          name: 'Maya Thompson',
          email: PREFILL.email,
          district: PREFILL.district,
          phone: PREFILL.phone,
        },
        routedTo: {
          team: 'Platform Solutions',
          name: 'Jordan Avery',
          title: 'K-12 HCM Solutions Consultant',
          email: 'javery@redrover.example',
        },
        integrationCoverage: expectedCoverage,
        certifiedIntegrations: expectedCoverage.filter(({ certified }) => certified).length,
      },
      timing: { budgetMs: 3000, systemsChecked: 14 },
    });
    expect(body.request.id).toBe(body.requestId);
    expect(body.request.nextStep).toBe(
      'Thanks, Maya! Jordan Avery from our Platform Solutions team will reach out within 1 business day.',
    );
    expect(INTEGRATION_SYSTEMS).toHaveLength(14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('uses a single simulated lookup for non-default product interests', async () => {
    const startedAt = Date.now();
    const { status, body } = await request('POST', '/api/4a59074c/demo-requests', {
      ...PREFILL,
      productInterest: 'absence-management',
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.request.productInterest).toBe('absence-management');
    expect(body.request.routedTo.team).toBe('Absence Management');
    expect(body.request.integrationCoverage).toEqual([]);
    expect(body.timing.systemsChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/4a59074c/demo-requests', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.systemsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/4a59074c\/demo-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('4a59074c');
    expect(alert.service).toBe('customer-4a59074c-book-a-demo');
    expect(alert.culprit).toBe('app/services/verticals/4a59074c.js — assessIntegrationCoverage');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('assessIntegrationCoverage');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/4a59074c/demo-requests' },
      { key: 'product_interest', value: 'full-hcm' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      systemsChecked: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('releases the cooldown when the global session cap throttles the alert', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce({ session: null, throttled: true });

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-b');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('shares the cooldown between omitted and matching configured organization IDs', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    process.env.DEVIN_ORG_ID_4A59074C = 'org-a';

    try {
      await request('POST', '/api/4a59074c/demo-requests', { ...PREFILL });
      await tick();
      await postLatencyBreach('org-a');

      expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.DEVIN_ORG_ID_4A59074C;
    }
  });

  test('ignores malformed presenter identity objects in background alerts', async () => {
    INTEGRATION_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status } = await request('POST', '/api/4a59074c/demo-requests', {
      ...PREFILL,
      devinOrgId: { toString: null },
    });
    await tick();

    expect(status).toBe(200);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0].devinOrgId).toBe('');
  });

  test.each([
    [{ ...PREFILL, firstName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, lastName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, district: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, email: '' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: `${'a'.repeat(5000)}@${'.'.repeat(5000)}` }, 'INVALID_EMAIL'],
    [{ ...PREFILL, phone: '555-1234' }, 'INVALID_PHONE'],
    [{ ...PREFILL, districtSize: 'unsupported' }, 'INVALID_DISTRICT_SIZE'],
    [{ ...PREFILL, productInterest: 'unsupported' }, 'INVALID_PRODUCT_INTEREST'],
  ])('rejects invalid input with a structured 400 (%#)', async (body, code) => {
    const { status, body: response } = await request(
      'POST',
      '/api/4a59074c/demo-requests',
      body,
    );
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
