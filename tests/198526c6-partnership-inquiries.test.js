/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/198526c6');
const {
  INDUSTRIES,
  MATERIAL_FAMILIES,
  LAB_CAMPAIGN_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/198526c6');

const ORIGINAL_LATENCY = [...LAB_CAMPAIGN_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^RAD-[0-9A-F]{6}$/;
const ROUTE = '/api/198526c6/partnership-inquiries';

const VALID = {
  firstName: 'Jordan',
  lastName: 'Rivera',
  email: 'jordan.rivera@northwind-aero.example',
  organization: 'Northwind Aerospace',
  title: 'Director, Materials Engineering',
  performanceGoal: 'Oxidation-resistant alloy for hypersonic leading edges, stable to 1,600 °C.',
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

async function postLatencyBreach(bodyOverrides = {}) {
  const response = await request('POST', ROUTE, {
    ...VALID,
    devinUserId: 'presenter-user',
    devinOrgId: 'presenter-org',
    devinEmail: 'presenter@example.com',
    ...bodyOverrides,
  });
  await tick();
  return response;
}

beforeEach(() => resetLatencyAlertCooldowns());

afterEach(() => {
  LAB_CAMPAIGN_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
  Sentry.captureException.mockClear();
});

describe('Radical AI Partner with Radical', () => {
  test('serves config and builds the default discovery brief in family order', async () => {
    LAB_CAMPAIGN_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/198526c6/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      industries: INDUSTRIES,
      materialFamilies: MATERIAL_FAMILIES.map(({ id, label }) => ({ id, label })),
      defaultIndustry: 'aerospace-defense',
      budgetMs: 3000,
    });

    const { status, body } = await request('POST', ROUTE, VALID);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      inquiry: {
        firstName: 'Jordan',
        lastName: 'Rivera',
        title: 'Director, Materials Engineering',
        organization: 'Northwind Aerospace',
        industry: 'aerospace-defense',
        industryLabel: 'Aerospace & defense',
        routedTeam: 'Aerospace & Defense Programs',
      },
      discoveryBrief: {
        familiesScoped: 14,
        topCandidate: {
          id: 'hf-zr-carbides',
          label: 'Hf–Zr carbides',
          maxServiceTempC: 2800,
        },
        estimatedWeeks: 11,
      },
      timing: { budgetMs: 3000, familiesScoped: 14 },
    });
    expect(body.discoveryBrief.families).toEqual(MATERIAL_FAMILIES.map((family) => ({
      id: family.id,
      label: family.label,
      maxServiceTempC: family.maxServiceTempC,
      campaignWeeks: family.campaignWeeks,
      labSlotAvailable: true,
    })));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    ['semiconductors', 'Semiconductors & electronics', 'Semiconductor Materials', 'interconnect-metals'],
    ['energy', 'Energy & hydrogen', 'Energy Transition Partnerships', 'h2-membranes'],
    ['advanced-manufacturing', 'Advanced manufacturing', 'Industrial Partnerships', 'am-alloys'],
    ['research', 'National lab / research institution', 'Research Collaborations', 'open-exploration'],
    ['other', 'Other', 'Partnerships', 'scoping'],
  ])('scopes one material family for %s inquiries', async (industry, label, team, familyId) => {
    LAB_CAMPAIGN_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', ROUTE, { ...VALID, industry });

    expect(status).toBe(200);
    expect(body.inquiry).toMatchObject({ industry, industryLabel: label, routedTeam: team });
    expect(body.discoveryBrief.families.map(({ id }) => id)).toEqual([familyId]);
    expect(body.timing.familiesScoped).toBe(1);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    [{ industry: 'unknown' }, 'INVALID_INDUSTRY'],
    [{ industry: 42 }, 'INVALID_INDUSTRY'],
    [{ email: '' }, 'MISSING_FIELDS'],
    [{ firstName: '  ' }, 'MISSING_FIELDS'],
    [{ lastName: undefined }, 'MISSING_FIELDS'],
    [{ organization: ' ' }, 'MISSING_FIELDS'],
    [{ title: '' }, 'MISSING_FIELDS'],
    [{ performanceGoal: undefined }, 'MISSING_FIELDS'],
    [{ email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ email: `a@${'a'.repeat(300)}` }, 'INVALID_EMAIL'],
  ])('rejects invalid fields with a structured 400 (%s)', async (override, code) => {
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
    LAB_CAMPAIGN_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.familiesScoped).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/198526c6\/partnership-inquiries took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('198526c6');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.service).toBe('customer-198526c6-partnership-inquiries');
    expect(alert.verticalLabel).toBe('Radical AI Partner with Radical');
    expect(alert.culprit).toBe('app/services/verticals/198526c6.js — buildDiscoveryBrief');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('buildDiscoveryBrief');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'industry', value: 'aerospace-defense' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      industry: 'aerospace-defense',
    }));
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'LatencyBudgetExceeded' }),
      expect.objectContaining({
        level: 'warning',
        tags: expect.objectContaining({ alert_path: 'latency', industry: 'aerospace-defense' }),
      }),
    );
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    LAB_CAMPAIGN_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('ignores non-string Devin context fields', async () => {
    LAB_CAMPAIGN_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach({
      devinUserId: 123,
      devinOrgId: { id: 'not-an-org-id' },
      devinEmail: ['not-an-email'],
    });

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.devinUserId).toBeUndefined();
    expect(alert.devinOrgId).toBeUndefined();
    expect(alert.devinEmail).toBeUndefined();
  });
});
