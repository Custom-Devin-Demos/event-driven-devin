const express = require('express');
const {
  submitBusinessRequest,
  ORG_TYPES,
  LEARNER_BANDS,
  COUNTRIES,
  PREFILL,
  PROVISIONING_HUBS,
  LATENCY_SLO,
} = require('../../services/verticals/a987117d');

const router = express.Router();

router.get('/api/a987117d/config', (_req, res) => {
  res.json({
    success: true,
    options: {
      orgTypes: ORG_TYPES,
      learnerBands: LEARNER_BANDS,
      countries: COUNTRIES,
    },
    prefill: PREFILL,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.get('/api/a987117d/hubs', (_req, res) => {
  res.json({
    success: true,
    hubs: PROVISIONING_HUBS.map(({ name, region }) => ({ hub: name, region })),
  });
});

router.post('/api/a987117d/business-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitBusinessRequest({
      orgType: body.orgType,
      learnerBand: body.learnerBand,
      email: body.email,
      firstName: body.firstName,
      lastName: body.lastName,
      company: body.company,
      country: body.country,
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
      code: error.code || 'REQUEST_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
