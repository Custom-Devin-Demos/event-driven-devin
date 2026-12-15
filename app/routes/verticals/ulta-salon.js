const express = require('express');
const path = require('path');

// Static Vite build of COG-GTM/cogbeauty-app web/ (built with --base=/ulta-salon/).
const APP_DIR = path.join(__dirname, '..', '..', 'public', 'verticals', 'ulta-salon-app');
const INDEX = path.join(APP_DIR, 'index.html');

const router = express.Router();

router.get(['/ulta-salon', '/ulta-salon/'], (_req, res) => res.sendFile(INDEX));
router.use('/ulta-salon', express.static(APP_DIR, { index: false, redirect: false }));

module.exports = router;
