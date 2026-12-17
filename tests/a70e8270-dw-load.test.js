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
const service = require('../app/services/verticals/a70e8270');
const { Sentry } = require('../app/telemetry/sentry');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { incrementMetric } = require('../app/telemetry/datadog');
const route = require('../app/routes/verticals/a70e8270');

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
  service.resetLoad();
  jest.clearAllMocks();
});

afterAll(() => {
  if (originalSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = originalSecret;
});

describe('a70e8270 dealer service DW load — pure helpers', () => {
  test('seeds 40 dealers across the 8 sales districts', () => {
    expect(service.DEALERS).toHaveLength(40);
    expect(service.DISTRICTS.map((d) => d.code)).toEqual(['C-11', 'C-12', 'C-13', 'C-14', 'C-15', 'C-16', 'C-17', 'C-18']);
    const districtCodes = new Set(service.DISTRICTS.map((d) => d.code));
    service.DEALERS.forEach((dealer) => expect(districtCodes.has(dealer.districtCd)).toBe(true));
  });

  test('buildBatch is deterministic per batch number and names the batch after the CT schedule date', () => {
    const windowEnd = new Date('2026-03-10T08:15:00Z');
    const a = service.buildBatch(3, windowEnd);
    const b = service.buildBatch(3, windowEnd);
    expect(a.rows).toEqual(b.rows);
    expect(a.batchId).toBe('SMU_WO_20260310_0215');
    expect(a.jobName).toBe('SMU_WORKORDER_DAILY_LOAD');
    expect(a.rows.length).toBeGreaterThanOrEqual(180);
    expect(a.rows.length).toBeLessThanOrEqual(210);
    expect(Date.parse(a.windowEnd) - Date.parse(a.windowStart)).toBe(24 * 60 * 60 * 1000);
    a.rows.forEach((row) => {
      expect(row.workOrderNo).toMatch(/^WO-2609-\d{5}$/);
      expect(row.closeDt >= row.openDt).toBe(true);
    });
  });

  test('seeded batches only carry dealers that have a district; new batches include split-territory dealers', () => {
    const seeded = service.buildBatch(2, new Date());
    expect(seeded.rows.some((r) => r.dealerCd === 'D-4418' || r.dealerCd === 'D-4419')).toBe(false);
    const fresh = service.buildBatch(7, new Date());
    expect(fresh.rows.some((r) => r.dealerCd === 'D-4418' || r.dealerCd === 'D-4419')).toBe(true);
  });

  test('transformRow resolves the district and stamps the load batch id', () => {
    const batch = { batchId: 'SMU_WO_TEST' };
    const row = { workOrderNo: 'WO-1', machinePin: 'CAT320ZZZZZZZZZZ', dealerCd: 'D-4401', smuHrs: 1234.5 };
    const out = service.transformRow(row, batch);
    expect(out).toMatchObject({ ...row, districtCd: 'C-13', loadBatchId: 'SMU_WO_TEST' });
    expect(out.smuDeltaHrs).toBe(1234.5);
  });

  test('loadFactWorkOrder binds every non-nullable column and reports rows loaded', () => {
    const run = {};
    const rows = [{
      workOrderNo: 'WO-1', machinePin: 'PIN-A', dealerCd: 'D-4401', districtCd: 'C-13', loadBatchId: 'B1', smuHrs: 10,
    }, {
      workOrderNo: 'WO-2', machinePin: 'PIN-A', dealerCd: 'D-4402', districtCd: 'C-14', loadBatchId: 'B1', smuHrs: 12,
    }];
    const result = service.loadFactWorkOrder(rows, { batchId: 'B1' }, run, '2026-01-01T00:00:00.000Z');
    expect(result).toEqual({ rowsLoaded: 2, machinesUpdated: 1, loadedAt: '2026-01-01T00:00:00.000Z' });
    expect(run).toEqual({ rowsLoaded: 2, machinesUpdated: 1 });
  });

  test('loadFactWorkOrder raises IntegrityError with the failing row index on a null district', () => {
    const rows = [
      { workOrderNo: 'WO-1', machinePin: 'P1', dealerCd: 'D-4401', districtCd: 'C-13', loadBatchId: 'B1' },
      { workOrderNo: 'WO-2', machinePin: 'P2', dealerCd: 'D-4418', districtCd: undefined, loadBatchId: 'B1' },
    ];
    let caught;
    try {
      service.loadFactWorkOrder(rows, { batchId: 'B1' }, null);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(service.IntegrityError);
    expect(caught.code).toBe(100072);
    expect(caught.sqlState).toBe('22004');
    expect(caught.rowsBound).toBe(1);
    expect(caught.message).toBe('NULL result in a non-nullable column: ANALYTICS.FACT_WORK_ORDER.DISTRICT_CD');
  });

  test('FACT_WORK_ORDER marks the keys and district as non-nullable', () => {
    const required = Object.entries(service.FACT_WORK_ORDER.columns).filter(([, def]) => !def.nullable).map(([name]) => name);
    expect(required).toEqual(['WORK_ORDER_NO', 'MACHINE_PIN', 'DEALER_CD', 'DISTRICT_CD', 'LOAD_BATCH_ID']);
  });
});

describe('a70e8270 dealer service DW load — pipeline state', () => {
  test('overview after reset is healthy with six seeded runs and current warehouse tables', () => {
    const overview = service.getOverview();
    expect(overview.service).toBe('a70e8270-api');
    expect(overview.summary.status).toBe('healthy');
    expect(overview.summary.failedBatches).toBe(0);
    expect(overview.summary.blockedJobs).toEqual([]);
    expect(overview.summary.pendingBatch.batchNo).toBe(7);
    expect(overview.runs).toHaveLength(6);
    overview.runs.forEach((run) => expect(run.status).toBe('succeeded'));
    expect(overview.runs.reduce((sum, run) => sum + run.rowsLoaded, 0)).toBe(overview.summary.rowsLoadedWeek);
    expect(overview.warehouse.tables.every((t) => t.status === 'Current')).toBe(true);
    expect(overview.previewRows).toHaveLength(12);
    expect(overview.source.tables.map((t) => t.name)).toEqual(['dbo.work_orders', 'dbo.machines', 'dbo.dealers']);
    const machineCount = overview.machinesByModel.reduce((sum, m) => sum + m.count, 0);
    expect(overview.source.tables[1].rows).toBe(machineCount);
    expect(service.listRuns()).toBe(overview.runs);
  });

  test('the nightly run fails on the unmapped split-territory dealers and blocks downstream jobs', async () => {
    await expect(service.runDailyLoad({ trigger: 'scheduled', devinUserId: 'user-synthetic' }))
      .rejects.toBeInstanceOf(service.IntegrityError);

    const overview = service.getOverview();
    expect(overview.summary.status).toBe('degraded');
    expect(overview.summary.failedBatches).toBe(1);
    expect(overview.summary.lastError).toMatchObject({ errorClass: 'IntegrityError', code: 100072, stage: 'load' });
    expect(overview.summary.blockedJobs).toEqual(['CVA_COVERAGE_REFRESH', 'PARTS_DEMAND_FORECAST']);
    expect(overview.jobs.find((j) => j.jobName === 'SMU_WORKORDER_DAILY_LOAD').status).toBe('failed');
    expect(overview.warehouse.tables.filter((t) => t.status === 'Stale').map((t) => t.name))
      .toEqual(['ANALYTICS.CVA_COVERAGE', 'ANALYTICS.PARTS_DEMAND_FORECAST']);
    expect(overview.runs[0]).toMatchObject({ status: 'failed', trigger: 'scheduled', rowsLoaded: 0 });

    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('IntegrityError');
    expect(alert.devinUserId).toBe('user-synthetic');
    expect(alert.extra.downstreamBlocked).toEqual(['CVA_COVERAGE_REFRESH', 'PARTS_DEMAND_FORECAST']);
    expect(incrementMetric).toHaveBeenCalledWith('dw.job.failed', expect.arrayContaining(['error_type:IntegrityError', 'stage:load']));
  });

  test('reset during a run discards the in-flight result without alerting', async () => {
    const pending = service.runDailyLoad();
    const reset = service.resetLoad();
    expect(reset.success).toBe(true);
    await expect(pending).rejects.toMatchObject({ discarded: true });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('resetLoad reports what it cleared and restores a healthy state', async () => {
    await expect(service.runDailyLoad()).rejects.toThrow('DISTRICT_CD');
    const reset = service.resetLoad();
    expect(reset.cleared).toEqual({ runs: 7, failed: 1 });
    expect(reset.summary.status).toBe('healthy');
    expect(reset.summary.blockedJobs).toEqual([]);
  });
});

describe('a70e8270 routes', () => {
  test('GET overview and runs return the store', async () => {
    const app = buildApp();
    const overview = await request(app, 'GET', '/api/a70e8270/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.summary.status).toBe('healthy');
    const runs = await request(app, 'GET', '/api/a70e8270/runs');
    expect(runs.status).toBe(200);
    expect(runs.body.runs).toHaveLength(6);
  });

  test('POST load/run surfaces the load failure as a 500 and reset recovers', async () => {
    const app = buildApp();
    const run = await request(app, 'POST', '/api/a70e8270/load/run', {});
    expect(run.status).toBe(500);
    expect(JSON.stringify(run.body)).toContain('DISTRICT_CD');
    const reset = await request(app, 'POST', '/api/a70e8270/load/reset', {});
    expect(reset.status).toBe(200);
    expect(reset.body.success).toBe(true);
  });

  test('POST routes reject a wrong session secret when one is configured', async () => {
    process.env.SESSION_SECRET = 'synthetic-test-secret';
    const res = await request(buildApp(), 'POST', '/api/a70e8270/load/reset', { sessionSecret: 'wrong' });
    expect(res.status).toBe(401);
  });
});
