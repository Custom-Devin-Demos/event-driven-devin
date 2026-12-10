const express = require('express');
const {
  submitSalesRequest,
  BUSINESS_MODELS,
  PREFILL,
  LATENCY_SLO,
} = require('../../services/verticals/59688140');

const router = express.Router();

router.get('/api/59688140/config', (_req, res) => {
  res.json({
    success: true,
    options: { businessModels: BUSINESS_MODELS },
    prefill: PREFILL,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/59688140/sales-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitSalesRequest({
      firstName: body.firstName,
      lastName: body.lastName,
      email: body.email,
      phone: body.phone,
      company: body.company,
      businessModel: body.businessModel,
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
      code: error.code || 'SALES_REQUEST_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
