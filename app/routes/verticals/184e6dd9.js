const express = require('express');
const { verifySessionSecret } = require('../../middleware/verify-session-secret');
const { searchStays, STAYS, ROUTE } = require('../../services/verticals/184e6dd9');

const router = express.Router();

router.get('/api/184e6dd9/stays', (_req, res) => {
  res.json({ stays: STAYS.map(({ id, title }) => ({ id, title })) });
});

router.post(ROUTE, (req, res, next) => {
  res.locals.reports = req.query.reports !== 'off'
    && !(process.env.NODE_ENV !== 'production' && req.get('x-synthetic'));
  if (res.locals.reports) return verifySessionSecret(req, res, next);
  return next();
}, async (req, res) => {
  try {
    const results = await searchStays({ reports: res.locals.reports, requestId: req.requestId });
    res.json({ success: true, results });
  } catch (error) {
    res.status(500).json({
      success: false,
      errorClass: error.name,
      error: error.message,
      code: 'STAY_SEARCH_FAILED',
      requestId: error.requestId,
    });
  }
});

module.exports = router;
