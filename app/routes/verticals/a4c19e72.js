const express = require('express');
const { CATALOG, STORES, REVISION, quoteCart } = require('../../services/verticals/a4c19e72');
const { rehearsalReason, reportCheckoutError, SESSION_URL, REPO, BASE_BRANCH } = require('../../services/verticals/a4c19e72-alert');
const { reportCheckoutFailureToVanguard } = require('../../services/verticals/a4c19e72-vanguard');
const { DEFAULT_DEMO_MODE, demoModeForRequest } = require('../../services/verticals/a4c19e72-mode');
const router = express.Router();

router.get('/api/a4c19e72/catalog', (_req, res) => {
  res.json({ products: CATALOG, stores: STORES, revision: REVISION, liveTeams: !rehearsalReason(), defaultMode: DEFAULT_DEMO_MODE, sessionUrl: SESSION_URL, sourceUrl: `${REPO}/tree/${BASE_BRANCH}`, fixUrl: process.env.LOWES_DEMO_FIX_PR_URL || null });
});

router.post('/api/a4c19e72/checkout', async (req, res) => {
  try { res.json(quoteCart(req.body)); }
  catch (error) {
    // Exactly one alert path per failure: Devin Oncall (Vanguard) or the original responder card.
    const mode = error.status === 400 ? undefined : demoModeForRequest(req);
    let alert, vanguard;
    if (mode === 'oncall') vanguard = await reportCheckoutFailureToVanguard(error, req.body).catch(() => ({ sent: false, error: 'vanguard routing failed' }));
    else if (mode === 'responder') alert = await reportCheckoutError(error, req.body);
    res.status(error.status || 500).json({ success: false, demo: true, mode, alert, vanguard, code: error.status === 400 ? 'INVALID_CART' : 'PICKUP_QUOTE_FAILED', error: error.status === 400 ? error.message : 'We couldn’t prepare your pickup checkout. Your cart is saved.', diagnostic: error.message });
  }
});

module.exports = router;
