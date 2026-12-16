const express = require('express');
const {
  submitDemoRequest,
  PRODUCT_INTERESTS,
  DISTRICT_SIZES,
  PREFILL,
  LATENCY_SLO,
} = require('../../services/verticals/4a59074c');

const router = express.Router();

router.get('/api/4a59074c/config', (_req, res) => {
  res.json({
    success: true,
    options: {
      productInterests: PRODUCT_INTERESTS,
      districtSizes: DISTRICT_SIZES,
    },
    prefill: PREFILL,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/4a59074c/demo-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitDemoRequest({
      firstName: body.firstName,
      lastName: body.lastName,
      district: body.district,
      email: body.email,
      phone: body.phone,
      districtSize: body.districtSize,
      productInterest: body.productInterest,
      message: body.message,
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
      code: error.code || 'DEMO_REQUEST_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
