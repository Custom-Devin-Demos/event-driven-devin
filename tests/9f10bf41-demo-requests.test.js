/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/9f10bf41');
const {
  PROCESSOR_COVERAGE,
  COMPANY_CATEGORIES,
  MONTHLY_CHARGEBACK_RANGES,
  COVERAGE_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/9f10bf41');

const ORIGINAL_LATENCY = [...COVERAGE_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^CF-DEMO-[0-9A-F]{6}$/;
const ROUTE = '/api/9f10bf41/demo-requests';

const VALID = {
  firstName: 'Jordan',
  lastName: 'Rivera',
  email: 'jordan.rivera@example.com',
  websiteUrl: 'https://www.example.com',
  monthlyChargebacks: '100-500',
  companyName: 'Example Outfitters',
};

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
  const response = await request('POST', ROUTE, {
    ...VALID,
    devinUserId: 'presenter-user',
    devinOrgId,
    devinEmail: 'presenter@example.com',
  });
  await tick();
  return response;
}

beforeEach(() => resetLatencyAlertCooldowns());

afterEach(() => {
  COVERAGE_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Chargeflow Book a demo request', () => {
  test('serves config and estimates the default Merchant request across every processor in order', async () => {
    COVERAGE_LOOKUP_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/9f10bf41/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      companyCategories: COMPANY_CATEGORIES,
      monthlyChargebackRanges: MONTHLY_CHARGEBACK_RANGES,
      defaultCompanyCategory: 'merchant',
      budgetMs: 3000,
    });

    const { status, body } = await request('POST', ROUTE, VALID);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      demoRequest: {
        firstName: 'Jordan',
        lastName: 'Rivera',
        companyName: 'Example Outfitters',
        companyCategory: 'merchant',
        companyCategoryLabel: 'Merchant',
        monthlyChargebacks: '100-500',
        demoTeam: 'Merchant Success — Enterprise',
      },
      estimate: { coverageChecked: 14, monthlyDisputedUsd: 28500 },
      timing: { budgetMs: 3000, coverageChecked: 14 },
    });
    expect(body.estimate.coverage.map(({ id }) => id)).toEqual(PROCESSOR_COVERAGE.map(({ id }) => id));
    const expectedRate = PROCESSOR_COVERAGE.reduce((sum, p) => sum + p.winRate, 0) / 14;
    expect(body.estimate.estimatedMonthlyRecoveryUsd).toBe(Math.round(28500 * expectedRate));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    'https://example.com?ref=partner',
    'example.com#pricing',
    'https://shop.example.com:8443/store',
  ])('accepts website URL %p', async (websiteUrl) => {
    COVERAGE_LOOKUP_POLICY.latencyMs = [0, 0];

    const { status } = await request('POST', ROUTE, { ...VALID, companyCategory: 'other', websiteUrl });

    expect(status).toBe(200);
  });

  test.each([
    ['platform', 'Platform / PSP', 'connect'],
    ['agency', 'Agency', 'agency-partners'],
    ['other', 'Other', 'partnerships'],
  ])('matches %p to a single program', async (companyCategory, label, programId) => {
    COVERAGE_LOOKUP_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', ROUTE, { ...VALID, companyCategory });

    expect(status).toBe(200);
    expect(body.demoRequest.companyCategory).toBe(companyCategory);
    expect(body.demoRequest.companyCategoryLabel).toBe(label);
    expect(body.estimate.coverage).toHaveLength(1);
    expect(body.estimate.coverage[0].id).toBe(programId);
    expect(body.timing.coverageChecked).toBe(1);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    [{ companyCategory: 'retailer' }, 'INVALID_COMPANY_CATEGORY'],
    [{ companyCategory: 42 }, 'INVALID_COMPANY_CATEGORY'],
    [{ firstName: '  ' }, 'MISSING_FIELDS'],
    [{ websiteUrl: undefined }, 'MISSING_FIELDS'],
    [{ email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ email: `a@${'a'.repeat(300)}` }, 'INVALID_EMAIL'],
    [{ websiteUrl: 'not a url' }, 'INVALID_WEBSITE_URL'],
    [{ monthlyChargebacks: '' }, 'INVALID_MONTHLY_CHARGEBACKS'],
  ])('rejects %p with a structured 400 (%s)', async (override, code) => {
    const { status, body } = await request('POST', ROUTE, { ...VALID, ...override });

    expect(status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      error: expect.any(String),
      errorClass: 'ValidationError',
      code,
      requestId: expect.stringMatching(REQUEST_ID),
    });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert with the demo request context', async () => {
    COVERAGE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.coverageChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/9f10bf41\/demo-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('9f10bf41');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.service).toBe('customer-9f10bf41-demo-requests');
    expect(alert.verticalLabel).toBe('Chargeflow Book a Demo');
    expect(alert.culprit).toBe('app/services/verticals/9f10bf41.js — buildRecoveryEstimate');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('buildRecoveryEstimate');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'company_category', value: 'merchant' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      companyCategory: 'merchant',
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    COVERAGE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('ignores non-string presenter organization ids on the alert path', async () => {
    COVERAGE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status } = await postLatencyBreach({ toString: 1 });

    expect(status).toBe(200);
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ devinOrgId: undefined }));
  });
});
