const express = require('express');
const {
  transmitBatch, getBatch, listBatches, JIRA_PROJECT_KEY, JIRA_BOARD_URL,
} = require('../../services/verticals/66fbd019');

const router = express.Router();

router.get('/api/66fbd019/batches', (req, res) => {
  res.json({ batches: listBatches() });
});

router.get('/api/66fbd019/batches/:batchId', (req, res) => {
  const batch = getBatch(String(req.params.batchId));
  if (!batch) {
    res.status(404).json({ success: false, error: 'Unknown filing batch.' });
    return;
  }
  res.json({ success: true, batch });
});

router.post('/api/66fbd019/batches/:batchId/transmit', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await transmitBatch({
      batchId: String(req.params.batchId),
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    });
    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'IRIS_TRANSMIT_FAILED',
      transmissionId: error.transmissionId,
      sentryEventId: error.sentryEventId,
      jira: error.jira || null,
      devinAssigned: Boolean(error.devinAssigned),
      jiraBoard: error.devinAssigned && !error.jira ? { project: JIRA_PROJECT_KEY, url: JIRA_BOARD_URL } : null,
      requestId: req.requestId,
    });
  }
});

module.exports = router;
