/* global setImmediate */

/**
 * Blue Nile — holiday storefront: homepage → ring detail → secure checkout.
 *
 * Models the bluenile.com holiday sale path: the ring catalogue, ring-size
 * validation for each bag line, engraving, gift wrap, Blue Nile account free
 * shipping and destination sales tax.
 *
 * Intentional demo defect: a standard-shipping checkout succeeds (HTTP
 * 200, correct order data) but takes ~7s against a 3000ms latency
 * budget, because `reserveAcrossVaults()` polls every diamond vault /
 * fulfillment location one at a time in a `for … await` loop. Overnight
 * and express orders shortcut to a single priority vault and finish in
 * under a second.
 */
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

const SERVICE = 'customer-e42aa844-checkout';
const ROUTE = '/api/e42aa844/checkout';
const MAX_LINE_QTY = 5;
const MAX_BAG_LINES = 10;
const ENGRAVING_FEE = 25;
const ENGRAVING_RE = /^[A-Za-z0-9 .&'-]{1,20}$/;
const GIFT_WRAP_FEE = 8;

// Checkout latency objective: the order confirms in under 3000 ms.
const LATENCY_SLO = { budgetMs: 3000 };
// Simulated round trip to one vault's inventory service.
const VAULT_LOOKUP_POLICY = { latencyMs: [450, 550] };

const FULFILLMENT_VAULTS = [
  { id: 'DC-0101', name: 'Seattle Diamond Vault', type: 'distribution-center' },
  { id: 'DC-0230', name: 'Secaucus Fulfillment Center', type: 'distribution-center' },
  { id: 'SH-0455', name: 'New York Showroom — Fifth Avenue', type: 'showroom' },
  { id: 'SH-0471', name: 'Bellevue Square Showroom', type: 'showroom' },
  { id: 'SH-0489', name: 'Chicago Oakbrook Showroom', type: 'showroom' },
  { id: 'SH-0502', name: 'Tysons Corner Showroom', type: 'showroom' },
  { id: 'SH-0518', name: 'King of Prussia Showroom', type: 'showroom' },
  { id: 'SH-0533', name: 'Garden State Plaza Showroom', type: 'showroom' },
  { id: 'SH-0547', name: 'Roosevelt Field Showroom', type: 'showroom' },
  { id: 'SH-0561', name: 'South Coast Plaza Showroom', type: 'showroom' },
  { id: 'SH-0576', name: 'NorthPark Dallas Showroom', type: 'showroom' },
  { id: 'SH-0590', name: 'Lenox Square Atlanta Showroom', type: 'showroom' },
  { id: 'SH-0604', name: 'Scottsdale Fashion Square Showroom', type: 'showroom' },
  { id: 'SH-0618', name: 'Westfield Valley Fair Showroom', type: 'showroom' },
];

/** Ring size run shared by every engagement/wedding style. */
const RING_SIZES = ['4', '4.5', '5', '5.5', '6', '6.5', '7', '7.5', '8', '8.5', '9'];

const CATALOG = [
  {
    sku: 'BN-56413',
    name: 'Petite Solitaire Engagement Ring in 14k White Gold',
    metal: '14k White Gold',
    price: 1090,
    salePrice: 872,
    saleLabel: 'Holiday Sale — 20% off',
    carat: 'Center diamond sold separately',
    engraving: true,
    image: 'ring.png',
  },
  {
    sku: 'BN-70381',
    name: 'Six-Prong Classic Solitaire Ring in Platinum',
    metal: 'Platinum',
    price: 1690,
    salePrice: 1352,
    saleLabel: 'Holiday Sale — 20% off',
    carat: 'Center diamond sold separately',
    engraving: true,
    image: 'ring.png',
  },
  {
    sku: 'BN-41827',
    name: 'Pavé Diamond Halo Ring in 18k Rose Gold',
    metal: '18k Rose Gold',
    price: 2190,
    engraving: false,
    image: 'ring.png',
  },
  {
    sku: 'BN-92054',
    name: 'Lab-Grown Diamond Stud Earrings in 14k White Gold (1 ct. tw.)',
    metal: '14k White Gold',
    price: 990,
    salePrice: 495,
    saleLabel: 'Holiday Sale — 50% off',
    engraving: false,
    image: 'ring.png',
    noRingSize: true,
  },
  {
    sku: 'BN-33678',
    name: 'Classic Diamond Tennis Bracelet in 14k White Gold (3 ct. tw.)',
    metal: '14k White Gold',
    price: 3290,
    engraving: false,
    image: 'ring.png',
    noRingSize: true,
  },
];

/** Overnight delivery runs from the Seattle vault and covers the West Coast only. */
const OVERNIGHT_STATES = ['WA', 'OR', 'CA'];

const SHIPPING_METHODS = {
  standard: { code: 'standard', label: 'Free Standard Shipping', fee: 0, eta: '3-5 business days' },
  express: { code: 'express', label: 'Express', fee: 20, eta: '2 business days' },
  overnight: { code: 'overnight', label: 'FedEx Overnight', fee: 35, eta: 'Next business day by 4:30pm', states: OVERNIGHT_STATES },
};

/** Combined state sales tax for the shipping destination. */
const STATE_TAX = {
  WA: { label: 'WA sales tax (10.25%)', rate: 0.1025 },
  NY: { label: 'NY sales tax (8.875%)', rate: 0.08875 },
  NJ: { label: 'NJ sales tax (6.625%)', rate: 0.06625 },
  CA: { label: 'CA sales tax (9.5%)', rate: 0.095 },
  TX: { label: 'TX sales tax (8.25%)', rate: 0.0825 },
  FL: { label: 'FL sales tax (7%)', rate: 0.07 },
  IL: { label: 'IL sales tax (10.25%)', rate: 0.1025 },
  OR: { label: 'No sales tax', rate: 0 },
};

const ERROR_REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The Blue Nile secure checkout threw an unexpected error:',
  '- Service: `app/services/verticals/e42aa844.js`',
  '- Route: `app/routes/verticals/e42aa844.js`',
  '- Test: `tests/e42aa844-checkout.test.js`',
  '',
  'Reproduce the failing checkout payload, find the exception in `placeOrder` / `buildBagLines`, and fix the root cause.',
  'Keep the planted latency regression in `reserveAcrossVaults` untouched.',
  'Run `npx jest tests/e42aa844-checkout.test.js --runInBand` and `npm run lint`.',
  'Open a fix pull request against `main`.',
].join('\n');

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Blue Nile secure checkout:',
  '- Service: `app/services/verticals/e42aa844.js`',
  '- Route: `app/routes/verticals/e42aa844.js`',
  '- Page: `app/public/verticals/e42aa844.html` (served at `/bluenile`)',
  '- Test: `tests/e42aa844-checkout.test.js`',
  '',
  'Default standard-shipping orders succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause in `reserveAcrossVaults` and `checkVaultInventory`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and order of vault results.',
  'Fix the sequential vault lookups with `Promise.all` while preserving result order.',
  'Run `npx jest tests/e42aa844-checkout.test.js --runInBand` and `npm run lint`.',
  'Verify the default checkout returns in under 3 seconds.',
  'Open a fix pull request against `main`.',
].join('\n');

function round2(value) {
  return Math.round((value + 1e-9) * 100) / 100;
}

function findProduct(sku) {
  return CATALOG.find((product) => product.sku === sku) || null;
}

function validationError(message, code) {
  const err = new Error(message);
  err.code = code;
  err.status = 400;
  return err;
}

function resolveOption(table, code, fallbackCode, errorCode) {
  if (code === undefined || code === null || code === '') return table[fallbackCode];
  const option = Object.prototype.hasOwnProperty.call(table, code) ? table[code] : undefined;
  if (!option) throw validationError(`Unsupported ${errorCode.toLowerCase().replace(/_/g, ' ')}: ${code}`, errorCode);
  return option;
}

function resolveShipping(code) {
  return resolveOption(SHIPPING_METHODS, code, 'standard', 'UNKNOWN_SHIPPING_METHOD');
}

function resolveState(state) {
  const normalized = String(state || 'WA').trim().toUpperCase();
  const rule = resolveOption(STATE_TAX, normalized, 'WA', 'UNSUPPORTED_STATE');
  return { code: normalized, ...rule };
}

function assertShippingAvailable(shipping, stateCode) {
  if (shipping.states && !shipping.states.includes(stateCode)) {
    throw validationError(`${shipping.label} delivery is not available in ${stateCode}`, 'SHIPPING_UNAVAILABLE');
  }
}

function validateRingSize(product, size) {
  if (product.noRingSize) return null;
  const wanted = String(size || '').trim();
  if (!RING_SIZES.includes(wanted)) {
    throw validationError(`Ring size ${size} is not available for ${product.name}`, 'INVALID_RING_SIZE');
  }
  return wanted;
}

function resolveEngraving(product, engraving) {
  if (engraving === undefined || engraving === null || engraving === '') return null;
  if (!product.engraving) throw validationError(`Engraving is not offered on ${product.name}`, 'ENGRAVING_UNAVAILABLE');
  const text = String(engraving).trim();
  if (!ENGRAVING_RE.test(text)) throw validationError('Engraving must be 1-20 letters, numbers or basic punctuation', 'INVALID_ENGRAVING');
  return text;
}

function buildBagLines(items) {
  if (!Array.isArray(items)) {
    throw validationError('Bag items must be an array', 'INVALID_BAG');
  }
  if (items.length > MAX_BAG_LINES) {
    throw validationError(`Bag may contain at most ${MAX_BAG_LINES} lines`, 'BAG_TOO_LARGE');
  }
  return items.map((item) => {
    const product = findProduct(item && item.sku);
    if (!product) {
      throw validationError(`Unknown style: ${item && item.sku}`, 'UNKNOWN_SKU');
    }
    const qty = Number(item.qty);
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > MAX_LINE_QTY) {
      throw validationError(`Invalid quantity for ${product.sku}`, 'INVALID_QUANTITY');
    }
    const ringSize = validateRingSize(product, item.ringSize);
    const engraving = resolveEngraving(product, item.engraving);
    const unitPrice = product.salePrice && item.onSale !== false ? product.salePrice : product.price;
    const engravingFee = engraving ? ENGRAVING_FEE : 0;
    return {
      sku: product.sku,
      name: product.name,
      metal: product.metal,
      ringSize,
      engraving,
      qty,
      unitPrice,
      listPrice: product.price,
      engravingFee,
      lineTotal: round2((unitPrice + engravingFee) * qty),
      image: product.image,
    };
  });
}

function buildOrderSummary({
  orderId, lines, shipping, taxRule, giftWrap,
}) {
  const subtotal = round2(lines.reduce((sum, line) => sum + line.lineTotal, 0));
  const savings = round2(lines.reduce((sum, line) => sum + (line.listPrice - line.unitPrice) * line.qty, 0));
  const giftWrapFee = giftWrap ? GIFT_WRAP_FEE : 0;
  const shippingFee = shipping.fee;
  const tax = round2((subtotal + shippingFee + giftWrapFee) * taxRule.rate);
  const total = round2(subtotal + shippingFee + giftWrapFee + tax);

  return {
    orderId,
    orderNumber: `BN${orderId.replace(/-/g, '').slice(0, 10).toUpperCase()}`,
    lines,
    subtotal,
    savings,
    giftWrap: giftWrap ? { fee: giftWrapFee, message: 'Signature Blue Nile gift box with silver ribbon' } : null,
    shipping: {
      method: shipping.label,
      fee: shippingFee,
      eta: shipping.eta,
      complimentary: shippingFee === 0,
    },
    tax: { label: taxRule.label, amount: tax },
    total,
    currency: 'USD',
    status: 'confirmed',
    createdAt: new Date().toISOString(),
  };
}

async function checkVaultInventory(vault, lines) {
  const [min, max] = VAULT_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  const units = vault.type === 'distribution-center' ? 25 : 2;
  return {
    vaultId: vault.id,
    name: vault.name,
    type: vault.type,
    units,
    canFulfill: lines.every((line) => line.qty <= units),
  };
}

/**
 * Reserve inventory for the bag. Standard shipping orders are allocated
 * across the whole vault network so the cheapest location can ship the
 * parcel; express orders shortcut to the priority DC and overnight orders
 * run from the Seattle diamond vault.
 */
async function reserveAcrossVaults(lines, shipping) {
  if (shipping.code !== 'standard') {
    const priorityId = shipping.code === 'overnight' ? 'DC-0101' : 'DC-0230';
    const priorityVault = FULFILLMENT_VAULTS.find((vault) => vault.id === priorityId);
    const priority = await checkVaultInventory(priorityVault, lines);
    if (priority.canFulfill) return { shipFrom: priority, vaults: [priority], vaultsChecked: 1 };
    const fallback = await checkVaultInventory(FULFILLMENT_VAULTS[0], lines);
    return { shipFrom: fallback, vaults: [priority, fallback], vaultsChecked: 2 };
  }

  const vaults = [];
  for (const vault of FULFILLMENT_VAULTS) {
    vaults.push(await checkVaultInventory(vault, lines));
  }
  const shipFrom = vaults.find((entry) => entry.canFulfill) || null;
  return { shipFrom, vaults, vaultsChecked: vaults.length };
}

function reportLatencyBreach(context) {
  const {
    orderId, durationMs, budgetMs, vaultsChecked, shipping, data,
  } = context;

  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      shipping: shipping.code,
    },
    extra: {
      orderId,
      durationMs,
      budgetMs,
      vaultsChecked,
    },
  });

  const alertKey = latencyAlertKey('e42aa844', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Blue Nile checkout latency breach alert suppressed by cooldown', { orderId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/e42aa844.js — reserveAcrossVaults',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Blue Nile Holiday Checkout',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: 'e42aa844',
    level: 'warning',
    platform: 'node',
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'shipping', value: shipping.code },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      orderId,
      durationMs,
      budgetMs,
      vaultsChecked,
    },
    firstSeen: '',
    lastSeen: new Date().toISOString(),
    count: '',
    shortId: '',
    project: 'event-driven-devin',
    release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
    environment: process.env.DD_ENV || 'prod',
    triggeredRule: '',
    skipVulnerablePr: true,
  })).then((result) => {
    if (!startedInvestigation(result)) releaseLatencyAlert(alertKey, claim);
  }).catch((alertError) => {
    releaseLatencyAlert(alertKey, claim);
    logger.error('Failed to create Devin session for Blue Nile checkout latency breach', {
      error: alertError.message,
      orderId,
    });
  });
}

async function placeOrder(data) {
  const startTime = Date.now();
  const orderId = uuidv4();
  const shipping = resolveShipping(data.shippingMethod);
  const taxRule = resolveState(data.state);
  assertShippingAvailable(shipping, taxRule.code);
  const giftWrap = Boolean(data.giftWrap);

  logger.info('Placing Blue Nile order', {
    orderId,
    lines: Array.isArray(data.items) ? data.items.length : 0,
    shipping: shipping.code,
    state: data.state || 'WA',
    giftWrap,
    service: SERVICE,
    route: ROUTE,
  });

  let lines;
  let sourcing;
  try {
    lines = buildBagLines(data.items || []);
    if (lines.length === 0) {
      throw validationError('Your bag is empty', 'EMPTY_BAG');
    }

    sourcing = await reserveAcrossVaults(lines, shipping);

    await new Promise((resolve) => setTimeout(resolve, 90 + Math.random() * 140));
  } catch (error) {
    if (error.status === 400) throw error;

    const duration = Date.now() - startTime;

    incrementMetric('bn_checkout.failure', {
      route: ROUTE,
      errorClass: error.name,
      shipping: shipping.code,
    });
    recordTiming('bn_checkout.latency', duration, { route: ROUTE, error: 'true' });

    logger.error('Blue Nile checkout failed', {
      orderId,
      error: error.message,
      errorClass: error.name,
      durationMs: duration,
      shipping: shipping.code,
      state: taxRule.label,
      service: SERVICE,
    });

    Sentry.captureException(error, {
      tags: {
        route: ROUTE,
        service: SERVICE,
        shipping: shipping.code,
        alert_path: 'instant',
      },
      extra: {
        orderId,
        giftWrap,
      },
    });

    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: 'app/services/verticals/e42aa844.js — placeOrder',
      errorType: error.name || 'Error',
      errorValue: error.message,
      devinUserId: data.devinUserId,
      devinEmail: data.devinEmail,
      devinOrgId: data.devinOrgId,
      service: SERVICE,
      verticalLabel: 'Blue Nile Holiday Checkout',
      promptAppendix: ERROR_REMEDIATION_DIRECTIVE,
      customer: 'e42aa844',
      level: 'error',
      platform: 'node',
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'shipping', value: shipping.code },
      ],
      extra: {
        orderId,
        giftWrap,
        shipping: shipping.code,
      },
      skipVulnerablePr: true,
    }).catch((err) => {
      logger.error('Failed to create Devin session for Blue Nile checkout error', {
        error: err.message,
        orderId,
      });
    });

    throw error;
  }

  const summary = buildOrderSummary({
    orderId, lines, shipping, taxRule, giftWrap,
  });

  const durationMs = Date.now() - startTime;
  incrementMetric('bn_checkout.success', { route: ROUTE, shipping: shipping.code });
  recordTiming('bn_checkout.latency', durationMs, { route: ROUTE });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('bn_checkout.latency_budget_breach', { route: ROUTE, shipping: shipping.code });
    logger.warn('Blue Nile checkout exceeded latency budget', {
      orderId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      vaultsChecked: sourcing.vaultsChecked,
      shipping: shipping.code,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      orderId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      vaultsChecked: sourcing.vaultsChecked,
      shipping,
      data,
    }));
  }

  logger.info('Blue Nile order confirmed', {
    orderId,
    orderNumber: summary.orderNumber,
    total: summary.total,
    lines: lines.length,
    durationMs,
    service: SERVICE,
  });

  return {
    success: true,
    ...summary,
    sourcing: {
      shipFrom: sourcing.shipFrom,
      vaults: sourcing.vaults,
      vaultsChecked: sourcing.vaultsChecked,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      vaultsChecked: sourcing.vaultsChecked,
    },
  };
}

module.exports = {
  placeOrder,
  REMEDIATION_DIRECTIVE,
  ERROR_REMEDIATION_DIRECTIVE,
  CATALOG,
  RING_SIZES,
  SHIPPING_METHODS,
  OVERNIGHT_STATES,
  STATE_TAX,
  MAX_BAG_LINES,
  ENGRAVING_FEE,
  GIFT_WRAP_FEE,
  LATENCY_SLO,
  VAULT_LOOKUP_POLICY,
  FULFILLMENT_VAULTS,
  checkVaultInventory,
  reserveAcrossVaults,
  reportLatencyBreach,
  buildBagLines,
  buildOrderSummary,
  validateRingSize,
};
