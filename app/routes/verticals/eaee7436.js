const express = require('express');
const {
  API_BASE, SEARCH_ROUTE, SERVICE, searchVessels, listVoyages, estimateRate, getOverview, getMonitor,
} = require('../../services/verticals/eaee7436');

const router = express.Router();

function alertsEnabled(req) {
  if (String(req.headers['x-demo-alerts'] || '').toLowerCase() === 'off') return false;
  if (String((req.body && req.body.reports) || req.query.reports || '').toLowerCase() === 'off') return false;
  return !(req.headers['x-synthetic'] && process.env.NODE_ENV !== 'production');
}

function identity(req) {
  const src = { ...(req.query || {}), ...(req.body || {}) };
  return { devinUserId: src.devinUserId || '', devinOrgId: src.devinOrgId || '', devinEmail: src.devinEmail || '' };
}

function fail(res, error, fallbackCode) {
  const status = error.statusCode || 500;
  res.status(status).json({
    success: false,
    error: status < 500 ? error.message : 'Request could not be processed.',
    code: error.code || fallbackCode,
  });
}

router.use(API_BASE, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get(`${API_BASE}/health`, (_req, res) => res.json({ ok: true, service: SERVICE }));
router.get(`${API_BASE}/overview`, (_req, res) => res.json(getOverview()));
router.get(`${API_BASE}/monitor`, (_req, res) => res.json(getMonitor()));

router.post(SEARCH_ROUTE, async (req, res) => {
  try {
    res.json(await searchVessels({ ...identity(req), q: (req.body || {}).q }, { alerts: alertsEnabled(req) }));
  } catch (error) {
    fail(res, error, 'SEARCH_FAILED');
  }
});

router.get(`${API_BASE}/voyages`, async (req, res) => {
  try {
    res.json(await listVoyages({ ...identity(req), status: req.query.status }, { alerts: alertsEnabled(req) }));
  } catch (error) {
    fail(res, error, 'VOYAGES_FAILED');
  }
});

router.post(`${API_BASE}/rates/estimate`, (req, res) => {
  try {
    res.json(estimateRate(req.body || {}));
  } catch (error) {
    fail(res, error, 'INVALID_ESTIMATE');
  }
});

module.exports = router;
