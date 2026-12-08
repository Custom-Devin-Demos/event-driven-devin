/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/6568bdd6');
const {
  REPORT_TYPES,
  ASSETS,
  PREFILL,
  DATA_FEEDS,
  FEED_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/6568bdd6');

const ORIGINAL_LATENCY = [...FEED_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^JLL-RPT-[0-9A-F]{6}$/;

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
  const response = await request('POST', '/api/6568bdd6/reports', {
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
  FEED_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('JLL Asset Beacon report generation', () => {
  test('serves form config and asset list', async () => {
    const config = await request('GET', '/api/6568bdd6/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      options: { reportTypes: REPORT_TYPES, assets: ASSETS },
      prefill: PREFILL,
      budgetMs: 3000,
    });

    const assets = await request('GET', '/api/6568bdd6/assets');
    expect(assets.status).toBe(200);
    expect(assets.body.assets).toHaveLength(ASSETS.length);
    expect(assets.body.assets[0]).toMatchObject({ id: '12-island-ave', name: '12 Island Ave NW' });
  });

  test('compiles the default portfolio summary from all data feeds', async () => {
    FEED_LOOKUP_POLICY.latencyMs = [0, 0];

    const defaultRequest = { ...PREFILL };
    delete defaultRequest.reportType;
    const { status, body } = await request('POST', '/api/6568bdd6/reports', defaultRequest);

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      report: {
        status: 'ready',
        reportType: 'portfolio-performance',
        reportLabel: 'Portfolio performance summary',
        asset: '12 Island Ave NW',
        market: 'Washington, DC',
        recipient: {
          name: 'Alex Morgan',
          email: PREFILL.email,
          company: PREFILL.company,
        },
        compiledFrom: {
          primaryFeed: 'Portfolio data lake',
          feedsCompiled: 14,
        },
      },
      timing: { budgetMs: 3000, feedsCompiled: 14 },
    });
    expect(body.report.id).toBe(body.requestId);
    expect(DATA_FEEDS).toHaveLength(14);
    const expectedSections = DATA_FEEDS.reduce((total, feed) => total + feed.sections, 0);
    expect(body.report.compiledFrom.sections).toBe(expectedSections);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    ['rent-roll', 'Rent roll', 'Yardi Voyager'],
    ['financials', 'General ledger', 'MRI Financials'],
    ['occupancy', 'Occupancy & stacking', 'Stacking plan service'],
    ['lease-events', 'Lease events', 'Events calendar'],
    ['capital', 'Capital projects', 'Capital tracking'],
  ])('uses a single feed read for %s reports', async (reportType, feed, source) => {
    const startedAt = Date.now();
    const { status, body } = await request('POST', '/api/6568bdd6/reports', { ...PREFILL, reportType });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.report.reportType).toBe(reportType);
    expect(body.report.compiledFrom.primaryFeed).toBe(feed);
    expect(body.report.compiledFrom.source).toBe(source);
    expect(body.timing.feedsCompiled).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert while returning the successful report', async () => {
    FEED_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await request('POST', '/api/6568bdd6/reports', {
      ...PREFILL,
      devinUserId: 'presenter-user',
      devinOrgId: 'presenter-org',
      devinEmail: 'presenter@example.com',
    });
    await tick();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.feedsCompiled).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/6568bdd6\/reports took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('6568bdd6');
    expect(alert.service).toBe('customer-6568bdd6-report-generation');
    expect(alert.culprit).toBe('app/services/verticals/6568bdd6.js — compilePortfolioReport');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('compilePortfolioReport');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/6568bdd6/reports' },
      { key: 'report_type', value: 'portfolio-performance' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      feedsCompiled: 14,
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    FEED_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('releases the cooldown when session creation returns null', async () => {
    FEED_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;
    createSessionAndAlert.mockResolvedValueOnce(null);

    await postLatencyBreach();
    await postLatencyBreach();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    FEED_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-b');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test.each([
    [{ ...PREFILL, reportType: 'esg-impact' }, 'INVALID_REPORT_TYPE'],
    [{ ...PREFILL, reportType: null }, 'INVALID_REPORT_TYPE'],
    [{ ...PREFILL, assetId: 'nowhere-tower' }, 'INVALID_ASSET'],
    [{ ...PREFILL, email: '' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, email: 'not-an-email' }, 'INVALID_EMAIL'],
    [{ ...PREFILL, name: '' }, 'CONTACT_DETAILS_REQUIRED'],
    [{ ...PREFILL, company: '' }, 'CONTACT_DETAILS_REQUIRED'],
  ])('rejects invalid input with a structured 400 (%#)', async (body, code) => {
    const { status, body: response } = await request('POST', '/api/6568bdd6/reports', body);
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
