/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/f308f1c7');
const {
  INQUIRY_TYPES,
  VECTOR_COUNTS,
  QUERIES_PER_SECOND,
  APPLICATION_TYPES,
  SERVERLESS_REGIONS,
  REGION_PROBE_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/f308f1c7');

const ORIGINAL_LATENCY = [...REGION_PROBE_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^PC-CONTACT-[0-9A-F]{6}$/;
const ROUTE = '/api/f308f1c7/contact-requests';

const VALID = {
  firstName: 'Jordan',
  lastName: 'Rivera',
  email: 'jordan.rivera@example.com',
  jobTitle: 'Engineering Manager',
  companyName: 'Example Search',
  vectorCount: '100-999m',
  queriesPerSecond: '100-1000',
  applicationType: 'rag',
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
  REGION_PROBE_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Pinecone Contact our team request', () => {
  test('serves config and builds the default Sales plan across every serverless region in order', async () => {
    REGION_PROBE_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/f308f1c7/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      inquiryTypes: INQUIRY_TYPES,
      vectorCounts: VECTOR_COUNTS,
      queriesPerSecond: QUERIES_PER_SECOND,
      applicationTypes: APPLICATION_TYPES,
      defaultInquiryType: 'sales',
      budgetMs: 3000,
    });

    const { status, body } = await request('POST', ROUTE, VALID);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      contactRequest: {
        firstName: 'Jordan',
        lastName: 'Rivera',
        jobTitle: 'Engineering Manager',
        companyName: 'Example Search',
        inquiryType: 'sales',
        inquiryTypeLabel: 'Sales',
        vectorCount: '100-999m',
        vectorCountLabel: '100-999 Million',
        queriesPerSecond: '100-1000',
        queriesPerSecondLabel: '100-1000',
        applicationType: 'rag',
        applicationTypeLabel: 'RAG',
        routedTeam: 'Enterprise Sales — Solutions Engineering',
      },
      plan: {
        regionsChecked: 14,
        recommendedRegion: {
          id: 'aws-us-east-1',
          label: 'AWS us-east-1 (N. Virginia)',
          p99Ms: 18,
        },
        recommendedPlan: 'Enterprise',
      },
      timing: { budgetMs: 3000, regionsChecked: 14 },
    });
    expect(body.plan.regions.map(({ id }) => id)).toEqual(SERVERLESS_REGIONS.map(({ id }) => id));
    expect(body.plan.regions).toEqual(SERVERLESS_REGIONS.map((region) => ({
      ...region,
      available: true,
    })));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each(INQUIRY_TYPES.filter(({ id }) => id !== 'sales').map(({ id, label }) => [id, label]))(
    'routes inquiry %p to one region',
    async (inquiryType, label) => {
      REGION_PROBE_POLICY.latencyMs = [0, 0];

      const { status, body } = await request('POST', ROUTE, { ...VALID, inquiryType });

      expect(status).toBe(200);
      expect(body.contactRequest.inquiryType).toBe(inquiryType);
      expect(body.contactRequest.inquiryTypeLabel).toBe(label);
      expect(body.plan.regions).toHaveLength(1);
      expect(body.timing.regionsChecked).toBe(1);
      expect(createSessionAndAlert).not.toHaveBeenCalled();
    },
  );

  test('returns empty labels for omitted sizing values', async () => {
    REGION_PROBE_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', ROUTE, {
      ...VALID,
      inquiryType: 'nexus',
      vectorCount: '',
      queriesPerSecond: '',
      applicationType: '',
    });

    expect(status).toBe(200);
    expect(body.contactRequest).toMatchObject({
      vectorCount: '',
      vectorCountLabel: '',
      queriesPerSecond: '',
      queriesPerSecondLabel: '',
      applicationType: '',
      applicationTypeLabel: '',
    });
    expect(body.plan.recommendedPlan).toBe('Standard');
  });

  test.each([
    [{ inquiryType: 'unknown' }, 'INVALID_INQUIRY_TYPE'],
    [{ inquiryType: 42 }, 'INVALID_INQUIRY_TYPE'],
    [{ firstName: '  ' }, 'MISSING_FIELDS'],
    [{ lastName: undefined }, 'MISSING_FIELDS'],
    [{ email: undefined }, 'MISSING_FIELDS'],
    [{ jobTitle: '' }, 'MISSING_FIELDS'],
    [{ companyName: ' ' }, 'MISSING_FIELDS'],
    [{ email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ email: `a@${'a'.repeat(300)}` }, 'INVALID_EMAIL'],
    [{ vectorCount: '500m' }, 'INVALID_VECTOR_COUNT'],
    [{ vectorCount: 42 }, 'INVALID_VECTOR_COUNT'],
    [{ queriesPerSecond: '10000' }, 'INVALID_QUERIES_PER_SECOND'],
    [{ queriesPerSecond: 42 }, 'INVALID_QUERIES_PER_SECOND'],
    [{ applicationType: 'search' }, 'INVALID_APPLICATION_TYPE'],
    [{ applicationType: 42 }, 'INVALID_APPLICATION_TYPE'],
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

  test('schedules a latency-breach alert with the contact request context', async () => {
    REGION_PROBE_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.regionsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/f308f1c7\/contact-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('f308f1c7');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.service).toBe('customer-f308f1c7-contact-requests');
    expect(alert.verticalLabel).toBe('Pinecone Contact Sales');
    expect(alert.culprit).toBe('app/services/verticals/f308f1c7.js — buildDeploymentPlan');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('buildDeploymentPlan');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'inquiry_type', value: 'sales' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      inquiryType: 'sales',
    }));
  });

  test('does not schedule an alert while the request is under budget', async () => {
    REGION_PROBE_POLICY.latencyMs = [0, 0];
    LATENCY_SLO.budgetMs = 3000;

    const { status } = await request('POST', ROUTE, { ...VALID, inquiryType: 'nexus' });
    await tick();

    expect(status).toBe(200);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});
