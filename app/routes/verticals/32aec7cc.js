const express = require('express');
const {
  API_BASE, ROUTE, SERVICE, getAuctions, submitBid, submitSupportTicket, publicConfig,
} = require('../../services/verticals/32aec7cc');

const router = express.Router();

function alertsEnabled(req) {
  if (String(req.headers['x-demo-alerts'] || '').toLowerCase() === 'off') return false;
  return !(req.headers['x-synthetic'] && process.env.NODE_ENV !== 'production');
}

router.use(API_BASE, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get(`${API_BASE}/health`, (_req, res) => res.json({ ok: true, service: SERVICE }));
router.get(`${API_BASE}/config`, (_req, res) => res.json(publicConfig()));
router.get(`${API_BASE}/auctions`, (_req, res) => res.json(getAuctions()));

router.post(ROUTE, async (req, res) => {
  try {
    res.status(201).json(await submitBid(req.body, { alerts: alertsEnabled(req) }));
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({
      success: false,
      error: error.publicMessage || (status < 500 ? error.message : 'Request could not be processed.'),
      code: error.code || 'BID_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

router.post(`${API_BASE}/feedback`, (req, res) => {
  try {
    res.json(submitSupportTicket(req.body));
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ success: false, error: status < 500 ? error.message : 'Request could not be processed.', code: error.code || 'TICKET_FAILED' });
  }
});

router.all(`${API_BASE}/{*splat}`, (_req, res) => {
  res.status(404).json({ success: false, error: 'API endpoint not found.', code: 'NOT_FOUND' });
});

module.exports = router;
