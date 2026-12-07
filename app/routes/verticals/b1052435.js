const express = require('express');
const { getWorklist, getClaim, scrubAndSubmitClaim } = require('../../services/verticals/b1052435');
const router = express.Router();

router.get('/api/b1052435/worklist', (_req, res) => res.json(getWorklist()));

router.get('/api/b1052435/claims/:claimId', (req, res) => {
  const claim = getClaim(req.params.claimId);
  if (!claim) return res.status(404).json({ success: false, error: 'Claim not found', code: 'CLAIM_NOT_FOUND' });
  return res.json(claim);
});

router.post('/api/b1052435/claims/:claimId/scrub', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await scrubAndSubmitClaim({
      claimId: req.params.claimId,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: typeof body.devinEmail === 'string' && /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(body.devinEmail) ? body.devinEmail : undefined,
    }));
  } catch (error) {
    res.status(error.status || 500).json({ success: false, error: error.message, errorClass: error.name, code: error.code });
  }
});

module.exports = router;
