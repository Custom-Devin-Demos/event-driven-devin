/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/c03f9a72');
const {
  INTAKE_DESKS,
  ROLE_OPTIONS,
  DESK_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/c03f9a72');

const ORIGINAL_LATENCY = [...DESK_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^MOS-INQ-[0-9A-F]{6}$/;
const ROUTE = '/api/c03f9a72/inquiries';

const VALID = {
  fullName: 'Jordan Rivera',
  email: 'jordan.rivera@example.com',
  phone: '+1 212 555 0142',
  company: 'Example Holdings',
  message: 'We would like to learn more about Manifest OS.',
  termsAccepted: true,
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
  DESK_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Manifest OS contact form inquiry routing', () => {
  test('serves config and routes the default "Other" inquiry across every desk in order', async () => {
    DESK_LOOKUP_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/c03f9a72/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      roles: ROLE_OPTIONS,
      defaultRole: 'other',
      budgetMs: 3000,
    });

    const { status, body } = await request('POST', ROUTE, VALID);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      inquiry: {
        role: 'other',
        roleLabel: 'Other',
        fullName: 'Jordan Rivera',
        marketingOptIn: false,
        routedTo: { id: 'general-intake', label: 'General Intake', accepting: true },
      },
      timing: { budgetMs: 3000, desksChecked: 14 },
    });
    expect(body.inquiry.desks.map(({ id }) => id)).toEqual(INTAKE_DESKS.map(({ id }) => id));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    ['attorney', 'Attorney', 'attorney-network'],
    ['candidate', 'Candidate', 'talent'],
  ])('routes %p straight to its dedicated desk', async (role, roleLabel, deskId) => {
    DESK_LOOKUP_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', ROUTE, { ...VALID, role, marketingOptIn: true });

    expect(status).toBe(200);
    expect(body.inquiry.role).toBe(role);
    expect(body.inquiry.roleLabel).toBe(roleLabel);
    expect(body.inquiry.marketingOptIn).toBe(true);
    expect(body.inquiry.routedTo.id).toBe(deskId);
    expect(body.inquiry.desks).toHaveLength(1);
    expect(body.timing.desksChecked).toBe(1);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    [{ role: 'client' }, 'INVALID_ROLE'],
    [{ role: 42 }, 'INVALID_ROLE'],
    [{ fullName: '  ' }, 'MISSING_FIELDS'],
    [{ phone: undefined }, 'MISSING_FIELDS'],
    [{ email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ email: `a@${'a'.repeat(300)}` }, 'INVALID_EMAIL'],
    [{ termsAccepted: false }, 'TERMS_NOT_ACCEPTED'],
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

  test('schedules a latency-breach alert with the inquiry context', async () => {
    DESK_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.desksChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/c03f9a72\/inquiries took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('c03f9a72');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.service).toBe('customer-c03f9a72-intake');
    expect(alert.verticalLabel).toBe('Manifest OS Contact Form');
    expect(alert.culprit).toBe('app/services/verticals/c03f9a72.js — routeInquiry');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('routeInquiry');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'role', value: 'other' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      role: 'other',
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    DESK_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('ignores non-string presenter organization ids on the alert path', async () => {
    DESK_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status } = await postLatencyBreach({ toString: 1 });

    expect(status).toBe(200);
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ devinOrgId: undefined }));
  });
});
