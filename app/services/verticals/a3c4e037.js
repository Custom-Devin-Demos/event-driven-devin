const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const ROUTE = '/api/a3c4e037/checkout';
const SERVICE = 'tesco-grocery-checkout';

/**
 * Grocery range for the trolley, keyed by product number (TPNB).
 * `promotionId` points at the weekly promotions feed below.
 */
const PRODUCTS = [
  { id: '250005606', name: 'Tesco British Semi Skimmed Milk 1.13L, 2 Pints', department: 'Fresh Food', price: 1.30 },
  { id: '254656543', name: 'Tesco Medium Free Range Eggs 12 Pack', department: 'Fresh Food', price: 2.95 },
  { id: '254878496', name: 'Tesco British Salted Block Butter 250G', department: 'Fresh Food', price: 1.95 },
  { id: '292276232', name: 'Tesco British Chicken Breast Fillets 650G', department: 'Fresh Food', price: 4.95 },
  { id: '310102489', name: 'Tesco 2 Boneless Salmon Fillets 260G', department: 'Fresh Food', price: 4.90, promotionId: 'PRM-88213' },
  { id: '253557155', name: 'Tesco Maris Piper Potatoes 2Kg', department: 'Fresh Food', price: 1.85 },
  { id: '268366006', name: 'Tesco Bunched Spring Onions 100G', department: 'Fresh Food', price: 0.65, promotionId: 'PRM-APM-0412' },
  { id: '275280804', name: 'Tesco Pink Lady Apples 5 Pack', department: 'Fresh Food', price: 2.95, promotionId: 'PRM-F5-2650' },
  { id: '252261477', name: 'Heinz Baked Beans In Tomato Sauce 4X415g', department: 'Food Cupboard', price: 3.30, promotionId: 'PRM-88377' },
  { id: '256522875', name: 'Tesco Basmati Rice 1Kg', department: 'Food Cupboard', price: 1.79, promotionId: 'PRM-APM-0519' },
  { id: '250410247', name: 'Tesco Fusilli Pasta Twists 1Kg', department: 'Food Cupboard', price: 1.19, promotionId: 'PRM-APM-0533' },
  { id: '300283810', name: 'Tesco Italian Chopped Tomatoes 400G', department: 'Food Cupboard', price: 0.47 },
  { id: '253736124', name: 'Ritz Original Crackers 150g', department: 'Food Cupboard', price: 1.25, promotionId: 'PRM-88402' },
  { id: '255217437', name: 'Tesco Mayonnaise 450Ml', department: 'Food Cupboard', price: 0.86, promotionId: 'PRM-APM-0571' },
];

/**
 * Weekly promotions feed (week 50). Each promotion names the mechanic that
 * prices it; the mechanic's rules live in PROMOTION_MECHANICS.
 *
 * Fresh 5 (five fruit & veg lines at a lower Clubcard price, rotated every
 * week) moved from a store-only shelf-edge offer to the online range in this
 * feed, so PRM-F5-* promotions now arrive for grocery home shopping too.
 */
const PROMOTIONS = {
  'PRM-88213': { mechanic: 'CLUBCARD_PRICE', offerPrice: 4.00, label: '£4.00 Clubcard Price' },
  'PRM-88377': { mechanic: 'CLUBCARD_PRICE', offerPrice: 2.95, label: '£2.95 Clubcard Price' },
  'PRM-88402': { mechanic: 'CLUBCARD_PRICE', offerPrice: 1.00, label: '£1.00 Clubcard Price' },
  'PRM-APM-0412': { mechanic: 'ALDI_PRICE_MATCH', label: 'Aldi Price Match' },
  'PRM-APM-0519': { mechanic: 'ALDI_PRICE_MATCH', label: 'Aldi Price Match' },
  'PRM-APM-0533': { mechanic: 'ALDI_PRICE_MATCH', label: 'Aldi Price Match' },
  'PRM-APM-0571': { mechanic: 'ALDI_PRICE_MATCH', label: 'Aldi Price Match' },
  'PRM-F5-2650': { mechanic: 'FRESH_5', offerPrice: 2.30, label: 'Fresh 5 — £2.30 Clubcard Price' },
};

/**
 * How each promotion mechanic is applied at checkout.
 *
 * Mechanics are owned by Promotions Platform and mirrored here by hand. The
 * weekly Fresh 5 produce offers (GHS-4127) went live in the promotions feed
 * for the December trading plan.
 */
const PROMOTION_MECHANICS = {
  CLUBCARD_PRICE: { clubcardRequired: true, pricing: 'offer-price', pointsMultiplier: 1 },
  ALDI_PRICE_MATCH: { clubcardRequired: false, pricing: 'shelf-price', pointsMultiplier: 1 },
  MULTIBUY: { clubcardRequired: true, pricing: 'offer-price', pointsMultiplier: 1 },
  MEAL_DEAL: { clubcardRequired: true, pricing: 'offer-price', pointsMultiplier: 1 },
};

const DELIVERY_SLOTS = {
  'HD-TUE-1900': { label: 'Home Delivery · Tue 16 Dec, 7pm–8pm', charge: 4.50 },
  'HD-WED-0800': { label: 'Home Delivery · Wed 17 Dec, 8am–9am', charge: 5.50 },
  'CC-WED-1700': { label: 'Click+Collect · Wed 17 Dec, 5pm–6pm', charge: 1.50 },
};
const DEFAULT_SLOT = 'HD-TUE-1900';

const round2 = (value) => Math.round(value * 100) / 100;

/**
 * Returns a validation problem for the posted basket, or null when it is usable.
 */
function validateBasket(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return { code: 'EMPTY_BASKET', message: 'Your basket is empty' };
  }
  for (const item of items) {
    const quantity = Number(item && item.quantity);
    if (!item || !PRODUCTS.some((p) => p.id === String(item.productId))) {
      return { code: 'UNKNOWN_PRODUCT', message: `Unknown product: ${item && item.productId}` };
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      return { code: 'INVALID_QUANTITY', message: `Invalid quantity for product ${item.productId}` };
    }
  }
  return null;
}

/**
 * Joins each basket line to its product and, when it has one, its promotion
 * and that promotion's mechanic.
 */
function resolveBasketLines(items) {
  return items.map((item) => {
    const product = PRODUCTS.find((p) => p.id === String(item.productId));
    const promotion = product.promotionId ? PROMOTIONS[product.promotionId] : null;
    return {
      product,
      quantity: Number(item.quantity),
      offer: promotion
        ? { id: product.promotionId, label: promotion.label, offerPrice: promotion.offerPrice, mechanic: PROMOTION_MECHANICS[promotion.mechanic] }
        : null,
    };
  });
}

/**
 * Prices the resolved lines for a Clubcard member and totals savings and points.
 */
function priceBasket(lines, { hasClubcard }) {
  let guidePrice = 0;
  let savings = 0;
  let points = 0;

  const priced = lines.map((line) => {
    const shelfTotal = line.product.price * line.quantity;
    let unitPrice = line.product.price;
    let multiplier = 1;

    if (line.offer) {
      const eligible = !line.offer.mechanic.clubcardRequired || hasClubcard;
      if (eligible && line.offer.mechanic.pricing === 'offer-price') {
        unitPrice = line.offer.offerPrice;
      }
      multiplier = line.offer.mechanic.pointsMultiplier;
    }

    const lineTotal = unitPrice * line.quantity;
    guidePrice += shelfTotal;
    savings += shelfTotal - lineTotal;
    points += lineTotal * multiplier;

    return {
      productId: line.product.id,
      name: line.product.name,
      quantity: line.quantity,
      lineTotal: round2(lineTotal),
      promotion: line.offer ? line.offer.label : null,
    };
  });

  return { lines: priced, guidePrice: round2(guidePrice), savings: round2(savings), clubcardPoints: Math.floor(round2(points)) };
}

/**
 * Checks out the grocery basket: prices it, adds the slot charge and books the order.
 */
async function processCheckout(orderData) {
  const startTime = Date.now();
  const orderId = uuidv4();
  const slotId = Object.prototype.hasOwnProperty.call(DELIVERY_SLOTS, orderData.slotId) ? orderData.slotId : DEFAULT_SLOT;
  const slot = DELIVERY_SLOTS[slotId];

  logger.info('Processing Tesco grocery checkout', {
    orderId,
    lineCount: orderData.items.length,
    slotId,
    service: SERVICE,
    route: ROUTE,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 80 + Math.random() * 120));

    const lines = resolveBasketLines(orderData.items);
    const basket = priceBasket(lines, { hasClubcard: true });
    const total = round2(basket.guidePrice - basket.savings + slot.charge);

    const duration = Date.now() - startTime;
    incrementMetric('checkout.success', { route: ROUTE, source: 'tesco-groceries-web' });
    recordTiming('checkout.latency', duration, { route: ROUTE });

    return {
      success: true,
      orderId,
      orderNumber: `TES-${orderId.slice(0, 8).toUpperCase()}`,
      status: 'confirmed',
      slot: slot.label,
      guidePrice: basket.guidePrice,
      savings: basket.savings,
      deliveryCharge: slot.charge,
      total,
      currency: 'GBP',
      clubcardPoints: basket.clubcardPoints,
      lines: basket.lines,
      processedAt: new Date().toISOString(),
    };
  } catch (error) {
    const duration = Date.now() - startTime;

    incrementMetric('checkout.failure', { route: ROUTE, errorClass: error.name, source: 'tesco-groceries-web' });
    recordTiming('checkout.latency', duration, { route: ROUTE, error: 'true' });

    logger.error('Tesco grocery checkout failed', {
      orderId,
      error: error.message,
      errorClass: error.name,
      durationMs: duration,
      service: SERVICE,
    });

    Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, source: 'tesco-groceries-web', alert_path: 'instant' },
      extra: { orderId, lineCount: orderData.items.length, slotId },
    });

    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      customer: 'a3c4e037',
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: 'app/services/verticals/a3c4e037.js \u2014 priceBasket',
      errorType: error.name || 'Error',
      errorValue: error.message,
      devinUserId: orderData.devinUserId,
      devinEmail: orderData.devinEmail,
      devinOrgId: orderData.devinOrgId,
      service: SERVICE,
      verticalLabel: 'Tesco Groceries Checkout',
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'journey', value: 'basket-to-checkout' },
        { key: 'ticket_prefix', value: 'GHS' },
      ],
      extra: { orderId, lineCount: orderData.items.length, slotId },
      level: 'error',
      platform: 'node',
      firstSeen: '',
      lastSeen: new Date().toISOString(),
      count: '',
      shortId: '',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || 'tesco-grocery-checkout@2026.50.1',
      environment: process.env.DD_ENV || 'prod',
      triggeredRule: '',
    }).catch((err) => {
      logger.error('Failed to trigger Devin session from Tesco checkout error', { error: err.message });
    });

    throw error;
  }
}

module.exports = {
  processCheckout,
  validateBasket,
  resolveBasketLines,
  priceBasket,
  PRODUCTS,
  PROMOTIONS,
  PROMOTION_MECHANICS,
  DELIVERY_SLOTS,
};
