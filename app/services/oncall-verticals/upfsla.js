const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');

const ROUTE = '/api/oncall/upfsla/probes';
const BUILD = 'ca0c0641';
const SLA = { rule: 'upf-user-plane-latency', metric: 'upf_packet_latency_p95_ms', thresholdMs: 10, breachWindows: 3, severity: 'major' };
const WINDOWS = 10;
const REPLAY_MS = 1500;

const SITES = [
  { site: 'CDMX-01', nodeId: 'upf-cdmx-01', region: 'centro', dc: 'Santa Fe' },
  { site: 'GDL-01', nodeId: 'upf-gdl-01', region: 'occidente', dc: 'Zapopan' },
  { site: 'MTY-01', nodeId: 'upf-mty-01', region: 'norte', dc: 'Apodaca' },
];

// Median per-window figures of the UPF busy-hour replay at build ca0c0641.
const PROFILES = {
  'hora-pico': {
    label: 'Hora pico (20:00–22:00)',
    sites: {
      'CDMX-01': { sessions: 9000, p50: 30.04, p95: 70.69, p99: 80.53, ulP95: 72.55, dlP95: 71.63, usPerPkt: 930.7 },
      'GDL-01': { sessions: 5000, p50: 14.08, p95: 24.81, p99: 28.30, ulP95: 24.91, dlP95: 24.82, usPerPkt: 333.9 },
      'MTY-01': { sessions: 4000, p50: 11.94, p95: 19.63, p99: 21.36, ulP95: 19.40, dlP95: 19.81, usPerPkt: 245.0 },
    },
  },
  valle: {
    label: 'Valle (03:00–05:00)',
    sites: {
      'CDMX-01': { sessions: 2100, p50: 3.02, p95: 3.64, p99: 3.86, ulP95: 3.63, dlP95: 3.61, usPerPkt: 6.1 },
      'GDL-01': { sessions: 1200, p50: 3.58, p95: 4.27, p99: 4.50, ulP95: 4.27, dlP95: 4.26, usPerPkt: 5.7 },
      'MTY-01': { sessions: 950, p50: 4.08, p95: 4.84, p99: 5.10, ulP95: 4.84, dlP95: 4.83, usPerPkt: 5.6 },
    },
  },
};

function requestError(message, field) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  err.status = 400;
  err.field = field;
  return err;
}

const round = (v) => Math.round(v * 100) / 100;
const jitter = (v) => round(v * (0.96 + Math.random() * 0.08));

function replaySite(base, startTs) {
  return Array.from({ length: WINDOWS }, (_, i) => ({
    ts: startTs + i,
    sessions: base.sessions,
    packets: Math.round(base.sessions * 1.6),
    p50Ms: jitter(base.p50),
    p95Ms: jitter(base.p95),
    p99Ms: jitter(base.p99),
    ulP95Ms: jitter(base.ulP95),
    dlP95Ms: jitter(base.dlP95),
    usPerPkt: jitter(base.usPerPkt),
    dropRatio: 0,
  }));
}

let alarmSeq = 48211;

async function runProbe(body = {}, { replayMs = REPLAY_MS } = {}) {
  const started = Date.now();
  const profileId = String(body.profile == null ? '' : body.profile).trim().toLowerCase();
  if (!Object.hasOwn(PROFILES, profileId)) throw requestError('Selecciona un perfil de tráfico.', 'profile');
  const profile = PROFILES[profileId];
  if (replayMs > 0) await new Promise((r) => setTimeout(r, replayMs));
  const startTs = Math.floor(Date.now() / 1000) - WINDOWS;
  const alarms = [];
  const sites = SITES.map((s) => {
    const windows = replaySite(profile.sites[s.site], startTs);
    const p95s = windows.map((w) => w.p95Ms).sort((a, b) => a - b);
    const p95 = p95s[Math.floor(p95s.length / 2)];
    const breach = windows.slice(0, SLA.breachWindows).every((w) => w.p95Ms > SLA.thresholdMs);
    if (breach) {
      const w = windows[SLA.breachWindows - 1];
      alarms.push({ id: `ALM-${alarmSeq++}`, rule: SLA.rule, site: s.site, nodeId: s.nodeId, severity: SLA.severity, metric: SLA.metric, value: w.p95Ms, threshold: SLA.thresholdMs, raisedAt: w.ts, state: 'active' });
    }
    return { ...s, p95Ms: p95, status: breach ? 'breach' : 'ok', windows };
  });
  const tags = [`route:${ROUTE}`, `profile:${profileId}`];
  incrementMetric(alarms.length ? 'upfsla.probe.breach' : 'upfsla.probe.ok', tags);
  recordTiming('upfsla.probe.duration', Date.now() - started, tags);
  const log = alarms.length ? logger.warn : logger.info;
  log.call(logger, 'UPF busy-hour probe', { route: ROUTE, profile: profileId, build: BUILD, breached: alarms.map((a) => `${a.site}=${a.value}ms`) });
  return { success: true, profile: profileId, profileLabel: profile.label, build: BUILD, sla: SLA, sites, alarms };
}

module.exports = { runProbe, PROFILES, SITES, SLA };
