/* global describe, expect, test, beforeEach */
const ops = require('../app/services/jump-trading-ops');

function snap(runId, symbols, extra = {}) {
  return {
    type: 'snapshot', run_id: runId, version: '1.8.4', feed_ms: 5000, seq: 100000, proc_p99_ns: 640,
    arbiter: { next_expected: 100001, waiting_for: 0, pending: 0, unrecovered: 6 },
    lines: [
      { line: 'A', packets: 99994, delivered: 99994, duplicates: 0, gaps: 1, recovered: 0, recovery_rejected: 0 },
      { line: 'B', packets: 99950, delivered: 0, duplicates: 99950, gaps: 0, recovered: 0, recovery_rejected: 6 },
    ],
    symbols,
    ...extra,
  };
}

const fresh = { sym: 'AAPL', age_ms: 3, updates: 10, blocked: 0, frozen: false, stale: false, frozen_seq: 0, bid: 1, ask: 2 };
const frozen = { sym: 'AMD', age_ms: 900, updates: 10, blocked: 4, frozen: true, stale: true, frozen_seq: 100004, bid: 1, ask: 2 };

describe('jump trading ops monitor', () => {
  beforeEach(() => {
    ops.reset();
    ops.setStrategy({ id: 'amd-mm', enabled: true });
    process.env.JUMP_ONCALL_BOT_ID = 'off';
    delete process.env.JUMP_ONCALL_WEBHOOK_URL;
    delete process.env.SLACK_BOT_TOKEN;
  });

  test('fires once after two consecutive stale snapshots and ties the page to the deploy', async () => {
    await ops.ingest({ type: 'deploy', run_id: '42', version: '1.8.4', sha: 'b'.repeat(40), previous_sha: 'a'.repeat(40), subject: 'feed: deliver ahead of a gap' });
    await ops.ingest(snap('42', [fresh, frozen]));
    expect((await ops.getState()).incident).toBeNull();
    await ops.ingest(snap('42', [fresh, frozen]));
    await ops.ingest(snap('42', [fresh, frozen]));
    const s = await ops.getState();
    expect(s.incident.staleSymbols.map((x) => x.sym)).toEqual(['AMD']);
    expect(s.incident.page).toContain('compare/aaaaaaa'.slice(0, 8));
    expect(s.incident.page).toContain('frozen at seq 100004');
    expect(s.incident.page).toContain('t2t_replay_capture');
    expect(s.deploy.compareUrl).toContain(`${'a'.repeat(40)}...${'b'.repeat(40)}`);
  });

  test('a stall that delays every book alike is not a stale book', async () => {
    await ops.ingest({ type: 'deploy', run_id: '8', version: '1.8.3', sha: 'c'.repeat(40) });
    const stalled = [{ ...fresh, age_ms: 120 }, { ...fresh, sym: 'MSFT', age_ms: 140 }];
    for (let i = 0; i < 3; i += 1) await ops.ingest(snap('8', stalled.map((x) => ({ ...x }))));
    expect((await ops.getState()).incident).toBeNull();
  });

  test('no page while the strategy quoting the stale book is off; arming it on the stale book is rejected and pages', async () => {
    ops.setStrategy({ id: 'amd-mm', enabled: false });
    await ops.ingest({ type: 'deploy', run_id: '11', version: '1.8.4', sha: 'b'.repeat(40) });
    for (let i = 0; i < 3; i += 1) await ops.ingest(snap('11', [{ ...fresh }, { ...frozen }]));
    expect((await ops.getState()).incident).toBeNull();
    let err;
    try { ops.setStrategy({ id: 'amd-mm', enabled: true, size: 1000 }); } catch (e) { err = e; }
    expect(err.status).toBe(409);
    expect(err.message).toContain("Can't arm AMD market maker: AMD book stale");
    await ops.ingest(snap('11', [{ ...fresh }, { ...frozen }]));
    const s = await ops.getState();
    const amd = s.strategies.find((x) => x.id === 'amd-mm');
    expect(amd.status).toBe('rejected');
    expect(amd.size).toBe(1000);
    expect(amd.halt.reason).toContain('gap at seq 100004');
    expect(s.incident.strategy.armRejected).toBe(true);
    expect(s.incident.page).toContain("rejected in the strategy console");
    expect(s.incident.page).toContain('scripts/console.sh');
    expect(JSON.stringify(ops.buildAlertCard(s.incident).blocks)).toContain('StrategyArmRejected');
  });

  test('an armed strategy halts when its book goes stale and pages', async () => {
    await ops.ingest({ type: 'deploy', run_id: '12', version: '1.8.4', sha: 'b'.repeat(40) });
    await ops.ingest(snap('12', [{ ...fresh }, { ...frozen, frozen: false, stale: false, age_ms: 2 }]));
    ops.setStrategy({ id: 'amd-mm', enabled: true, size: 1000 });
    for (let i = 0; i < 2; i += 1) await ops.ingest(snap('12', [{ ...fresh }, { ...frozen }]));
    const s = await ops.getState();
    expect(s.strategies.find((x) => x.id === 'amd-mm').status).toBe('halted');
    expect(s.incident.page).toContain('strategy AMD market maker halted');
    expect(JSON.stringify(ops.buildAlertCard(s.incident).blocks)).toContain('StrategyHalted');
  });

  test('only the AMD market maker opens the incident; other strategies halt without paging', async () => {
    ops.setStrategy({ id: 'amd-mm', enabled: false });
    const msft = { ...frozen, sym: 'MSFT' };
    await ops.ingest({ type: 'deploy', run_id: '13', version: '1.8.4', sha: 'b'.repeat(40) });
    for (let i = 0; i < 3; i += 1) await ops.ingest(snap('13', [{ ...fresh }, { ...msft }]));
    const s = await ops.getState();
    expect(s.strategies.find((x) => x.id === 'megacap-mm').status).toBe('halted');
    expect(s.incident).toBeNull();
  });

  test('alert card matches the Automated Alerts layout', async () => {
    await ops.ingest({ type: 'deploy', run_id: '9', version: '1.8.4', sha: 'b'.repeat(40), previous_sha: 'a'.repeat(40), run_url: 'https://github.com/x/runs/9' });
    for (let i = 0; i < 2; i += 1) await ops.ingest(snap('9', [{ ...fresh }, { ...frozen }]));
    const { blocks } = ops.buildAlertCard((await ops.getState()).incident);
    const text = JSON.stringify(blocks);
    expect(text).toContain('StaleOrderBook');
    expect(text).toContain('src/feed_session.cpp');
    expect(text).toContain('feed-handler@1.8.4');
    expect(text).toContain('Feed On-call Bot (auto-investigating)');
    expect(text).toContain('<@U0B2YAUPSHL>');
    expect(text).toContain('View dashboard');
    expect(text).toContain('View deploy run');
    expect(text).not.toContain('Datadog');
  });

  test('healthy session never pages', async () => {
    await ops.ingest({ type: 'deploy', run_id: '7', version: '1.8.3', sha: 'c'.repeat(40) });
    for (let i = 0; i < 5; i += 1) await ops.ingest(snap('7', [fresh]));
    expect((await ops.getState()).incident).toBeNull();
  });

  test('rejects unauthenticated ingest', async () => {
    await expect(ops.authorizeIngest('')).rejects.toMatchObject({ status: 401 });
  });
});
