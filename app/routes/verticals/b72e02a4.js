const express = require('express');
const { listReturns, fileReturns } = require('../../services/verticals/b72e02a4');
const router = express.Router();

router.get('/api/b72e02a4/returns', (req, res) => {
  const result = listReturns(req.query.period);
  if (!result) return res.status(404).json({ success: false, error: 'Filing period not found.', code: 'PERIOD_NOT_FOUND' });
  res.json(result);
});

router.post('/api/b72e02a4/returns/file', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await fileReturns({
      period: body.period,
      jurisdictions: body.jurisdictions,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    }));
  } catch (error) {
    res.status(error.status || 500).json({
      success: false, error: error.message, errorClass: error.name,
      code: error.code || 'RETURN_FILING_FAILED', requestId: req.requestId,
    });
  }
});

module.exports = router;
