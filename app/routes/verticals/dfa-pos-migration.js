const express = require('express');
const path = require('path');

// Duty Free Americas POS migration reconciliation reports, published by
// `make publish` in pipelines/dfa-pos-migration.
const REPORTS_DIR = path.join(__dirname, '..', '..', 'public', 'verticals', 'dfa-pos-migration');

const router = express.Router();

for (const entry of ['/dfa', '/duty-free-americas']) {
  router.get(entry, (req, res, next) => (req.path.endsWith('/') ? next() : res.redirect('/dfa/')));
}
router.use('/dfa', express.static(REPORTS_DIR, { index: 'index.html' }));

module.exports = router;
