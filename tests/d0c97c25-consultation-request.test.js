/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/d0c97c25');
const {
  PRACTICE_AREAS,
  COMPANY_SIZES,
  COUNTRIES,
  PREFILL,
  FIELD_OFFICES,
  FIELD_OFFICE_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/d0c97c25');

const ORIGINAL_LATENCY = [...FIELD_OFFICE_LOOKUP_POLICY.latencyMs];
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
  const response = await request('POST', '/api/d0c97c25/consultation-requests', {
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
  FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('BGBx consultation requests', () => {
  test('returns the default commercial-strategy request and configured form options', async () => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/d0c97c25/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: {
        practiceAreas: PRACTICE_AREAS,
        companySizes: COMPANY_SIZES,
        countries: COUNTRIES,
      },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.practiceArea;
    const { status, body } = await request('POST', '/api/d0c97c25/consultation-requests', defaultRequest);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(/^BGBX-CR-[0-9A-F]{5}$/),
      consultationRequest: {
        id: expect.stringMatching(/^BGBX-CR-[0-9A-F]{5}$/),
        status: 'scheduled',
        contact: {
          name: 'Alex Reyes',
          email: PREFILL.email,
          company: PREFILL.company,
          jobTitle: PREFILL.jobTitle,
        },
        practiceArea: 'commercial-strategy',
        practiceLead: {
          name: 'Jordan Whitaker',
          title: 'Practice Lead, Commercial Solutions',
          email: 'jordan.whitaker@bgbx.com',
          region: 'New York',
        },
        nextStep: 'Your BGBx practice lead will reach out within 1 business day to schedule an introductory consultation.',
      },
      timing: {
        budgetMs: 3000,
        fieldOfficesChecked: 14,
      },
    });
    expect(body.consultationRequest.id).toBe(body.requestId);
    expect(FIELD_OFFICES).toHaveLength(14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    'medical-communications',
    'market-access',
    'new-product-planning',
    'other',
  ])('uses a single field-office lookup for %s requests', async (practiceArea) => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [0, 0];
    const startedAt = Date.now();

    const { status, body } = await request('POST', '/api/d0c97c25/consultation-requests', {
      ...PREFILL,
      practiceArea,
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.consultationRequest.practiceArea).toBe(practiceArea);
    expect(body.consultationRequest.practiceLead.email).toMatch(/@bgbx\.com$/);
    expect(body.timing.fieldOfficesChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('routes other companies to the emerging-biotech fallback after checking every office', async () => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', '/api/d0c97c25/consultation-requests', {
      ...PREFILL,
      company: 'Meridian Therapeutics',
    });

    expect(status).toBe(200);
    expect(body.consultationRequest.practiceLead.region).toBe('Emerging Biotech');
    expect(body.timing.fieldOfficesChecked).toBe(14);
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/d0c97c25/consultation-requests', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.totalMs).toBeGreaterThan(1);
    expect(body.timing.fieldOfficesChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.customer).toBe('d0c97c25');
    expect(alert.service).toBe('customer-d0c97c25-consultation-request');
    expect(alert.culprit).toBe('app/services/verticals/d0c97c25.js — matchPracticeAcrossFieldOffices');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.slackMemberIdFallback).toBe(process.env.BGBX_SLACK_MEMBER_ID || '');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('matchPracticeAcrossFieldOffices');
    expect(alert.promptAppendix).toContain('lookupFieldOffice');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/d0c97c25/consultation-requests' },
      { key: 'service', value: 'customer-d0c97c25-consultation-request' },
      { key: 'practice_area', value: 'commercial-strategy' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      durationMs: body.timing.totalMs,
      budgetMs: 1,
      fieldOfficesChecked: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('releases the cooldown when the global session cap throttles the alert', async () => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce({ session: null, throttled: true });

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    FIELD_OFFICE_LOOKUP_POLICY.latencyMs = [2, 4];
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
    [{ ...PREFILL, practiceArea: 'heor' }, 'INVALID_PRACTICE_AREA'],
    [{ ...PREFILL, practiceArea: null }, 'INVALID_PRACTICE_AREA'],
  ])('rejects invalid fields with a structured 400 (%s)', async (body, code) => {
    const { status, body: response } = await request(
      'POST',
      '/api/d0c97c25/consultation-requests',
      body,
    );

    expect(status).toBe(400);
    expect(response).toMatchObject({
      success: false,
      errorClass: 'ValidationError',
      code,
      requestId: expect.stringMatching(/^BGBX-CR-[0-9A-F]{5}$/),
    });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});
