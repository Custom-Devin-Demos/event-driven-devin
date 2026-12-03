const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const logger = require('../telemetry/logger');
const { pageBot } = require('./bot-pager');
const slack = require('./slack');

/**
 * Trading ops dashboard for the Jump Trading stale-book on-call demo
 * (/jump-trading-ops). The data is real measurements from the synthetic
 * COG-GTM/tick-to-trade feed handler: its `deploy feed-handler` workflow runs
 * the market session on GitHub Actions and streams one snapshot every 500 ms
 * to /api/jump-trading-ops/ingest, authenticated with a GitHub OIDC token.
 * The monitor pages the on-call Bot when books go stale; the Bot opens the
 * SEV in Slack and the fix PR. State is in memory: a restart clears it.
 */
const CONFIG = {
  repo: process.env.JUMP_OPS_REPO || 'COG-GTM/tick-to-trade',
  workflow: 'deploy-feed-handler.yml',
  replantWorkflow: 'replant-demo.yml',
  audience: process.env.JUMP_OPS_OIDC_AUDIENCE || 'devindemos.com',
  issuer: 'https://token.actions.githubusercontent.com',
  dashboardUrl: process.env.JUMP_OPS_DASHBOARD_URL || 'https://devindemos.com',
  sessionSeconds: String(Number(process.env.JUMP_OPS_SESSION_SECONDS) || 120),
  staleMs: 50,
  // Consecutive snapshots with a stale book before the monitor fires.
  alertAfter: 2,
  dispatchCooldownMs: 60 * 1000,
  releases: [
    { ref: 'feed-handler/v1.8.3', version: '1.8.3', label: 'Deploy v1.8.3', note: 'Last good release' },
    { ref: 'feed-handler/v1.8.4', version: '1.8.4', label: 'Deploy v1.8.4', note: 'Feed arbitration change' },
    { ref: 'main', version: 'main', label: 'Deploy main', note: 'Latest main, including a merged fix (recovery redeploy)' },
  ],
};

const BOT_ID = /^bot-[0-9a-f]{32}$/;
// Feed On-call Bot; JUMP_ONCALL_BOT_ID overrides it (any non-bot value, e.g. `off`, disables paging).
const DEFAULT_ONCALL_BOT_ID = 'bot-06d6d791848e48a9a4249862e3d634c8';
const DEFAULT_ONCALL_SLACK_CHANNEL = '#jump-trading-oncall';
const DEFAULT_ONCALL_SLACK_CHANNEL_ID = 'C0CP69157S8';
// Hannah, the human on-call shown beside the Bot on the alert card.
const DEFAULT_ONCALL_SLACK_MEMBER_ID = 'U0B2YAUPSHL';
const HISTORY = 480;

let state;
const STRATEGY_DEFAULTS = [
  { id: 'amd-mm', name: 'AMD market maker', symbols: ['AMD'], enabled: false, size: 200, maxPosition: 5000, pagesOnCall: true },
  { id: 'nvda-mm', name: 'NVDA market maker', symbols: ['NVDA'], enabled: true, size: 300, maxPosition: 8000 },
  { id: 'megacap-mm', name: 'Mega-cap basket MM', symbols: ['AAPL', 'MSFT', 'GOOGL'], enabled: true, size: 500, maxPosition: 20000 },
];
let strategies = STRATEGY_DEFAULTS.map((s) => ({ ...s }));

function resetStrategyRuntime() {
  for (const st of strategies) Object.assign(st, { status: st.enabled ? 'armed' : 'off', haltStreak: 0, halt: null, quotes: [] });
}

function reset() {
  strategies = STRATEGY_DEFAULTS.map((s) => ({ ...s }));
  resetStrategyRuntime();
  state = {
    deploy: null, // the release running (or last run) on the market session
    previousDeploy: null,
    latest: null,
    history: [],
    staleStreak: 0,
    watchStreak: 0,
    incident: null,
    lastDispatchAt: 0,
    pendingDispatch: null,
  };
}
reset();

function oncallConfig() {
  const botId = (process.env.JUMP_ONCALL_BOT_ID ?? DEFAULT_ONCALL_BOT_ID).trim();
  const webhookUrl = (process.env.JUMP_ONCALL_WEBHOOK_URL || '').trim();
  return {
    botId: BOT_ID.test(botId) ? botId : null,
    webhookUrl: webhookUrl || null,
    configured: BOT_ID.test(botId) || Boolean(webhookUrl),
    slackChannel: (process.env.JUMP_ONCALL_SLACK_CHANNEL || DEFAULT_ONCALL_SLACK_CHANNEL).trim() || null,
    slackChannelId: (process.env.JUMP_ONCALL_SLACK_CHANNEL_ID ?? DEFAULT_ONCALL_SLACK_CHANNEL_ID).trim() || null,
  };
}

// ---------------------------------------------------------------------------
// GitHub Actions OIDC verification

let jwksCache = { keys: null, at: 0 };
async function jwks(force = false) {
  if (!force && jwksCache.keys && Date.now() - jwksCache.at < 60 * 60 * 1000) return jwksCache.keys;
  const { data } = await axios.get(`${CONFIG.issuer}/.well-known/jwks`, { timeout: 5000 });
  jwksCache = { keys: data.keys || [], at: Date.now() };
  return jwksCache.keys;
}

function b64url(s) {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

async function verifyOidcToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw Object.assign(new Error('malformed token'), { status: 401 });
  const header = JSON.parse(b64url(parts[0]).toString('utf8'));
  const claims = JSON.parse(b64url(parts[1]).toString('utf8'));
  if (header.alg !== 'RS256') throw Object.assign(new Error('unexpected alg'), { status: 401 });
  let jwk = (await jwks()).find((k) => k.kid === header.kid);
  if (!jwk && Date.now() - jwksCache.at > 60 * 1000) jwk = (await jwks(true)).find((k) => k.kid === header.kid);
  if (!jwk) throw Object.assign(new Error('unknown signing key'), { status: 401 });
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, b64url(parts[2]));
  if (!ok) throw Object.assign(new Error('bad signature'), { status: 401 });
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== CONFIG.issuer || !aud.includes(CONFIG.audience) || !(claims.exp > now - 30)) {
    throw Object.assign(new Error('token claims rejected'), { status: 401 });
  }
  if (String(claims.repository).toLowerCase() !== CONFIG.repo.toLowerCase()) {
    throw Object.assign(new Error('token is not from the feed handler repository'), { status: 403 });
  }
  if (!String(claims.workflow_ref || '').includes(`/.github/workflows/${CONFIG.workflow}@`)) {
    throw Object.assign(new Error('token is not from the deploy workflow'), { status: 403 });
  }
  return claims;
}

// Local rehearsal (never in production): accept unauthenticated ingest so a
// locally run t2t_session can stream to a local dashboard.
function insecureIngestAllowed() {
  return process.env.NODE_ENV !== 'production' && process.env.JUMP_OPS_INGEST_INSECURE === '1';
}

async function authorizeIngest(authorization) {
  const token = String(authorization || '').replace(/^Bearer\s+/i, '');
  if (!token && insecureIngestAllowed()) return { repository: CONFIG.repo, insecure: true };
  return verifyOidcToken(token);
}

// ---------------------------------------------------------------------------
// Ingest

function short(sha) {
  return sha ? String(sha).slice(0, 7) : null;
}

function onDeploy(ev) {
  if (state.deploy && state.deploy.runId !== String(ev.run_id)) state.previousDeploy = state.deploy;
  if (!state.deploy || state.deploy.runId !== String(ev.run_id)) resetStrategyRuntime();
  state.deploy = {
    runId: String(ev.run_id || ''),
    version: ev.version || 'unknown',
    release: ev.release || null,
    sha: ev.sha || null,
    previousSha: ev.previous_sha || (state.previousDeploy && state.previousDeploy.sha) || null,
    subject: ev.subject || '',
    runUrl: ev.run_url || null,
    seconds: Number(ev.seconds) || null,
    startedAt: new Date().toISOString(),
    status: 'running',
    capture: null,
  };
  state.latest = null;
  state.history = [];
  state.staleStreak = 0;
  state.pendingDispatch = null;
  if (state.incident && state.incident.status !== 'resolved') state.incident.status = 'superseded';
}

function summarize(snap) {
  const symbols = Array.isArray(snap.symbols) ? snap.symbols : [];
  const stale = symbols.filter((s) => s.stale);
  const healthy = symbols.filter((s) => !s.frozen);
  const lines = Array.isArray(snap.lines) ? snap.lines : [];
  const lineB = lines.find((l) => l.line === 'B') || {};
  return {
    feedMs: snap.feed_ms,
    staleCount: stale.length,
    maxHealthyAgeMs: healthy.length ? Math.max(...healthy.map((s) => s.age_ms)) : 0,
    unrecovered: (snap.arbiter && snap.arbiter.unrecovered) || 0,
    recoveryRejected: lineB.recovery_rejected || 0,
    procP99Ns: snap.proc_p99_ns || null,
  };
}

// Book age is measured against the feed head (the most recently updated
// book), not the wall clock, so a runner stall that delays every book alike
// does not read as stale books; a book that stopped applying updates does.
function normalizeAges(ev) {
  const symbols = Array.isArray(ev.symbols) ? ev.symbols : [];
  const live = symbols.filter((s) => !s.frozen && s.updates > 0);
  const head = live.length ? Math.min(...live.map((s) => s.age_ms)) : 0;
  for (const s of symbols) {
    s.wall_age_ms = s.age_ms;
    s.age_ms = Math.max(0, s.age_ms - head);
    s.stale = Boolean(s.frozen) || s.age_ms > CONFIG.staleMs;
  }
  ev.feed_lag_ms = head;
}

function onSnapshot(ev) {
  normalizeAges(ev);
  if (!state.deploy || state.deploy.runId !== String(ev.run_id || '')) {
    onDeploy({ run_id: ev.run_id, version: ev.version });
  }
  state.latest = { ...ev, receivedAt: new Date().toISOString() };
  const point = summarize(ev);
  state.history.push(point);
  if (state.history.length > HISTORY) state.history.shift();
  if (ev.type === 'final') state.deploy.status = 'complete';
  state.staleStreak = point.staleCount > 0 ? state.staleStreak + 1 : 0;
  const halted = runStrategies(ev);
  if (halted && !openIncident()) raiseIncident(ev, point, halted);
  // Book freshness monitor: a book a paging strategy trades has been stale for
  // CONFIG.alertAfter snapshots, whether or not anyone is quoting it yet.
  const watched = new Set(strategies.filter((x) => x.pagesOnCall).flatMap((x) => x.symbols));
  const watchedStale = (ev.symbols || []).some((x) => x.stale && watched.has(x.sym));
  state.watchStreak = watchedStale ? (state.watchStreak || 0) + 1 : 0;
  if (state.watchStreak >= CONFIG.alertAfter && !openIncident()) raiseIncident(ev, point, null);
  if (state.incident && state.incident.runId === state.deploy.runId) state.incident.lastSeen = point;
}

// Each enabled strategy quotes off its books; its stale-data guard pulls the
// quotes and halts it when a book it quotes is stale or frozen for
// CONFIG.alertAfter consecutive snapshots. The halt is what pages on-call.
function runStrategies(ev) {
  const bySym = new Map((ev.symbols || []).map((s) => [s.sym, s]));
  let newlyHalted = null;
  for (const st of strategies) {
    const books = st.symbols.map((sym) => bySym.get(sym)).filter(Boolean);
    st.quotes = books.map((b) => ({ sym: b.sym, bid: b.bid, ask: b.ask, ageMs: b.age_ms, stale: b.stale, frozen: b.frozen, frozenSeq: b.frozen_seq }));
    if (!st.enabled) { if (st.status === 'rejected') st.quotes = []; else st.status = 'off'; st.haltStreak = 0; continue; }
    if (st.status === 'halted') continue;
    const bad = books.filter((b) => b.stale);
    st.haltStreak = bad.length ? st.haltStreak + 1 : 0;
    if (st.haltStreak >= CONFIG.alertAfter) {
      const b = bad.sort((x, y) => y.age_ms - x.age_ms)[0];
      st.status = 'halted';
      st.halt = {
        at: new Date().toISOString(), feedMs: ev.feed_ms, runId: state.deploy && state.deploy.runId, sym: b.sym,
        ageMs: b.age_ms, frozen: Boolean(b.frozen), frozenSeq: b.frozen_seq, blocked: b.blocked,
        reason: `stale market data: ${b.sym} book ${Math.round(b.age_ms)} ms behind the feed${b.frozen ? ` (gap at seq ${b.frozen_seq})` : ''}`,
      };
      st.quotes = [];
      if (!newlyHalted && st.pagesOnCall) newlyHalted = st;
    } else {
      st.status = bad.length ? 'degraded' : 'quoting';
    }
  }
  return newlyHalted;
}

function setStrategy({ id, enabled, size } = {}) {
  const st = strategies.find((s) => s.id === id);
  if (!st) throw Object.assign(new Error('unknown strategy'), { status: 404 });
  if (size !== undefined) {
    const n = Math.round(Number(size));
    if (!(n >= 1 && n <= 10000)) throw Object.assign(new Error('size must be 1-10000'), { status: 400 });
    st.size = n;
  }
  if (enabled) {
    const b = staleBookFor(st);
    if (b) {
      st.enabled = false;
      st.status = 'rejected';
      st.haltStreak = 0;
      st.quotes = [];
      st.halt = {
        at: new Date().toISOString(), feedMs: state.latest.feed_ms, runId: state.deploy && state.deploy.runId, sym: b.sym,
        ageMs: b.age_ms, frozen: Boolean(b.frozen), frozenSeq: b.frozen_seq, blocked: b.blocked, armRejected: true,
        reason: `stale market data: ${b.sym} book ${Math.round(b.age_ms)} ms behind the feed${b.frozen ? ` (gap at seq ${b.frozen_seq})` : ''}`,
      };
      const open = st.pagesOnCall && openIncident();
      if (st.pagesOnCall && !open) raiseIncident(state.latest, summarize(state.latest), st);
      else if (open && !open.linked) raiseLinkedAlert(open, st);
      const tail = open
        ? `. Linked to open SEV ${open.id} (stale ${b.sym} book): Feed On-call Bot is already investigating.`
        : (st.pagesOnCall ? '. Feed on-call paged.' : '');
      throw Object.assign(new Error(`Can't arm ${st.name}: ${b.sym} book stale, ${Math.round(b.age_ms)} ms behind the feed${b.frozen ? ` (gap at seq ${b.frozen_seq})` : ''}${tail}`), { status: 409 });
    }
  }
  if (enabled !== undefined) {
    st.enabled = Boolean(enabled);
    st.status = st.enabled ? 'armed' : 'off';
    st.halt = null;
    st.haltStreak = 0;
  }
  return publicStrategies();
}

// The pre-trade check on arming: a strategy will not start quoting a book that
// is already stale or frozen in the current session.
function staleBookFor(st) {
  if (!state.latest || !state.deploy || state.latest.run_id !== undefined && String(state.latest.run_id) !== state.deploy.runId) return null;
  const bad = (state.latest.symbols || []).filter((s) => st.symbols.includes(s.sym) && s.stale);
  return bad.sort((x, y) => y.age_ms - x.age_ms)[0] || null;
}

function publicStrategies() {
  return strategies.map(({ haltStreak: _haltStreak, ...rest }) => rest);
}

function onCapture(ev) {
  if (!state.deploy || String(ev.run_id) !== String(state.deploy.runId)) return;
  state.deploy.capture = { artifact: ev.artifact || null, url: ev.artifact_url || null };
  state.deploy.status = 'complete';
  if (state.incident && state.incident.runId === state.deploy.runId) {
    state.incident.capture = state.deploy.capture;
    if (state.incident.page && state.incident.paged) followUpWithCapture(state.incident);
  }
}

async function ingest(ev) {
  if (!ev || typeof ev !== 'object') throw Object.assign(new Error('expected a JSON object'), { status: 400 });
  if (replay && ['deploy', 'snapshot', 'final'].includes(ev.type)) stopReplay();
  if (ev.type === 'deploy') onDeploy(ev);
  else if (ev.type === 'snapshot' || ev.type === 'final') onSnapshot(ev);
  else if (ev.type === 'capture') onCapture(ev);
  else throw Object.assign(new Error(`unknown event type ${ev.type}`), { status: 400 });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Monitor and on-call page

function openIncident() {
  return state.incident && state.incident.runId === (state.deploy && state.deploy.runId) ? state.incident : null;
}

function compareUrl(deploy) {
  if (!deploy || !deploy.sha) return null;
  return deploy.previousSha
    ? `https://github.com/${CONFIG.repo}/compare/${deploy.previousSha}...${deploy.sha}`
    : `https://github.com/${CONFIG.repo}/commit/${deploy.sha}`;
}

function buildPage(incident) {
  const d = state.deploy || {};
  const stale = incident.staleSymbols
    .map((s) => `${s.sym} (age ${Math.round(s.age_ms)} ms, ${s.frozen ? `frozen at seq ${s.frozen_seq}, ${s.blocked} updates blocked` : 'no update'})`)
    .join('; ');
  const lines = (incident.lines || [])
    .map((l) => `line ${l.line}: ${l.packets} packets, ${l.gaps} gaps, ${l.recovered} recovered, ${l.recovery_rejected} recovery packets rejected`)
    .join('; ');
  const channel = oncallConfig().slackChannel;
  const st = incident.strategy;
  return [
    st
      ? (st.armRejected
        ? `PAGE ${incident.id}: a trader tried to arm strategy ${st.name} (size ${st.size}) and it was rejected in the strategy console with "Can't arm ${st.name}: ${st.reason}". Root cause is on the feed handler (${CONFIG.repo}).`
        : `PAGE ${incident.id}: strategy ${st.name} halted on ${st.reason}. Its stale-data guard pulled all quotes (size ${st.size}). Root cause is on the feed handler (${CONFIG.repo}).`)
      : `PAGE ${incident.id}: book freshness monitor: ${leadLine(incident)} on the feed handler (${CONFIG.repo}). ${strategies.filter((x) => x.pagesOnCall).map((x) => x.name).join(', ')} quote${strategies.filter((x) => x.pagesOnCall).length === 1 ? 's' : ''} off that book. Root cause is on the feed handler.`,
    '',
    `Monitor: ${incident.staleSymbols.length} symbol(s) over the ${CONFIG.staleMs} ms book freshness limit for ${CONFIG.alertAfter}+ consecutive snapshots: ${stale}.`,
    `Feed arbitration: ${incident.unrecovered} sequence(s) unrecovered; ${lines}. Waiting for seq ${incident.waitingFor || 'none'}. Hot-path processing p99 ${incident.procP99Ns || 'n/a'} ns.`,
    `Deploy: feed-handler ${d.version} (${short(d.sha)}${d.subject ? ` "${d.subject}"` : ''}), started ${d.startedAt}; previous deployment ${short(d.previousSha) || 'unknown'}. Diff: ${compareUrl(d) || 'n/a'}. Run: ${d.runUrl || 'n/a'}.`,
    `Packet capture: artifact market-capture-${d.version}-${d.runId} on that run (uploaded when the session ends; gh run download ${d.runId} -R ${CONFIG.repo} -n market-capture-${d.version}-${d.runId}).`,
    `Dashboard: ${CONFIG.dashboardUrl}/jump-trading-ops`,
    '',
    'You are the feed handler on-call. Follow docs/feed-oncall.md in the repo:',
    `1. Open a SEV in Slack${channel ? ` (${channel})` : ''}: symptom, affected symbols, and that it started with this deploy. Keep the thread updated.`,
    '2. Tie it to the deploy: read the commits between the previous and the deployed SHA (include/t2t, src).',
    '3. Reproduce from the captured packets: build t2t_replay_capture at the deployed SHA and at the previous SHA and replay the capture on both; report unrecovered gaps, rejected recovery packets and frozen books for each.',
    `4. Fix it on a branch, add failover regression coverage (line A loss recovered from line B) to tests/test_arbiter.cpp, confirm the same capture replays clean, run ctest, and open a fix PR against main whose title ends with (${incident.id}) and that links the SEV. Post the PR in the SEV thread. Merging it (squash) redeploys the feed handler.`,
    `5. Verify in the UI (docs/feed-oncall.md, "Verify in the strategy console"): run scripts/console.sh on the capture at the deployed SHA and record ${st ? st.name : 'the strategy'} failing to arm / halting on the stale book, then on your fix branch record the same capture with every book fresh and the strategy armed and quoting. Post both recordings in the SEV thread and on the fix PR.`,
    'Do not change t2t_bench, bench.yml or tick-to-trade p99: that belongs to Latency Bot. Real measurements only.',
    `This is the first occurrence of this incident (docs/feed-oncall.md, "Each page is a new incident"): in Slack and on the PR, do not mention other PAGE ids, earlier SEV threads, earlier or closed fix PRs, or "demo reset" commits, and open a new fix PR for ${incident.id} from main.`,
  ].join('\n');
}

function buildAlertCard(incident) {
  const d = state.deploy || {};
  const top = incident.staleSymbols.slice(0, 4)
    .map((s) => `${s.sym} ${Math.round(s.age_ms)} ms${s.frozen ? ` (gap at seq ${s.frozen_seq})` : ''}`).join(', ');
  const lineB = (incident.lines || []).find((l) => l.line === 'B') || {};
  const alertData = {
    verticalLabel: incident.linkedTo ? 'Linked Alert · Strategy Arm Rejected' : (incident.strategy ? 'Strategy Halted · Stale Market Data' : 'Stale Market Data'),
    issueTitle: incident.linkedTo
      ? `StrategyArmRejected: Can't arm ${incident.strategy.name} — LINKED to open SEV ${incident.linkedTo.id} (stale ${incident.strategy.sym} book, already under investigation)`
      : incident.strategy
      ? (incident.strategy.armRejected
        ? `StrategyArmRejected: Can't arm ${incident.strategy.name} — ${incident.strategy.reason}`
        : `StrategyHalted: ${incident.strategy.name} pulled quotes — ${incident.strategy.reason}`)
      : `StaleOrderBook: ${leadLine(incident)}`,
    level: 'critical',
    culprit: 'src/feed_session.cpp — FeedSession::apply',
    errorType: 'StaleOrderBook',
    errorValue: `${top}${incident.staleSymbols.length > 4 ? ` +${incident.staleSymbols.length - 4} more` : ''}
`
      + `${incident.unrecovered} sequence(s) unrecovered · line B: ${lineB.recovered || 0} recovered, ${lineB.recovery_rejected || 0} recovery packets rejected`,
    release: `feed-handler@${d.version} (${short(d.sha)})`,
    environment: 'prod',
    service: 'feed-handler',
    slackMemberId: process.env.JUMP_ONCALL_SLACK_MEMBER_ID || DEFAULT_ONCALL_SLACK_MEMBER_ID,
    omitDatadogLink: true,
  };
  const blocks = slack.buildAlertBlocks(alertData);
  if (incident.linkedTo) {
    const l = incident.linkedTo;
    blocks.splice(1, 0, {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:link: *Linked to open SEV ${l.id}: same root cause.* ${incident.strategy.name} was rejected because the ${incident.strategy.sym} book is stale `
          + `(${incident.strategy.reason.replace(/^stale market data: \S+ book /, '')}), the issue in ${l.permalink ? `<${l.permalink}|${l.id}: ${l.title}>` : `${l.id}: ${l.title}`}. `
          + 'Feed On-call Bot is already investigating it in that thread; this alert adds the trading impact.',
      },
    });
  }
  for (const b of blocks) {
    for (const f of b.fields || []) f.text = f.text.replace('Devin AI (auto-investigating)', 'Feed On-call Bot (auto-investigating)');
  }
  const actions = [
    { type: 'button', text: { type: 'plain_text', text: ':chart_with_upwards_trend: View dashboard', emoji: true }, url: `${CONFIG.dashboardUrl}/jump-trading-ops` },
    d.runUrl && { type: 'button', text: { type: 'plain_text', text: ':rocket: View deploy run', emoji: true }, url: d.runUrl },
    compareUrl(d) && { type: 'button', text: { type: 'plain_text', text: ':mag: View deploy diff', emoji: true }, url: compareUrl(d) },
  ].filter(Boolean);
  blocks.splice(blocks.length - 1, 0, { type: 'actions', elements: actions });
  return { text: slack.buildAlertText(alertData), blocks };
}

// Posts the Automated Alerts card the on-call Bot works the SEV under.
async function postAlertCard(incident) {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = oncallConfig().slackChannelId;
  if (!token || !channel) return null;
  const { text, blocks } = buildAlertCard(incident);
  await slack.joinChannel(token, channel).catch(() => {});
  const ts = await slack.postMessage(token, channel, text, blocks);
  if (!ts) return null;
  let permalink = null;
  try {
    const { data } = await axios.get('https://slack.com/api/chat.getPermalink', {
      params: { channel, message_ts: ts }, headers: { Authorization: `Bearer ${token}` }, timeout: 5000,
    });
    permalink = data.permalink || null;
  } catch { /* permalink is optional */ }
  return { channel, ts, permalink };
}

async function sendPage(message) {
  const cfg = oncallConfig();
  if (!cfg.configured) return null;
  return pageBot({
    botId: cfg.botId,
    webhookUrl: cfg.webhookUrl,
    webhookSecret: process.env.JUMP_ONCALL_WEBHOOK_SECRET || undefined,
    bearerSecret: true,
    message,
    context: { demo: 'jump-trading-ops', repo: CONFIG.repo },
  });
}

// "AMD book 881 ms behind the feed (gap at seq 102430) +23 more books over the 50 ms limit"
function leadLine(incident) {
  const watched = new Set(strategies.filter((x) => x.pagesOnCall).flatMap((x) => x.symbols));
  const syms = incident.staleSymbols;
  const lead = syms.find((x) => watched.has(x.sym)) || syms[0];
  if (!lead) return 'no stale books';
  const rest = syms.length - 1;
  return `${lead.sym} book ${Math.round(lead.age_ms)} ms behind the feed${lead.frozen ? ` (gap at seq ${lead.frozen_seq})` : ''}`
    + `${rest ? ` +${rest} more book${rest === 1 ? '' : 's'} over the ${CONFIG.staleMs} ms limit` : ''}`;
}

// A rejected arm while a SEV for the same stale book is open: a second alert
// that says it is linked, a note in the SEV's thread pointing back at it, and
// a page telling the Bot to tie the two together instead of starting over.
function raiseLinkedAlert(primary, st) {
  const snap = state.latest;
  const point = summarize(snap);
  const symbols = (snap.symbols || []).filter((x) => x.stale).sort((a, b) => b.age_ms - a.age_ms);
  const linked = {
    id: `PAGE-${Date.now().toString(36).toUpperCase()}`,
    runId: state.deploy.runId,
    status: 'paging',
    linkedTo: { id: primary.id, title: `Stale market data: ${leadLine(primary)}`, permalink: primary.slack && primary.slack.permalink, channel: primary.slack && primary.slack.channel, ts: primary.slack && primary.slack.ts },
    strategy: { id: st.id, name: st.name, size: st.size, ...st.halt },
    firedAt: new Date().toISOString(),
    feedMs: snap.feed_ms,
    staleSymbols: symbols,
    unrecovered: point.unrecovered,
    lines: snap.lines,
    slack: null,
    paged: null,
  };
  primary.linked = linked;
  logger.warn('Jump trading ops: arm rejected on an open SEV — linked alert', { id: linked.id, linkedTo: primary.id });
  postAlertCard(linked)
    .catch((err) => { logger.warn('Jump trading ops: linked alert card failed', { error: err.message }); return null; })
    .then(async (card) => {
      linked.slack = card;
      const token = process.env.SLACK_BOT_TOKEN;
      if (card && token && primary.slack && primary.slack.ts) {
        await postThreadReply(token, primary.slack.channel, primary.slack.ts,
          `:link: *Linked alert ${linked.id}:* a trader's arm of ${st.name} was just rejected on this stale ${st.halt.sym} book. Same root cause, now with trading impact: ${card.permalink ? `<${card.permalink}|${linked.id}>` : linked.id}.`)
          .catch((err) => logger.warn('Jump trading ops: linked note failed', { error: err.message }));
      }
      linked.page = [
        `PAGE ${linked.id}: LINKED to your open SEV ${primary.id} (${linked.linkedTo.title}). A trader tried to arm ${st.name} (size ${st.size}) and the strategy console rejected it: "Can't arm ${st.name}: ${st.halt.reason}".`,
        `This is the same stale ${st.halt.sym} book you are already investigating under ${primary.id}${primary.slack ? ` (thread: ${primary.slack.permalink || primary.slack.ts}, channel ${primary.slack.channel}, thread_ts ${primary.slack.ts})` : ''}. Do not start a second investigation.`,
        card ? `Reply in the new alert's thread (${card.permalink || card.ts}, channel ${card.channel}, thread_ts ${card.ts}): say plainly that it is linked to ${primary.id}, the same root cause (the ${st.halt.sym} book frozen${st.halt.frozenSeq ? ` at seq ${st.halt.frozenSeq}` : ''} on feed-handler ${state.deploy.version}), link the ${primary.id} thread and your fix PR if it is open, and say ${st.name} can be armed once the fix is deployed.` : 'Note the rejected arm in the SEV thread.',
        `Add the trading impact (${st.name} can't arm) to the ${primary.id} SEV thread and to your fix PR description.`,
      ].join('\n');
      return sendPage(linked.page);
    })
    .then((res) => {
      linked.paged = res;
      linked.status = res ? 'paged' : (oncallConfig().configured ? 'page_failed' : 'not_configured');
    })
    .catch((err) => {
      linked.status = 'page_failed';
      logger.warn('Jump trading ops: linked page failed', { error: err.message });
    });
  return linked;
}

async function postThreadReply(token, channel, threadTs, text) {
  const { data } = await axios.post('https://slack.com/api/chat.postMessage', { channel, thread_ts: threadTs, text }, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, timeout: 10000,
  });
  if (!data.ok) throw new Error(`Slack API error: ${data.error}`);
  return data.ts;
}

function raiseIncident(snap, point, strategy) {
  const symbols = (snap.symbols || []).filter((s) => s.stale);
  symbols.sort((a, b) => b.age_ms - a.age_ms);
  const incident = {
    id: `PAGE-${Date.now().toString(36).toUpperCase()}`,
    runId: state.deploy.runId,
    status: 'paging',
    strategy: strategy ? { id: strategy.id, name: strategy.name, size: strategy.size, ...strategy.halt } : null,
    firedAt: new Date().toISOString(),
    feedMs: snap.feed_ms,
    staleSymbols: symbols,
    unrecovered: point.unrecovered,
    waitingFor: snap.arbiter && snap.arbiter.waiting_for,
    procP99Ns: point.procP99Ns,
    lines: snap.lines,
    page: null,
    paged: null,
    capture: null,
    fixPr: null,
  };
  incident.page = buildPage(incident);
  state.incident = incident;
  logger.warn('Jump trading ops: stale books — paging on-call', { id: incident.id, stale: symbols.length });
  postAlertCard(incident)
    .catch((err) => { logger.warn('Jump trading ops: alert card failed', { error: err.message }); return null; })
    .then((card) => {
      incident.slack = card;
      if (card) {
        incident.page += `\n\nAlert card: ${card.permalink || `channel ${card.channel}, ts ${card.ts}`} (channel ${card.channel}, thread_ts ${card.ts}). Open the SEV as a reply in that thread and keep all updates there.`;
      }
      return sendPage(incident.page);
    })
    .then((res) => {
      incident.paged = res;
      incident.status = res ? 'paged' : (oncallConfig().configured ? 'page_failed' : 'not_configured');
      if (res) followUpWithCapture(incident);
    })
    .catch((err) => {
      incident.status = 'page_failed';
      logger.warn('Jump trading ops: page failed', { error: err.message });
    });
  return incident;
}

function followUpWithCapture(incident) {
  if (incident.captureSent || !incident.capture) return;
  incident.captureSent = true;
  const { artifact, url } = incident.capture;
  sendPage(`${incident.id} update: the market session ended and the packet capture is uploaded: ${artifact}${url ? ` (${url})` : ''}.`).catch(() => {});
}

// ---------------------------------------------------------------------------
// Fix PR tracking (read-only GitHub lookup) and deploy dispatch

function githubToken() {
  return process.env.JUMP_T2T_GITHUB_PAT || process.env.GITHUB_PAT || process.env.github_mcp_pat || process.env.GITHUB_TOKEN || '';
}

let prLookupAt = 0;
async function refreshFixPr() {
  const incident = state.incident;
  const token = githubToken();
  if (!incident || incident.fixPr || !token || Date.now() - prLookupAt < 15000) return;
  prLookupAt = Date.now();
  try {
    const { data } = await axios.get(`https://api.github.com/repos/${CONFIG.repo}/pulls`, {
      params: { state: 'all', sort: 'created', direction: 'desc', per_page: 10 },
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      timeout: 5000,
    });
    const pr = (data || []).find((p) => new Date(p.created_at) > new Date(incident.firedAt)
      && `${p.title}\n${p.body || ''}`.includes(incident.id));
    if (pr) {
      incident.fixPr = { number: pr.number, url: pr.html_url, title: pr.title, state: pr.merged_at ? 'merged' : pr.state };
    }
  } catch (err) {
    logger.debug('Jump trading ops: PR lookup failed', { error: err.message });
  }
}

async function dispatchDeploy(ref) {
  const release = CONFIG.releases.find((r) => r.ref === ref);
  if (!release) throw Object.assign(new Error('unknown release'), { status: 400 });
  const workflowUrl = `https://github.com/${CONFIG.repo}/actions/workflows/${CONFIG.workflow}`;
  const token = githubToken();
  if (!token) {
    throw Object.assign(new Error('No GitHub token on this host; run the workflow from GitHub Actions.'), { status: 503, workflowUrl });
  }
  if (Date.now() - state.lastDispatchAt < CONFIG.dispatchCooldownMs) {
    throw Object.assign(new Error('A deploy was just requested; wait for it to start.'), { status: 429, workflowUrl });
  }
  state.lastDispatchAt = Date.now();
  try {
    await axios.post(
      `https://api.github.com/repos/${CONFIG.repo}/actions/workflows/${CONFIG.workflow}/dispatches`,
      { ref: 'main', inputs: { release: release.ref, seconds: CONFIG.sessionSeconds, dashboard: CONFIG.dashboardUrl } },
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }, timeout: 10000 },
    );
  } catch (err) {
    state.lastDispatchAt = 0;
    throw err;
  }
  state.pendingDispatch = { release: release.ref, version: release.version, requestedAt: new Date().toISOString() };
  return { requested: release.ref, workflowUrl };
}

async function getState() {
  await refreshFixPr();
  const cfg = oncallConfig();
  return {
    config: {
      repo: CONFIG.repo,
      staleMs: CONFIG.staleMs,
      releases: CONFIG.releases,
      workflowUrl: `https://github.com/${CONFIG.repo}/actions/workflows/${CONFIG.workflow}`,
      canDispatch: Boolean(githubToken()),
      oncall: { configured: cfg.configured, slackChannel: cfg.slackChannel, slackChannelId: cfg.slackChannelId },
    },
    deploy: state.deploy && { ...state.deploy, compareUrl: compareUrl(state.deploy) },
    previousDeploy: state.previousDeploy,
    pendingDispatch: state.pendingDispatch,
    latest: state.latest,
    history: state.history,
    incident: state.incident,
    strategies: publicStrategies(),
    replay: replayStatus(),
  };
}

// ---------------------------------------------------------------------------
// Demo opening state: feed-handler v1.8.4 running since this morning. The host
// replays the snapshot stream a real v1.8.4 deploy-feed-handler run recorded
// (session.jsonl from its market-capture artifact). On boot it loops that
// session's healthy opening seconds and never pages. The presenter's Reset
// (?ops=1) plays on into the stretch where AMD's book froze: the book freshness
// monitor pages Feed On-call Bot on the stale AMD book, and a trader who then
// tries to arm the AMD market maker gets a rejection whose alert is linked to
// that SEV. A real deploy (e.g. Deploy main after the fix) takes over.

const REPLAY_FILE = path.join(__dirname, '..', 'fixtures', 'jump-trading-ops', 'v1.8.4-session.json');
const BREAK_LEAD = 4; // snapshots of healthy stream shown between the break starting and AMD's book freezing
let replay = null;

function loadReplay() {
  const rec = JSON.parse(fs.readFileSync(REPLAY_FILE, 'utf8'));
  const snaps = rec.snapshots.map((x) => ({ ...x, type: 'snapshot', run_id: rec.deploy.run_id, version: rec.deploy.version }));
  const amdStale = snaps.findIndex((x) => x.symbols.some((y) => y.sym === 'AMD' && y.stale));
  if (amdStale < BREAK_LEAD) throw new Error('replay has no healthy stretch before AMD goes stale');
  // After the break, loop the stretch after AMD froze and before any other
  // strategy's book goes stale, so AMD stays halted and the rest keep quoting.
  const otherSyms = STRATEGY_DEFAULTS.filter((x) => !x.pagesOnCall).flatMap((x) => x.symbols);
  let end = snaps.findIndex((x) => x.symbols.some((y) => otherSyms.includes(y.sym) && y.stale));
  if (end < 0) end = snaps.length;
  const loopFrom = amdStale + CONFIG.alertAfter;
  return { rec, snaps, amdStale, healthyTo: amdStale - 1, loopFrom, loopTo: Math.max(end - 1, loopFrom + 1) };
}

function stopReplay() {
  if (replay) clearTimeout(replay.timer);
  replay = null;
}

function replayTick() {
  if (!replay) return;
  const r = replay;
  const prev = r.snaps[r.i];
  if (r.phase === 'healthy') r.i = r.i >= r.healthyTo ? 0 : r.i + 1;
  else r.i = r.i >= r.loopTo ? r.loopFrom : r.i + 1;
  const next = r.snaps[r.i];
  const wait = next.feed_ms > prev.feed_ms ? next.feed_ms - prev.feed_ms : 500;
  r.timer = setTimeout(() => {
    if (replay !== r) return;
    onSnapshot({ ...r.snaps[r.i] });
    replayTick();
  }, Math.min(Math.max(wait, 100), 2000));
  if (r.timer.unref) r.timer.unref();
}

function breakReplay() {
  if (!replay || replay.phase !== 'healthy') return false;
  replay.phase = 'break';
  replay.i = replay.amdStale - BREAK_LEAD;
  return true;
}

function startReplay() {
  stopReplay();
  reset();
  let r;
  try {
    r = loadReplay();
  } catch (err) {
    logger.warn('Jump trading ops: replay unavailable', { error: err.message });
    return false;
  }
  onDeploy(r.rec.deploy);
  state.deploy.replay = true;
  state.deploy.startedAt = r.rec.deploy.deployed_at || morning();
  if (r.rec.capture) state.deploy.capture = { artifact: r.rec.capture.artifact, url: r.rec.capture.artifact_url || null };
  onSnapshot({ ...r.snaps[0] });
  replay = { ...r, phase: 'healthy', i: 0, timer: null };
  replayTick();
  return true;
}

// v1.8.4 "went out this morning": 06:12 New York time today.
function morning() {
  const d = new Date();
  const ny = new Date(d.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const offset = d.getTime() - ny.getTime();
  ny.setHours(6, 12, 0, 0);
  return new Date(ny.getTime() + offset).toISOString();
}

// Presenter Reset: re-plant the 1.8.4 regression on tick-to-trade main (reverts
// the last run's merged fix, so the Bot has to find and fix it again), then
// replay from the top straight into the break, so the monitor pages the Bot on
// the stale AMD book before the call starts.
async function resetDemo() {
  const replant = await dispatchReplant();
  if (!startReplay()) { reset(); return { ok: true, replay: false, replant }; }
  breakReplay();
  return { ok: true, replay: true, replant };
}

async function dispatchReplant() {
  const token = githubToken();
  if (!token) return 'no_token';
  try {
    await axios.post(
      `https://api.github.com/repos/${CONFIG.repo}/actions/workflows/${CONFIG.replantWorkflow}/dispatches`,
      { ref: 'main' },
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' }, timeout: 10000 },
    );
    return 'requested';
  } catch (err) {
    logger.warn('Jump trading ops: replant dispatch failed', { error: err.message });
    return 'failed';
  }
}

function replayStatus() {
  return replay ? { phase: replay.phase } : null;
}

if (process.env.NODE_ENV !== 'test' && process.env.JUMP_OPS_REPLAY !== 'off') startReplay();

module.exports = {
  buildAlertCard, CONFIG, reset, resetDemo, startReplay, stopReplay, breakReplay, replayStatus, setStrategy, ingest, authorizeIngest, verifyOidcToken, dispatchDeploy, getState, buildPage };
