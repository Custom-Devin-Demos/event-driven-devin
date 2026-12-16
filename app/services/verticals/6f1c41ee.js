/* global setImmediate */

const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const {
  claimLatencyAlert,
  latencyAlertKey,
  releaseLatencyAlert,
  startedInvestigation,
} = require('../latency-alert-cooldown');

const SLACK_MEMBER_ID = process.env.ALTANA_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-6f1c41ee-passport-share';
const ROUTE = '/api/6f1c41ee/passport-share';

const LATENCY_SLO = { budgetMs: 3000 };
const PARTNER_API_POLICY = { latencyMs: [450, 550] };
const parsedCooldownMs = Number.parseInt(process.env.ALTANA_ALERT_COOLDOWN_MS, 10);
const ALERT_POLICY = {
  cooldownMs: Number.isFinite(parsedCooldownMs) && parsedCooldownMs >= 0
    ? parsedCooldownMs
    : 10 * 60 * 1000,
};
const activeAlertClaims = new Map();

const WORKSPACE = {
  id: 'ev-battery-program',
  name: 'EV Battery Program',
  company: 'Vantage Trade Co.',
  user: 'Dana Ortiz',
  products: 1800,
  suppliers: 245,
  updated: '2 hours ago',
  totalValue: 58000000,
  summary: {
    tradeReady: { pct: 72, value: 46800000, count: 1290 },
    needsReview: { pct: 22, value: 8400000, count: 396 },
    pending: { pct: 6, value: 2800000, count: 114 },
  },
};

const PRODUCTS = [
  {
    sku: 'APX-BM-X2',
    name: 'Battery Module BM-X2',
    description: 'Pouch module · 48 V · 5.2 kWh',
    hs: '8507.60',
    hsStatus: 'review',
    origin: 'US',
    originStatus: 'review',
    fta: 'ready',
    pga: 'ready',
    section232: 'ready',
    requests: 1,
    passports: 3,
    value: 1200000,
  },
  {
    sku: 'APX-BMS-12',
    name: 'BMS Controller v12',
    description: 'Battery management unit · CAN 2.0B',
    hs: '8542.31',
    hsStatus: 'review',
    origin: 'TW',
    originStatus: 'ready',
    fta: 'ready',
    pga: 'ready',
    section232: 'review',
    requests: 2,
    passports: 4,
    value: 980000,
  },
  {
    sku: 'APX-BUS-01',
    name: 'Busbar assembly',
    description: 'Laser-welded aluminum busbar',
    hs: '7609.00',
    hsStatus: 'review',
    origin: 'CN',
    originStatus: 'ready',
    fta: 'ready',
    pga: 'ready',
    section232: 'review',
    requests: 1,
    passports: 2,
    value: 150000,
  },
  {
    sku: 'APX-PC-58',
    name: 'Prismatic cell PC-58',
    description: 'Prismatic LFP · 58 Ah',
    hs: '8507.60',
    hsStatus: 'review',
    origin: 'CN',
    originStatus: 'ready',
    fta: 'review',
    pga: 'ready',
    section232: 'ready',
    requests: 3,
    passports: 2,
    value: 1100000,
  },
  {
    sku: 'APX-PK-440',
    name: 'EV Pack PK-440',
    description: 'Traction pack · 440 V · 12 modules',
    hs: '8507.60',
    hsStatus: 'ready',
    origin: 'DE',
    originStatus: 'review',
    fta: 'review',
    pga: 'ready',
    section232: 'ready',
    requests: 5,
    passports: 2,
    value: 2400000,
  },
  {
    sku: 'APX-CP-02',
    name: 'Cooling plate',
    description: 'Stamped aluminum cold plate',
    hs: '8419.50',
    hsStatus: 'ready',
    origin: 'CN',
    originStatus: 'review',
    fta: 'ready',
    pga: 'review',
    section232: 'ready',
    requests: 2,
    passports: 2,
    value: 230000,
  },
  {
    sku: 'APX-MF-07',
    name: 'Module frame',
    description: 'Extruded aluminum frame',
    hs: '7616.99',
    hsStatus: 'ready',
    origin: 'MX',
    originStatus: 'ready',
    fta: 'ready',
    pga: 'ready',
    section232: 'ready',
    requests: 0,
    passports: 5,
    value: 310000,
  },
  {
    sku: 'APX-TP-03',
    name: 'Thermal pad TP-3',
    description: 'Silicone gap filler · 3 W/mK',
    hs: '3910.00',
    hsStatus: 'ready',
    origin: 'KR',
    originStatus: 'ready',
    fta: 'ready',
    pga: 'ready',
    section232: 'ready',
    requests: 0,
    passports: 5,
    value: 85000,
  },
  {
    sku: 'APX-HVC-2',
    name: 'HV connector HVC-2',
    description: '2-pin high-voltage connector',
    hs: '8536.69',
    hsStatus: 'ready',
    origin: 'JP',
    originStatus: 'ready',
    fta: 'review',
    pga: 'ready',
    section232: 'ready',
    requests: 1,
    passports: 4,
    value: 140000,
  },
  {
    sku: 'APX-HAR-11',
    name: 'Cell sense harness',
    description: 'Low-voltage sense harness',
    hs: '8544.42',
    hsStatus: 'ready',
    origin: 'VN',
    originStatus: 'ready',
    fta: 'ready',
    pga: 'review',
    section232: 'ready',
    requests: 1,
    passports: 4,
    value: 95000,
  },
];

const NETWORK_PARTNERS = [
  { code: 'MAERSK', name: 'Maersk Customs Services', type: 'broker' },
  { code: 'EXPD', name: 'Expeditors', type: 'broker' },
  { code: 'DHL', name: 'DHL Global Forwarding', type: 'broker' },
  { code: 'KN', name: 'Kuehne+Nagel', type: 'broker' },
  { code: 'DSV', name: 'DSV', type: 'broker' },
  { code: 'UPS', name: 'UPS Supply Chain Solutions', type: 'broker' },
  { code: 'FDX', name: 'FedEx Trade Networks', type: 'broker' },
  { code: 'CHR', name: 'C.H. Robinson', type: 'broker' },
  { code: 'CBP', name: 'U.S. Customs and Border Protection', type: 'regulator' },
  { code: 'CBSA', name: 'Canada Border Services Agency', type: 'regulator' },
  { code: 'ANAM', name: 'Mexico National Customs Agency (ANAM)', type: 'regulator' },
  { code: 'HMRC', name: 'UK HM Revenue & Customs', type: 'regulator' },
  { code: 'NLC', name: 'Dutch Customs (Douane)', type: 'regulator' },
  { code: 'ABF', name: 'Australian Border Force', type: 'regulator' },
];

const SHARE_AUDIENCES = {
  all: {
    label: 'All network partners (8 brokers · 6 regulators)',
    partners: NETWORK_PARTNERS.map((partner) => partner.code),
  },
  cbp: { label: 'U.S. Customs and Border Protection', partners: ['CBP'] },
  maersk: { label: 'Maersk Customs Services', partners: ['MAERSK'] },
  expeditors: { label: 'Expeditors', partners: ['EXPD'] },
  cbsa: { label: 'Canada Border Services Agency', partners: ['CBSA'] },
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Altana product passport share request:',
  '- Service: `app/services/verticals/6f1c41ee.js`',
  '- Route: `app/routes/verticals/6f1c41ee.js`',
  '- Page: `app/public/verticals/6f1c41ee.html` (served at `/altana`)',
  '- Test: `tests/6f1c41ee-passport-share.test.js`',
  '',
  'Default "All network partners" shares succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause of the latency in `prevalidateWithPartners` and fix it. Do not raise or remove the latency budget, the breach alert, or the simulated per-partner latency.',
  'Preserve the response shape and the NETWORK_PARTNERS order of `partnerResults`.',
  'Run `npx jest tests/6f1c41ee-passport-share.test.js --runInBand` and `npm run lint`.',
  'Verify the default share at `/altana` returns in under 3 seconds.',
  'Open a pull request against `main` with the fix.',
].join('\n');

function hashPassportInput(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

async function prevalidatePassport(partnerCode, request) {
  const [min, max] = PARTNER_API_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  const partner = NETWORK_PARTNERS.find((entry) => entry.code === partnerCode);
  const skuScope = request.skus.length ? [...request.skus].sort().join(',') : 'trade-ready';
  const hash = hashPassportInput(`${partnerCode}:${skuScope}`);
  const flagged = Math.min(request.passportsShared, hash % 4);

  return {
    code: partner.code,
    name: partner.name,
    type: partner.type,
    passportsShared: request.passportsShared,
    accepted: request.passportsShared - flagged,
    flagged,
    status: partner.type === 'regulator' ? 'pre-validated' : 'received',
  };
}

async function prevalidateWithPartners(codes, request) {
  const results = [];
  for (const code of codes) {
    results.push(await prevalidatePassport(code, request));
  }
  return results;
}

function validationError(message, code) {
  const error = new Error(message);
  error.name = 'ValidationError';
  error.code = code;
  error.statusCode = 400;
  return error;
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, partnersValidated, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      audience: data.audience,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      partnersValidated,
    },
  });

  const alertKey = latencyAlertKey('6f1c41ee', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey, ALERT_POLICY.cooldownMs);
  if (!claim) {
    logger.info('Altana passport share latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }
  activeAlertClaims.set(alertKey, claim);

  Promise.resolve().then(() => createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/6f1c41ee.js — prevalidateWithPartners',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Altana Product Passport Share',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '6f1c41ee',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'audience', value: data.audience },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      partnersValidated,
    },
    level: 'warning',
    platform: 'node',
    firstSeen: '',
    lastSeen: new Date().toISOString(),
    count: '',
    shortId: '',
    project: 'event-driven-devin',
    release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
    environment: process.env.DD_ENV || 'prod',
    triggeredRule: '',
  })).then((result) => {
    if (!startedInvestigation(result)) {
      releaseLatencyAlert(alertKey, claim);
      activeAlertClaims.delete(alertKey);
    }
  }).catch((alertError) => {
    releaseLatencyAlert(alertKey, claim);
    activeAlertClaims.delete(alertKey);
    logger.error('Failed to create Devin session for Altana passport-share latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function sharePassports(data = {}) {
  const startTime = Date.now();
  const requestId = `ALT-${uuidv4().slice(0, 8).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const audience = String(requestData.audience || 'all').trim().toLowerCase();
  const rawSkus = requestData.skus;
  const rawNote = requestData.note;

  if (!Object.hasOwn(SHARE_AUDIENCES, audience)) {
    throw validationError('Choose a valid sharing audience.', 'AUDIENCE_INVALID');
  }
  if (rawSkus !== undefined && (!Array.isArray(rawSkus) || rawSkus.some((sku) => typeof sku !== 'string'))) {
    throw validationError('Selected SKUs must be an array of product SKU strings.', 'SKU_UNKNOWN');
  }
  const skus = Array.isArray(rawSkus) ? rawSkus : [];
  const knownSkus = new Set(PRODUCTS.map((product) => product.sku));
  if (skus.some((sku) => !knownSkus.has(sku))) {
    throw validationError('One or more selected SKUs are not in this workspace.', 'SKU_UNKNOWN');
  }
  if (rawNote !== undefined && typeof rawNote !== 'string') {
    throw validationError('Share note must be text.', 'NOTE_INVALID');
  }
  const note = rawNote || '';
  if (note.length > 280) {
    throw validationError('Share note must be 280 characters or fewer.', 'NOTE_TOO_LONG');
  }

  const selectedSkus = skus.length > 0;
  const passportsShared = selectedSkus ? skus.length : WORKSPACE.summary.tradeReady.count;
  const codes = SHARE_AUDIENCES[audience].partners;
  const request = {
    ...requestData,
    audience,
    skus: selectedSkus ? skus : [],
    note,
    passportsShared,
    devinUserId: typeof requestData.devinUserId === 'string' ? requestData.devinUserId : '',
    devinOrgId: typeof requestData.devinOrgId === 'string' ? requestData.devinOrgId : '',
    devinEmail: typeof requestData.devinEmail === 'string' ? requestData.devinEmail : '',
  };

  logger.info('Sharing Altana product passports', {
    requestId,
    audience,
    passportsShared,
    partners: codes.length,
    service: SERVICE,
    route: ROUTE,
  });

  const partnerResults = await prevalidateWithPartners(codes, request);
  const durationMs = Date.now() - startTime;
  const totals = partnerResults.reduce((summary, result) => {
    summary[result.type === 'broker' ? 'brokers' : 'regulators'] += 1;
    summary.accepted += result.accepted;
    summary.flagged += result.flagged;
    return summary;
  }, {
    brokers: 0,
    regulators: 0,
    accepted: 0,
    flagged: 0,
  });

  incrementMetric('passport_share.success', { route: ROUTE, service: SERVICE, audience });
  recordTiming('passport_share.latency', durationMs, { route: ROUTE, service: SERVICE, audience });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('passport_share.latency_budget_breach', { route: ROUTE, service: SERVICE, audience });
    logger.warn('Altana passport share exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      partnersValidated: partnerResults.length,
      audience,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      partnersValidated: partnerResults.length,
      data: request,
    }));
  }

  return {
    success: true,
    shareId: requestId,
    workspace: { id: WORKSPACE.id, name: WORKSPACE.name },
    audience: { key: audience, label: SHARE_AUDIENCES[audience].label },
    scope: selectedSkus ? 'selected' : 'trade-ready',
    passportsShared,
    partnersValidated: partnerResults.length,
    partnerResults,
    totals,
    durationMs,
  };
}

function resetAlertCooldown() {
  for (const [key, claim] of activeAlertClaims) {
    releaseLatencyAlert(key, claim);
  }
  activeAlertClaims.clear();
}

module.exports = {
  sharePassports,
  prevalidatePassport,
  prevalidateWithPartners,
  hashPassportInput,
  WORKSPACE,
  PRODUCTS,
  NETWORK_PARTNERS,
  SHARE_AUDIENCES,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  PARTNER_API_POLICY,
  ALERT_POLICY,
  REMEDIATION_DIRECTIVE,
  resetAlertCooldown,
};
