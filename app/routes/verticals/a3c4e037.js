const express = require('express');
const { processCheckout, validateBasket, PRODUCTS } = require('../../services/verticals/a3c4e037');

const router = express.Router();

router.get('/api/a3c4e037/products', (_req, res) => {
  res.json({ products: PRODUCTS });
});

router.post('/api/a3c4e037/checkout', async (req, res) => {
  const body = req.body || {};
  const invalid = validateBasket(body.items);
  if (invalid) {
    return res.status(400).json({
      success: false,
      error: invalid.message,
      errorClass: 'ValidationError',
      code: invalid.code,
      requestId: req.requestId,
    });
  }
  try {
    const result = await processCheckout({
      items: body.items,
      slotId: body.slotId,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
