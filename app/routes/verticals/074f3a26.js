const express = require('express');
const {
  submitPricingRequest,
  BUSINESS_TYPES,
  PORTFOLIO_SIZES,
  PREFILL,
  LATENCY_SLO,
} = require('../../services/verticals/074f3a26');

const router = express.Router();

router.get('/api/074f3a26/config', (_req, res) => {
  res.json({
    success: true,
    options: {
      businessTypes: BUSINESS_TYPES,
      portfolioSizes: PORTFOLIO_SIZES,
    },
    prefill: PREFILL,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/074f3a26/pricing-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitPricingRequest({
      firstName: body.firstName,
      lastName: body.lastName,
      email: body.email,
      company: body.company,
      portfolioSize: body.portfolioSize,
      businessType: body.businessType,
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
      code: error.code || 'PRICING_REQUEST_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
