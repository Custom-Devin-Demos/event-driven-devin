/**
 * Per-browser Lowe's demo mode, chosen in the ?ops=1 presenter toolbar.
 * Same mechanism as the hub's alert destination: the page saves the choice in
 * localStorage and mirrors it into a cookie, so the checkout request carries it.
 *   oncall    (default) Grafana alert -> mock Vanguard -> Devin Oncall
 *   responder the original Lowe's Teams card for the Lowe's Checkout Automation
 */
const DEMO_MODES = ['oncall', 'responder'];
const DEFAULT_DEMO_MODE = 'oncall';
const COOKIE_RE = /(?:^|;\s*)lowes_demo_mode=(oncall|responder)(?=;|$)/;

function normalizeDemoMode(value) {
  return DEMO_MODES.includes(value) ? value : null;
}

function demoModeFromCookie(cookieHeader) {
  const match = COOKIE_RE.exec(cookieHeader || '');
  return match ? match[1] : null;
}

function demoModeForRequest(req) {
  return demoModeFromCookie(req && req.headers && req.headers.cookie) || DEFAULT_DEMO_MODE;
}

module.exports = { DEMO_MODES, DEFAULT_DEMO_MODE, normalizeDemoMode, demoModeFromCookie, demoModeForRequest };
