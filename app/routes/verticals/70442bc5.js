const express = require('express');
const { getCatalog, connectAccount, getConnection } = require('../../services/verticals/70442bc5');

const router = express.Router();

// `reports: 'off'` (or `?reports=off` on the page) keeps the failure but skips Sentry alerting/Slack/Devin; `x-synthetic` is local-only.
const alertsSuppressed = req => (req.body && req.body.reports === 'off')
  || (Boolean(req.headers['x-synthetic']) && process.env.NODE_ENV !== 'production');

function sendError(req, res, error, fallbackCode) {
  res.status(error.status || 500).json({
    success: false, error: error.message, errorClass: error.name, field: error.field,
    code: error.code || fallbackCode, reference: error.reference, requestId: req.requestId,
  });
}

router.get('/api/70442bc5/catalog', (_req, res) => res.json(getCatalog()));

router.post('/api/70442bc5/connections', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await connectAccount({
      accountTypeId: body.accountTypeId,
      recordkeeperId: body.recordkeeperId,
      inviteCode: body.inviteCode,
      consent: body.consent,
      suppressAlerts: alertsSuppressed(req),
    }));
  } catch (error) {
    sendError(req, res, error, 'CONNECTION_FAILED');
  }
});

router.get('/api/70442bc5/connections/:connectionId', (req, res) => {
  try {
    res.json(getConnection(req.params.connectionId));
  } catch (error) {
    sendError(req, res, error, 'CONNECTION_LOOKUP_FAILED');
  }
});

module.exports = router;
