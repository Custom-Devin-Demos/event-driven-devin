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
const routes = require('../app/routes/verticals/5d5c409f');
const {
  PARTNERSHIP_TYPES,
  PARTNER_AGREEMENTS,
  AGREEMENT_CHECK_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/5d5c409f');

const ORIGINAL_LATENCY = [...AGREEMENT_CHECK_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^G1001-PI-[0-9A-F]{6}$/;
const ROUTE = '/api/5d5c409f/partnership-inquiries';

const VALID = {
  firstName: 'Jordan',
  lastName: 'Taylor',
  email: 'jordan.taylor@example.com',
  organization: 'Example Sports Group',
  jobTitle: 'Director of Partnerships',
  phone: '+1 317 555 0100',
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
  AGREEMENT_CHECK_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
  Sentry.captureException.mockClear();
});

describe('Group 1001 partnership inquiries', () => {
  test('serves config and screens the default agreements in order', async () => {
    AGREEMENT_CHECK_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/5d5c409f/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      partnershipTypes: PARTNERSHIP_TYPES,
      partnerAgreements: PARTNER_AGREEMENTS.map(({ id, label, category, brand }) => ({
        id,
        label,
        category,
        brand,
      })),
      defaultPartnershipType: 'sports-sponsorship',
      budgetMs: 3000,
    });
    expect(config.body.partnershipTypes.map(({ id, label }) => [id, label])).toEqual([
      ['sports-sponsorship', 'Sports & motorsports sponsorship'],
      ['community-education', 'Community & education program'],
      ['athlete-ambassador', 'Athlete ambassador'],
      ['business-development', 'Business development'],
      ['media', 'Media & press'],
    ]);

    const { status, body } = await request('POST', ROUTE, VALID);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      inquiry: {
        firstName: 'Jordan',
        lastName: 'Taylor',
        organization: 'Example Sports Group',
        jobTitle: 'Director of Partnerships',
        partnershipType: 'sports-sponsorship',
        partnershipTypeLabel: 'Sports & motorsports sponsorship',
        routedTeam: 'Strategic Partnerships — Sports & Entertainment',
      },
      exclusivityScreen: {
        agreementsScreened: 14,
        conflictsFound: 0,
        cleared: true,
        categories: ['Motorsports', 'Tennis', 'Basketball', 'Soccer', 'Golf', 'Community', 'Education'],
        brands: ['Gainbridge', 'Delaware Life', 'Group 1001'],
      },
      timing: {
        budgetMs: 3000,
        agreementsScreened: 14,
      },
    });
    expect(body.exclusivityScreen.agreements.map(({ id }) => id)).toEqual([
      'andretti-global',
      'billie-jean-king-cup',
      'f1-miami-grand-prix',
      'gainbridge-fieldhouse',
      'gainbridge-super-league',
      'imsa',
      'indianapolis-500',
      'spire-motorsports',
      'the-annika',
      'pacers-foundation',
      'indiana-sports-corp',
      'cal-ripken-foundation',
      'gleaners-food-bank',
      'habitat-boone-county',
    ]);
    expect(body.exclusivityScreen.agreements).toEqual(PARTNER_AGREEMENTS.map((agreement) => ({
      ...agreement,
      exclusivityConflict: false,
      cleared: true,
    })));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    ['community-education', 'Community & education program', 'Community Impact'],
    ['athlete-ambassador', 'Athlete ambassador', 'Gainbridge® Brand Partnerships'],
    ['business-development', 'Business development', 'Corporate Development'],
    ['media', 'Media & press', 'Corporate Communications'],
  ])(
    'screens one agreement for %s inquiries',
    async (partnershipType, label, routedTeam) => {
      AGREEMENT_CHECK_POLICY.latencyMs = [0, 0];

      const { status, body } = await request('POST', ROUTE, { ...VALID, partnershipType });

      expect(status).toBe(200);
      expect(body.inquiry.partnershipType).toBe(partnershipType);
      expect(body.inquiry.partnershipTypeLabel).toBe(label);
      expect(body.inquiry.routedTeam).toBe(routedTeam);
      expect(body.exclusivityScreen.agreements).toHaveLength(1);
      expect(body.exclusivityScreen.agreements[0].id).toBe('andretti-global');
      expect(body.exclusivityScreen.agreementsScreened).toBe(1);
      expect(body.exclusivityScreen.cleared).toBe(true);
      expect(body.exclusivityScreen.conflictsFound).toBe(0);
      expect(body.exclusivityScreen.categories).toEqual(['Motorsports']);
      expect(body.exclusivityScreen.brands).toEqual(['Gainbridge']);
      expect(body.timing.agreementsScreened).toBe(1);
      expect(createSessionAndAlert).not.toHaveBeenCalled();
    },
  );

  test.each([
    [{ partnershipType: 'unknown' }, 'INVALID_PARTNERSHIP_TYPE'],
    [{ partnershipType: 42 }, 'INVALID_PARTNERSHIP_TYPE'],
    [{ firstName: '' }, 'MISSING_FIELDS'],
    [{ lastName: '  ' }, 'MISSING_FIELDS'],
    [{ email: undefined }, 'MISSING_FIELDS'],
    [{ organization: '' }, 'MISSING_FIELDS'],
    [{ jobTitle: ' ' }, 'MISSING_FIELDS'],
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

  test('schedules a latency-breach alert with the partnership inquiry context', async () => {
    AGREEMENT_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.agreementsScreened).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/5d5c409f\/partnership-inquiries took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('5d5c409f');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.service).toBe('customer-5d5c409f-partnership-inquiries');
    expect(alert.verticalLabel).toBe('Group 1001 Partnership Inquiry');
    expect(alert.culprit).toBe('app/services/verticals/5d5c409f.js — screenPartnerExclusivity');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('screenPartnerExclusivity');
    expect(alert.promptAppendix).toContain('checkPartnerAgreement');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'partnership_type', value: 'sports-sponsorship' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      partnershipType: 'sports-sponsorship',
    }));
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'LatencyBudgetExceeded' }),
      expect.objectContaining({
        level: 'warning',
        tags: expect.objectContaining({
          alert_path: 'latency',
          partnership_type: 'sports-sponsorship',
        }),
      }),
    );
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    AGREEMENT_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('ignores non-string Devin context fields', async () => {
    AGREEMENT_CHECK_POLICY.latencyMs = [2, 4];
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
