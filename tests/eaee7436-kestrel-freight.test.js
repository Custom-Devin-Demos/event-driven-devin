/* global describe, expect, test, jest, beforeEach, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ ok: true })),
}));
jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));
jest.mock('../app/telemetry/datadog', () => ({
  incrementMetric: jest.fn(),
  recordTiming: jest.fn(),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const service = require('../app/services/verticals/eaee7436');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const verticalRoute = require('../app/routes/verticals/eaee7436');

// These tests cover the demo wiring that stays true after the planted SQL
// injection is fixed: the signed-in charterer sees its own fleet and voyages,
// the activity monitor raises one alert per cooldown when a result row belongs
// to another charterer, and the alert is an instant path so the Sentry webhook
// never double-alerts. The injection itself is the planted vulnerability — the
// remediation session owns proving the payloads return no foreign rows, so
// this suite deliberately does not assert the leak as a contract.

const flush = () => new Promise((resolve) => setImmediate(resolve));
const MINE = 'Meridian Bulk Corp';

function call(server, method, path, body) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({ port, path, method, headers: payload ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

beforeEach(() => {
  service._reset();
  jest.clearAllMocks();
});

describe('Kestrel Freight charterer portal (eaee7436)', () => {
  test('empty search lists only the signed-in charterer\'s fleet', async () => {
    const result = await service.searchVessels({ q: '' });
    expect(result.vessels.length).toBe(4);
    expect(result.vessels.every((v) => v.charterer === MINE)).toBe(true);
    await flush();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('name search matches within the charterer\'s fleet', async () => {
    const result = await service.searchVessels({ q: 'Kestrel' });
    expect(result.vessels.map((v) => v.name)).toEqual(['MV Kestrel Horizon']);
    expect((await service.searchVessels({ q: 'Northwind' })).vessels).toEqual([]);
  });

  test('voyages are scoped to the charterer and filter by status', async () => {
    const all = await service.listVoyages({ status: 'All' });
    expect(all.voyages.length).toBe(5);
    expect(all.voyages.every((v) => v.charterer === MINE)).toBe(true);
    const planned = await service.listVoyages({ status: 'Planned' });
    expect(planned.voyages.map((v) => v.voyageCode)).toEqual(['KF-2026-011']);
  });

  test('rate estimator prices a published lane and rejects unknown lanes', () => {
    const { estimate } = service.estimateRate({ originPort: 'auhed', destinationPort: 'CNSHA', vesselClass: 'Capesize', cargoTonnes: 165000 });
    expect(estimate.originPort).toBe('AUHED');
    expect(estimate.totalUsd).toBeGreaterThan(1_000_000);
    expect(() => service.estimateRate({ originPort: 'NLRTM', destinationPort: 'AUHED', vesselClass: 'Panamax', cargoTonnes: 1 }))
      .toThrow(/No published rate/);
  });

  test('activity monitor raises one SEC-HIGH alert per cooldown for cross-tenant rows', async () => {
    const foreign = [{ charterer: MINE }, { charterer: 'Caspian Grain Co' }];
    service.inspect(service.SEARCH_ROUTE, 'SELECT 1', [], foreign, { devinUserId: 'u1' }, true);
    service.inspect(service.SEARCH_ROUTE, 'SELECT 1', [], foreign, {}, true);
    await flush();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.customer).toBe('eaee7436');
    expect(alert.repos).toEqual(['COG-GTM/event-driven-devin']);
    expect(alert.issueTitle).toMatch(/^SEC-HIGH: Cross-tenant data exposure/);
    expect(alert.promptAppendix).toMatch(/bound parameters/);
    expect(service.getMonitor().alert.raised).toBe(true);
  });

  test('reports=off records the exposure without alerting', async () => {
    service.inspect(service.SEARCH_ROUTE, 'SELECT 1', [], [{ charterer: 'Helios Maritime Trading' }], {}, false);
    await flush();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(service.getMonitor().alert).toMatchObject({ raised: false, reason: 'suppressed' });
  });

  test('the security alert is an instant path for the Sentry webhook', () => {
    expect(isInstantPathEvent({
      issueTitle: 'SEC-HIGH: Cross-tenant data exposure on /api/eaee7436/vessels/search.',
      errorType: 'SqlInjection',
      culprit: 'app/services/verticals/eaee7436.js — searchVessels',
      tags: [{ key: 'alert_path', value: 'instant' }],
    })).toBe(true);
  });

  test('HTTP routes serve overview, search, voyages and monitor', async () => {
    const app = express();
    app.use(express.json());
    app.use(verticalRoute);
    const server = app.listen(0);
    try {
      const overview = await call(server, 'GET', '/api/eaee7436/overview');
      expect(overview.body.user.charterer).toBe(MINE);
      const search = await call(server, 'POST', '/api/eaee7436/vessels/search', { q: 'Coral', reports: 'off' });
      expect(search.status).toBe(200);
      expect(search.body.vessels.map((v) => v.name)).toEqual(['MV Coral Venture']);
      const voyages = await call(server, 'GET', '/api/eaee7436/voyages?status=InTransit&reports=off');
      expect(voyages.body.voyages.length).toBe(3);
      const monitor = await call(server, 'GET', '/api/eaee7436/monitor');
      expect(monitor.body.lastSearch.rowCount).toBe(1);
      expect(monitor.body.lastSearch.crossTenantRows).toBe(0);
    } finally {
      server.close();
    }
  });
});
