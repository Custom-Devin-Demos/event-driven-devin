const express = require('express');
const {
  answer,
  confirmPix,
  getProfile,
  createSkillRequest,
  getSkillRequest,
  listSkillRequests,
} = require('../../services/verticals/1c7c9ffb');

const router = express.Router();

const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max) : undefined);

function sendError(res, req, error, fallbackCode) {
  res.status(error.statusCode || 500).json({
    success: false,
    error: error.statusCode ? error.message : 'Algo deu errado. Tente novamente.',
    code: error.code || fallbackCode,
    requestId: req.requestId,
  });
}

router.get('/api/1c7c9ffb/profile', (_req, res) => {
  res.json({ success: true, ...getProfile() });
});

router.post('/api/1c7c9ffb/chat', (req, res) => {
  const body = req.body || {};
  try {
    res.json({ success: true, reply: answer(clip(body.message, 500)) });
  } catch (error) {
    sendError(res, req, error, 'CHAT_FAILED');
  }
});

router.post('/api/1c7c9ffb/pix', (req, res) => {
  const body = req.body || {};
  try {
    res.json({ success: true, receipt: confirmPix({ contactId: clip(body.contactId, 32), amount: body.amount }) });
  } catch (error) {
    sendError(res, req, error, 'PIX_FAILED');
  }
});

router.get('/api/1c7c9ffb/skill-requests', (_req, res) => {
  res.json({ success: true, ...listSkillRequests() });
});

router.post('/api/1c7c9ffb/skill-requests', async (req, res) => {
  const body = req.body || {};
  try {
    const request = await createSkillRequest({
      request: clip(body.request, 2000),
      name: clip(body.name, 80),
      devinUserId: clip(body.devinUserId, 128),
      devinOrgId: clip(body.devinOrgId, 128),
    });
    res.json({ success: true, request });
  } catch (error) {
    sendError(res, req, error, 'SKILL_REQUEST_FAILED');
  }
});

router.get('/api/1c7c9ffb/skill-requests/:id', async (req, res) => {
  const request = await getSkillRequest(clip(req.params.id, 32));
  if (!request) {
    res.status(404).json({ success: false, error: 'Pedido não encontrado.' });
    return;
  }
  res.json({ success: true, request });
});

module.exports = router;
