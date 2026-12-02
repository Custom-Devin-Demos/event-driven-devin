const express = require('express');
const { getCatalog, requestQuote, getQuote } = require('../../services/verticals/68fa505d');

const router = express.Router();

// `reports: 'off'` (or `?reports=off` on the page) keeps the failure but skips Sentry alerting/Slack/Devin; `x-synthetic` is local-only.
const alertsSuppressed = req => (req.body && req.body.reports === 'off')
  || (Boolean(req.headers['x-synthetic']) && process.env.NODE_ENV !== 'production');

function sendError(req, res, error, fallbackCode) {
  res.status(error.status || 500).json({
    success: false, error: error.message, errorClass: error.name, field: error.field,
    code: error.code || fallbackCode, reference: error.reference, requestId: req.requestId,
  });
}

router.get('/api/68fa505d/catalog', (_req, res) => res.json(getCatalog()));

router.post('/api/68fa505d/quotes', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await requestQuote({
      offerId: body.offerId, speed: body.speed, siteId: body.siteId, backup: body.backup,
      suppressAlerts: alertsSuppressed(req),
    }));
  } catch (error) {
    sendError(req, res, error, 'QUOTE_FAILED');
  }
});

router.get('/api/68fa505d/quotes/:quoteId', (req, res) => {
  try {
    res.json(getQuote(req.params.quoteId));
  } catch (error) {
    sendError(req, res, error, 'QUOTE_LOOKUP_FAILED');
  }
});

module.exports = router;
