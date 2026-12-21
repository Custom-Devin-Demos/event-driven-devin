const crypto = require('crypto');
const express = require('express');
const path = require('path');
const { startSignIn, verifySignIn, getTenant, demoUsers } = require('../../services/verticals/8d4925c6');

const router = express.Router();

const PAGE = path.join(__dirname, '..', '..', 'public', 'verticals', '8d4925c6.html');

function sendError(req, res, error, reference) {
  res.status(error.statusCode || 500).json({
    success: false,
    error: error.message,
    errorClass: error.name,
    code: error.code || 'IDENTITY_VERIFICATION_FAILED',
    reference,
    requestId: req.requestId,
  });
}

// Every demo owner gets their own unlisted URL: /8d4925c6/<tenant>. The bare
// slug is served by the vertical registry but carries no tenant, so its form
// refuses to sign in rather than running against someone else's demo state.
router.get('/8d4925c6/:tenant', (req, res, next) => {
  if (!getTenant(req.params.tenant)) return next();
  res.set('X-Robots-Tag', 'noindex, nofollow');
  return res.sendFile(PAGE);
});

router.get('/api/8d4925c6/:tenant/users', (req, res) => {
  const users = demoUsers(req.params.tenant);
  if (!users) return res.status(404).json({ success: false, code: 'UNKNOWN_TENANT' });
  return res.json({ success: true, users });
});

router.post('/api/8d4925c6/:tenant/signin', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await startSignIn({ tenant: req.params.tenant, userId: body.userId, password: body.password }));
  } catch (error) {
    sendError(req, res, error);
  }
});

router.post('/api/8d4925c6/:tenant/verify', async (req, res) => {
  const body = req.body || {};
  const reference = `SEC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  try {
    res.json(await verifySignIn({
      tenant: req.params.tenant,
      token: body.token,
      code: body.code,
      reference,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    }));
  } catch (error) {
    sendError(req, res, error, reference);
  }
});

module.exports = router;
