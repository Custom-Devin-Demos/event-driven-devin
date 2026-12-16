const express = require('express');
const {
  sharePassports,
  WORKSPACE,
  PRODUCTS,
  NETWORK_PARTNERS,
  SHARE_AUDIENCES,
} = require('../../services/verticals/6f1c41ee');

const router = express.Router();

router.get('/api/6f1c41ee/workspace', (_req, res) => {
  res.json({
    workspace: WORKSPACE,
    products: PRODUCTS,
    partners: NETWORK_PARTNERS.map(({ code, name, type }) => ({ code, name, type })),
    audiences: Object.entries(SHARE_AUDIENCES).map(([key, audience]) => ({
      key,
      label: audience.label,
      partners: audience.partners.length,
    })),
  });
});

router.post('/api/6f1c41ee/passport-share', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await sharePassports({
      audience: body.audience,
      skus: body.skus,
      note: body.note,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    });

    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'PASSPORT_SHARE_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
