const express = require('express');
const {
  generateReport,
  REPORT_TYPES,
  ASSETS,
  PREFILL,
  LATENCY_SLO,
} = require('../../services/verticals/6568bdd6');

const router = express.Router();

router.get('/api/6568bdd6/config', (_req, res) => {
  res.json({
    success: true,
    options: {
      reportTypes: REPORT_TYPES,
      assets: ASSETS,
    },
    prefill: PREFILL,
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.get('/api/6568bdd6/assets', (_req, res) => {
  res.json({
    success: true,
    assets: ASSETS,
  });
});

router.post('/api/6568bdd6/reports', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await generateReport({
      reportType: body.reportType,
      assetId: body.assetId,
      email: body.email,
      name: body.name,
      company: body.company,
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
      code: error.code || 'REPORT_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
