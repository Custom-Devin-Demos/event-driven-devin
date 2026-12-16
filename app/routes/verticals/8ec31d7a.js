const express = require('express');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { SAILINGS, ADD_ONS, priceAddOn } = require('../../services/verticals/8ec31d7a');

const router = express.Router();
const api = '/api/8ec31d7a';
const oncallCheckoutPath = '/api/oncall/cruiseplanner/checkout';
const rcclProjectPath = '/4512567785226240';
let checkoutSentryScope;

function getCheckoutSentryScope() {
  const { SENTRY_DSN_RCCL_WEB, SENTRY_DSN } = process.env;
  const dsn = SENTRY_DSN_RCCL_WEB || SENTRY_DSN;
  if (!dsn || !URL.canParse(dsn)) return null;
  const url = new URL(dsn);
  if (url.pathname !== rcclProjectPath || !['https:', 'http:'].includes(url.protocol) || !url.username) return null;
  if (!SENTRY_DSN_RCCL_WEB && url.hostname !== 'o4511033686687744.ingest.us.sentry.io') return null;
  if (!checkoutSentryScope) {
    const client = new Sentry.NodeClient({
      dsn,
      environment: process.env.SENTRY_ENVIRONMENT || process.env.DD_ENV || 'prod',
      release: process.env.SENTRY_RELEASE,
      transport: Sentry.makeNodeTransport,
      stackParser: Sentry.defaultStackParser,
      integrations: [],
    });
    client.init();
    checkoutSentryScope = new Sentry.Scope();
    checkoutSentryScope.setClient(client);
  }
  return checkoutSentryScope;
}

router.get(`${api}/catalog`, (_req, res) => {
  res.json({ sailings: SAILINGS, addOns: ADD_ONS });
});

router.post([`${api}/checkout`, oncallCheckoutPath], (req, res) => {
  const { bookingId, addOnId, useMemberPricing } = req.body || {};
  const sailing = SAILINGS.find(({ id }) => id === bookingId);
  const addOn = ADD_ONS.find(({ id }) => id === addOnId);
  if (!sailing || !addOn || typeof useMemberPricing !== 'boolean') {
    return res.status(400).json({ error: 'Choose a sailing and an available add-on.' });
  }

  const started = Date.now();
  const metricTags = { route: req.path };
  try {
    const pricing = priceAddOn(sailing, addOn, useMemberPricing);
    if (req.path === oncallCheckoutPath) {
      incrementMetric('cruiseplanner.checkout.success', metricTags);
      recordTiming('cruiseplanner.checkout.latency', Date.now() - started, metricTags);
    }
    return res.json({ ...pricing, confirmation: `CP-${req.requestId.slice(0, 8).toUpperCase()}` });
  } catch (error) {
    if (req.path === oncallCheckoutPath) {
      const failureTags = { ...metricTags, errorClass: error.name };
      incrementMetric('cruiseplanner.checkout.failure', failureTags);
      recordTiming('cruiseplanner.checkout.latency', Date.now() - started, failureTags);
    }
    getCheckoutSentryScope()?.captureException(error, {
      captureContext: {
        tags: {
          customer: '8ec31d7a',
          service: 'cruise-planner-checkout',
          route: req.path,
          booking_id: sailing.id,
          ship: sailing.ship,
          loyalty_tier: sailing.tier,
          add_on: addOn.id,
          pricing_basis: addOn.basis,
        },
        contexts: {
          checkout: { request_id: req.requestId, guest_count: sailing.guests, sailing_nights: sailing.nights },
        },
      },
    });
    return res.status(500).json({
      code: 'RCL-PRC-500',
      error: 'We couldn’t confirm your add-on. Your selection is still in your cart. No payment was taken.',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
