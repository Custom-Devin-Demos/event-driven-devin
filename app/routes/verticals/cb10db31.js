const express = require('express');
const { getConfig, loadStep, submitApplication } = require('../../services/verticals/cb10db31');

const router = express.Router();

function optionalString(value) {
  return typeof value === 'string' ? value : undefined;
}

function alertsEnabled(req) {
  if (String(req.headers['x-demo-alerts'] || '').toLowerCase() === 'off') return false;
  return !(req.headers['x-synthetic'] && process.env.NODE_ENV !== 'production');
}

function sendError(req, res, error, fallbackCode) {
  return res.status(error.statusCode || 500).json({
    success: false,
    error: error.message,
    errorClass: error.name,
    code: error.code || fallbackCode,
    requestId: req.requestId,
  });
}

router.get('/api/cb10db31/config', (_req, res) => {
  res.json(getConfig());
});

router.post('/api/cb10db31/application/steps', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await loadStep({
      applicationId: optionalString(body.applicationId),
      step: body.step,
      answers: body.answers,
      devinUserId: optionalString(body.devinUserId),
      devinOrgId: optionalString(body.devinOrgId),
      devinEmail: optionalString(body.devinEmail),
    }, { alerts: alertsEnabled(req) });
    return res.json(result);
  } catch (error) {
    return sendError(req, res, error, 'STEP_LOAD_FAILED');
  }
});

router.post('/api/cb10db31/application/submit', (req, res) => {
  try {
    const body = req.body || {};
    return res.json(submitApplication({ answers: body.answers, contact: body.contact }));
  } catch (error) {
    return sendError(req, res, error, 'SUBMIT_FAILED');
  }
});

module.exports = router;
