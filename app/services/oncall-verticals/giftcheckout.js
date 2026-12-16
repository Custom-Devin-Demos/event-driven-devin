const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { CATALOG } = require('../verticals/ea2d0dbc');

const ROUTE = '/api/oncall/giftcheckout/checkout';
const MAX_LINES = 24;
const MAX_QUANTITY = 10;
const FREE_SHIPPING_CODE = 'SHIP89';
const FREE_SHIPPING_MIN = 89;
const STANDARD_SHIPPING = 9.99;
const TAX_RATE = 0.0625;

/**
 * Per-item handling surcharge by shipping class, from fulfillment-rules@2025.10.
 * The holiday gift catalog (gift-catalog@2026.12.1) tags bundled gift sets with
 * shippingClass gift-bundle.
 */
const FULFILLMENT_RULES = {
  standard: { handlingFee: 0 },
  oversized: { handlingFee: 14.99 },
};

const round2 = (value) => Math.round(value * 100) / 100;

function invalid(message, field) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  err.field = field;
  return err;
}

function buildLines(items) {
  if (!Array.isArray(items) || !items.length || items.length > MAX_LINES) {
    throw invalid(`Your bag must contain between 1 and ${MAX_LINES} items.`, 'items');
  }
  const seen = new Set();
  return items.map((item) => {
    const product = CATALOG.find((p) => p.sku === (item && item.sku));
    if (!product) throw invalid('That product is not available.', 'items');
    if (seen.has(product.sku)) throw invalid('Combine duplicate bag items.', 'items');
    seen.add(product.sku);
    if (!Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > MAX_QUANTITY) {
      throw invalid(`Choose a quantity between 1 and ${MAX_QUANTITY}.`, 'items');
    }
    return { sku: product.sku, brand: product.brand, name: product.name, price: product.price, shippingClass: product.shippingClass, qty: item.qty, lineTotal: round2(product.price * item.qty) };
  });
}

function quoteFulfillment(lines, promoCode) {
  const subtotal = round2(lines.reduce((sum, line) => sum + line.lineTotal, 0));
  const handling = round2(lines.reduce((sum, line) => {
    const rule = FULFILLMENT_RULES[line.shippingClass];
    return sum + rule.handlingFee * line.qty;
  }, 0));
  const shipping = round2((promoCode === FREE_SHIPPING_CODE && subtotal >= FREE_SHIPPING_MIN ? 0 : STANDARD_SHIPPING) + handling);
  const tax = round2(subtotal * TAX_RATE);
  return { subtotal, shipping, tax, total: round2(subtotal + shipping + tax), currency: 'USD' };
}

async function placeGiftOrder(body = {}) {
  const started = Date.now();
  const lines = buildLines(body.items);
  if (body.promoCode != null && typeof body.promoCode !== 'string') throw invalid('Enter a valid promo code.', 'promoCode');
  const promoCode = (body.promoCode || '').trim().toUpperCase();
  if (promoCode && promoCode !== FREE_SHIPPING_CODE) throw invalid('Promo code not recognized.', 'promoCode');
  const orderId = crypto.randomUUID();
  const tags = [`route:${ROUTE}`, `promo:${promoCode || 'none'}`];
  try {
    const totals = quoteFulfillment(lines, promoCode);
    incrementMetric('giftcheckout.order.confirmed', tags);
    logger.info('Gift checkout order confirmed', { route: ROUTE, orderId, total: totals.total });
    return {
      success: true,
      orderNumber: `M-${orderId.slice(0, 8).toUpperCase()}`,
      status: 'confirmed',
      ...totals,
      lines: lines.map(({ shippingClass: _shippingClass, ...line }) => line),
    };
  } catch (error) {
    incrementMetric('giftcheckout.order.error', tags);
    const context = { orderId, skus: lines.map((l) => l.sku), shippingClasses: lines.map((l) => l.shippingClass), promoCode };
    logger.error('Gift checkout failed', { route: ROUTE, ...context, error: error.message });
    Sentry.captureException(error, { tags: { vertical: 'giftcheckout', route: ROUTE }, extra: context });
    throw error;
  } finally {
    recordTiming('giftcheckout.order.duration', Date.now() - started, tags);
  }
}

module.exports = { placeGiftOrder, quoteFulfillment, buildLines, FULFILLMENT_RULES };
