const express = require('express');
const {
  placeOrder, CATALOG, RING_SIZES, SHIPPING_METHODS, STATE_TAX, MAX_BAG_LINES, LATENCY_SLO,
} = require('../../services/verticals/e42aa844');

const router = express.Router();

/**
 * GET /api/e42aa844/catalog — rings and jewelry, sizes, shipping and tax options
 */
router.get('/api/e42aa844/catalog', (_req, res) => {
  res.json({
    products: CATALOG,
    ringSizes: RING_SIZES,
    shipping: Object.values(SHIPPING_METHODS),
    states: Object.entries(STATE_TAX).map(([code, rule]) => ({ code, label: rule.label })),
    maxBagLines: MAX_BAG_LINES,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

/**
 * POST /api/e42aa844/checkout — place the bag as an order
 */
router.post('/api/e42aa844/checkout', async (req, res) => {
  const body = req.body || {};
  try {
    const order = await placeOrder({
      items: body.items,
      shippingMethod: body.shippingMethod || 'standard',
      state: body.state || 'WA',
      giftWrap: Boolean(body.giftWrap),
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    });
    res.json(order);
  } catch (error) {
    res.status(error.status || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
