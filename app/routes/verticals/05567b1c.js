const express = require('express');
const {
  exportChartData,
  validateExportRequest,
  FUND_METADATA,
  HISTORICAL_PERFORMANCE,
  DATA_SOURCES,
  CURRENCY_FX,
} = require('../../services/verticals/05567b1c');

const router = express.Router();

router.get('/api/05567b1c/fund-performance', (_req, res) => {
  res.json({
    fund: FUND_METADATA,
    sources: Object.values(DATA_SOURCES).map(({ id, label, description }) => ({ id, label, description })),
    currencies: Object.entries(CURRENCY_FX).map(([code, meta]) => ({ code, label: meta.label })),
    series: HISTORICAL_PERFORMANCE,
  });
});

router.post('/api/05567b1c/export', async (req, res) => {
  const body = req.body || {};
  const invalid = validateExportRequest(body);
  if (invalid) {
    return res.status(400).json({
      success: false,
      error: invalid.message,
      errorClass: 'ValidationError',
      code: invalid.code,
      requestId: req.requestId,
    });
  }

  try {
    const result = await exportChartData({
      fundKey: body.fundKey,
      source: body.source,
      format: body.format,
      currency: body.currency,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'CHART_EXPORT_FAILED',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
