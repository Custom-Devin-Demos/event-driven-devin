const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { DEMO_BASE_URL } = require('../oncall');
const { runWithAlertDestination } = require('../alert-destination');
const { PARTS, quoteCart } = require('./6d7f6f98-pricing');
const { CHECKOUT_ID, CHECKOUT_TITLE, DOMAIN, ROUTE, recordCheckoutFailure, resetRehearsalObservation, getFrictionDetails, getLiveCheckoutFirstSeen } = require('./6d7f6f98-qm');

const SERVICE = '6d7f6f98-api';
const QM_SKILL = 'quantum-metric-friction-triage';
const DEALERS = [
  { id: 'peoria', name: 'Prairie Equipment · Peoria' },
  { id: 'decatur', name: 'Heartland Machinery · Decatur' },
  { id: 'springfield', name: 'Capital Tractor · Springfield' },
];
const SHIPPING_CENTS = { ship: 1595, pickup: 0 };
let alertAttempted = false;
let dispatching = false;
let rehearsalFailed = false;

function getCart({ reports = false } = {}) {
  return {
    lines: PARTS.map(({ sku, name, quantity, dealerCents, listCents }) => ({ sku, name, quantity, unitCents: dealerCents, listCents })),
    subtotalCents: PARTS.reduce((total, part) => total + part.dealerCents * part.quantity, 0),
    currency: 'USD',
    dealers: DEALERS,
    shippingCents: SHIPPING_CENTS,
    resetAvailable: reports ? alertAttempted : rehearsalFailed,
  };
}

function priceCheckout(quote) {
  return quote.lines.reduce((total, { quantity, unit }) => total + quantity * unit.cents, 0);
}

function qmLinks(sessionId) {
  try {
    const base = DEMO_BASE_URL();
    const dashboard = new URL(`${base}/6d7f6f98/qm#${CHECKOUT_ID}`);
    if (!['http:', 'https:'].includes(dashboard.protocol)) throw new Error('Expected an HTTP(S) URL');
    const dashboardUrl = dashboard.href;
    dashboard.searchParams.set('session_id', sessionId);
    return { dashboardUrl, replayUrl: dashboard.href, mcpUrl: `${base}${ROUTE.replace('/checkout', '/qm/mcp')}` };
  } catch {
    logger.warn('Invalid demo base URL; omitting checkout alert links', { service: SERVICE });
    return {};
  }
}

async function dispatchReport(error, context, presenter, sessionId) {
  const { dashboardUrl, replayUrl, mcpUrl } = qmLinks(sessionId);
  const { revenueAtRiskUSD, affectedSessions, conversionDropPoints, status } = getFrictionDetails(CHECKOUT_ID);
  const firstSeen = getLiveCheckoutFirstSeen();
  const impact = `$${revenueAtRiskUSD.toLocaleString('en-US')} at risk · ${affectedSessions.toLocaleString('en-US')} affected sessions (est.)`;

  Sentry.captureException(error, { tags: { service: SERVICE, alert_path: 'instant', route: ROUTE }, extra: context });
  logger.info('Posting alert and triggering Devin', { service: SERVICE, requestId: context.requestId, frictionId: CHECKOUT_ID });
  return runWithAlertDestination('teams', () => createSessionAndAlert({
    issueTitle: `${CHECKOUT_ID} — ${CHECKOUT_TITLE}`,
    qmAlert: {
      id: CHECKOUT_ID, headline: CHECKOUT_TITLE, domain: DOMAIN, dashboardUrl,
      replayUrl, sessionId, revenueAtRiskUSD, affectedSessions, conversionDropPoints, status, firstSeen,
      responderText: `${CHECKOUT_ID} · ${impact}${dashboardUrl ? ` · ${dashboardUrl}` : ''} · Devin On-call: use ${QM_SKILL} in COG-GTM/event-driven-devin. QM MCP only: get_friction_details ${CHECKOUT_ID}, get_session_replay ${sessionId}. Reply here with root cause and a Playwright fix PR; no merge or deploy.`,
    },
    customer: '6d7f6f98',
    ...presenter,
    service: SERVICE,
    slackMemberId: 'U0BDHHQUM24',
    skipVulnerablePr: true,
    omitPlaybookMacro: true,
    omitDatadogLink: true,
    promptAppendix: `Use the ${QM_SKILL} skill and the registered synthetic QM MCP server${mcpUrl ? ` (${mcpUrl})` : ''}. Use QM as the only experience connector. Call get_friction_ranking; then get_friction_details with friction_id ${CHECKOUT_ID}; then get_session_replay with this alert's session_id: ${sessionId}. Match the replay's request ID to ${SERVICE} logs and inspect the pricing and checkout code in COG-GTM/event-driven-devin. Report impact and root cause in this alert's thread. Open a reviewable fix PR with a Playwright regression for the dealer checkout journey in e2e/6d7f6f98-checkout.spec.js; also verify retail pricing. Reproduce without reports=on. No merge or deploy.`,
  }));
}

function reportFailure(error, context, presenter, sessionId) {
  if (alertAttempted || dispatching) return;
  alertAttempted = true;
  dispatching = true;
  dispatchReport(error, context, presenter, sessionId)
    .catch(err => logger.error('Checkout alert dispatch failed', { service: SERVICE, error: err.message }))
    .finally(() => { dispatching = false; });
}

function readOrder(order, priceList) {
  if (order === undefined) return { parts: PARTS, shippingCents: 0, journey: [] };
  if (!order || !Array.isArray(order.lines) || !order.lines.length || order.lines.length > PARTS.length) return null;
  const dealer = DEALERS.find(item => item.id === order.dealerId);
  if (!dealer || typeof order.delivery !== 'string' || !Object.hasOwn(SHIPPING_CENTS, order.delivery)
    || !['account', 'card'].includes(order.payment)
    || (priceList === 'retail' && order.payment === 'account')) return null;
  const seen = new Set();
  const parts = [];
  for (const line of order.lines) {
    const part = PARTS.find(item => item.sku === line?.sku);
    if (!part || seen.has(part.sku) || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 99) return null;
    seen.add(part.sku);
    parts.push({ ...part, quantity: line.quantity });
  }
  const journey = [
    { type: 'cart', label: 'Dealer selected: ' + dealer.name },
    ...PARTS.flatMap(part => {
      const selected = parts.find(item => item.sku === part.sku);
      if (!selected) return [{ type: 'cart', label: `Removed ${part.sku}` }];
      return selected.quantity === part.quantity ? [] : [{ type: 'cart', label: `Changed ${part.sku} quantity from ${part.quantity} to ${selected.quantity}` }];
    }),
    ...(order.hasPo === true ? [{ type: 'cart', label: 'Purchase order number entered' }] : []),
    { type: 'delivery', label: order.delivery === 'pickup' ? 'Selected pickup at dealer' : 'Selected shipping' },
    { type: 'payment', label: order.payment === 'account' ? 'Selected dealer account (Net 30)' : 'Selected demo card' },
    { type: 'page', label: 'Reviewed order' },
  ];
  return { parts, shippingCents: SHIPPING_CENTS[order.delivery], journey };
}

function checkout({ priceList, order, reports, synthetic, presenter, requestId = uuidv4() }) {
  if (!['dealer', 'retail'].includes(priceList)) {
    return { status: 400, body: { error: 'Choose a valid price list.' } };
  }
  const submitted = readOrder(order, priceList);
  if (!submitted) return { status: 400, body: { error: 'Review your cart, delivery and payment selections.' } };

  const started = Date.now();
  const context = { requestId, priceList };
  try {
    const quote = quoteCart(submitted.parts, priceList);
    const totalCents = priceCheckout(quote) + submitted.shippingCents;
    incrementMetric('6d7f6f98.checkout.success', { service: SERVICE, priceList });
    return { status: 200, body: { requestId, orderNumber: `CAT-${uuidv4().slice(0, 8).toUpperCase()}`, totalCents, currency: quote.currency } };
  } catch (error) {
    logger.error('Checkout pricing failed', { service: SERVICE, ...context, error: error.message, stack: error.stack });
    incrementMetric('6d7f6f98.checkout.failure', { service: SERVICE, priceList });
    if (!synthetic) {
      const sessionId = recordCheckoutFailure({ requestId, message: `${error.name}: ${error.message}`, at: new Date().toISOString(), reports, journey: submitted.journey });
      if (reports) reportFailure(error, context, presenter, sessionId);
      else rehearsalFailed = true;
    }
    return { status: 500, body: { requestId, code: 'CHECKOUT_PRICING_FAILED', error: 'We couldn’t complete checkout. Please try again.' } };
  } finally {
    recordTiming('6d7f6f98.checkout.latency', Date.now() - started, { service: SERVICE, priceList });
  }
}

function resetCheckout({ reports, synthetic } = {}) {
  if (reports && dispatching) return null;
  if (reports) alertAttempted = false;
  if (!synthetic) {
    rehearsalFailed = false;
    resetRehearsalObservation();
  }
  return getCart({ reports });
}

module.exports = { getCart, checkout, resetCheckout };
