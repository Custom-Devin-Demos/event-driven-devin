const express = require('express');
const {
  submitConsultationRequest,
  PRACTICE_AREAS,
  COMPANY_SIZES,
  COUNTRIES,
  PREFILL,
  LATENCY_SLO,
} = require('../../services/verticals/d0c97c25');

const router = express.Router();

router.get('/api/d0c97c25/config', (_req, res) => {
  res.json({
    success: true,
    options: {
      practiceAreas: PRACTICE_AREAS,
      companySizes: COMPANY_SIZES,
      countries: COUNTRIES,
    },
    prefill: PREFILL,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/d0c97c25/consultation-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitConsultationRequest({
      firstName: body.firstName,
      lastName: body.lastName,
      email: body.email,
      company: body.company,
      jobTitle: body.jobTitle,
      country: body.country,
      phone: body.phone,
      practiceArea: body.practiceArea,
      companySize: body.companySize,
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
      code: error.code || 'CONSULTATION_REQUEST_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
