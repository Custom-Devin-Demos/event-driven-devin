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
const service = require('../app/services/verticals/0a6f5e56');
const { Sentry } = require('../app/telemetry/sentry');
const { createSessionAndAlert } = require('../app/services/devin-session');
const route = require('../app/routes/verticals/0a6f5e56');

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
  service.resetIngest();
  jest.clearAllMocks();
});

afterAll(() => {
  if (originalSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = originalSecret;
});

const legacyMessage = (body) => ({
  header: { schema: 'obc/3.2', unit: '213502', seq: 9001, sent: 1767225600 },
  body: { route_id: 'RES-M-4418', ts: 1767225600, lat: 29.9, lon: -95.6, ...body },
});

describe('0a6f5e56 OBC ingest — normalizeMessage', () => {
  test('maps a 3.2 service-complete message to CONTAINER_SERVICED with an ISO timestamp', () => {
    const event = service.normalizeMessage(legacyMessage({ msg_type: 'SVC_COMPLETE', container_id: 'C-2000001', svc_result: 'COMPLETE' }));
    expect(event).toEqual({
      type: 'CONTAINER_SERVICED',
      unitId: '213502',
      seq: 9001,
      schema: 'obc/3.2',
      routeId: 'RES-M-4418',
      containerId: 'C-2000001',
      occurredAt: '2026-01-01T00:00:00.000Z',
      position: { lat: 29.9, lon: -95.6 },
    });
  });

  test('resolves service exceptions to their outcome type', () => {
    expect(service.normalizeMessage(legacyMessage({ msg_type: 'SVC_EXCEPTION', container_id: 'C-1', svc_result: 'NOT_OUT' })).type).toBe('NOT_OUT');
    expect(service.normalizeMessage(legacyMessage({ msg_type: 'SVC_EXCEPTION', container_id: 'C-1', svc_result: 'BLOCKED' })).type).toBe('BLOCKED');
    expect(() => service.normalizeMessage(legacyMessage({ msg_type: 'SVC_EXCEPTION', svc_result: 'LOST' })))
      .toThrow('Unknown service outcome "LOST" for Peregrine Telematics 3.2.x');
  });

  test('keeps odometer readings and nulls the container on mileage events', () => {
    const event = service.normalizeMessage(legacyMessage({ msg_type: 'ODOMETER', odo_mi: 41234.5 }));
    expect(event.type).toBe('MILEAGE');
    expect(event.odometerMi).toBe(41234.5);
    expect(event.containerId).toBeNull();
  });

  test('rejects unknown event codes', () => {
    expect(() => service.normalizeMessage(legacyMessage({ msg_type: 'DOOR_OPEN' })))
      .toThrow('Unknown event code "DOOR_OPEN" in obc/3.2 message seq 9001');
  });
});

describe('0a6f5e56 OBC ingest — buildBatch', () => {
  test('pre-rollout batches are all obc/3.2 and post-rollout batches mix in obc/4.0', () => {
    const seeded = service.buildBatch(2, new Date('2026-01-01T12:00:00Z'));
    expect(seeded.batchId).toBe('BATCH-3120-000002');
    expect(seeded.messages).toHaveLength(46);
    expect(seeded.messages.every((m) => m.header.schema === 'obc/3.2')).toBe(true);
    const seqs = seeded.messages.map((m) => m.header.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

    const rolled = service.buildBatch(6, new Date('2026-01-01T12:00:00Z'));
    const schemas = new Set(rolled.messages.map((m) => m.header.schema));
    expect(schemas).toEqual(new Set(['obc/3.2', 'obc/4.0']));
    const modern = rolled.messages.find((m) => m.header.schema === 'obc/4.0');
    expect(modern.body.event.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(service.FLEET_CATALOG.find((u) => u.unitId === modern.header.unit).firmware).toBe(service.VENDOR_ROLLOUT.toFirmware);
  });

  test('sink routing sends billable events to billing', () => {
    expect(service.SINK_ROUTING.CONTAINER_SERVICED).toContain('billing');
    expect(service.SINK_ROUTING.ROUTE_STARTED).not.toContain('billing');
    expect(service.ROUTE_CATALOG.every((r) => service.FLEET_CATALOG.some((u) => u.unitId === r.unitId))).toBe(true);
  });
});

describe('0a6f5e56 OBC ingest — pipeline', () => {
  test('seeded state is healthy with five committed batches', () => {
    const overview = service.getOverview();
    expect(overview.summary.status).toBe('healthy');
    expect(overview.summary.messagesToday).toBe(5 * 46);
    expect(overview.summary.nextBatch).toEqual({ batchNo: 6, batchId: 'BATCH-3120-000006', messageCount: 46 });
    expect(overview.runs).toHaveLength(5);
    expect(overview.schemasSupported).toEqual(['obc/3.2']);
    expect(overview.sinks.every((s) => s.status === 'Current')).toBe(true);
    expect(service.listParked()).toEqual([]);
  });

  test('the first post-rollout batch fails, is parked, and raises one alert', async () => {
    await expect(service.runNextBatch({ devinUserId: 'user-synthetic' })).rejects.toThrow(TypeError);

    const overview = service.getOverview();
    expect(overview.summary.status).toBe('degraded');
    expect(overview.summary.failedBatches).toBe(1);
    expect(overview.summary.parkedBatches).toBe(1);
    expect(overview.summary.parkedMessages).toBe(46);
    expect(overview.sinks.every((s) => s.status === 'Stale' && s.lagBatches === 1)).toBe(true);
    expect(overview.parked[0]).toMatchObject({ batchId: 'BATCH-3120-000006', stage: 'normalize', messages: undefined });
    expect(overview.parked[0].sample.header.schema).toBe('obc/4.0');
    expect(overview.runs[0]).toMatchObject({ status: 'failed', trigger: 'manual' });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0].devinUserId).toBe('user-synthetic');
  });

  test('replaying a still-undecodable batch re-parks it without a second alert', async () => {
    await expect(service.runNextBatch()).rejects.toThrow();
    jest.clearAllMocks();
    const result = await service.replayParked();
    expect(result.replayed).toBe(1);
    expect(result.stillParked).toBe(1);
    expect(result.runs[0].status).toBe('failed');
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  test('replay with nothing parked is a no-op and reset clears state', async () => {
    const empty = await service.replayParked();
    expect(empty).toMatchObject({ replayed: 0, stillParked: 0, runs: [] });
    await expect(service.runNextBatch()).rejects.toThrow();
    const reset = service.resetIngest();
    expect(reset.cleared).toEqual({ runs: 6, parked: 1 });
    expect(reset.summary.status).toBe('healthy');
    expect(service.listRuns()).toHaveLength(5);
  });
});

describe('0a6f5e56 routes', () => {
  test('GET endpoints expose overview, runs and parked batches', async () => {
    const app = buildApp();
    expect((await request(app, 'GET', '/api/0a6f5e56/overview')).body.district.id).toBe('3120');
    expect((await request(app, 'GET', '/api/0a6f5e56/runs')).body.runs).toHaveLength(5);
    expect((await request(app, 'GET', '/api/0a6f5e56/parked')).body.parked).toEqual([]);
  });

  test('POST ingest/run returns 500 for the planted failure; replay and reset respond', async () => {
    const app = buildApp();
    const run = await request(app, 'POST', '/api/0a6f5e56/ingest/run', {});
    expect(run.status).toBe(500);
    expect(run.body.errorType).toBe('TypeError');
    const replay = await request(app, 'POST', '/api/0a6f5e56/ingest/replay', {});
    expect(replay.status).toBe(200);
    expect(replay.body.stillParked).toBe(1);
    const reset = await request(app, 'POST', '/api/0a6f5e56/ingest/reset', {});
    expect(reset.body.success).toBe(true);
  });

  test('POST routes require the session secret when configured', async () => {
    process.env.SESSION_SECRET = 'synthetic-test-secret';
    const res = await request(buildApp(), 'POST', '/api/0a6f5e56/ingest/reset', {});
    expect(res.status).toBe(401);
  });
});
