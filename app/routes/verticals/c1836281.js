const express = require('express');
const path = require('path');
const { submitContactRequest } = require('../../services/verticals/c1836281');

const router = express.Router();

router.get(['/sumersports/contact-us', '/c1836281/contact-us'], (_req, res) => {
  res.sendFile(path.join(__dirname, '../../public/verticals/c1836281/contact.html'));
});

router.post('/api/c1836281/contact-requests', async (req, res) => {
  const alerts = String(req.get('X-Demo-Alerts') || '').toLowerCase() !== 'off';
  try {
    return res.json(await submitContactRequest(req.body || {}, { alerts }));
  } catch (error) {
    if (error.statusCode !== 400) return res.status(500).json({ success: false, error: 'Could not submit request.' });
    return res.status(400).json({ success: false, error: error.message });
  }
});

module.exports = router;
