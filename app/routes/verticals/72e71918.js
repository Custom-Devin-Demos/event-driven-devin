const express = require('express');
const { getCart, submitOrder } = require('../../services/verticals/72e71918');

const router = express.Router();

router.get('/api/72e71918/cart', (_req, res) => {
  res.json({ success: true, ...getCart() });
});

router.post('/api/72e71918/orders', async (req, res) => {
  const body = req.body || {};
  const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : undefined);
  try {
    res.json(await submitOrder({
      lines: body.lines,
      devinUserId: str(body.devinUserId, 128),
      devinOrgId: str(body.devinOrgId, 128),
      devinEmail: str(body.devinEmail, 254),
    }));
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'ORDER_SUBMIT_FAILED',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
