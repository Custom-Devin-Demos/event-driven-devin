const express = require('express');
const { getCatalog, addToBag } = require('../../services/verticals/568ac329');

const router = express.Router();

function optionalString(value) {
  return typeof value === 'string' ? value : undefined;
}

function alertsEnabled(req) {
  if (String(req.headers['x-demo-alerts'] || '').toLowerCase() === 'off') return false;
  return !(req.headers['x-synthetic'] && process.env.NODE_ENV !== 'production');
}

router.get('/api/568ac329/catalog', (_req, res) => {
  res.json(getCatalog());
});

router.post('/api/568ac329/bag/items', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await addToBag({
      bagId: body.bagId,
      productId: body.productId,
      color: body.color,
      sizeType: body.sizeType,
      size: body.size,
      quantity: body.quantity,
      devinUserId: optionalString(body.devinUserId),
      devinOrgId: optionalString(body.devinOrgId),
      devinEmail: optionalString(body.devinEmail),
    }, { alerts: alertsEnabled(req) });
    return res.json(result);
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'ADD_TO_BAG_FAILED',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
