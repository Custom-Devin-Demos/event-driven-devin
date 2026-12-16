const express = require('express');
const { verifyIdentity, quotePlans } = require('../../services/verticals/b25c3f24');

const router = express.Router();

/**
 * GET /api/b25c3f24/plans?amount=500&merchant=solstice — plan quotes for a
 * purchase amount. Used by the web checkout and the Affirm iOS app.
 */
router.get('/api/b25c3f24/plans', (req, res) => {
  try {
    res.json(quotePlans({
      amount: req.query.amount === undefined ? undefined : req.query.amount,
      merchant: req.query.merchant || undefined,
    }));
  } catch (error) {
    res.status(error.statusCode || 500).json({
      error: error.message,
      errorClass: error.name,
      code: error.code || 'PLAN_QUOTE_FAILED',
    });
  }
});

/**
 * POST /api/b25c3f24/verify-identity — verifies the shopper's identity
 */
router.post('/api/b25c3f24/verify-identity', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await verifyIdentity({
      planId: body.planId || 'plan-12',
      ssnLast4: body.ssnLast4,
      orderTotal: body.orderTotal || 1944.39,
      merchant: body.merchant || 'brilliant-earth',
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
      code: error.code || 'IDENTITY_VERIFICATION_FAILED',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
