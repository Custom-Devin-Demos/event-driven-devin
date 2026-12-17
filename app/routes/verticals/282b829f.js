const express = require('express');
const { verifySessionSecret } = require('../../middleware/verify-session-secret');
const { getCatalog, getBulkResponse, quotePricing, resetPricing, BULK_MINIMUM, QUOTE_PATH } = require('../../services/verticals/282b829f');

const router = express.Router();

router.get('/api/282b829f/catalog', (_req, res) => res.json(getCatalog()));
router.post(QUOTE_PATH, verifySessionSecret, async (req, res) => {
  try {
    res.json(await quotePricing(req.body || {}, { reports: req.get('X-Demo-Alerts') !== 'off' }));
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
});
router.post(`${QUOTE_PATH}/reset`, verifySessionSecret, (_req, res) => res.json(resetPricing()));
router.post('/api/282b829f/v2/pricing/bulk', verifySessionSecret, (req, res) => {
  const { quantity } = req.body || {};
  if (!Number.isSafeInteger(quantity) || quantity < BULK_MINIMUM || quantity > 100) {
    return res.status(400).json({ error: 'Enter a whole number of cases from 10 to 100.' });
  }
  const { status, quote, error } = getBulkResponse(quantity);
  return res.status(status).json(quote || { error: error.message });
});

module.exports = router;
