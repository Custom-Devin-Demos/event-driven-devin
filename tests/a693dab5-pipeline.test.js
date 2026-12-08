/* global describe, expect, test, beforeEach, afterAll, jest */

jest.mock('../app/telemetry/datadog', () => ({
  tracer: { init: jest.fn() },
  initDatadog: jest.fn(),
  getStatsClient: jest.fn(() => null),
  recordMetric: jest.fn(),
  incrementMetric: jest.fn(),
  recordTiming: jest.fn(),
}));

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
}));

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({})),
}));

const express = require('express');
const http = require('http');
const service = require('../app/services/verticals/a693dab5');
const { Sentry } = require('../app/telemetry/sentry');
const { createSessionAndAlert } = require('../app/services/devin-session');
const route = require('../app/routes/verticals/a693dab5');

function request(app, method, path, body) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const address = server.address();
      const req = http.request({
        hostname: '127.0.0.1',
        port: address.port,
        path,
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
      }, (res) => {
        let responseBody = '';
        res.on('data', (chunk) => { responseBody += chunk; });
        res.on('end', () => {
          server.close(() => resolve({ status: res.statusCode, body: JSON.parse(responseBody) }));
        });
      });
      req.on('error', (error) => server.close(() => reject(error)));
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  });
}

function testApp() {
  const app = express();
  app.use(express.json());
  app.use(route);
  return app;
}

beforeEach(() => {
  service.resetStore(Date.now());
  createSessionAndAlert.mockClear();
  Sentry.captureException.mockClear();
});

afterAll(() => service.stopScheduler());

describe('a693dab5 fleet health pipeline', () => {
  test('seeds stale MPX engines and failed normalize runs', () => {
    const fleet = service.getFleet();
    const mpx = fleet.operators.find((operator) => operator.code === 'MPX');
    expect(mpx.consecutiveFailures).toBe(3);
    expect(fleet.engines.filter((engine) => engine.operatorCode === 'MPX').every((engine) => engine.stale)).toBe(true);
    expect(fleet.engines.filter((engine) => engine.operatorCode !== 'MPX').every((engine) => !engine.stale)).toBe(true);
    expect(fleet.engines.every((engine) => engine.egtMarginHistory.length === 12)).toBe(true);
    expect(fleet.engines.every((engine) => engine.egtMarginC === engine.egtMarginHistory.at(-1))).toBe(true);
    expect(fleet.engines[0]).toEqual(expect.objectContaining({
      operatorName: expect.any(String),
      aircraftType: expect.any(String),
      position: expect.any(Number),
      egtMarginHistory: expect.any(Array),
    }));
    expect(fleet.openExceedances).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'EXC-1041', metric: 'egtMarginC', level: 'CAUTION' }),
    ]));
    const latestMpx = service.listRuns({ operatorCode: 'MPX', limit: 1 })[0];
    expect(latestMpx.status).toBe('failed');
    expect(latestMpx.stageReached).toBe('normalize');
    expect(latestMpx.previousPublishAt).toBe(mpx.lastPublishedAt);
    expect(latestMpx.durationMs).toBeGreaterThanOrEqual(1500);
    expect(latestMpx.durationMs).toBeLessThanOrEqual(2400);
    expect(latestMpx.runId).toMatch(/^run-[0-9a-f]{8}$/);
    expect(service.listRuns({ limit: 1 })[0].startedAt).toBeTruthy();
  });

  test('runs a healthy operator through publish', async () => {
    const run = await service.runPipeline('SWA', { trigger: 'manual' });
    expect(run).toMatchObject({ status: 'succeeded', stageReached: 'publish' });
    expect(run.rowsOut).toBe(run.rowsIn);
    expect(run.rowsIn).toBeGreaterThan(0);
    expect(run.rowsIn).toBeGreaterThanOrEqual(16);
    expect(run.rowsIn).toBeLessThanOrEqual(32);
    expect(new Date(service.ENGINES['598-2041'].lastDataReceivedAt).getTime())
      .toBeGreaterThanOrEqual(new Date(run.startedAt).getTime());
    expect(service.ENGINES['598-2041'].egtMarginC).toBeLessThan(20);
  });

  test('evaluates warning and healthy engine metrics', () => {
    const warning = service.evaluateExceedances({
      esn: 'test-warning',
      family: 'LEAP-1B',
      egtMarginC: 5,
      vibrationN1: 1,
      oilConsumptionQtHr: 0.1,
    });
    expect(warning).toEqual(expect.arrayContaining([
      expect.objectContaining({ metric: 'egtMarginC', level: 'WARNING' }),
    ]));
    expect(service.evaluateExceedances({
      esn: 'test-healthy',
      family: 'LEAP-1B',
      egtMarginC: 40,
      vibrationN1: 1,
      oilConsumptionQtHr: 0.1,
    })).toEqual([]);
  });

  test('serves run and engine routes with validation', async () => {
    const app = testApp();
    const runResponse = await request(app, 'POST', '/api/a693dab5/runs', { operatorCode: 'SWA' });
    expect(runResponse.status).toBe(200);
    expect(runResponse.body.runs[0].status).toBe('succeeded');
    const unknown = await request(app, 'POST', '/api/a693dab5/runs', { operatorCode: 'NOPE' });
    expect(unknown.status).toBe(400);
    const known = await request(app, 'GET', '/api/a693dab5/engines/598-2041');
    expect(known.status).toBe(200);
    expect(Array.isArray(known.body.snapshots)).toBe(true);
    expect(known.body.snapshots.length).toBeGreaterThanOrEqual(6);
    expect(known.body.engine.egtMarginHistory.at(-1)).toBe(known.body.engine.egtMarginC);
    expect(known.body.thresholds).toEqual(expect.objectContaining({
      egtMarginC: expect.objectContaining({ warning: expect.any(Number) }),
    }));
    const missing = await request(app, 'GET', '/api/a693dab5/engines/not-an-engine');
    expect(missing.status).toBe(404);
  });

  test('correlates a failed run with stage logs, Sentry and the responder alert', async () => {
    const app = testApp();
    const response = await request(app, 'POST', '/api/a693dab5/runs', { operatorCode: 'MPX' });
    expect(response.status).toBe(200);
    const [run] = response.body.runs;
    expect(run).toMatchObject({
      status: 'failed',
      stageReached: 'normalize',
      rowsOut: 0,
      requestId: expect.any(String),
      previousPublishAt: expect.any(String),
    });
    expect(run.logs).toMatchObject([
      { stage: 'ingest', level: 'info', timestamp: expect.any(String) },
      { stage: 'ingest', level: 'info', message: `Ingested ${run.rowsIn} input rows` },
      { stage: 'normalize', level: 'error', message: expect.stringContaining('TypeError') },
    ]);
    expect(await request(app, 'GET', `/api/a693dab5/runs/${run.runId}`))
      .toEqual({ status: 200, body: { run } });
    expect((await request(app, 'GET', '/api/a693dab5/runs/missing')).status).toBe(404);
    expect(Sentry.captureException.mock.calls[0][1].extra)
      .toEqual({ runId: run.runId, requestId: run.requestId });
    expect(createSessionAndAlert.mock.calls[0][0]).toMatchObject({
      runEvidence: { url: expect.stringMatching(new RegExp(`^https?://[^/]+/fleet-health\\?run=${run.runId}$`)), requestId: run.requestId },
      tags: expect.arrayContaining([
        { key: 'runId', value: run.runId },
        { key: 'requestId', value: run.requestId },
      ]),
      promptAppendix: expect.stringContaining('Run evidence'),
    });
    const { promptAppendix } = createSessionAndAlert.mock.calls[0][0];
    expect(promptAppendix).toContain('open the alert’s pipeline run link');
    expect(promptAppendix).toContain('Look up the alert’s run ID');
    expect(promptAppendix).toContain('Match the alert’s request ID');
  });

  test('records the actual completed stages and rows for a successful run', async () => {
    const run = await service.runPipeline('SWA');
    expect(run.rowsOut).toBeGreaterThan(0);
    expect(run.logs.slice(1).map(({ stage }) => stage)).toEqual(service.STAGES);
    expect(run.logs.at(-1)).toMatchObject({
      stage: 'publish', level: 'info', message: `Published ${run.rowsOut} rows to Fleet Health`,
    });
  });

  test('still returns the failed run and sends the alert when the demo URL is malformed', async () => {
    const previous = process.env.ONCALL_DEMO_BASE_URL;
    process.env.ONCALL_DEMO_BASE_URL = 'not an absolute URL';
    try {
      const response = await request(testApp(), 'POST', '/api/a693dab5/runs', { operatorCode: 'MPX' });
      expect(response.status).toBe(200);
      const [run] = response.body.runs;
      expect(run.status).toBe('failed');
      expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({
        runEvidence: { url: undefined, requestId: run.requestId },
      }));
      const { promptAppendix } = createSessionAndAlert.mock.calls[0][0];
      expect(promptAppendix).not.toContain('open the alert’s pipeline run link');
      expect(promptAppendix).toContain('Match the alert’s request ID');
    } finally {
      if (previous === undefined) delete process.env.ONCALL_DEMO_BASE_URL;
      else process.env.ONCALL_DEMO_BASE_URL = previous;
    }
  });

  test('throttles scheduled alerts and allows manual alerts', async () => {
    await service.runPipeline('MPX', { trigger: 'scheduled' });
    await service.runPipeline('MPX', { trigger: 'scheduled' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    await service.runPipeline('MPX', { trigger: 'manual' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
    expect(createSessionAndAlert.mock.calls[0][0]).not.toHaveProperty('customer');
  });

  test('bounds retained runs and preserves MPX last publish metadata', async () => {
    for (let index = 0; index < 600; index += 1) {
      await service.runPipeline('MPX', { trigger: 'scheduled' });
    }
    expect(service.RUNS.length).toBeLessThanOrEqual(500);
    expect(service.listRuns({ operatorCode: 'MPX', limit: 1 })[0].status).toBe('failed');
    expect(service.getFleet().operators.find((operator) => operator.code === 'MPX').lastPublishedAt).not.toBeNull();
  });

  test('bounds retained runs after successful publishes and clamps list limits', async () => {
    for (let index = 0; index < 600; index += 1) {
      await service.runPipeline('SWA', { trigger: 'scheduled' });
    }
    expect(service.RUNS.length).toBeLessThanOrEqual(500);
    expect(service.getFleet().summary.failedRunsLast24h).toBe(3);
    expect(service.listRuns({ limit: 99999 }).length).toBeLessThanOrEqual(200);
    const defaultRuns = service.listRuns();
    expect(service.listRuns({ limit: -5 })).toHaveLength(defaultRuns.length);
    expect(service.listRuns({ limit: 'abc' })).toHaveLength(defaultRuns.length);
  });

  test('keeps fleet failure counts read-only as time advances', () => {
    const now = Date.now();
    service.resetStore(now);
    expect(service.getFleet(now).summary.failedRunsLast24h).toBe(3);
    expect(service.getFleet(now + 25 * 60 * 60 * 1000).summary.failedRunsLast24h).toBe(0);
    expect(service.getFleet(now).summary.failedRunsLast24h).toBe(3);
  });

  test('reports derived status in fleet and engine read models', () => {
    const engine = service.getEngine('598-2041');
    expect(engine.engine.status).toBe('CAUTION');
    expect(service.getEngine('598-5101').engine.status).toBe('STALE');
  });

  test('marks instant Sentry captures and retries alerts when delivery returns null', async () => {
    createSessionAndAlert
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({});
    await service.runPipeline('MPX', { trigger: 'scheduled' });
    await service.runPipeline('MPX', { trigger: 'scheduled' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
    expect(Sentry.captureException).toHaveBeenCalled();
    expect(Sentry.captureException.mock.calls[0][1].tags).toEqual(expect.objectContaining({
      alert_path: 'instant',
    }));
  });

  test('alerts once for stale feeds and respects cooldown', async () => {
    createSessionAndAlert.mockResolvedValue({ triggered: true });
    await service.checkStaleness(Date.now());
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0]).toEqual(expect.objectContaining({
      errorType: 'TypeError',
      extra: expect.objectContaining({ operatorCode: 'MPX' }),
    }));
    await service.checkStaleness(Date.now());
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0].extra.operatorCode).not.toBe('SWA');
  });

  test('does not link to an invented run when a stale feed has no failed run', async () => {
    await service.checkStaleness(Date.now() + 48 * 60 * 60 * 1000);
    const alert = createSessionAndAlert.mock.calls.map(([data]) => data)
      .find((data) => data.extra.operatorCode === 'SWA');
    expect(alert.errorType).toBe('StaleFeedError');
    expect(alert.runEvidence).toBeUndefined();
    expect(alert.extra.runId).toBeUndefined();
    expect(alert.extra.requestId).toBeUndefined();
    expect(alert.tags.map(({ key }) => key)).not.toEqual(expect.arrayContaining(['runId']));
    expect(alert.tags.map(({ key }) => key)).not.toEqual(expect.arrayContaining(['requestId']));
    expect(alert.promptAppendix).toContain('look for related server logs by operator and alert time');
    expect(alert.promptAppendix).not.toMatch(/open the alert’s pipeline run link|alert’s (?:run|request) ID/);
  });
});
