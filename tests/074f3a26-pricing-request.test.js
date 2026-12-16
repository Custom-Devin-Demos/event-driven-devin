/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/074f3a26');
const {
  BUSINESS_TYPES,
  PORTFOLIO_SIZES,
  PREFILL,
  DISTRIBUTION_CHANNELS,
  CHANNEL_CHECK_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/074f3a26');

const ORIGINAL_LATENCY = [...CHANNEL_CHECK_POLICY.latencyMs];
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
  const response = await request('POST', '/api/074f3a26/pricing-requests', {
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
  CHANNEL_CHECK_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Hostaway get-pricing requests', () => {
  test('returns the default property-manager request and configured form options', async () => {
    CHANNEL_CHECK_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/074f3a26/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: {
        businessTypes: BUSINESS_TYPES,
        portfolioSizes: PORTFOLIO_SIZES,
      },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.businessType;
    const { status, body } = await request('POST', '/api/074f3a26/pricing-requests', defaultRequest);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(/^HWA-PR-[0-9A-F]{5}$/),
      pricingRequest: {
        id: expect.stringMatching(/^HWA-PR-[0-9A-F]{5}$/),
        status: 'scheduled',
        contact: {
          name: 'Alex Marlowe',
          email: PREFILL.email,
          company: PREFILL.company,
          portfolioSize: PREFILL.portfolioSize,
        },
        businessType: 'property-manager',
        accountOwner: {
          name: 'Jordan Blake',
          title: 'Enterprise Account Executive',
          email: 'jordan.blake@hostaway.com',
          channel: 'Airbnb',
        },
        nextStep: 'Your Hostaway account executive will reach out within 1 business day with tailored pricing and a live demo.',
      },
      timing: {
        budgetMs: 3000,
        channelsChecked: 14,
      },
    });
    expect(body.pricingRequest.id).toBe(body.requestId);
    expect(DISTRIBUTION_CHANNELS).toHaveLength(14);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    'vacation-home-owner',
    'airbnb-host',
    'serviced-apartments',
    'other',
  ])('uses a single channel check for %s requests', async (businessType) => {
    CHANNEL_CHECK_POLICY.latencyMs = [0, 0];
    const startedAt = Date.now();

    const { status, body } = await request('POST', '/api/074f3a26/pricing-requests', {
      ...PREFILL,
      businessType,
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.pricingRequest.businessType).toBe(businessType);
    expect(body.pricingRequest.accountOwner.email).toMatch(/@hostaway\.com$/);
    expect(body.timing.channelsChecked).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('routes unknown property managers to the direct-booking fallback after checking every channel', async () => {
    CHANNEL_CHECK_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', '/api/074f3a26/pricing-requests', {
      ...PREFILL,
      company: 'Cascadia Stays LLC',
    });

    expect(status).toBe(200);
    expect(body.pricingRequest.accountOwner.channel).toBe('Direct Booking Engine');
    expect(body.timing.channelsChecked).toBe(14);
  });

  test('schedules a latency-breach alert while returning the successful request', async () => {
    CHANNEL_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/074f3a26/pricing-requests', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.totalMs).toBeGreaterThan(1);
    expect(body.timing.channelsChecked).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.customer).toBe('074f3a26');
    expect(alert.service).toBe('customer-074f3a26-pricing-request');
    expect(alert.culprit).toBe('app/services/verticals/074f3a26.js — verifyChannelConnections');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.slackMemberIdFallback).toBe(process.env.HOSTAWAY_SLACK_MEMBER_ID || '');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('verifyChannelConnections');
    expect(alert.promptAppendix).toContain('checkChannelConnection');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/074f3a26/pricing-requests' },
      { key: 'service', value: 'customer-074f3a26-pricing-request' },
      { key: 'business_type', value: 'property-manager' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      durationMs: body.timing.totalMs,
      budgetMs: 1,
      channelsChecked: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    CHANNEL_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    CHANNEL_CHECK_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    CHANNEL_CHECK_POLICY.latencyMs = [2, 4];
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
    [{ ...PREFILL, businessType: 'hotel-chain' }, 'INVALID_BUSINESS_TYPE'],
    [{ ...PREFILL, businessType: null }, 'INVALID_BUSINESS_TYPE'],
  ])('rejects invalid fields with a structured 400 (%s)', async (body, code) => {
    const { status, body: response } = await request(
      'POST',
      '/api/074f3a26/pricing-requests',
      body,
    );

    expect(status).toBe(400);
    expect(response).toMatchObject({
      success: false,
      errorClass: 'ValidationError',
      code,
      requestId: expect.stringMatching(/^HWA-PR-[0-9A-F]{5}$/),
    });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});
