const express = require('express');
const path = require('path');
const ops = require('../services/jump-trading-ops');
const logger = require('../telemetry/logger');

const router = express.Router();
const PAGE = path.join(__dirname, '..', 'public', 'jump-trading-ops.html');

router.get(['/jump-trading-ops', '/jump-ops'], (_req, res) => res.sendFile(PAGE));

router.get('/api/jump-trading-ops/state', async (_req, res, next) => {
  try {
    res.json(await ops.getState());
  } catch (err) {
    next(err);
  }
});

router.post('/api/jump-trading-ops/ingest', async (req, res) => {
  try {
    await ops.authorizeIngest(req.get('authorization'));
    res.json(await ops.ingest(req.body));
  } catch (err) {
    if (!err.status || err.status >= 500) logger.warn('Jump trading ops ingest failed', { error: err.message });
    res.status(err.status || 502).json({ error: err.message });
  }
});

router.post('/api/jump-trading-ops/deploy', async (req, res) => {
  try {
    res.json(await ops.dispatchDeploy((req.body || {}).release));
  } catch (err) {
    logger.warn('Jump trading ops deploy dispatch failed', { error: err.message });
    res.status(err.status || 502).json({ error: err.message, workflowUrl: err.workflowUrl });
  }
});

router.post('/api/jump-trading-ops/strategy', (req, res) => {
  try {
    res.json({ strategies: ops.setStrategy(req.body || {}) });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/api/jump-trading-ops/reset', async (req, res) => {
  res.json(await ops.resetDemo({ showcase: Boolean(req.body && req.body.showcase) }));
});

module.exports = router;
