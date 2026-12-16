const express = require('express');
const {
  submitAccessRequest, retrievePassword, checkInRequest, getWorkspace, resetDemo, ACCOUNTS,
} = require('../../services/verticals/a137e241');

const router = express.Router();

const has = (map, id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(map, id);

// `reports: 'off'` (or `?reports=off` on the page) keeps the planted failure but skips Sentry/Slack/Devin; `x-synthetic` is local-only.
const alertsSuppressed = (req) => (req.body && req.body.reports === 'off')
  || (Boolean(req.headers['x-synthetic']) && process.env.NODE_ENV !== 'production');

function demoId(req) {
  const id = req.get('x-demo-id');
  return typeof id === 'string' ? id.slice(0, 64) : '';
}

function sendValidation(res, error) {
  return res.status(400).json({ success: false, error: error.message, code: 'VALIDATION_ERROR' });
}

router.get('/api/a137e241/workspace', (req, res) => {
  res.json({ success: true, ...getWorkspace(demoId(req)) });
});

router.post('/api/a137e241/reset', (req, res) => {
  resetDemo(demoId(req));
  res.json({ success: true });
});

router.post('/api/a137e241/requests', async (req, res) => {
  const body = req.body || {};
  if (!has(ACCOUNTS, body.accountId)) {
    return res.status(400).json({ success: false, error: 'Select a managed account', code: 'VALIDATION_ERROR' });
  }
  try {
    const result = await submitAccessRequest({
      ...body,
      demoId: demoId(req),
      alertsSuppressed: alertsSuppressed(req),
      requestId: req.requestId,
    });
    return res.json(result);
  } catch (error) {
    if (error.name === 'ValidationError') return sendValidation(res, error);
    return res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: 'ACCESS_REQUEST_FAILED',
      psRequestId: error.psRequestId,
      requestId: req.requestId,
    });
  }
});

router.post('/api/a137e241/requests/:id/password', (req, res) => {
  try {
    const password = retrievePassword(demoId(req), req.params.id);
    if (!password) return res.status(404).json({ success: false, error: 'Unknown request', code: 'NOT_FOUND' });
    return res.json({ success: true, password });
  } catch (error) {
    return sendValidation(res, error);
  }
});

router.post('/api/a137e241/requests/:id/checkin', (req, res) => {
  try {
    const request = checkInRequest(demoId(req), req.params.id);
    if (!request) return res.status(404).json({ success: false, error: 'Unknown request', code: 'NOT_FOUND' });
    return res.json({ success: true, request });
  } catch (error) {
    return sendValidation(res, error);
  }
});

module.exports = router;
