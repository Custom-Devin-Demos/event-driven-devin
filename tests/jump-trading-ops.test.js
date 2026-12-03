/* global describe, expect, test, beforeEach, jest */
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
    for (const k of ['JUMP_T2T_GITHUB_PAT', 'GITHUB_PAT', 'github_mcp_pat', 'GITHUB_TOKEN']) delete process.env[k];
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

  test('arming a strategy on a stale book before the monitor fires is rejected and pages', async () => {
    ops.setStrategy({ id: 'amd-mm', enabled: false });
    await ops.ingest({ type: 'deploy', run_id: '11', version: '1.8.4', sha: 'b'.repeat(40) });
    await ops.ingest(snap('11', [{ ...fresh }, { ...frozen }]));
    expect((await ops.getState()).incident).toBeNull();
    let err;
    try { ops.setStrategy({ id: 'amd-mm', enabled: true, size: 1000 }); } catch (e) { err = e; }
    expect(err.status).toBe(409);
    expect(err.message).toContain("Can't enable AMD market maker: AMD book stale");
    await ops.ingest(snap('11', [{ ...fresh }, { ...frozen }]));
    const s = await ops.getState();
    const amd = s.strategies.find((x) => x.id === 'amd-mm');
    expect(amd.status).toBe('rejected');
    expect(amd.size).toBe(1000);
    expect(amd.halt.reason).toContain('gap at seq 100004');
    expect(s.incident.strategy.armRejected).toBe(true);
    expect(s.incident.page).toContain("the strategy console blocked it");
    expect(s.incident.page).toContain('scripts/console.sh');
    expect(JSON.stringify(ops.buildAlertCard(s.incident).blocks)).toContain('StrategyEnableBlocked');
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

  test('demo boots healthy on the recorded v1.8.4 session and never pages; Reset plays into the break, the monitor pages on the stale AMD book, and arming AMD raises its own plain alert', async () => {
    jest.useFakeTimers();
    try {
      ops.reset();
      expect(ops.startReplay()).toBe(true);
      let s = await ops.getState();
      expect(s.deploy).toMatchObject({ runId: '47111815406', version: '1.8.4', replay: true });
      expect(s.deploy.capture.artifact).toBe('market-capture-1.8.4-47111815406');
      jest.advanceTimersByTime(30000);
      s = await ops.getState();
      expect(s.latest.symbols.filter((x) => x.stale)).toEqual([]);
      expect(s.strategies.map((x) => x.status)).toEqual(['off', 'quoting', 'quoting']);
      expect(s.incident).toBeNull();

      await ops.resetDemo();
      jest.advanceTimersByTime(5000);
      s = await ops.getState();
      expect(s.replay.phase).toBe('break');
      expect(s.incident.strategy).toBeNull();
      expect(s.incident.page).toMatch(/book freshness monitor: AMD book \d+ ms behind the feed \(gap at seq \d+\)/);
      expect(ops.buildAlertCard(s.incident).text).toMatch(/StaleOrderBook: AMD book/);
      expect(s.strategies.map((x) => x.status)).toEqual(['off', 'quoting', 'quoting']);

      const sev = s.incident.id;
      jest.advanceTimersByTime(5);
      expect(() => ops.setStrategy({ id: 'amd-mm', enabled: true })).toThrow(/^Can't enable AMD market maker: AMD book stale, \d+ ms behind the feed \(gap at seq \d+\)$/);
      s = await ops.getState();
      expect(s.incident.id).toBe(sev);
      const armAlert = s.incident.armAlert;
      expect(armAlert).toMatchObject({ strategy: { name: 'AMD market maker', armRejected: true } });
      const card = ops.buildAlertCard(armAlert);
      expect(card.text).toMatch(/StrategyEnableBlocked: Can't enable AMD market maker/);
      for (const text of [card.text, JSON.stringify(card.blocks), armAlert.page]) {
        expect(text).not.toMatch(/linked|already investigating/i);
        expect(text).not.toContain(sev);
      }
      expect(armAlert.page).toMatch(/Market session: live since/);
      expect(armAlert.page).toMatch(/0\. Triage first/);
      expect(() => ops.setStrategy({ id: 'amd-mm', enabled: true })).toThrow(/Can't enable AMD market maker/);
      expect((await ops.getState()).incident.armAlert.id).toBe(armAlert.id);

      await ops.ingest({ type: 'deploy', run_id: '99', version: '1.8.5', sha: 'c'.repeat(40) });
      s = await ops.getState();
      expect(s.deploy.runId).toBe('99');
      expect(s.replay).toBeNull();
    } finally {
      ops.stopReplay();
      jest.useRealTimers();
    }
  });

  test('Stage replays into the break against the kept Slack threads without posting, paging or replanting', async () => {
    jest.useFakeTimers();
    process.env.SLACK_BOT_TOKEN = 'xoxb-test';
    process.env.JUMP_ONCALL_BOT_ID = 'bot-' + '0'.repeat(32);
    process.env.JUMP_T2T_GITHUB_PAT = 'test';
    const axios = require('axios');
    const slack = require('../app/services/slack');
    const pager = require('../app/services/bot-pager');
    const post = jest.spyOn(axios, 'post');
    const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: [] });
    const card = jest.spyOn(slack, 'postMessage');
    const page = jest.spyOn(pager, 'pageBot');
    try {
      const res = await ops.resetDemo({ showcase: true });
      expect(res).toMatchObject({ replay: true, replant: 'skipped', showcase: true });
      jest.advanceTimersByTime(5000);
      let s = await ops.getState();
      expect(s.showcase).toBe(true);
      expect(s.incident).toMatchObject({ id: 'PAGE-MX7QIHBZ', status: 'paged', slack: { ts: '1796313222.796629' } });
      expect(s.strategies.map((x) => x.status)).toEqual(['off', 'quoting', 'quoting']);
      expect(() => ops.setStrategy({ id: 'amd-mm', enabled: true })).toThrow(/^Can't enable AMD market maker: AMD book stale/);
      s = await ops.getState();
      expect(s.incident.armAlert).toMatchObject({ id: 'PAGE-MX7QM6QG', status: 'paged', slack: { permalink: expect.stringContaining('p1796313395677359') } });
      await Promise.resolve();
      expect(post).not.toHaveBeenCalled();
      expect(card).not.toHaveBeenCalled();
      expect(page).not.toHaveBeenCalled();
    } finally {
      ops.stopReplay();
      jest.useRealTimers();
      for (const m of [post, get, card, page]) m.mockRestore();
    }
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
