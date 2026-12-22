/* global setImmediate */

const initSqlJs = require('sql.js');
const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const data = require('./eaee7436-data');

/**
 * Kestrel Freight charterer portal (copy of COG-GTM/kestrel-freight ops
 * dashboard), page app/public/verticals/eaee7436.html. The fleet registry is
 * one multi-tenant SQLite table (sql.js, in memory); every portal query is
 * scoped to the signed-in charterer. The database activity monitor raises a
 * SEC-HIGH alert + Devin session when a portal query returns rows that belong
 * to another charterer.
 */
const CUSTOMER = 'eaee7436';
const API_BASE = `/api/${CUSTOMER}`;
const SEARCH_ROUTE = `${API_BASE}/vessels/search`;
const SERVICE = 'kestrel-charterer-portal';
const FIX_REPO = 'COG-GTM/event-driven-devin';
const ALERT_COOLDOWN_MS = 60 * 1000;
const AUDIT_SIZE = 25;
const ref = (prefix) => `${prefix}-${uuidv4().slice(0, 8).toUpperCase()}`;

const REMEDIATION_DIRECTIVE = `*Repository to investigate and fix:* \`${FIX_REPO}\`

The database activity monitor on the Kestrel Freight charterer portal (vertical \`${CUSTOMER}\`, served at \`/kestrel-freight\`) saw a portal query return rows that belong to other charterers. Treat this as a real SQL injection (CWE-89) / cross-tenant data exposure incident and respond end to end:

*1. Reproduce and confirm.* Run the app (\`PORT=3100 node app/server.js\`) and send \`POST ${SEARCH_ROUTE}\` with \`{"q": "' OR '1'='1' --"}\` (also try \`{"q": "' UNION SELECT 0, email, full_name, role, 0, mfa, charterer_id, 0, password_hash FROM portal_users --"}\`). Confirm the signed-in Meridian Bulk Corp user receives other charterers' vessels, daily hire rates and portal accounts. \`GET ${API_BASE}/monitor\` shows the audited SQL statement.
*2. Root cause.* Read \`app/services/verticals/${CUSTOMER}.js\` and use \`git log\` / \`git blame\` to find how the query is built.
*3. Blast radius.* From the audit trail (\`GET ${API_BASE}/monitor\`) list which charterers, fields and accounts were exposed.
*4. Audit every query* in \`app/services/verticals/${CUSTOMER}.js\` (vessel search and the voyages status filter) for the same pattern and fix all of them, not just the search.
*5. Fix* with bound parameters through the existing \`query(sql, params)\` helper so user input never becomes SQL, and keep every query scoped to the caller's charterer. Do not weaken the seed data or the activity monitor.
*6. Regression test.* Add tests proving both payloads return no rows from other charterers and no portal accounts. Run \`npx jest tests/${CUSTOMER}-kestrel-freight.test.js --runInBand\` and \`npm run lint\`.
*7. Before / after evidence.* Screenshot the Fleet registry on \`/kestrel-freight?ops=1\` with the tenant-bypass payload before the fix (other charterers' vessels, Security view EXPOSED) and after (no rows, Security view BLOCKED with a parameterised statement). Put both in the PR description.
*8. Open a PR against \`main\`*, then stop. Never merge: the hosted page keeps the planted vulnerability so the demo can be re-run.
*9. Post an incident summary in this alert's Slack thread:* timeline, impact, root cause, fix, PR link, and follow-ups (rotate exposed portal credentials, notify affected charterers). Note that the same SQL injection pattern (SEC-1) exists in \`COG-GTM/kestrel-freight\` \`services/voyage-api\` \`VoyageService.SearchVesselsAsync\` as a follow-up; do not change that repository.`;

const chartererName = (id) => (data.CHARTERERS.find((c) => c.id === id) || {}).name || id;
const KNOWN_CHARTERERS = new Set(data.CHARTERERS.flatMap((c) => [c.id, c.name]));

function seed(SQL) {
  const db = new SQL.Database();
  db.run(`CREATE TABLE charterers (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE vessels (id INTEGER PRIMARY KEY, imo TEXT, name TEXT, vessel_class TEXT, dwt INTEGER, flag TEXT,
      charterer_id TEXT REFERENCES charterers(id), daily_hire_usd INTEGER, position TEXT, status TEXT);
    CREATE TABLE voyages (voyage_code TEXT PRIMARY KEY, vessel_id INTEGER REFERENCES vessels(id), charterer_id TEXT,
      cargo_type TEXT, cargo_tonnes INTEGER, status TEXT, departure_utc TEXT, eta_utc TEXT, route TEXT, berth_hours INTEGER);
    CREATE TABLE portal_users (id TEXT PRIMARY KEY, email TEXT, full_name TEXT, role TEXT, charterer_id TEXT,
      mfa TEXT, password_hash TEXT, last_login_ip TEXT);`);
  data.CHARTERERS.forEach((c) => db.run('INSERT INTO charterers VALUES (?, ?)', [c.id, c.name]));
  data.VESSELS.forEach((v) => db.run('INSERT INTO vessels VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [v.id, v.imo, v.name, v.vesselClass, v.dwt, v.flag, v.chartererId, v.dailyHireUsd, v.position, v.status]));
  data.VOYAGES.forEach((v) => db.run('INSERT INTO voyages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [v.voyageCode, v.vesselId, v.chartererId, v.cargoType, v.cargoTonnes, v.status, v.departureUtc, v.etaUtc, v.route.join(','), v.berthHours]));
  data.PORTAL_USERS.forEach((u) => db.run('INSERT INTO portal_users VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [u.id, u.email, u.fullName, u.role, u.chartererId, u.mfa, u.passwordHash, u.lastLoginIp]));
  return db;
}

const ready = initSqlJs().then(seed);
ready.catch((error) => logger.error('Kestrel portal database failed to initialise', { service: SERVICE, error: error.message }));
const audit = [];
let lastAlert = null;
let lastDispatchAt = 0;

/** Runs one statement with optional bound parameters and records it in the database audit trail. */
async function query(sql, params = []) {
  const db = await ready;
  const stmt = db.prepare(sql);
  const rows = [];
  try {
    stmt.bind(params);
    while (stmt.step()) rows.push(stmt.getAsObject());
  } finally {
    stmt.free();
  }
  return rows;
}

function recordAudit(entry) {
  audit.unshift({ at: new Date().toISOString(), ...entry });
  audit.length = Math.min(audit.length, AUDIT_SIZE);
}

function caller() {
  return { ...data.PORTAL_USER, chartererName: chartererName(data.PORTAL_USER.chartererId) };
}

function fireExposureAlert(entry, identity, alerts) {
  const exposed = entry.exposedCharterers.join(', ');
  const title = `SEC-HIGH: Cross-tenant data exposure on ${entry.route}. `
    + `${entry.crossTenantRows} rows owned by other charterers (${exposed}) returned to ${entry.chartererName}.`;
  const now = Date.now();
  if (!alerts) {
    lastAlert = { at: new Date(now).toISOString(), title, raised: false, reason: 'suppressed' };
    return;
  }
  if (now - lastDispatchAt < ALERT_COOLDOWN_MS) {
    logger.info('Kestrel portal exposure joined the open alert', { requestId: entry.requestId, service: SERVICE });
    return;
  }
  lastDispatchAt = now;
  lastAlert = { at: new Date(now).toISOString(), title, raised: true, requestId: entry.requestId };

  logger.warn('Kestrel portal returned cross-tenant rows — raising security alert', {
    requestId: entry.requestId, service: SERVICE, route: entry.route, sessionId: data.PORTAL_USER.sessionId,
    crossTenantRows: entry.crossTenantRows, exposedCharterers: entry.exposedCharterers,
  });
  Sentry.captureException(new Error(title), {
    tags: { route: entry.route, service: SERVICE, alert_path: 'instant', cwe: 'CWE-89' },
    extra: { requestId: entry.requestId, sql: entry.sql, crossTenantRows: entry.crossTenantRows },
  });

  setImmediate(() => createSessionAndAlert({
    issueTitle: title,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: `app/services/verticals/${CUSTOMER}.js — searchVessels`,
    errorType: 'SqlInjection',
    errorValue: title,
    devinUserId: identity.devinUserId,
    devinEmail: identity.devinEmail,
    devinOrgId: identity.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Kestrel Freight — Security',
    title: 'Kestrel Freight: SQL injection / cross-tenant exposure',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: CUSTOMER,
    repos: [FIX_REPO],
    skipVulnerablePr: true,
    tags: [
      { key: 'route', value: entry.route },
      { key: 'service', value: SERVICE },
      { key: 'cwe', value: 'CWE-89' },
      { key: 'alert_path', value: 'instant' },
      { key: 'session_id', value: data.PORTAL_USER.sessionId },
      { key: 'source_ip', value: data.PORTAL_USER.ip },
      { key: 'cross_tenant_rows', value: String(entry.crossTenantRows) },
    ],
    extra: { requestId: entry.requestId, sql: entry.sql, exposedCharterers: entry.exposedCharterers },
    level: 'error',
    platform: 'node',
    firstSeen: lastAlert.at,
    lastSeen: lastAlert.at,
    count: '1',
    shortId: '',
  }).then((result) => {
    if (!result && lastAlert && lastAlert.requestId === entry.requestId) {
      lastAlert = { ...lastAlert, raised: false, reason: 'not delivered' };
    }
  }).catch((error) => {
    logger.error('Failed to raise Kestrel portal security alert', { error: error.message, requestId: entry.requestId });
  }));
}

/** Database activity monitor: flags any portal result row owned by another charterer. */
function inspect(route, sql, params, rows, identity, alerts) {
  const me = caller();
  const foreign = rows.filter((row) => row.charterer !== me.chartererName);
  const entry = {
    requestId: ref('KF'),
    route,
    sql,
    params,
    rowCount: rows.length,
    crossTenantRows: foreign.length,
    exposedCharterers: [...new Set(foreign.map((row) => (KNOWN_CHARTERERS.has(String(row.charterer)) ? chartererName(String(row.charterer)) : 'unlisted')))],
    chartererName: me.chartererName,
  };
  recordAudit(entry);
  incrementMetric('kestrel_portal.query', { route, cross_tenant: foreign.length ? 'true' : 'false' });
  if (foreign.length) fireExposureAlert(entry, identity, alerts);
  return entry;
}

function toVessel(row) {
  return {
    id: row.id, imo: row.imo, name: row.name, vesselClass: row.vessel_class, dwt: row.dwt, flag: row.flag,
    charterer: row.charterer, dailyHireUsd: row.daily_hire_usd, position: row.position,
  };
}

async function searchVessels(input = {}, { alerts = true } = {}) {
  const me = caller();
  const q = typeof input.q === 'string' ? input.q.slice(0, 200) : '';
  const sql = 'SELECT v.id, v.imo, v.name, v.vessel_class, v.dwt, v.flag, c.name AS charterer, v.daily_hire_usd, v.position '
    + 'FROM vessels v JOIN charterers c ON c.id = v.charterer_id '
    + `WHERE v.charterer_id = '${me.chartererId}' AND v.name LIKE '%${q}%' ORDER BY v.name`;
  let rows;
  try {
    rows = await query(sql);
  } catch (error) {
    logger.warn('Kestrel portal vessel search failed', { service: SERVICE, error: error.message });
    const err = new Error('Search could not be completed.');
    err.statusCode = 400;
    err.code = 'SEARCH_FAILED';
    throw err;
  }
  const entry = inspect(SEARCH_ROUTE, sql, [], rows, input, alerts);
  return { success: true, requestId: entry.requestId, query: q, vessels: rows.map(toVessel) };
}

async function listVoyages(input = {}, { alerts = true } = {}) {
  const me = caller();
  const status = typeof input.status === 'string' ? input.status.slice(0, 120) : 'All';
  const sql = 'SELECT y.voyage_code, s.name AS vessel, s.vessel_class, y.cargo_type, y.cargo_tonnes, y.route, y.berth_hours, '
    + 'y.status, y.departure_utc, y.eta_utc, c.name AS charterer '
    + 'FROM voyages y JOIN vessels s ON s.id = y.vessel_id JOIN charterers c ON c.id = y.charterer_id '
    + `WHERE y.charterer_id = '${me.chartererId}'`
    + (status && status !== 'All' ? ` AND y.status = '${status}'` : '')
    + ' ORDER BY y.departure_utc DESC';
  let rows;
  try {
    rows = await query(sql);
  } catch (error) {
    logger.warn('Kestrel portal voyages query failed', { service: SERVICE, error: error.message });
    const err = new Error('Voyages could not be loaded.');
    err.statusCode = 400;
    err.code = 'VOYAGES_FAILED';
    throw err;
  }
  inspect(`${API_BASE}/voyages`, sql, [], rows, input, alerts);
  return {
    success: true,
    voyages: rows.map((row) => ({
      voyageCode: row.voyage_code, vessel: row.vessel, vesselClass: row.vessel_class, cargoType: row.cargo_type,
      cargoTonnes: row.cargo_tonnes, route: String(row.route || '').split(',').filter(Boolean), berthHours: row.berth_hours,
      status: row.status, departureUtc: row.departure_utc, etaUtc: row.eta_utc, charterer: row.charterer,
    })),
  };
}

function estimateRate(input = {}) {
  const origin = String(input.originPort || '').trim().toUpperCase();
  const destination = String(input.destinationPort || '').trim().toUpperCase();
  const vesselClass = String(input.vesselClass || 'Panamax');
  const tonnes = Number(input.cargoTonnes);
  const lane = data.RATES.find((r) => r.origin === origin && r.destination === destination);
  const multiplier = data.VESSEL_CLASS_MULTIPLIER[vesselClass];
  if (!lane || !multiplier || !(tonnes > 0 && tonnes <= 1000000)) {
    const err = new Error(!lane ? `No published rate for ${origin || '?'} → ${destination || '?'}` : 'Invalid vessel class or cargo tonnes');
    err.statusCode = 400;
    err.code = 'INVALID_ESTIMATE';
    throw err;
  }
  const base = lane.baseRateUsdPerTonne * tonnes * multiplier;
  const bunker = base * lane.bunkerSurchargePct;
  const portFees = data.PORT_FEES_USD[origin] + data.PORT_FEES_USD[destination];
  const total = base + bunker + portFees;
  const round = (n) => Math.round(n * 100) / 100;
  return {
    success: true,
    estimate: {
      originPort: origin, destinationPort: destination, vesselClass, cargoTonnes: tonnes, distanceNm: lane.distanceNm,
      baseFreightUsd: round(base), bunkerSurchargeUsd: round(bunker), portFeesUsd: round(portFees),
      totalUsd: round(total), usdPerTonne: round(total / tonnes),
    },
  };
}

function getOverview() {
  const me = caller();
  const own = data.VOYAGES.filter((v) => v.chartererId === me.chartererId);
  const fleet = data.VESSELS.filter((v) => v.chartererId === me.chartererId);
  return {
    success: true,
    user: { name: me.name, email: me.email, role: me.role, charterer: me.chartererName },
    kpis: {
      activeVoyages: own.filter((v) => v.status !== 'Completed').length,
      tonnesInTransit: own.filter((v) => v.status === 'InTransit').reduce((s, v) => s + v.cargoTonnes, 0),
      vesselsOnCharter: fleet.length,
      avgDailyHireUsd: Math.round(fleet.reduce((s, v) => s + v.dailyHireUsd, 0) / Math.max(fleet.length, 1)),
    },
    ports: Object.entries(data.PORTS).map(([code, name]) => ({ code, name })),
    lanes: data.RATES.map((r) => ({ origin: r.origin, destination: r.destination, vesselClass: r.vesselClass })),
    vesselClasses: Object.keys(data.VESSEL_CLASS_MULTIPLIER),
  };
}

function getMonitor() {
  const last = audit.find((entry) => entry.route === SEARCH_ROUTE) || null;
  return {
    success: true,
    service: SERVICE,
    session: { sessionId: data.PORTAL_USER.sessionId, user: data.PORTAL_USER.email, sourceIp: data.PORTAL_USER.ip, charterer: caller().chartererName },
    lastSearch: last,
    audit: audit.slice(0, 10),
    alert: lastAlert ? { at: lastAlert.at, title: lastAlert.title, raised: lastAlert.raised, reason: lastAlert.reason || null } : null,
    cooldownSeconds: ALERT_COOLDOWN_MS / 1000,
  };
}

module.exports = {
  CUSTOMER,
  API_BASE,
  SEARCH_ROUTE,
  SERVICE,
  ALERT_COOLDOWN_MS,
  query,
  inspect,
  searchVessels,
  listVoyages,
  estimateRate,
  getOverview,
  getMonitor,
  _reset() {
    audit.length = 0;
    lastAlert = null;
    lastDispatchAt = 0;
  },
};
