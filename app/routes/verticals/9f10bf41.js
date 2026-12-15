const express = require('express');
const {
  submitDemoRequest,
  COMPANY_CATEGORIES,
  MONTHLY_CHARGEBACK_RANGES,
  LATENCY_SLO,
} = require('../../services/verticals/9f10bf41');

const router = express.Router();

router.get('/api/9f10bf41/config', (_req, res) => {
  res.json({
    success: true,
    companyCategories: COMPANY_CATEGORIES,
    monthlyChargebackRanges: MONTHLY_CHARGEBACK_RANGES,
    defaultCompanyCategory: 'merchant',
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/9f10bf41/demo-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitDemoRequest({
      firstName: body.firstName,
      lastName: body.lastName,
      email: body.email,
      websiteUrl: body.websiteUrl,
      monthlyChargebacks: body.monthlyChargebacks,
      companyName: body.companyName,
      companyCategory: body.companyCategory,
      devinUserId: typeof body.devinUserId === 'string' ? body.devinUserId : undefined,
      devinOrgId: typeof body.devinOrgId === 'string' ? body.devinOrgId : undefined,
      devinEmail: typeof body.devinEmail === 'string' ? body.devinEmail : undefined,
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
