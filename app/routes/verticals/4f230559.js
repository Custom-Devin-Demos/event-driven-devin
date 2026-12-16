const express = require('express');
const { getSnapshot, renderPage } = require('../../services/verticals/4f230559');

const router = express.Router();

router.get('/4f230559/:tenant', (req, res) => {
  try {
    res.set('X-Robots-Tag', 'noindex').type('html').send(renderPage(req.params.tenant));
  } catch (error) {
    res.status(error.status || 500).type('text').send(error.status === 404 ? error.message : 'Dashboard unavailable');
  }
});

router.get('/api/4f230559/:tenant/snapshot', (req, res) => {
  try {
    res.json(getSnapshot(req.params.tenant));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.status === 404 ? error.message : 'Snapshot unavailable' });
  }
});

module.exports = router;
