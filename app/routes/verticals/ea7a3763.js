const express = require('express');
const { getDashboard, generateRefreshPlan } = require('../../services/verticals/ea7a3763');

const router = express.Router();

router.get('/api/ea7a3763/dashboard', (_req, res) => res.json(getDashboard()));

/**
 * POST /api/ea7a3763/refresh-plan — technology refresh plan for one lab or "all".
 */
router.post('/api/ea7a3763/refresh-plan', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await generateRefreshPlan({
      labId: body.labId,
      devinUserId: body.devinUserId,
      devinOrgId: body.devinOrgId,
      devinEmail: typeof body.devinEmail === 'string' && /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(body.devinEmail) ? body.devinEmail : undefined,
    }));
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'REFRESH_PLAN_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
