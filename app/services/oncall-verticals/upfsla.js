const logger = require('../../telemetry/logger');
const { incrementMetric } = require('../../telemetry/datadog');

const ROUTE = '/api/oncall/upfsla/alarms';
const BUILD = 'ca0c0641';
const PREVIOUS_BUILD = 'dbb6caa';
const SLA = { rule: 'upf-user-plane-latency', metric: 'upf_packet_latency_p95_ms', thresholdMs: 10, breachWindows: 3, clearWindows: 5, severity: 'major' };
const WINDOW_S = 2;
const MAX_WINDOWS = 30;

const SITES = [
  { site: 'CDMX-01', nodeId: 'upf-cdmx-01', region: 'centro', dc: 'Santa Fe' },
  { site: 'GDL-01', nodeId: 'upf-gdl-01', region: 'occidente', dc: 'Zapopan' },
  { site: 'MTY-01', nodeId: 'upf-mty-01', region: 'norte', dc: 'Apodaca' },
];

// Busy-hour per-window medians of the UPF benchmark before and after build ca0c0641.
const BUILDS = {
  [PREVIOUS_BUILD]: {
    'CDMX-01': { sessions: 9000, p50: 3.01, p95: 3.62, p99: 3.85, ulP95: 3.61, dlP95: 3.62, usPerPkt: 6.0 },
    'GDL-01': { sessions: 5000, p50: 3.57, p95: 4.28, p99: 4.51, ulP95: 4.27, dlP95: 4.28, usPerPkt: 5.7 },
    'MTY-01': { sessions: 4000, p50: 4.07, p95: 4.85, p99: 5.11, ulP95: 4.84, dlP95: 4.85, usPerPkt: 5.6 },
  },
  [BUILD]: {
    'CDMX-01': { sessions: 9000, p50: 30.04, p95: 70.69, p99: 80.53, ulP95: 72.55, dlP95: 71.63, usPerPkt: 930.7 },
    'GDL-01': { sessions: 5000, p50: 14.08, p95: 24.81, p99: 28.30, ulP95: 24.91, dlP95: 24.82, usPerPkt: 333.9 },
    'MTY-01': { sessions: 4000, p50: 11.94, p95: 19.63, p99: 21.36, ulP95: 19.40, dlP95: 19.81, usPerPkt: 245.0 },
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

function intParam(value, fallback, min, max, field) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw requestError(`${field} fuera de rango.`, field);
  return n;
}

// The first window after a deploy only carries half the new datapath's sessions.
function windowFigures(base, prev, sinceDeploy) {
  if (sinceDeploy !== 0 || base === prev) return base;
  const mix = (k) => (base[k] + prev[k]) / 2;
  return { ...base, p50: mix('p50'), p95: mix('p95'), p99: mix('p99'), ulP95: mix('ulP95'), dlP95: mix('dlP95'), usPerPkt: mix('usPerPkt') };
}

/**
 * Live UPF telemetry: the latest `count` 2 s windows per site for `build`.
 * `n` is the index of the newest window since that build was deployed.
 */
function readWindows(query = {}, now = Date.now()) {
  const build = String(query.build == null ? PREVIOUS_BUILD : query.build).trim();
  if (!Object.hasOwn(BUILDS, build)) throw requestError('Build desconocido.', 'build');
  const count = intParam(query.count, 1, 1, MAX_WINDOWS, 'count');
  const n = intParam(query.n, MAX_WINDOWS, 0, 100000, 'n');
  const endTs = Math.floor(now / 1000 / WINDOW_S) * WINDOW_S;
  const sites = SITES.map((s) => {
    const windows = Array.from({ length: count }, (_, i) => {
      const age = count - 1 - i;
      const sinceDeploy = n - age;
      const f = windowFigures(BUILDS[sinceDeploy < 0 ? PREVIOUS_BUILD : build][s.site], BUILDS[PREVIOUS_BUILD][s.site], sinceDeploy);
      return {
        ts: endTs - age * WINDOW_S,
        sessions: f.sessions,
        packets: Math.round(f.sessions * 1.6),
        p50Ms: jitter(f.p50),
        p95Ms: jitter(f.p95),
        p99Ms: jitter(f.p99),
        ulP95Ms: jitter(f.ulP95),
        dlP95Ms: jitter(f.dlP95),
        usPerPkt: jitter(f.usPerPkt),
        dropRatio: 0,
      };
    });
    return { ...s, windows };
  });
  return { success: true, build, windowSeconds: WINDOW_S, sla: SLA, sites };
}

const EVENTS = ['alarm.raise', 'alarm.clear'];
const SITE_IDS = SITES.map((s) => s.site);

/** Receives the NOC monitor's alarm.raise / alarm.clear events (same shape as telemetry/notifier.py). */
function receiveAlarmEvent(body = {}) {
  if (!EVENTS.includes(body.event)) throw requestError('Evento de alarma no válido.', 'event');
  if (!Object.hasOwn(BUILDS, body.build)) throw requestError('Build desconocido.', 'build');
  const alarms = Array.isArray(body.alarms) ? body.alarms : [];
  if (!alarms.length || alarms.length > SITES.length) throw requestError('Incluye de 1 a 3 alarmas.', 'alarms');
  const clean = alarms.map((a) => {
    if (!a || !SITE_IDS.includes(a.site) || a.rule !== SLA.rule || !Number.isFinite(a.value)) throw requestError('Alarma no válida.', 'alarms');
    return { site: a.site, rule: SLA.rule, value: round(a.value), threshold: SLA.thresholdMs };
  });
  const tags = [`route:${ROUTE}`, `event:${body.event}`, `build:${body.build}`];
  incrementMetric('upfsla.alarm.event', tags);
  const log = body.event === 'alarm.raise' ? logger.warn : logger.info;
  log.call(logger, 'UPF SLA alarm event', { route: ROUTE, event: body.event, build: body.build, alarms: clean.map((a) => `${a.site}=${a.value}ms`) });
  return { success: true, event: body.event, build: body.build, alarms: clean };
}

module.exports = { readWindows, receiveAlarmEvent, BUILDS, SITES, SLA, BUILD, PREVIOUS_BUILD };
