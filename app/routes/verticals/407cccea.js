const express = require('express');
const {
  loadCatalog,
  SHELF_OPTIONS,
  LATENCY_SLO,
} = require('../../services/verticals/407cccea');

const router = express.Router();

router.get('/api/407cccea/config', (_req, res) => {
  res.json({
    success: true,
    shelves: SHELF_OPTIONS,
    defaultShelf: 'all',
    budgetMs: LATENCY_SLO.budgetMs,
  });
});

router.post('/api/407cccea/estore/catalog', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await loadCatalog({
      shelf: body.shelf,
      devinUserId: typeof body.devinUserId === 'string' ? body.devinUserId : undefined,
      devinOrgId: typeof body.devinOrgId === 'string' ? body.devinOrgId : undefined,
      devinEmail: typeof body.devinEmail === 'string' ? body.devinEmail : undefined,
    });
    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'ESTORE_CATALOG_FAILED',
      requestId: error.requestId || req.requestId,
    });
  }
});

module.exports = router;
