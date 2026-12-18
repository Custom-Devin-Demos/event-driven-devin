const express = require('express');
const {
  submitPartnershipInquiry,
  INDUSTRIES,
  MATERIAL_FAMILIES,
  LATENCY_SLO,
} = require('../../services/verticals/198526c6');

const router = express.Router();

router.get('/api/198526c6/config', (_req, res) => {
  res.json({
    success: true,
    industries: INDUSTRIES,
    materialFamilies: MATERIAL_FAMILIES.map(({ id, label }) => ({ id, label })),
    defaultIndustry: 'aerospace-defense',
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/198526c6/partnership-inquiries', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitPartnershipInquiry({
      firstName: body.firstName,
      lastName: body.lastName,
      email: body.email,
      organization: body.organization,
      title: body.title,
      industry: body.industry,
      performanceGoal: body.performanceGoal,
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
      code: error.code || 'PARTNERSHIP_INQUIRY_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
