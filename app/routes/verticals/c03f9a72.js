const express = require('express');
const {
  submitInquiry,
  ROLE_OPTIONS,
  LATENCY_SLO,
} = require('../../services/verticals/c03f9a72');

const router = express.Router();

router.get('/api/c03f9a72/config', (_req, res) => {
  res.json({
    success: true,
    roles: ROLE_OPTIONS,
    defaultRole: 'other',
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/c03f9a72/inquiries', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitInquiry({
      role: body.role,
      fullName: body.fullName,
      email: body.email,
      phone: body.phone,
      company: body.company,
      message: body.message,
      marketingOptIn: body.marketingOptIn,
      termsAccepted: body.termsAccepted,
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
      code: error.code || 'INQUIRY_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
