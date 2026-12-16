/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const routes = require('../app/routes/verticals/407cccea');
const {
  PRODUCT_SHELVES,
  SHELF_OPTIONS,
  SHELF_FETCH_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/407cccea');

const ORIGINAL_LATENCY = [...SHELF_FETCH_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;
const REQUEST_ID = /^FNB-EST-[0-9A-F]{6}$/;
const ROUTE = '/api/407cccea/estore/catalog';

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
    shelf: 'all',
    devinUserId: 'presenter-user',
    devinOrgId,
    devinEmail: 'presenter@example.com',
  });
  await tick();
  return response;
}

beforeEach(() => resetLatencyAlertCooldowns());

afterEach(() => {
  SHELF_FETCH_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('First National Bank eStore catalog', () => {
  test('serves config and loads every shelf in the configured order', async () => {
    SHELF_FETCH_POLICY.latencyMs = [0, 0];

    const config = await request('GET', '/api/407cccea/config');
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      success: true,
      shelves: SHELF_OPTIONS,
      defaultShelf: 'all',
      budgetMs: 3000,
    });

    const { status, body } = await request('POST', ROUTE);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      requestId: expect.stringMatching(REQUEST_ID),
      catalog: {
        shelf: 'all',
        shelfLabel: 'All products',
        shelves: PRODUCT_SHELVES,
        productCount: 34,
      },
      timing: { budgetMs: 3000, shelvesLoaded: 14 },
    });
    expect(body.catalog.shelves.map(({ id }) => id)).toEqual(PRODUCT_SHELVES.map(({ id }) => id));
    expect(body.catalog.shelves.reduce((count, shelf) => count + shelf.products.length, 0)).toBe(34);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('loads one selected shelf without triggering a latency alert', async () => {
    SHELF_FETCH_POLICY.latencyMs = [0, 0];

    const { status, body } = await request('POST', ROUTE, { shelf: 'mortgages' });

    expect(status).toBe(200);
    expect(body.catalog.shelf).toBe('mortgages');
    expect(body.catalog.shelfLabel).toBe('Mortgages');
    expect(body.catalog.shelves).toEqual([PRODUCT_SHELVES.find(({ id }) => id === 'mortgages')]);
    expect(body.catalog.productCount).toBe(3);
    expect(body.timing.shelvesLoaded).toBe(1);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each(['nope', 42])('rejects invalid shelf %p with a structured 400', async (shelf) => {
    const { status, body } = await request('POST', ROUTE, { shelf });

    expect(status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      error: 'Please choose a valid eStore product shelf.',
      errorClass: 'ValidationError',
      code: 'INVALID_SHELF',
      requestId: expect.stringMatching(REQUEST_ID),
    });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert with the shelf context', async () => {
    SHELF_FETCH_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status, body } = await postLatencyBreach();

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.timing.shelvesLoaded).toBe(14);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/407cccea\/estore\/catalog took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('407cccea');
    expect(alert.service).toBe('customer-407cccea-estore');
    expect(alert.verticalLabel).toBe('First National Bank eStore');
    expect(alert.culprit).toBe('app/services/verticals/407cccea.js — loadEstoreCatalog');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.slackMemberId).toBe('');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('loadEstoreCatalog');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: ROUTE },
      { key: 'shelf', value: 'all' },
      { key: 'duration_ms', value: String(body.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      requestId: body.requestId,
      budgetMs: 1,
      shelf: 'all',
    }));
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    SHELF_FETCH_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await postLatencyBreach('org-a');
    await postLatencyBreach('org-a');

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('ignores non-string presenter organization ids on the alert path', async () => {
    SHELF_FETCH_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const { status } = await postLatencyBreach({ toString: 1 });

    expect(status).toBe(200);
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ devinOrgId: undefined }));
  });
});
