const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { validateCheckout, quoteOrder } = require('../verticals/6566fc71');

const ROUTE = '/api/oncall/msicheckout/checkout';

/**
 * Acquirer surcharge (sobretasa) Office Depot absorbs per meses-sin-intereses
 * plan, in basis points of the order total, from acquirer-fees@2026.06.
 * The Buen Fin catalog (promo-catalog@2026.11.3) offers up to 18 MSI.
 */
const MSI_ACQUIRER_FEES = {
  1: { sobretasaBps: 0 },
  3: { sobretasaBps: 475 },
  6: { sobretasaBps: 775 },
  9: { sobretasaBps: 1075 },
  12: { sobretasaBps: 1350 },
  18: { sobretasaBps: 1950 },
};

function quoteInstallments(totalCents, installments) {
  const fee = MSI_ACQUIRER_FEES[installments];
  const merchantFeeCents = Math.round(totalCents * fee.sobretasaBps / 10000);
  return { installments, monthlyPaymentCents: Math.round(totalCents / installments), merchantFeeCents };
}

function fulfillmentSummary(delivery) {
  if (delivery.method === 'tienda') {
    const { id, name, address, hours } = delivery.store;
    return { method: 'tienda', storeId: id, storeName: name, storeAddress: address, storeHours: hours, estimate: 'Listo para recoger hoy después de 2 horas' };
  }
  return { method: 'domicilio', postalCode: delivery.postalCode, estimate: 'Entrega de 2 a 4 días hábiles' };
}

async function placeMsiOrder(body = {}) {
  const started = Date.now();
  const { lines, delivery, card, installments } = validateCheckout(body.order);
  const totals = quoteOrder(lines, delivery);
  const checkoutId = crypto.randomUUID();
  const tags = [`route:${ROUTE}`, `installments:${installments}`, `card:${card.id}`];
  try {
    const plan = quoteInstallments(totals.totalCents, installments);
    const orderId = `OD${crypto.randomInt(100000000, 999999999)}`;
    incrementMetric('msicheckout.order.confirmed', tags);
    logger.info('MSI checkout order confirmed', { route: ROUTE, checkoutId, orderId, totalCents: totals.totalCents, installments, merchantFeeCents: plan.merchantFeeCents });
    return {
      success: true, orderId, checkoutId, currency: 'MXN', ...totals,
      installments: plan.installments, monthlyPaymentCents: plan.monthlyPaymentCents,
      card: { id: card.id, label: card.label, type: card.type },
      fulfillment: fulfillmentSummary(delivery),
      walletPoints: Math.floor(totals.totalCents / 10000),
    };
  } catch (error) {
    incrementMetric('msicheckout.order.error', tags);
    const context = { checkoutId, installments, cardId: card.id, fulfillment: delivery.method, totalCents: totals.totalCents, skus: lines.map((l) => l.product.sku) };
    logger.error('MSI checkout failed', { route: ROUTE, ...context, error: error.message });
    Sentry.captureException(error, { tags: { vertical: 'msicheckout', route: ROUTE }, extra: context });
    throw error;
  } finally {
    recordTiming('msicheckout.order.duration', Date.now() - started, tags);
  }
}

module.exports = { placeMsiOrder, quoteInstallments, MSI_ACQUIRER_FEES };
