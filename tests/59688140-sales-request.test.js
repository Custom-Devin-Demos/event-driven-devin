/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/59688140');
const {
  BUSINESS_MODELS,
  PREFILL,
  COMMERCE_CONNECTORS,
  CONNECTOR_CHECK_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/59688140');

const ORIGINAL_LATENCY = [...CONNECTOR_CHECK_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^LB-TTS-[0-9A-F]{6}$/;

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
  const response = await request('POST', '/api/59688140/sales-requests', {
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

describe('Logicbroker Talk to Sales requests', () => {
  test('serves form config and routes the default retailer request with ordered connector coverage', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/59688140/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: { businessModels: BUSINESS_MODELS },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.businessModel;
    const { status, body } = await request('POST', '/api/59688140/sales-requests', defaultRequest);
    const expectedCoverage = COMMERCE_CONNECTORS.map(({ name, supported }) => ({
      connector: name,
      supported,
    }));

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      request: {
        status: 'submitted',
        businessModel: 'retailer',
        businessModelLabel: "I'm a retailer",
        contact: {
          name: 'Avery Collins',
          email: PREFILL.email,
          company: PREFILL.company,
          phone: PREFILL.phone,
        },
        routedTo: {
          team: 'Retail Solutions',
          name: 'Morgan Hale',
          title: 'Enterprise Account Executive, Retail',
          email: 'mhale@logicbroker.example',
        },
        connectorCoverage: expectedCoverage,
        supportedConnectors: expectedCoverage.filter(({ supported }) => supported).length,
      },
      timing: { budgetMs: 3000, connectorsChecked: 14 },
    });
    expect(body.request.id).toBe(body.requestId);
    expect(body.request.nextStep).toBe(
      'Thanks, Avery! Morgan Hale from our Retail Solutions team will reach out within 1 business day.',
    );
    expect(COMMERCE_CONNECTORS).toHaveLength(14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    ['supplier', 'Supplier Network'],
    ['distributor', 'Distributor Solutions'],
    ['agentic', 'Agentic Commerce'],
    ['other', 'Commerce Solutions'],
  ])('uses a single simulated lookup for the %s business model', async (businessModel, team) => {
    const startedAt = Date.now();
    const { status, body } = await request('POST', '/api/59688140/sales-requests', {
      ...PREFILL,
      businessModel,
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.request.businessModel).toBe(businessModel);
    expect(body.request.routedTo.team).toBe(team);
    expect(body.request.connectorCoverage).toEqual([]);
    expect(body.timing.connectorsChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('allows an empty company and optional phone', async () => {
    const { status, body } = await request('POST', '/api/59688140/sales-requests', {
      firstName: 'Avery',
      lastName: 'Collins',
      email: 'avery@example.com',
      company: '',
      phone: '',
      businessModel: 'supplier',
    });

    expect(status).toBe(200);
    expect(body.request.contact).toMatchObject({
      name: 'Avery Collins',
      company: '',
      phone: '',
    });
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    CONNECTOR_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/59688140/sales-requests', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.connectorsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/59688140\/sales-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('59688140');
    expect(alert.service).toBe('customer-59688140-talk-to-sales');
    expect(alert.culprit).toBe('app/services/verticals/59688140.js — assessConnectorCoverage');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('assessConnectorCoverage');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/59688140/sales-requests' },
      { key: 'business_model', value: 'retailer' },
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

  test.each([
    [{ ...PREFILL, firstName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, lastName: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, email: '' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, phone: '555-1234' }, 'INVALID_PHONE'],
    [{ ...PREFILL, businessModel: 'unsupported' }, 'INVALID_BUSINESS_MODEL'],
  ])('rejects invalid input with a structured 400 (%#)', async (body, code) => {
    const { status, body: response } = await request(
      'POST',
      '/api/59688140/sales-requests',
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
