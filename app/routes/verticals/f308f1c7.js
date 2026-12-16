const express = require('express');
const {
  submitContactRequest,
  INQUIRY_TYPES,
  VECTOR_COUNTS,
  QUERIES_PER_SECOND,
  APPLICATION_TYPES,
  LATENCY_SLO,
} = require('../../services/verticals/f308f1c7');

const router = express.Router();

router.get('/api/f308f1c7/config', (_req, res) => {
  res.json({
    success: true,
    inquiryTypes: INQUIRY_TYPES,
    vectorCounts: VECTOR_COUNTS,
    queriesPerSecond: QUERIES_PER_SECOND,
    applicationTypes: APPLICATION_TYPES,
    defaultInquiryType: 'sales',
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/f308f1c7/contact-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitContactRequest({
      firstName: body.firstName,
      lastName: body.lastName,
      email: body.email,
      jobTitle: body.jobTitle,
      companyName: body.companyName,
      inquiryType: body.inquiryType,
      vectorCount: body.vectorCount,
      queriesPerSecond: body.queriesPerSecond,
      applicationType: body.applicationType,
      phone: body.phone,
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
      code: error.code || 'CONTACT_REQUEST_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
