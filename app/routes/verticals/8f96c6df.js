const express = require('express');
const {
  getSnapshot, createBuildRequest, getBuildRequest, listBuildRequests,
} = require('../../services/verticals/8f96c6df');

const router = express.Router();

router.get('/api/8f96c6df/snapshot', (_req, res) => {
  res.json({ success: true, snapshot: getSnapshot(), ...listBuildRequests() });
});

router.post('/api/8f96c6df/build-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const request = await createBuildRequest({ name: typeof body.name === 'string' ? body.name.slice(0, 80) : '' });
    res.json({ success: true, request });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false, error: error.message, code: error.code || 'VOICE_BUILD_FAILED', requestId: req.requestId,
    });
  }
});

router.get('/api/8f96c6df/build-requests/:id', async (req, res) => {
  const request = await getBuildRequest(req.params.id);
  if (!request) {
    res.status(404).json({ success: false, error: 'Pedido não encontrado.' });
    return;
  }
  res.json({ success: true, request });
});

module.exports = router;
