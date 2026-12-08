const express = require('express');
const Sentry = require('@sentry/node');
const { SAILINGS, ADD_ONS, priceAddOn } = require('../../services/verticals/8ec31d7a');

const router = express.Router();
const api = '/api/8ec31d7a';

router.get(`${api}/catalog`, (_req, res) => {
  res.json({ sailings: SAILINGS, addOns: ADD_ONS });
});

router.post([`${api}/checkout`, '/api/oncall/cruiseplanner/checkout'], (req, res) => {
  const { bookingId, addOnId, useMemberPricing } = req.body || {};
  const sailing = SAILINGS.find(({ id }) => id === bookingId);
  const addOn = ADD_ONS.find(({ id }) => id === addOnId);
  if (!sailing || !addOn || typeof useMemberPricing !== 'boolean') {
    return res.status(400).json({ error: 'Choose a sailing and an available add-on.' });
  }

  try {
    const pricing = priceAddOn(sailing, addOn, useMemberPricing);
    return res.json({ ...pricing, confirmation: `CP-${req.requestId.slice(0, 8).toUpperCase()}` });
  } catch (error) {
    if (process.env.SENTRY_DSN) {
      Sentry.captureException(error, {
        tags: {
          customer: '8ec31d7a',
          service: 'cruise-planner-checkout',
          booking_id: sailing.id,
          ship: sailing.ship,
          loyalty_tier: sailing.tier,
          add_on: addOn.id,
          pricing_basis: addOn.basis,
        },
        contexts: {
          checkout: { request_id: req.requestId, guest_count: sailing.guests, sailing_nights: sailing.nights },
        },
      });
    }
    return res.status(500).json({
      code: 'RCL-PRC-500',
      error: 'We couldn’t confirm your add-on. Your selection is still in your cart. No payment was taken.',
      requestId: req.requestId,
    });
  }
});

module.exports = router;
