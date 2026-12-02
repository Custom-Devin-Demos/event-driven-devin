/* global jest, afterAll, beforeAll, describe, expect, test */

jest.mock('../app/telemetry/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureMessage: jest.fn(), captureException: jest.fn() },
}));
jest.mock('../app/telemetry/datadog', () => ({
  incrementMetric: jest.fn(),
  recordMetric: jest.fn(),
  recordTiming: jest.fn(),
}));

jest.setTimeout(20000);

const SCREENING_ENV = ['SCREENING_CONCURRENCY', 'SCREENING_WINDOW_DAYS'];
const savedEnv = Object.fromEntries(SCREENING_ENV.map((k) => [k, process.env[k]]));

function loadBanking(env = {}) {
  jest.resetModules();
  SCREENING_ENV.forEach((k) => { delete process.env[k]; });
  Object.assign(process.env, env);
  return require('../app/services/oncall-verticals/banking');
}

// Pin the screening/gateway delays (180 + 0.5 * 140 = 250 ms per screening call)
// and keep the gateway's transient-failure roll from triggering retries.
let randomSpy;
beforeAll(() => { randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5); });
afterAll(async () => {
  randomSpy.mockRestore();
  SCREENING_ENV.forEach((k) => {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  });
  await require('../app/services/oncall-verticals/industrials-edge').stopGateway();
});

const transfer = (accountTier, userId) => ({
  fromAccount: 'ACCT-1001', toAccount: 'ACCT-1002', amount: 150, accountTier, userId,
});

async function timed(fn) {
  const started = Date.now();
  const result = await fn();
  return { result, elapsed: Date.now() - started };
}

describe('banking transfer AML screening (b43670fb Clássico Pix latency)', () => {
  test('a standard-tier (Clássico) transfer screens the 90-day window in parallel and settles under the 1.5 s p95 budget', async () => {
    const { processTransfer, COMPLIANCE_CONFIG, SCREENING_MAX_CONCURRENCY } = loadBanking();
    expect(COMPLIANCE_CONFIG.screeningWindowDays).toBe(90);
    expect(COMPLIANCE_CONFIG.screeningConcurrency).toBeGreaterThan(1);
    expect(COMPLIANCE_CONFIG.screeningConcurrency).toBeLessThanOrEqual(SCREENING_MAX_CONCURRENCY);

    // Every screening call waits exactly 250 ms with Math.random pinned, so
    // counting those timers proves the full 36-transaction window is screened.
    const timeoutSpy = jest.spyOn(global, 'setTimeout');
    let screeningCalls;
    let run;
    try {
      run = await timed(() => processTransfer(transfer('standard', 'usr_classico')));
      screeningCalls = timeoutSpy.mock.calls.filter(([, ms]) => ms === 250).length;
    } finally {
      timeoutSpy.mockRestore();
    }
    expect(run.result).toMatchObject({ success: true, status: 'completed' });
    expect(run.elapsed).toBeLessThan(1500);
    expect(screeningCalls).toBe(36);
  });

  test('Prime (premium) transfers keep the pre-cleared fast path', async () => {
    const { processTransfer } = loadBanking();
    const { result, elapsed } = await timed(() => processTransfer(transfer('premium', 'usr_prime')));
    expect(result).toMatchObject({ success: true, status: 'completed' });
    expect(elapsed).toBeLessThan(500);
  });

  test('operator overrides are clamped to the 32-call screening-partner ceiling', () => {
    expect(loadBanking({ SCREENING_CONCURRENCY: '500' }).COMPLIANCE_CONFIG.screeningConcurrency).toBe(32);
    expect(loadBanking({ SCREENING_CONCURRENCY: '4' }).COMPLIANCE_CONFIG.screeningConcurrency).toBe(4);
  });
});
