/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/72c7e203');
const {
  COMPANY_SIZES,
  COUNTRIES,
  PREFILL,
  SALES_PODS,
  POD_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/72c7e203');

const ORIGINAL_LATENCY = [...POD_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;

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
  const response = await request('POST', '/api/72c7e203/demo-requests', {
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
  POD_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('G2 request-a-demo submissions', () => {
  test('returns the default 101-500 request and configured form options', async () => {
    POD_LOOKUP_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/72c7e203/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: {
        companySizes: COMPANY_SIZES,
        countries: COUNTRIES,
      },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.companySize;
    const { status, body } = await request('POST', '/api/72c7e203/demo-requests', defaultRequest);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(/^G2-DR-[0-9A-F]{5}$/),
      demoRequest: {
        id: expect.stringMatching(/^G2-DR-[0-9A-F]{5}$/),
        status: 'scheduled',
        contact: {
          name: 'Jordan Rivera',
          email: PREFILL.email,
          company: PREFILL.company,
          jobTitle: PREFILL.jobTitle,
        },
        companySize: '101-500',
        accountOwner: {
          name: 'Avery Collins',
          title: 'Senior Account Executive',
          email: 'avery.collins@g2.com',
          region: 'Northeast',
        },
        nextStep: 'Your G2 account executive will reach out within 1 business day to schedule your personalized demo.',
      },
      timing: {
        budgetMs: 3000,
        salesPodsChecked: 14,
      },
    });
    expect(body.demoRequest.id).toBe(body.requestId);
    expect(SALES_PODS).toHaveLength(14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    'self',
    '1-10',
    '11-50',
    '51-100',
    '501-1000',
    '1001-5000',
    '5001-10000',
    '10000+',
  ])('uses a single sales-pod lookup for %s requests', async (companySize) => {
    POD_LOOKUP_POLICY.latencyMs = [0, 0];
    const startedAt = Date.now();

    const { status, body } = await request('POST', '/api/72c7e203/demo-requests', {
      ...PREFILL,
      companySize,
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.demoRequest.companySize).toBe(companySize);
    expect(body.demoRequest.accountOwner.email).toMatch(/@g2\.com$/);
    expect(body.timing.salesPodsChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('routes unknown mid-market companies to the fallback after checking every pod', async () => {
    POD_LOOKUP_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', '/api/72c7e203/demo-requests', {
      ...PREFILL,
      company: 'Another Software Co',
    });

    expect(status).toBe(200);
    expect(body.demoRequest.accountOwner.region).toBe('Mid-Market');
    expect(body.timing.salesPodsChecked).toBe(14);
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    POD_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/72c7e203/demo-requests', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.totalMs).toBeGreaterThan(1);
    expect(body.timing.salesPodsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.customer).toBe('72c7e203');
    expect(alert.service).toBe('customer-72c7e203-demo-request');
    expect(alert.culprit).toBe('app/services/verticals/72c7e203.js — matchCompanyAcrossPods');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.slackMemberIdFallback).toBe(process.env.G2_SLACK_MEMBER_ID || '');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('matchCompanyAcrossPods');
    expect(alert.promptAppendix).toContain('lookupSalesPod');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/72c7e203/demo-requests' },
      { key: 'service', value: 'customer-72c7e203-demo-request' },
      { key: 'company_size', value: '101-500' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      durationMs: body.timing.totalMs,
      budgetMs: 1,
      salesPodsChecked: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    POD_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    POD_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('releases the cooldown when the global session cap throttles the alert', async () => {
    POD_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce({ session: null, throttled: true });

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    POD_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-b');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test.each([
    [{ ...PREFILL, firstName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, lastName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, company: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, email: '' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, companySize: '500-1000' }, 'INVALID_COMPANY_SIZE'],
    [{ ...PREFILL, companySize: null }, 'INVALID_COMPANY_SIZE'],
  ])('rejects invalid fields with a structured 400 (%s)', async (body, code) => {
    const { status, body: response } = await request(
      'POST',
      '/api/72c7e203/demo-requests',
      body,
    );

    expect(status).toBe(400);
    expect(response).toMatchObject({
      success: false,
      errorClass: 'ValidationError',
      code,
      requestId: expect.stringMatching(/^G2-DR-[0-9A-F]{5}$/),
    });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});
