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
const routes = require('../app/routes/verticals/24a0ff67');
const {
  COMPANY_TYPES,
  SPECIALTY_MARKETS,
  SPECIALTY_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/24a0ff67');

const ORIGINAL_LATENCY = [...SPECIALTY_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^AMD-DEMO-[0-9A-F]{6}$/;
const ROUTE = '/api/24a0ff67/demo-requests';

const VALID = {
  email: 'morgan.lee@example.com',
  firstName: 'Morgan',
  lastName: 'Lee',
  jobTitle: 'VP of Commercial Strategy',
  companyName: 'Example MedTech',
  phone: '+1 415 555 0100',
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
  SPECIALTY_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
  Sentry.captureException.mockClear();
});

describe('AcuityMD Request a Demo', () => {
  test('serves config and builds the default market brief in specialty order', async () => {
    SPECIALTY_LOOKUP_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/24a0ff67/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      companyTypes: COMPANY_TYPES,
      specialtyMarkets: SPECIALTY_MARKETS.map(({ id, label }) => ({ id, label })),
      defaultCompanyType: 'device-manufacturer',
      budgetMs: 3000,
    });
    expect(config.body.companyTypes.map(({ id, label }) => [id, label])).toEqual([
      ['device-manufacturer', 'Medical device manufacturer'],
      ['diagnostics', 'Diagnostics / lab company'],
      ['distributor', 'Independent distributor / agency'],
      ['investor', 'Investor / private equity'],
      ['other', 'Other'],
    ]);

    const { status, body } = await request('POST', ROUTE, VALID);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      demoRequest: {
        firstName: 'Morgan',
        lastName: 'Lee',
        jobTitle: 'VP of Commercial Strategy',
        companyName: 'Example MedTech',
        companyType: 'device-manufacturer',
        companyTypeLabel: 'Medical device manufacturer',
        routedTeam: 'MedTech Commercial Strategy — Enterprise',
      },
      marketBrief: {
        specialtiesChecked: 14,
        topSpecialty: {
          id: 'general-surgery',
          label: 'General Surgery',
          annualProcedures: 12000000,
        },
      },
      timing: {
        budgetMs: 3000,
        specialtiesChecked: 14,
      },
    });
    expect(body.marketBrief.specialties.map(({ id }) => id)).toEqual([
      'joint-reconstruction',
      'spine',
      'sports-medicine',
      'trauma',
      'cardiovascular',
      'electrophysiology',
      'neurovascular',
      'peripheral-vascular',
      'general-surgery',
      'urology',
      'gastroenterology',
      'womens-health',
      'ent',
      'wound-care',
    ]);
    expect(body.marketBrief.specialties.map(({ label }) => label)).toEqual([
      'Orthopedics — Joint Reconstruction',
      'Spine',
      'Sports Medicine',
      'Orthopedic Trauma',
      'Cardiovascular',
      'Electrophysiology',
      'Neurovascular',
      'Peripheral Vascular',
      'General Surgery',
      'Urology',
      'Gastroenterology',
      "Women's Health",
      'ENT',
      'Wound Care',
    ]);
    expect(body.marketBrief.specialties).toEqual(SPECIALTY_MARKETS.map((specialty) => ({
      ...specialty,
      available: true,
    })));
    expect(body.marketBrief.totalAnnualProcedures).toBe(
      SPECIALTY_MARKETS.reduce((total, specialty) => total + specialty.annualProcedures, 0),
    );
    expect(body.marketBrief.totalSurgeons).toBe(
      SPECIALTY_MARKETS.reduce((total, specialty) => total + specialty.surgeons, 0),
    );
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    ['diagnostics', 'Diagnostics / lab company', 'Diagnostics Solutions'],
    ['distributor', 'Independent distributor / agency', 'Channel Partnerships'],
    ['investor', 'Investor / private equity', 'Strategic Partnerships'],
    ['other', 'Other', 'Customer Development'],
  ])(
    'uses one specialty market for %s requests',
    async (companyType, label) => {
      SPECIALTY_LOOKUP_POLICY.latencyMs = [0, 0];

      const { status, body } = await request('POST', ROUTE, { ...VALID, companyType });

      expect(status).toBe(200);
      expect(body.demoRequest.companyType).toBe(companyType);
      expect(body.demoRequest.companyTypeLabel).toBe(label);
      expect(body.demoRequest.routedTeam).toBe({
        diagnostics: 'Diagnostics Solutions',
        distributor: 'Channel Partnerships',
        investor: 'Strategic Partnerships',
        other: 'Customer Development',
      }[companyType]);
      expect(body.marketBrief.specialties).toHaveLength(1);
      expect(body.timing.specialtiesChecked).toBe(1);
      expect(createSessionAndAlert).not.toHaveBeenCalled();
    },
  );

  test.each([
    [{ companyType: 'unknown' }, 'INVALID_COMPANY_TYPE'],
    [{ companyType: 42 }, 'INVALID_COMPANY_TYPE'],
    [{ email: '' }, 'MISSING_FIELDS'],
    [{ firstName: '  ' }, 'MISSING_FIELDS'],
    [{ lastName: undefined }, 'MISSING_FIELDS'],
    [{ jobTitle: '' }, 'MISSING_FIELDS'],
    [{ companyName: ' ' }, 'MISSING_FIELDS'],
    [{ phone: undefined }, 'MISSING_FIELDS'],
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

  test('schedules a latency-breach alert with the demo request context', async () => {
    SPECIALTY_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.specialtiesChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/24a0ff67\/demo-requests took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('24a0ff67');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.service).toBe('customer-24a0ff67-demo-requests');
    expect(alert.verticalLabel).toBe('AcuityMD Request a Demo');
    expect(alert.culprit).toBe('app/services/verticals/24a0ff67.js — buildMarketBrief');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('buildMarketBrief');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'company_type', value: 'device-manufacturer' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      companyType: 'device-manufacturer',
    }));
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'LatencyBudgetExceeded' }),
      expect.objectContaining({
        level: 'warning',
        tags: expect.objectContaining({
          alert_path: 'latency',
          company_type: 'device-manufacturer',
        }),
      }),
    );
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    SPECIALTY_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('ignores non-string Devin context fields', async () => {
    SPECIALTY_LOOKUP_POLICY.latencyMs = [2, 4];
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
