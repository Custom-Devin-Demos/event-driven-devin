const express = require('express');
const { listBook, loadPortfolio } = require('../../services/verticals/d9b0b2a0');

const router = express.Router();

function reportsEnabled(req) {
  if (String(req.headers['x-demo-alerts'] || '').toLowerCase() === 'off') return false;
  if (process.env.NODE_ENV !== 'production' && req.headers['x-synthetic']) return false;
  return true;
}

router.get('/api/d9b0b2a0/book', (_req, res) => {
  res.json(listBook());
});

router.post('/api/d9b0b2a0/portfolio', (req, res) => {
  const body = req.body || {};
  try {
    return res.json(loadPortfolio({
      householdId: body.householdId,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
      reportsEnabled: reportsEnabled(req),
    }));
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'PORTFOLIO_LOAD_FAILED',
      reference: error.reference,
      requestId: req.requestId,
    });
  }
});

module.exports = router;
