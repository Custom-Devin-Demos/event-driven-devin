const express = require('express');
const { changePlan, validatePlanChange, getAccount, PLANS } = require('../../services/verticals/725fa70a');

const router = express.Router();

router.get('/api/725fa70a/account', (_req, res) => {
  res.json({ account: getAccount(), plans: PLANS });
});

router.post('/api/725fa70a/plan-change', async (req, res) => {
  const body = req.body || {};
  const invalid = validatePlanChange(body);
  if (invalid) {
    return res.status(400).json({
      success: false,
      error: invalid.message,
      errorClass: 'ValidationError',
      code: invalid.code,
      requestId: req.requestId,
    });
  }
  try {
    const result = await changePlan({
      serviceId: body.serviceId,
      targetPlanCode: body.targetPlanCode,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: body.devinEmail,
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'PLAN_CHANGE_FAILED',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
