const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const SERVICE = 'customer-72e71918-proof-orders';
const ORDER_ROUTE = '/api/72e71918/orders';

const ACCOUNT = {
  id: 'FL-3381042',
  name: 'Coastal Kitchen & Bar',
  licenseType: '4COP (Full liquor, on-premise)',
  state: 'FL',
  salesRep: 'Jordan Reyes',
  deliveryDate: '2026-12-10',
  distributionCenter: 'Miramar, FL',
};

const CATALOG = [
  { sku: 'SG-100482', name: 'Casamigos Blanco Tequila', size: '750ml', category: 'spirits', abv: 40, caseSize: 6, casePrice: 239.94 },
  { sku: 'SG-201377', name: 'Kim Crawford Sauvignon Blanc', size: '750ml', category: 'wine', abv: 13, caseSize: 12, casePrice: 143.88 },
  { sku: 'SG-201905', name: 'Meiomi Pinot Noir', size: '750ml', category: 'wine', abv: 13.7, caseSize: 12, casePrice: 167.88 },
  { sku: 'SG-104410', name: "Tito's Handmade Vodka", size: '1L', category: 'spirits', abv: 40, caseSize: 12, casePrice: 299.88 },
  { sku: 'SG-310228', name: 'High Noon Vodka Seltzer Variety', size: '12oz 8pk', category: 'rtd_spirits', abv: 4.5, caseSize: 3, casePrice: 59.97 },
];

const DEFAULT_CART = [
  { sku: 'SG-100482', cases: 2 },
  { sku: 'SG-201377', cases: 3 },
  { sku: 'SG-201905', cases: 2 },
  { sku: 'SG-104410', cases: 1 },
  { sku: 'SG-310228', cases: 4 },
];

const LITERS_PER_GALLON = 3.78541;
const BOTTLE_LITERS = { '750ml': 0.75, '1L': 1, '12oz 8pk': 0.355 * 8 };

// Florida excise, $ per gallon (Fla. Stat. 565.12 / 564.06).
const FL_EXCISE_RATES = {
  wine: { perGallon: 2.25, label: 'Wine (≤17.259% ABV)' },
  spirits: { perGallon: 6.5, label: 'Spirits (17.259–55.780% ABV)' },
};

const round = (value) => Math.round(value * 100) / 100;

function resolveExciseRate(item) {
  return FL_EXCISE_RATES[item.category];
}

function priceLine(line) {
  const item = CATALOG.find((product) => product.sku === line.sku);
  const gallons = (line.cases * item.caseSize * BOTTLE_LITERS[item.size]) / LITERS_PER_GALLON;
  const rate = resolveExciseRate(item);
  const excise = round(gallons * rate.perGallon);
  const extended = round(line.cases * item.casePrice);
  return { sku: item.sku, name: item.name, cases: line.cases, extended, excise, exciseClass: rate.label };
}

function validationError(message, code) {
  const error = new Error(message);
  error.name = 'ValidationError';
  error.code = code;
  error.statusCode = 400;
  return error;
}

function normalizeCart(lines) {
  if (lines === undefined) return DEFAULT_CART;
  if (!Array.isArray(lines) || lines.length === 0) throw validationError('Cart must contain at least one item', 'EMPTY_CART');
  return lines.map((line) => {
    if (!line || !CATALOG.some((product) => product.sku === line.sku)) {
      throw validationError(`Unknown SKU: ${line && line.sku ? line.sku : '(none)'}`, 'UNKNOWN_SKU');
    }
    if (!Number.isInteger(line.cases) || line.cases < 1 || line.cases > 50) {
      throw validationError(`Invalid case quantity for ${line.sku}`, 'INVALID_QUANTITY');
    }
    return { sku: line.sku, cases: line.cases };
  });
}

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'Proof order submission is failing for Florida on-premise accounts at checkout.',
  '- Service: `app/services/verticals/72e71918.js`',
  '- Route: `app/routes/verticals/72e71918.js` (`POST /api/72e71918/orders`)',
  '- Page: `app/public/verticals/72e71918.html` (served at `/southern-glazers`)',
  '',
  'Use Sentry and Datadog through MCP to confirm the failing SKU and category before changing code.',
  'Fix the root cause in the Florida excise rate lookup for the failing product category (use the correct Florida statutory rate), keep existing wine and spirits rates unchanged, add regression coverage in `tests/sgws-proof-order.test.js`, and prove the default cart submits.',
  '',
  'Open a pull request against `main` with the fix. Do not merge it.',
].join('\n');

function getCart() {
  return {
    account: ACCOUNT,
    catalog: CATALOG,
    cart: DEFAULT_CART.map((line) => ({ ...line, ...CATALOG.find((product) => product.sku === line.sku) })),
  };
}

function reportOrderIncident(error, data, failingLine, duration) {
  const sku = failingLine ? failingLine.sku : 'unknown';
  incrementMetric('sgws_proof.order_failure', { state: ACCOUNT.state, sku });
  recordTiming('sgws_proof.order_latency', duration, { state: ACCOUNT.state, error: 'true' });
  logger.error('Proof order submission failed', {
    error: error.message, errorClass: error.name, durationMs: duration, accountId: ACCOUNT.id, sku, service: SERVICE,
  });
  Sentry.captureException(error, {
    tags: { route: ORDER_ROUTE, service: SERVICE, state: ACCOUNT.state, sku, alert_path: 'instant' },
    extra: { accountId: ACCOUNT.id },
  });

  createSessionAndAlert({
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/72e71918.js — submitOrder',
    errorType: error.name || 'Error',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: "Southern Glazer's Proof — Order Submission",
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '72e71918',
    tags: [
      { key: 'route', value: ORDER_ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'state', value: ACCOUNT.state },
      { key: 'sku', value: sku },
    ],
    extra: { accountId: ACCOUNT.id },
    level: 'error',
    platform: 'node',
    firstSeen: '',
    lastSeen: new Date().toISOString(),
    count: '',
    shortId: '',
    project: 'event-driven-devin',
    release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
    environment: process.env.DD_ENV || 'prod',
    triggeredRule: '',
  }).catch((err) => logger.warn('Proof incident follow-up failed', { error: err.message }));
}

async function submitOrder(data) {
  const startTime = Date.now();
  const lines = normalizeCart(data.lines);
  let failingLine = null;
  try {
    await new Promise((resolve) => setTimeout(resolve, 300 + Math.random() * 200));
    const priced = lines.map((line) => {
      failingLine = line;
      return priceLine(line);
    });
    failingLine = null;
    const subtotal = round(priced.reduce((sum, line) => sum + line.extended, 0));
    const excise = round(priced.reduce((sum, line) => sum + line.excise, 0));
    recordTiming('sgws_proof.order_latency', Date.now() - startTime, { state: ACCOUNT.state, error: 'false' });
    incrementMetric('sgws_proof.order_success', { state: ACCOUNT.state });
    return {
      success: true,
      orderNumber: `SO-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      accountId: ACCOUNT.id,
      deliveryDate: ACCOUNT.deliveryDate,
      cases: priced.reduce((sum, line) => sum + line.cases, 0),
      subtotal,
      excise,
      total: round(subtotal + excise),
      lines: priced,
    };
  } catch (error) {
    reportOrderIncident(error, data, failingLine, Date.now() - startTime);
    error.statusCode = 500;
    error.code = 'ORDER_SUBMIT_FAILED';
    throw error;
  }
}

module.exports = { ACCOUNT, CATALOG, DEFAULT_CART, FL_EXCISE_RATES, REMEDIATION_DIRECTIVE, getCart, submitOrder };
