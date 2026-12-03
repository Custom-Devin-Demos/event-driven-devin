const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { DEMO_BASE_URL } = require('../oncall');
const { runWithAlertDestination } = require('../alert-destination');
const { PARTS, quoteCart } = require('./6d7f6f98-pricing');
const { CHECKOUT_ID, CHECKOUT_TITLE, ROUTE, recordCheckoutFailure, resetRehearsalObservation } = require('./6d7f6f98-qm');

const SERVICE = '6d7f6f98-api';
let alertAttempted = false;
let dispatching = false;
let rehearsalFailed = false;

function getCart({ reports = false } = {}) {
  return {
    lines: PARTS.map(({ sku, name, quantity, dealerCents }) => ({ sku, name, quantity, unitCents: dealerCents })),
    subtotalCents: PARTS.reduce((total, part) => total + part.dealerCents * part.quantity, 0),
    currency: 'USD',
    resetAvailable: reports ? alertAttempted : rehearsalFailed,
  };
}

function priceCheckout(quote) {
  return quote.lines.reduce((total, { quantity, unit }) => total + quantity * unit.cents, 0);
}

function reportFailure(error, context, presenter, sessionId) {
  if (alertAttempted || dispatching) return;
  alertAttempted = true;
  dispatching = true;
  const base = DEMO_BASE_URL();
  const dashboardUrl = `${base}/6d7f6f98/qm#${CHECKOUT_ID}`;
  const mcpUrl = `${base}${ROUTE.replace('/checkout', '/qm/mcp')}`;

  Sentry.captureException(error, { tags: { service: SERVICE, alert_path: 'instant', route: ROUTE }, extra: context });
  logger.info('Posting alert and triggering Devin', { service: SERVICE, requestId: context.requestId, frictionId: CHECKOUT_ID });
  runWithAlertDestination('teams', () => createSessionAndAlert({
    issueTitle: `${CHECKOUT_ID} — ${CHECKOUT_TITLE}`,
    qmAlert: { id: CHECKOUT_ID, headline: CHECKOUT_TITLE, dashboardUrl },
    customer: '6d7f6f98',
    ...presenter,
    service: SERVICE,
    slackMemberId: 'U0BDHHQUM24',
    skipVulnerablePr: true,
    omitPlaybookMacro: true,
    omitDatadogLink: true,
    promptAppendix: `Use the registered synthetic QM MCP server (${mcpUrl}). Call get_friction_ranking; then get_friction_details with friction_id ${CHECKOUT_ID}; then get_session_replay with this alert's session_id: ${sessionId}. Match the replay's request ID to ${SERVICE} logs and inspect the pricing and checkout code in COG-GTM/event-driven-devin. Report impact and root cause in this alert's thread. Open a reviewable fix PR with a Playwright regression for the dealer checkout journey in e2e/6d7f6f98-checkout.spec.js; also verify retail pricing. Reproduce without reports=on. No merge or deploy.`,
  })).catch(err => logger.error('Checkout alert dispatch failed', { service: SERVICE, error: err.message }))
    .finally(() => { dispatching = false; });
}

function checkout({ priceList, reports, synthetic, presenter, requestId = uuidv4() }) {
  if (!['dealer', 'retail'].includes(priceList)) {
    return { status: 400, body: { error: 'Choose a valid price list.' } };
  }

  const started = Date.now();
  const context = { requestId, priceList };
  try {
    const quote = quoteCart(PARTS, priceList);
    const totalCents = priceCheckout(quote);
    incrementMetric('6d7f6f98.checkout.success', { service: SERVICE, priceList });
    return { status: 200, body: { requestId, totalCents, currency: quote.currency } };
  } catch (error) {
    logger.error('Checkout pricing failed', { service: SERVICE, ...context, error: error.message, stack: error.stack });
    incrementMetric('6d7f6f98.checkout.failure', { service: SERVICE, priceList });
    if (!synthetic) {
      const sessionId = recordCheckoutFailure({ requestId, message: `${error.name}: ${error.message}`, at: new Date().toISOString(), reports });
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
