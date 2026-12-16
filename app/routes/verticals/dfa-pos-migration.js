const express = require('express');
const path = require('path');

// Duty Free Americas POS migration reconciliation reports, published by
// `make publish` in pipelines/dfa-pos-migration.
const REPORTS_DIR = path.join(__dirname, '..', '..', 'public', 'verticals', 'dfa-pos-migration');

const router = express.Router();

router.get('/dfa', (req, res, next) => (req.path.endsWith('/') ? next() : res.redirect('/dfa/')));
router.get('/duty-free-americas', (_req, res) => res.redirect('/dfa/'));
router.use('/dfa', express.static(REPORTS_DIR, { index: 'index.html' }));

module.exports = router;
