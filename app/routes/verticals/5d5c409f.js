const express = require('express');
const {
  submitPartnershipInquiry,
  PARTNERSHIP_TYPES,
  PARTNER_AGREEMENTS,
  LATENCY_SLO,
} = require('../../services/verticals/5d5c409f');

const router = express.Router();

router.get('/api/5d5c409f/config', (_req, res) => {
  res.json({
    success: true,
    partnershipTypes: PARTNERSHIP_TYPES,
    partnerAgreements: PARTNER_AGREEMENTS.map(({ id, label, category, brand }) => ({
      id,
      label,
      category,
      brand,
    })),
    defaultPartnershipType: 'sports-sponsorship',
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/5d5c409f/partnership-inquiries', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitPartnershipInquiry({
      firstName: body.firstName,
      lastName: body.lastName,
      email: body.email,
      organization: body.organization,
      jobTitle: body.jobTitle,
      phone: body.phone,
      partnershipType: body.partnershipType,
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
      code: error.code || 'PARTNERSHIP_INQUIRY_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
