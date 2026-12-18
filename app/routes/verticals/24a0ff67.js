const express = require('express');
const {
  submitDemoRequest,
  COMPANY_TYPES,
  SPECIALTY_MARKETS,
  LATENCY_SLO,
} = require('../../services/verticals/24a0ff67');

const router = express.Router();

router.get('/api/24a0ff67/config', (_req, res) => {
  res.json({
    success: true,
    companyTypes: COMPANY_TYPES,
    specialtyMarkets: SPECIALTY_MARKETS.map(({ id, label }) => ({ id, label })),
    defaultCompanyType: 'device-manufacturer',
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/24a0ff67/demo-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitDemoRequest({
      email: body.email,
      firstName: body.firstName,
      lastName: body.lastName,
      jobTitle: body.jobTitle,
      companyName: body.companyName,
      phone: body.phone,
      companyType: body.companyType,
      message: body.message,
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
