const express = require('express');
const path = require('path');
const svc = require('../../services/verticals/36a12699');

const router = express.Router();
const { SLUG, BASE_PATH } = svc;
const BOARD = path.join(__dirname, '..', '..', 'public', 'verticals', `${SLUG}.html`);

// Prototypes are generated from meeting input, so they run sandboxed: inline
// code only, no network, no same-origin access to the rest of devindemos.com.
// frame-ancestors 'self' lets the board preview them (nginx maps SAMEORIGIN).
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
  'sandbox allow-scripts allow-modals',
].join('; ');

function sendError(res, error, fallbackCode) {
  res.status(error.statusCode || 500).json({ success: false, error: error.message, code: error.code || fallbackCode });
}

router.get([BASE_PATH, `/${SLUG}/ideas`], (_req, res) => res.sendFile(BOARD));

router.get([`${BASE_PATH}/:tile`, `/${SLUG}/ideas/:tile`], (req, res) => {
  const resolved = svc.resolveAppFile(req.params.tile);
  if (!resolved) return res.status(404).send('Prototipo no encontrado');
  res.set({
    'Content-Security-Policy': APP_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'X-App-Source': resolved.live ? 'live' : 'rehearsal',
  });
  return res.sendFile(resolved.file);
});

router.get(`/api/${SLUG}/ideas`, async (_req, res) => {
  res.json({ success: true, ...(await svc.listIdeas()) });
});

router.post(`/api/${SLUG}/ideas/:tile/build`, async (req, res) => {
  try {
    const entry = await svc.startBuild(req.params.tile, {
      idea: typeof req.body?.idea === 'string' ? req.body.idea.slice(0, 2000) : '',
      presenter: req.get('x-presenter-key'),
    });
    res.json({ success: true, tile: entry });
  } catch (error) {
    sendError(res, error, 'BUILD_FAILED');
  }
});

router.post(`/api/${SLUG}/ideas/:tile/reset`, (req, res) => {
  try {
    res.json({ success: true, tile: svc.resetTile(req.params.tile, { presenter: req.get('x-presenter-key') }) });
  } catch (error) {
    sendError(res, error, 'RESET_FAILED');
  }
});

router.post(
  `/api/${SLUG}/ideas/:tile/publish`,
  express.text({ type: ['text/html', 'text/plain'], limit: svc.MAX_HTML_BYTES }),
  (req, res) => {
    try {
      res.json({ success: true, ...svc.publish(req.params.tile, req.get('authorization'), req.body) });
    } catch (error) {
      sendError(res, error, 'PUBLISH_FAILED');
    }
  },
);

router.use(`/api/${SLUG}`, (err, _req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({ success: false, error: 'HTML demasiado grande.', code: 'HTML_TOO_LARGE' });
  }
  return next(err);
});

module.exports = router;
