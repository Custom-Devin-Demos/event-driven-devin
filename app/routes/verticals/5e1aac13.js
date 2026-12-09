const express = require('express');
const { runPipeline, listPipelines } = require('../../services/verticals/5e1aac13');
const { verifySessionSecret } = require('../../middleware/verify-session-secret');
const router = express.Router();

router.get('/api/5e1aac13/pipelines', (_req, res) => res.json(listPipelines()));

router.post('/api/5e1aac13/runs', verifySessionSecret, async (req, res) => {
  try {
    res.json(await runPipeline(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "Release Center couldn't start this deployment. The environment stays on its current release.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'PIPELINE_RUN_FAILED',
      runNumber: error.runNumber,
      completedStages: invalid ? undefined : error.completedStages,
      failedStage: invalid ? undefined : error.failedStage,
      requestId: req.requestId,
    });
  }
});

module.exports = router;
