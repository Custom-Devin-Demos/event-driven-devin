const express = require('express');
const { verifySessionSecret } = require('../../middleware/verify-session-secret');
const { getWorklist, readClaim, postAdjustment, resetAdjustments } = require('../../services/verticals/d31cb88e');

const router = express.Router();
const API = '/api/d31cb88e';

function sendError(res, error) {
  const status = error.statusCode || 500;
  return res.status(status).json({
    error: status === 500 ? 'We couldn’t post this adjustment. The claim and payment amount haven’t changed.' : error.message,
    errorClass: error.name,
    requestId: error.requestId,
  });
}

router.get(`${API}/worklist`, (_req, res) => res.json(getWorklist()));
router.get(`${API}/claims/:claimId`, (req, res) => {
  try {
    res.json(readClaim(req.params.claimId));
  } catch (error) {
    sendError(res, error);
  }
});
router.post(`${API}/claims/:claimId/adjustments`, verifySessionSecret, async (req, res) => {
  try {
    res.json(await postAdjustment(req.params.claimId, req.body || {}));
  } catch (error) {
    sendError(res, error);
  }
});
router.post(`${API}/adjustments/reset`, verifySessionSecret, (_req, res) => {
  try {
    res.json(resetAdjustments());
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;
