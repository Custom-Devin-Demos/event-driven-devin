/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/b4da80fe');
const {
  ORGANIZATION_TYPES,
  PRIMARY_EHRS,
  PREFILL,
  SCHEDULING_CONNECTORS,
  CONNECTOR_CHECK_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/b4da80fe');

const ORIGINAL_LATENCY = [...CONNECTOR_CHECK_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^REL-DASH-[0-9A-F]{6}$/;
const ROUTE = '/api/b4da80fe/demo-requests';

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
  CONNECTOR_CHECK_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Relatient Request a Demo (Dash)', () => {
  test('serves form config and routes the default health-system request with ordered connector readiness', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/b4da80fe/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: { organizationTypes: ORGANIZATION_TYPES, primaryEhrs: PRIMARY_EHRS },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.organizationType;
    delete defaultRequest.primaryEhr;
    const { status, body } = await request('POST', ROUTE, defaultRequest);
    const expectedReadiness = SCHEDULING_CONNECTORS.map(({ name, realTimeScheduling }) => ({
      connector: name,
      realTimeScheduling,
    }));

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      request: {
        status: 'submitted',
        organizationType: 'health-system',
        organizationTypeLabel: 'Hospital / Health System',
        primaryEhr: 'epic',
        primaryEhrLabel: 'Epic',
        contact: {
          name: 'Morgan Patel',
          email: PREFILL.email,
          organization: PREFILL.organization,
          jobTitle: PREFILL.jobTitle,
          phone: PREFILL.phone,
        },
        routedTo: {
          team: 'Health System Solutions',
          name: 'Avery Coleman',
          title: 'Enterprise Patient Access Strategist',
          email: 'acoleman@relatient.example',
        },
        integrationReadiness: expectedReadiness,
        readyConnectors: expectedReadiness.filter(({ realTimeScheduling }) => realTimeScheduling).length,
      },
      timing: { budgetMs: 3000, connectorsChecked: 14 },
    });
    expect(body.request.id).toBe(body.requestId);
    expect(body.request.nextStep).toBe(
      'Thanks, Morgan! Avery Coleman from our Health System Solutions team will reach out within 1 business day to schedule your personalized Dash demo.',
    );
    expect(SCHEDULING_CONNECTORS).toHaveLength(14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    ['specialty-practice', 'Specialty Groups'],
    ['medical-group', 'Medical Groups'],
    ['fqhc', 'FQHC Partnerships'],
    ['call-center', 'Contact Center Optimization'],
  ])('uses a single simulated lookup for %s requests', async (organizationType, team) => {
    const startedAt = Date.now();
    const { status, body } = await request('POST', ROUTE, { ...PREFILL, organizationType });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.request.organizationType).toBe(organizationType);
    expect(body.request.routedTo.team).toBe(team);
    expect(body.request.integrationReadiness).toEqual([]);
    expect(body.timing.connectorsChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.connectorsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/b4da80fe\/demo-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('b4da80fe');
    expect(alert.service).toBe('customer-b4da80fe-demo-dash');
    expect(alert.culprit).toBe('app/services/verticals/b4da80fe.js — assessIntegrationReadiness');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('assessIntegrationReadiness');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'organization_type', value: 'health-system' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      connectorsChecked: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-b');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('ignores non-string presenter identity instead of crashing the alert path', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status } = await postLatencyBreach({ toString: 1 });

    expect(status).toBe(200);
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ devinOrgId: undefined }));
  });

  test.each([
    [{ ...PREFILL, email: '' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, firstName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, lastName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, organization: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, phone: '555-1234' }, 'INVALID_PHONE'],
    [{ ...PREFILL, organizationType: 'unsupported' }, 'INVALID_ORGANIZATION_TYPE'],
    [{ ...PREFILL, primaryEhr: 'unsupported' }, 'INVALID_PRIMARY_EHR'],
  ])('rejects invalid input with a structured 400 (%#)', async (body, code) => {
    const { status, body: response } = await request('POST', ROUTE, body);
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
