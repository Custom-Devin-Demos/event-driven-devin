const express = require('express');
const path = require('path');
const svc = require('../../services/verticals/d5c39e26');

const router = express.Router();
const { SLUG } = svc;
const PAGES = path.join(__dirname, '..', '..', 'public', 'verticals', SLUG);
const BASES = ['/bradesco', `/${SLUG}`];

// Mini-apps are generated from meeting input, so they run sandboxed: inline
// code only, no network, no same-origin access to the rest of devindemos.com.
const APP_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts allow-modals allow-popups',
].join('; ');

function sendError(res, error, fallbackCode) {
  res.status(error.statusCode || 500).json({ success: false, error: error.message, code: error.code || fallbackCode });
}

const page = (file) => (_req, res) => res.sendFile(path.join(PAGES, file));

for (const base of BASES) {
  router.get(`${base}/cockpit`, page('cockpit.html'));
  router.get(`${base}/ideias`, page('ideias.html'));
  router.get(`${base}/filme`, page('filme.html'));
  router.get(`${base}/ideias/:leader`, (req, res) => {
    const resolved = svc.resolveAppFile(req.params.leader);
    if (!resolved) return res.status(404).send('App não encontrado');
    res.set({
      'Content-Security-Policy': APP_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'X-App-Source': resolved.live ? 'live' : 'rehearsal',
    });
    return res.sendFile(resolved.file);
  });
}

router.get(`/api/${SLUG}/ideias`, async (_req, res) => {
  res.json({ success: true, ...(await svc.listIdeas()) });
});

router.post(`/api/${SLUG}/ideias/:leader/build`, async (req, res) => {
  try {
    const entry = await svc.startBuild(req.params.leader, {
      idea: typeof req.body?.idea === 'string' ? req.body.idea.slice(0, 2000) : '',
      presenter: req.get('x-presenter-key'),
    });
    res.json({ success: true, leader: entry });
  } catch (error) {
    sendError(res, error, 'BUILD_FAILED');
  }
});

router.post(`/api/${SLUG}/ideias/:leader/reset`, (req, res) => {
  try {
    res.json({ success: true, leader: svc.resetLeader(req.params.leader, { presenter: req.get('x-presenter-key') }) });
  } catch (error) {
    sendError(res, error, 'RESET_FAILED');
  }
});

router.post(
  `/api/${SLUG}/ideias/:leader/publish`,
  express.text({ type: ['text/html', 'text/plain'], limit: svc.MAX_HTML_BYTES }),
  (req, res) => {
    try {
      res.json({ success: true, ...svc.publish(req.params.leader, req.get('authorization'), req.body) });
    } catch (error) {
      sendError(res, error, 'PUBLISH_FAILED');
    }
  },
);

router.get(`/api/${SLUG}/cockpit`, async (_req, res) => {
  res.json({ success: true, ...(await svc.getCockpit()) });
});

router.get(`/api/${SLUG}/filme`, (_req, res) => {
  res.json({ success: true, ...svc.getFilme() });
});

router.use(`/api/${SLUG}`, (err, _req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ success: false, error: 'HTML grande demais.', code: 'HTML_TOO_LARGE' });
  }
  return next(err);
});

module.exports = router;
