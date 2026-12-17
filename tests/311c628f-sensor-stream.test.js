/* global describe, expect, test, beforeEach, afterAll, jest */

jest.mock('../app/telemetry/datadog', () => ({
  tracer: { init: jest.fn() },
  initDatadog: jest.fn(),
  getStatsClient: jest.fn(() => null),
  recordMetric: jest.fn(),
  incrementMetric: jest.fn(),
  recordTiming: jest.fn(),
}));

jest.mock('../app/telemetry/sentry', () => {
  const scope = { setTag: jest.fn(), setContext: jest.fn() };
  return {
    Sentry: {
      captureException: jest.fn(),
      withScope: jest.fn((fn) => fn(scope)),
    },
  };
});

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({})),
}));

const express = require('express');
const http = require('http');
const service = require('../app/services/verticals/311c628f');
const { Sentry } = require('../app/telemetry/sentry');
const { createSessionAndAlert } = require('../app/services/devin-session');
const route = require('../app/routes/verticals/311c628f');

function request(app, method, path, body) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: server.address().port,
        path,
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
      }, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null });
        });
      });
      req.on('error', (error) => { server.close(); reject(error); });
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  });
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(route);
  return app;
}
const originalSecret = process.env.SESSION_SECRET;

beforeEach(() => {
  delete process.env.SESSION_SECRET;
  service.resetConsumer();
  jest.clearAllMocks();
});

afterAll(() => {
  if (originalSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = originalSecret;
});

describe('311c628f plant sensor stream — catalog', () => {
  test('every catalogued tag belongs to a rack and rack tag counts are positive', () => {
    const units = new Set(service.RACKS.map((r) => r.unit));
    service.TAG_CATALOG.forEach((tag) => {
      expect(units.has(tag.unit)).toBe(true);
      expect(tag.lo).toBeLessThan(tag.hi);
    });
    expect(service.RACKS.filter((r) => r.firmware === service.FIRMWARE_ROLLOUT.toFirmware))
      .toHaveLength(service.FIRMWARE_ROLLOUT.racksUpdated);
    expect(Object.keys(service.DOWNSTREAM_DEFINITIONS)).toEqual(['historian', 'reliability', 'environmental', 'hmi']);
  });
});

describe('311c628f plant sensor stream — consumer', () => {
  test('seeded state is healthy with six acked 6.x windows', () => {
    const overview = service.getOverview();
    expect(overview.summary.status).toBe('healthy');
    expect(overview.summary.pendingWindows).toBe(0);
    expect(overview.summary.throughputPerSecond).toBe(240 / 30);
    expect(overview.summary.tagsConfigured).toBe(240);
    expect(overview.recentWindows).toHaveLength(6);
    overview.recentWindows.forEach((w) => {
      expect(w.status).toBe('acked');
      expect(w.entries).toBe(240);
      expect(w.firmware).toEqual({ '6.4.2': 240 });
    });
    expect(overview.downstream.every((s) => s.status === 'current' && s.rowsWritten === 6 * 240)).toBe(true);
    expect(service.listWindows()).toHaveLength(6);
    expect(service.listPending()).toEqual([]);
  });

  test('retry with nothing pending is a no-op', async () => {
    const result = await service.retryPending();
    expect(result).toMatchObject({ success: true, retried: 0 });
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('a mixed-firmware window stalls the consumer at enrich and leaves it pending', async () => {
    await expect(service.runNextWindow({ devinUserId: 'user-synthetic' })).rejects.toThrow(TypeError);

    const overview = service.getOverview();
    expect(overview.summary.status).toBe('stalled');
    expect(overview.summary.throughputPerSecond).toBe(0);
    expect(overview.summary.lastError).toMatch(/^TypeError: /);
    expect(overview.pending).toHaveLength(1);
    const pending = overview.pending[0];
    expect(pending).toMatchObject({ windowId: 'W-06180', deliveries: 1, entries: 240, stage: 'enrich' });
    expect(Object.keys(pending.firmware).sort()).toEqual(['6.4.2', '7.0.1']);
    expect(pending.blockingFrame.schemaRef).toBe('sr://freeport/plc-edge/7.0.1');
    expect(overview.summary.blockingEntryId).toBe(pending.blockingEntryId);
    expect(overview.downstream.every((s) => s.status === 'stale' && s.lagWindows === 1)).toBe(true);
    expect(overview.recentWindows[0]).toMatchObject({ windowId: 'W-06180', status: 'failed' });

    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.devinUserId).toBe('user-synthetic');
    expect(alert.extra.affectedRacks).toEqual(['PLC-PE7-B', 'PLC-CA2-A']);
    expect(alert.extra.retryEndpoint).toBe('POST /api/311c628f/consumer/retry');
  });

  test('retry and the next run redeliver the pending head; retries never alert', async () => {
    await expect(service.runNextWindow()).rejects.toThrow();
    jest.clearAllMocks();

    await expect(service.retryPending()).rejects.toThrow(TypeError);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(service.listPending()[0].deliveries).toBe(2);

    await expect(service.runNextWindow()).rejects.toThrow(TypeError);
    expect(service.listPending()).toHaveLength(1);
    expect(service.listPending()[0].deliveries).toBe(3);
  });

  test('a reset mid-delivery cancels the window instead of failing it', async () => {
    const inflight = service.runNextWindow();
    service.resetConsumer();
    const result = await inflight;
    expect(result).toMatchObject({ success: false, cancelled: true, windowId: 'W-06180' });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('resetConsumer reports what it cleared', async () => {
    await expect(service.runNextWindow()).rejects.toThrow();
    const reset = service.resetConsumer();
    expect(reset.cleared).toEqual({ windows: 7, pending: 1, wasStalled: true });
    expect(reset.summary.status).toBe('healthy');
  });
});

describe('311c628f routes', () => {
  test('GET endpoints return overview, windows and pending', async () => {
    const app = buildApp();
    expect((await request(app, 'GET', '/api/311c628f/overview')).body.site.id).toBe('FP');
    expect((await request(app, 'GET', '/api/311c628f/windows')).body.windows).toHaveLength(6);
    expect((await request(app, 'GET', '/api/311c628f/pending')).body.pending).toEqual([]);
  });

  test('POST consumer/run and retry return 500 while stalled; reset recovers', async () => {
    const app = buildApp();
    const run = await request(app, 'POST', '/api/311c628f/consumer/run', {});
    expect(run.status).toBe(500);
    expect(run.body.errorType).toBe('TypeError');
    const retry = await request(app, 'POST', '/api/311c628f/consumer/retry', {});
    expect(retry.status).toBe(500);
    const reset = await request(app, 'POST', '/api/311c628f/consumer/reset', {});
    expect(reset.status).toBe(200);
    expect(reset.body.summary.status).toBe('healthy');
  });

  test('POST routes require the session secret when configured', async () => {
    process.env.SESSION_SECRET = 'synthetic-test-secret';
    const res = await request(buildApp(), 'POST', '/api/311c628f/consumer/reset', {});
    expect(res.status).toBe(401);
  });
});
