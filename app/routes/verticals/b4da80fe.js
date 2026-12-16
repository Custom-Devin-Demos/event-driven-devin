const express = require('express');
const {
  submitDemoRequest,
  ORGANIZATION_TYPES,
  PRIMARY_EHRS,
  PREFILL,
  LATENCY_SLO,
} = require('../../services/verticals/b4da80fe');

const router = express.Router();

router.get('/api/b4da80fe/config', (_req, res) => {
  res.json({
    success: true,
    options: {
      organizationTypes: ORGANIZATION_TYPES,
      primaryEhrs: PRIMARY_EHRS,
    },
    prefill: PREFILL,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/b4da80fe/demo-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitDemoRequest({
      email: body.email,
      firstName: body.firstName,
      lastName: body.lastName,
      organization: body.organization,
      jobTitle: body.jobTitle,
      phone: body.phone,
      organizationType: body.organizationType,
      primaryEhr: body.primaryEhr,
      locations: body.locations,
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
