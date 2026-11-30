const express = require('express');
const { publishModel, getWorkspace, getModel, resetPublishing, MODELS, DESTINATIONS } = require('../../services/verticals/4c0bd211');

const router = express.Router();

const has = (map, id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(map, id);

// `reports: 'off'` (or `?reports=off` on the page) keeps the planted failure but skips Sentry/Slack/Devin; `x-synthetic` is local-only.
const alertsSuppressed = (req) => (req.body && req.body.reports === 'off')
  || (Boolean(req.headers['x-synthetic']) && process.env.NODE_ENV !== 'production');

function demoId(req) {
  const id = req.get('x-demo-id');
  return typeof id === 'string' ? id.slice(0, 64) : '';
}

router.get('/api/4c0bd211/workspace', (req, res) => {
  res.json({ success: true, ...getWorkspace(demoId(req)) });
});

router.get('/api/4c0bd211/models/:id', (req, res) => {
  if (!has(MODELS, req.params.id)) {
    return res.status(404).json({ success: false, error: 'Unknown model', code: 'NOT_FOUND' });
  }
  return res.json({ success: true, model: getModel(req.params.id, demoId(req)) });
});

router.post('/api/4c0bd211/publishing/reset', (req, res) => {
  resetPublishing(demoId(req));
  res.json({ success: true });
});

router.post('/api/4c0bd211/models/:id/publish', async (req, res) => {
  const body = req.body || {};
  if (!has(MODELS, req.params.id)) {
    return res.status(400).json({ success: false, error: 'Unknown model', code: 'VALIDATION_ERROR' });
  }
  if (!has(DESTINATIONS, body.destinationId)) {
    return res.status(400).json({ success: false, error: 'Select a publishing destination', code: 'VALIDATION_ERROR' });
  }
  try {
    const result = await publishModel({
      modelId: req.params.id,
      destinationId: body.destinationId,
      publishedName: body.publishedName,
      demoId: demoId(req),
      alertsSuppressed: alertsSuppressed(req),
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
      requestId: req.requestId,
    });
    return res.json(result);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ success: false, error: error.message, code: 'VALIDATION_ERROR' });
    }
    return res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: 'MODEL_PUBLISH_FAILED',
      publishId: error.publishId,
      requestId: req.requestId,
    });
  }
});

module.exports = router;
