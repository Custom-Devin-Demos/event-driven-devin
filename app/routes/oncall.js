const express = require('express');
const path = require('path');
const fs = require('fs');
const logger = require('../telemetry/logger');
const {
  ALERT_SCENARIOS,
  postOncallAlert,
  INFRA_INCIDENTS,
  postOncallInfraIncident,
  getInfraState,
  isPlainObject,
  setOncallConfigOverride,
  getOncallConfigView,
} = require('../services/oncall');
const { getOncallSkin, ONCALL_SKINS } = require('../../config/oncall-skins');
const { createBatchSettlement } = require('../services/oncall-verticals/batchsettlement');
const batchSettlementRouter = require('./batchsettlement');
const { normalizeAlertDestination } = require('../services/alert-destination');
const { BATCH: STATESTREET_BATCH, releaseSettlementBatch } = require('../services/oncall-verticals/statestreet');
const { BATCH: REGIONS_BILLS, submitBillPayments } = require('../services/oncall-verticals/regions');
const { BATCH: WEALTH_REBALANCE, submitRebalance } = require('../services/oncall-verticals/wealthrebalance');
const { BILL: XFINITY_BILL, submitPayment: submitXfinityPayment } = require('../services/oncall-verticals/billpayments');
const { BATCH: CIBC_PAYMENT, sendMoney } = require('../services/oncall-verticals/cibc-etransfer');
const { BATCH: LB_REROUTE, rerouteOrders } = require('../services/oncall-verticals/logicbroker-reroute');
const { STORE: WALMART_PICKUP_STORE, reservePickupSlot } = require('../services/oncall-verticals/walmartfulfillment');
const { ACCOUNT: ROGERS_ESIM_ACCOUNT, activateEsim } = require('../services/oncall-verticals/rogers-esim');
const { isTeamsWebhookUrl } = require('../services/teams');
const { createOlbRouter, rebaseOlbLinks } = require('../services/verticals/e7fd3fee-olb');
const {
  FLEET,
  isFleetReport,
  normalizeReport: normalizeFleetReport,
  reportEtaFailure,
  getEtaFailureStatus,
} = require('../services/oncall-verticals/fleet');
const {
  CARDLOCK,
  isCardLockReport,
  normalizeReport: normalizeCardLockReport,
  reportLockLatency,
  getLockLatencyStatus,
} = require('../services/oncall-verticals/cardlock');
const kestrelMobile = require('../services/oncall-verticals/kestrel-mobile');
const portfolioAnalytics = require('../services/oncall-verticals/portfolio-analytics');
const {
  PARTIFUL,
  isPartifulReport,
  normalizeReport: normalizePartifulReport,
  reportRsvpPageFailure,
  getRsvpPageFailureStatus,
} = require('../services/oncall-verticals/partiful');
const {
  ACCOUNT_OPENING,
  isAccountOpeningReport,
  isKnownReference: isKnownAccountOpeningReference,
  hasReference: hasAccountOpeningReference,
  normalizeReport: normalizeAccountOpeningReport,
  reportIdCheckFailure,
} = require('../services/oncall-verticals/account-opening');

const router = express.Router();
const VERTICALS_DIR = path.resolve(__dirname, '..', 'public', 'verticals');

function verticalPagePath(file) {
  if (typeof file !== 'string' || !file.endsWith('.html')) return null;
  const resolved = path.resolve(VERTICALS_DIR, file);
  return resolved.startsWith(VERTICALS_DIR + path.sep) ? resolved : null;
}

const SCENARIO_PAGE_PATHS = Object.create(null);
for (const scenario of Object.values(ALERT_SCENARIOS)) {
  const pagePath = verticalPagePath(scenario.page);
  if (pagePath) SCENARIO_PAGE_PATHS[scenario.vertical] = pagePath;
}
const SKIN_PAGE_PATHS = Object.create(null);
for (const skin of Object.values(ONCALL_SKINS)) {
  const scenario = ALERT_SCENARIOS[skin.vertical];
  const pageFile = (skin.page && skin.page.file) || (scenario && scenario.page);
  const pagePath = verticalPagePath(pageFile);
  if (pagePath) SKIN_PAGE_PATHS[skin.slug] = pagePath;
}

/**
 * Per-IP hourly caps on the on-call mutation endpoints. These endpoints
 * create real Slack messages and Datadog incidents, so unauthenticated
 * drive-by traffic must not be able to spam them unbounded — while one
 * abusive caller must not lock out legitimate presenters. Sliding
 * one-hour window, in-process; the legacy vertical APIs and all
 * GET/state endpoints are uncapped. Invalid requests (unknown vertical
 * or infra kind) are rejected before consuming quota.
 */
const ONCALL_HOURLY_CAPS = {
  trigger: 50,
  settlement: 50,
  batchSettlement: 50,
  regionsBillPay: 50,
  wealthRebalance: 50,
  xfinityBillPay: 50,
  cibcEtransfer: 50,
  logicbrokerReroute: 50,
  walmartPickup: 50,
  rogersEsim: 50,
  alert: 50,
  infra: 50,
  config: 120,
};
const capWindows = new Map();
const CAP_WINDOW_MS = 3600000;

// The app sits behind nginx, which appends the real client address to
// X-Forwarded-For; the last entry is the one our proxy added and the only
// one a caller cannot spoof. Direct connections fall back to the socket.
function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const parts = forwarded.split(',');
    return parts[parts.length - 1].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function oncallCap(name) {
  const limit = ONCALL_HOURLY_CAPS[name];
  if (!limit) throw new Error(`No hourly cap configured for "${name}"`);
  return (req, res, next) => {
    const now = Date.now();
    const cutoff = now - CAP_WINDOW_MS;
    const key = `${name}:${clientIp(req)}`;
    let window = capWindows.get(key);
    if (!window) {
      window = [];
      capWindows.set(key, window);
    }
    while (window.length && window[0] <= cutoff) window.shift();
    if (window.length >= limit) {
      logger.warn('On-Call hourly cap hit', { cap: name, limit, ip: clientIp(req) });
      const retryAfterSec = Math.ceil((window[0] + CAP_WINDOW_MS - now) / 1000);
      res.set('Retry-After', String(Math.max(retryAfterSec, 1)));
      return res.status(429).json({
        ok: false,
        error: `Hourly limit reached for this action (${limit}/hour). Try again later.`,
      });
    }
    window.push(now);
    if (window.length === 1) pruneCapWindows(cutoff);
    next();
  };
}

// Drop idle per-IP windows so the map cannot grow unbounded.
function pruneCapWindows(cutoff) {
  for (const [key, window] of capWindows) {
    while (window.length && window[0] <= cutoff) window.shift();
    if (!window.length) capWindows.delete(key);
  }
}

// Keep the on-call surface out of search indexes; it is shared by URL only.
router.use('/oncall', (_req, res, next) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});

/**
 * Tag the caller's browser with the run's degradation cookie: only requests
 * carrying it see that run's live symptoms (see the scoping middleware in
 * server.js), so a demo never degrades the site for anyone else.
 */
function setRunCookie(res, runRef, windowMinutes) {
  if (!runRef) return;
  // Outlives the degradation window by a grace period so the page can still
  // show the terminal state (resolved / auto-resolve failed) after it ends.
  res.cookie('oncall_run', runRef, {
    path: '/',
    maxAge: ((windowMinutes || 30) + 15) * 60000,
    sameSite: 'lax',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
  });
}

const ALERT_CARD_KEYS = new Set([
  'title', 'service', 'endpointLabel', 'release', 'team', 'metricQuery', 'metricValue', 'threshold',
  'baseline', 'symptom', 'impact',
]);
for (const skin of Object.values(ONCALL_SKINS)) {
  if (!ALERT_SCENARIOS[skin.vertical]) {
    logger.warn('On-Call skin references unknown vertical', {
      skin: skin.slug,
      vertical: skin.vertical,
    });
  }
  const pageFile = skin.page && skin.page.file;
  if (
    pageFile &&
    !fs.existsSync(path.join(__dirname, '..', 'public', 'verticals', pageFile))
  ) {
    logger.warn('On-Call skin references missing page file', {
      skin: skin.slug,
      pageFile,
    });
  }
  if (skin.alertCard != null) {
    const invalidAlertCardKeys = isPlainObject(skin.alertCard)
      ? Object.entries(skin.alertCard)
        .filter(([key, value]) => !ALERT_CARD_KEYS.has(key) || typeof value !== 'string')
        .map(([key]) => key)
      : ['alertCard'];
    if (invalidAlertCardKeys.length) {
      logger.warn('On-Call skin alertCard has unknown or non-string fields', {
        skin: skin.slug,
        fields: invalidAlertCardKeys,
      });
    }
  }
}

/**
 * Serialize a value as a JS literal safe for embedding in an inline <script>.
 */
function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Rebrand a served vertical page with a skin's company name, mark, title,
 * and theme variables, and hide the demo-hub back link. Applied on top of
 * the on-call shim so the shared URL looks like the customer's own product.
 */
function buildSkinBrandShim(skin) {
  const page = skin.page || {};
  const rebrand = !page.file;
  const themeVars = Object.entries(page.theme || (rebrand ? skin.theme : {}) || {})
    .filter(([k, v]) => /^--[a-z0-9-]+$/i.test(k) && /^[^<>{};]*$/.test(String(v)))
    .map(([k, v]) => `${k}: ${v};`)
    .join(' ');
  // A skin with its own custom page file (page.file) is natively branded:
  // skip the title/logo rewrite and only remove the back link and add the
  // disclaimer bar.
  return `
  <style>:root { ${themeVars} }</style>
  <script>
    (function () {
      if (${JSON.stringify(rebrand)}) document.title = ${jsLiteral(page.title || skin.company)};
      var logo = ${JSON.stringify(rebrand)} ? document.querySelector('.logo') : null;
      if (logo) {
        logo.textContent = '';
        var mark = document.createElement('div');
        mark.className = 'logo-mark';
        mark.textContent = ${jsLiteral(skin.brandMark || '')};
        logo.appendChild(mark);
        logo.appendChild(document.createTextNode(${jsLiteral(skin.company)}));
      }
      var back = document.querySelector('.back-link');
      if (back) back.remove();
      var disclaimer = ${jsLiteral(skin.disclaimer || '')};
      if (disclaimer) {
        var bar = document.createElement('div');
        bar.style.cssText = 'background:#fef3c7;color:#92400e;font-size:12px;font-weight:600;text-align:center;padding:8px 16px;';
        bar.textContent = disclaimer;
        document.body.insertBefore(bar, document.body.firstChild);
      }
    })();
  </script>`;
}

/**
 * GET /oncall/c/:slug — the customer's single branded demo page: the skin's
 * chosen vertical page rebranded, with the on-call shim active. This is the
 * URL a DE shares for a custom demo; the /oncall hub itself is never skinned.
 * Registered before /oncall/:vertical so "c" is never treated as a vertical.
 */
function decorateSkinHtml(skin, scenario, html) {
  const page = skin.siteReplica === 'e7fd3fee-olb' ? rebaseOlbLinks(html, `/oncall/c/${skin.slug}/olb`) : html;
  return page.replace('</body>', () => `${buildOncallShim(scenario, skin.slug, skin.hideRibbon, skin)}\n${buildSkinBrandShim(skin)}\n</body>`);
}

function serveSkinPage(skin, res, next) {
  const scenario = ALERT_SCENARIOS[skin.vertical];
  if (!scenario) return next();
  const pagePath = SKIN_PAGE_PATHS[skin.slug];
  if (!pagePath) return next();
  fs.readFile(pagePath, 'utf8', (err, html) => {
    if (err) return next(err);
    res.type('html').send(decorateSkinHtml(skin, scenario, html));
  });
}

/**
 * Skins with siteReplica 'e7fd3fee-olb' carry the whole Online Banking replica
 * under /oncall/c/<slug>/olb, every page shimmed, so the presenter can sign in
 * and navigate exactly as on /e7fd3fee/olb.
 */
for (const skin of Object.values(ONCALL_SKINS)) {
  const scenario = ALERT_SCENARIOS[skin.vertical];
  if (skin.siteReplica !== 'e7fd3fee-olb' || !scenario) continue;
  router.use(createOlbRouter(`/oncall/c/${skin.slug}/olb`, (html) => decorateSkinHtml(skin, scenario, html)));
}

router.get('/oncall/c/:slug', (req, res, next) => {
  const skin = getOncallSkin(req.params.slug);
  if (!skin) return next();
  serveSkinPage(skin, res, next);
});

/**
 * A native skin page whose primary action only exists as an on-call endpoint
 * (skin.oncallOnly) has no working unshimmed variant, so its direct
 * /<page-slug> URL (which the vertical page registry would otherwise serve
 * bare) is served shimmed, identical to /oncall/c/:slug.
 */
for (const skin of Object.values(ONCALL_SKINS)) {
  if (!skin.oncallOnly || !skin.page || !skin.page.file) continue;
  router.get(`/${path.basename(skin.page.file, '.html')}`, (_req, res, next) => serveSkinPage(skin, res, next));
}

function serveOncallScenarioPage(scenario, res, next) {
  const pagePath = SCENARIO_PAGE_PATHS[scenario.vertical];
  if (!pagePath) return next();
  fs.readFile(pagePath, 'utf8', (err, html) => {
    if (err) return next(err);
    res.type('html').send(html.replace('</body>', `${buildOncallShim(scenario)}\n</body>`));
  });
}

for (const scenario of Object.values(ALERT_SCENARIOS)) {
  if (!scenario.oncallOnly || !scenario.page) continue;
  router.get(`/${path.basename(scenario.page, '.html')}`, (_req, res, next) => (
    serveOncallScenarioPage(scenario, res, next)
  ));
}

// Friendly direct URLs (skin.paths, e.g. /coppel-oncall), served like /oncall/c/:slug.
for (const skin of Object.values(ONCALL_SKINS)) {
  for (const urlPath of skin.paths || []) {
    router.get(urlPath, (_req, res, next) => serveSkinPage(skin, res, next));
  }
}

/**
 * Healthcare templates (pbm, payer, lifesciences) are also served under the
 * healthcare hub: /oncall/healthcare/<template> is the template page, and
 * /oncall/healthcare/<template>/:slug is a skin built on that template (the
 * same page as /oncall/c/:slug). Non-healthcare demos get no new URLs.
 */
const HEALTHCARE_TEMPLATES = Object.keys(ALERT_SCENARIOS)
  .filter((key) => ALERT_SCENARIOS[key].group === 'healthcare');
for (const template of HEALTHCARE_TEMPLATES) {
  router.get(`/oncall/healthcare/${template}`, (_req, res, next) => (
    serveOncallScenarioPage(ALERT_SCENARIOS[template], res, next)
  ));
  router.get(`/oncall/healthcare/${template}/:slug`, (req, res, next) => {
    const skin = getOncallSkin(req.params.slug);
    if (!skin || skin.vertical !== template) return next();
    serveSkinPage(skin, res, next);
  });
}

/**
 * GET /oncall — On-Call demo control page.
 */
const ONCALL_HUB_PAGE = path.join(__dirname, '..', 'public', 'oncall.html');
router.get('/oncall', (_req, res) => {
  res.sendFile(ONCALL_HUB_PAGE);
});

const HEALTHCARE_HUB_PAGE = path.join(__dirname, '..', 'public', 'oncall-healthcare.html');
router.get('/oncall/healthcare', (_req, res) => {
  res.sendFile(HEALTHCARE_HUB_PAGE);
});

router.get('/oncall/splunk', (_req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="robots" content="noindex, nofollow">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Splunk not connected</title>
  </head>
  <body>
    <h1>Splunk not connected yet</h1>
    <p>This demo's Splunk workspace hasn't been linked. Set ONCALL_SPLUNK_URL to point the Teams button at it.</p>
    <a href="/oncall/healthcare">Back to healthcare on-call demos</a>
  </body>
</html>`);
});

/**
 * On-call shim injected into the real branded vertical pages served at
 * /oncall/<vertical>. It reroutes the page's primary action to the on-call
 * vertical endpoint (where the on-call scenario's degradation lives) and
 * posts the alert card, so the presenter uses the genuine product UI and
 * sees the genuine symptom while the alert lands in #oncall-alerts. The
 * legacy vertical endpoints and their automated-alert pipeline are never
 * touched.
 */
const ALERTS_CHANNEL_LABEL = process.env.SLACK_ONCALL_ALERTS_CHANNEL_NAME || '#oncall-alerts';

const RIBBON_STRINGS = {
  en: {
    title: 'Devin On-Call demo',
    unique: 'Unique per run',
    posted: 'Alert posted to ',
    skipped: 'Alert post skipped — no alert reached Slack',
    failed: 'Alert post failed',
    sessionStarted: 'Devin session started — ',
    sessionSkipped: 'Devin session skipped — no Devin service key on this server',
  },
  es: {
    title: 'Demo de Devin On-Call',
    unique: 'Única por ejecución',
    posted: 'Alerta publicada en ',
    skipped: 'Alerta omitida — no llegó ninguna alerta a Slack',
    failed: 'No se pudo publicar la alerta',
    sessionStarted: 'Sesión de Devin iniciada — ',
    sessionSkipped: 'Sesión de Devin omitida — no hay clave de servicio de Devin en este servidor',
  },
  ja: {
    title: 'Devin オンコールデモ',
    unique: '実行ごとに一意',
    posted: 'アラート投稿先: ',
    skipped: 'アラート投稿をスキップ — Slackには届いていません',
    failed: 'アラートの投稿に失敗しました',
    sessionStarted: 'Devinセッションを開始しました — ',
    sessionSkipped: 'Devinセッションをスキップ — サーバーにDevinサービスキーがありません',
  },
};

function buildOncallShim(scenario, skinSlug, hideRibbon, skin) {
  const r = skin && Object.prototype.hasOwnProperty.call(RIBBON_STRINGS, skin.locale)
    ? RIBBON_STRINGS[skin.locale]
    : RIBBON_STRINGS.en;
  const ribbonSide = skin && skin.ribbonSide === 'left' ? 'left' : 'right';
  const ribbonYieldTo = skin && typeof skin.ribbonYieldTo === 'string' && /^[^<>{}`$\\]+$/.test(skin.ribbonYieldTo)
    ? skin.ribbonYieldTo
    : null;
  return `
  ${ribbonYieldTo ? `<style>body:has(${ribbonYieldTo}) #oncall-ribbon, body:has(${ribbonYieldTo}) #oncall-dot { visibility: hidden !important; }</style>` : ''}
  <div id="oncall-dot" title="${r.title}" style="display:none;position:fixed;bottom:16px;${ribbonSide}:16px;z-index:9999;width:14px;height:14px;border-radius:50%;background:#3fb950;border:2px solid #0d1117;box-shadow:0 2px 8px rgba(0,0,0,0.4);cursor:pointer;"></div>
  <div id="oncall-ribbon" style="${hideRibbon ? 'display:none;' : ''}position:fixed;bottom:16px;${ribbonSide}:16px;z-index:9999;background:#0d1117;color:#c9d1d9;border:1px solid #30363d;border-radius:8px;padding:10px 14px;font-family:monospace;font-size:12px;box-shadow:0 4px 12px rgba(0,0,0,0.3);">
    <div style="font-weight:700;color:#f0f6fc;margin-bottom:4px;">${r.title}</div>
    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
      <input type="checkbox" id="oncall-unique" checked style="accent-color:#58a6ff;appearance:auto;-webkit-appearance:checkbox;flex:none;width:13px;min-width:13px;height:13px;min-height:13px;margin:0;padding:0;border:0;border-radius:0;background:none;">
      ${r.unique}
    </label>
    <div id="oncall-status" style="margin-top:6px;max-width:220px;"></div>
  </div>
  <script>
    (function () {
      const apiPath = ${JSON.stringify(scenario.apiPath)};
      const oncallApiPath = ${JSON.stringify(scenario.oncallApiPath)};
      const vertical = ${JSON.stringify(scenario.vertical)};
      const skinSlug = ${JSON.stringify(skinSlug || null)};
      const automatedAlertPath = ${JSON.stringify(Boolean(skin && skin.alertPath === 'automated'))};
      const failAfterHang = ${JSON.stringify(Boolean(skin && skin.failAfterHang))};
      var skinAlertDestination = ${JSON.stringify(skin && ['teams', 'slack', 'devin', 'incident'].includes(skin.alertDestination) ? skin.alertDestination : null)};
      var scenarioAlertDestination = ${JSON.stringify(
    scenario.defaultAlertDestination === 'teams' || scenario.defaultAlertDestination === 'slack'
      ? scenario.defaultAlertDestination
      : null
  )};
      // Only climbing-latency scenarios keep a retry window: repeat submits
      // demonstrate the per-request growth, so they join the open incident.
      // Every other scenario posts a fresh incident on every submit.
      const retryWindowEnabled = ${JSON.stringify(Boolean(scenario.retryWindow))};
      const triggerWhen = ${JSON.stringify((skin && skin.triggerWhen) || scenario.triggerWhen || null)};
      const alertOnStatus = ${JSON.stringify(Array.isArray(scenario.alertOnStatus) ? scenario.alertOnStatus : null)};
      function shouldTrigger(opts) {
        if (!triggerWhen) return true;
        var body;
        try { body = JSON.parse((opts && opts.body) || '{}'); } catch (e) { return true; }
        return Object.keys(triggerWhen).every(function (k) { return body && body[k] === triggerWhen[k]; });
      }
      // Premium accounts are pre-cleared by the compliance program and do
      // not exhibit the on-call degradation, so on-call pages default the
      // tier selector to standard.
      var tierSelect = document.getElementById('accountTier');
      if (vertical === 'banking' && tierSelect) tierSelect.value = 'standard';
      // Preselect the page control that exhibits the scenario's degradation
      // (e.g. Free Store Pickup) so the default demo click reproduces it.
      var initialClick = ${JSON.stringify(scenario.initialClick || null)};
      var initialClickEl = initialClick && document.querySelector(initialClick);
      if (initialClickEl) initialClickEl.click();
      const origFetch = window.fetch.bind(window);
      // failAfterHang skins name themselves so the on-call route applies
      // their upstream hold (the slow request then fails instead of succeeding).
      function oncallFetch(url, opts) {
        if (!failAfterHang) return origFetch(url.replace(apiPath, oncallApiPath), opts);
        var headers = new Headers((opts && opts.headers) || {});
        headers.set('X-Oncall-Skin', skinSlug);
        return origFetch(url.replace(apiPath, oncallApiPath), Object.assign({}, opts, { headers: headers }));
      }
      // After the alert lands, collapse the demo ribbon to a small dot so it
      // doesn't sit over the customer page; clicking the dot re-expands it.
      var ribbonEl = document.getElementById('oncall-ribbon');
      var dotEl = document.getElementById('oncall-dot');
      var ribbonHidden = ${JSON.stringify(Boolean(hideRibbon))};
      var ribbonCollapsed = false;
      var collapseTimer = null;
      function scheduleCollapse() {
        if (collapseTimer) clearTimeout(collapseTimer);
        collapseTimer = setTimeout(collapseRibbon, 4000);
      }
      function collapseRibbon() {
        collapseTimer = null;
        ribbonCollapsed = true;
        ribbonEl.style.display = 'none';
        if (ribbonHidden) return;
        dotEl.style.display = 'block';
      }
      function expandRibbon() {
        ribbonCollapsed = false;
        if (ribbonHidden) return;
        dotEl.title = 'Devin On-Call demo';
        dotEl.style.display = 'none';
        ribbonEl.style.display = 'block';
      }
      dotEl.addEventListener('click', expandRibbon);
      // Climbing-latency scenarios only: the first primary action posts the
      // alert and opens a 60s window during which retries exercise the
      // degradation again without opening a separate incident. After the
      // window expires (or on refresh), the next action registers as a fresh
      // occurrence.
      var RETRY_WINDOW_MS = 60 * 1000;
      var alertPostedAt = 0;
      function postAlertTrigger() {
        // ?reports=off rehearses the failure without posting an alert.
        if (new URLSearchParams(location.search).get('reports') === 'off') {
          if (ribbonCollapsed) expandRibbon();
          var offEl = document.getElementById('oncall-status');
          if (offEl) {
            offEl.style.color = '#d29922';
            offEl.textContent = 'Alerts off (?reports=off): no alert posted';
          }
          return;
        }
        var postedAt = Date.now();
        alertPostedAt = postedAt;
        if (ribbonCollapsed) expandRibbon();
        const unique = document.getElementById('oncall-unique').checked;
        var alertDestination = skinAlertDestination || (
          localStorage.getItem('alertDestinationExplicit') !== '1' && scenarioAlertDestination
            ? scenarioAlertDestination
            : (localStorage.getItem('alertDestination') === 'teams' ? 'teams' : 'slack')
        );
        var triggerUrl = '/api/oncall/trigger/' + vertical;
        var triggerBody = {
            unique: unique,
            skin: skinSlug,
            devinEmail: localStorage.getItem('devinEmail') || '',
            devinUserId: localStorage.getItem('devinUserId') || '',
            devinOrgId: localStorage.getItem('devinOrgId') || '',
            alertDestination: alertDestination,
        };
        var postedMsg = ${JSON.stringify(r.posted)} + ${JSON.stringify((skin && skin.slackChannelName) || ALERTS_CHANNEL_LABEL)};
        var skippedMsg = skinAlertDestination === 'devin' ? ${JSON.stringify(r.sessionSkipped)}
          : skinAlertDestination === 'incident' ? 'Incident skipped — no Datadog incident keys on this server'
            : ${JSON.stringify(r.skipped)};
        var failedMsg = ${JSON.stringify(r.failed)};
        origFetch(triggerUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(triggerBody),
        }).then(function (r) { return r.json(); }).then(function (d) {
          const el = document.getElementById('oncall-status');
          if (d.skipped) {
            console.warn('On-call trigger post skipped: ' + d.error);
            if (ribbonCollapsed) expandRibbon();
            el.style.color = '#f85149';
            el.textContent = skippedMsg;
            if (alertPostedAt === postedAt) alertPostedAt = 0;
            return;
          }
          if (!d.ok && alertPostedAt === postedAt) alertPostedAt = 0;
          if (ribbonCollapsed) expandRibbon();
          el.style.color = d.ok ? '#3fb950' : '#f85149';
          var deliveredMsg = !d.teams ? postedMsg : (d.channel ? postedMsg + ' and Teams' : 'Alert posted to Teams');
          if (d.teamsFailed) deliveredMsg += ' (Teams is not set up on this server, so it went to Slack)';
          if (d.ok && d.incident) {
            el.textContent = 'Incident ' + d.incident.publicId + ' declared — Devin joins #' + d.incident.channelPrefix + '-' + d.incident.publicId + '-…';
          } else if (d.ok && d.devin && d.sessionUrl) {
            el.textContent = ${JSON.stringify(r.sessionStarted)};
            var link = document.createElement('a');
            link.href = d.sessionUrl;
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = 'open in Devin';
            link.style.color = '#58a6ff';
            el.appendChild(link);
          } else {
            el.textContent = d.ok ? deliveredMsg : (d.error || failedMsg);
          }
          if (d.ok && !d.teamsFailed) scheduleCollapse();
          else if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = null; }
        }).catch(function () {
          if (alertPostedAt === postedAt) alertPostedAt = 0;
          if (ribbonCollapsed) expandRibbon();
          var el = document.getElementById('oncall-status');
          if (el) {
            el.style.color = '#f85149';
            el.textContent = failedMsg;
          }
        });
      }
      window.fetch = function (url, opts) {
        if (typeof url === 'string' && url.startsWith(apiPath) && (opts && opts.method && opts.method.toUpperCase() === 'POST')) {
          // Reroute the page's primary action to the on-call vertical
          // endpoint: the scenario's real degradation fires and Sentry/
          // Datadog capture genuine telemetry. The alert card is posted
          // alongside. Legacy endpoints are untouched.
          // Scenarios with triggerWhen only page on-call for the request
          // shape that actually degrades; other requests are just rerouted.
          if (!shouldTrigger(opts)) {
            return oncallFetch(url, opts);
          }
          // Automated-alert skins: the on-call route raises the legacy
          // automated alert itself when the call really fails.
          if (automatedAlertPath) {
            var automatedHeaders = new Headers((opts && opts.headers) || {});
            automatedHeaders.set('X-Oncall-Skin', skinSlug);
            return origFetch(url.replace(apiPath, oncallApiPath), Object.assign({}, opts, { headers: automatedHeaders })).then(function (resp) {
              if (resp.status >= 500) {
                if (ribbonCollapsed) expandRibbon();
                var automatedStatusEl = document.getElementById('oncall-status');
                if (automatedStatusEl) {
                  automatedStatusEl.style.color = '#d29922';
                  automatedStatusEl.textContent = 'HTTP 500 — automated alert triggered; watch the automated alerts channel';
                }
                scheduleCollapse();
              }
              return resp;
            });
          }
          if (retryWindowEnabled && alertPostedAt && Date.now() - alertPostedAt < RETRY_WINDOW_MS) {
            var statusEl = document.getElementById('oncall-status');
            var retryMsg = 'Retry joined the open incident (60s window)';
            if (statusEl) {
              statusEl.style.color = '#c9d1d9';
              statusEl.textContent = retryMsg;
            }
            if (ribbonCollapsed) dotEl.title = retryMsg;
            else scheduleCollapse();
            return oncallFetch(url, opts);
          }
          // Error-shaped scenarios page on-call only when the rerouted call
          // actually fails with one of the scenario's statuses, once per failure.
          if (alertOnStatus) {
            return oncallFetch(url, opts).then(function (resp) {
              if (alertOnStatus.indexOf(resp.status) !== -1) postAlertTrigger();
              return resp;
            });
          }
          postAlertTrigger();
          return oncallFetch(url, opts);
        }
        return origFetch(url, opts);
      };
    })();
  </script>`;
}

/**
 * GET /oncall/:vertical — real branded vertical page with the on-call shim
 */
router.get('/oncall/:vertical', (req, res, next) => {
  const scenario = ALERT_SCENARIOS[req.params.vertical];
  if (!scenario) return next();

  serveOncallScenarioPage(scenario, res, next);
});

router.post('/api/oncall/statestreet/settlement-batches/release', (req, res, next) => {
  if (!req.body || req.body.batchId !== STATESTREET_BATCH.id) {
    return res.status(400).json({ success: false, code: 'INVALID_BATCH', error: 'Choose an available settlement batch.' });
  }
  next();
}, oncallCap('settlement'), async (req, res) => {
  try {
    const result = await releaseSettlementBatch(req.body || {});
    res.status(result.statusCode).json(result.body);
  } catch (error) {
    logger.error('State Street batch release failed', { error: error.message });
    res.status(500).json({ success: false, error: 'Unable to release the settlement batch.' });
  }
});

router.post('/api/oncall/walmartfulfillment/pickup-slots/reserve', (req, res, next) => {
  if (!req.body || req.body.storeId !== WALMART_PICKUP_STORE.id || !WALMART_PICKUP_STORE.slots.includes(req.body.slotId)) {
    return res.status(400).json({ success: false, code: 'INVALID_PICKUP_SLOT', error: 'Choose an available pickup time.' });
  }
  next();
}, oncallCap('walmartPickup'), async (req, res) => {
  const result = await reservePickupSlot(req.body);
  res.status(result.statusCode).json(result.body);
});

router.post('/api/oncall/logicbroker/reroute', (req, res, next) => {
  if (!req.body || req.body.batchId !== LB_REROUTE.id) return res.status(400).json({ success: false, code: 'INVALID_REROUTE', error: 'Choose the at-risk order batch.' });
  next();
}, oncallCap('logicbrokerReroute'), async (req, res) => {
  const result = await rerouteOrders(req.body);
  res.status(result.statusCode).json(result.body);
});

router.post('/api/oncall/cibc/etransfer/send', (req, res, next) => {
  if (!req.body || req.body.batchId !== CIBC_PAYMENT.id) return res.status(400).json({ success: false, code: 'INVALID_ETRANSFER', error: 'Choose a CAD contact payment.' });
  next();
}, oncallCap('cibcEtransfer'), async (req, res) => {
  const result = await sendMoney(req.body);
  res.status(result.statusCode).json(result.body);
});

router.post('/api/oncall/billpayments/submit', (req, res, next) => {
  if (!req.body || req.body.billId !== XFINITY_BILL.id) {
    return res.status(400).json({ success: false, code: 'INVALID_PAYMENT', error: 'Choose the bill you want to pay.' });
  }
  next();
}, oncallCap('xfinityBillPay'), async (req, res) => {
  try {
    const result = await submitXfinityPayment(req.body || {});
    res.status(result.statusCode).json(result.body);
  } catch (error) {
    logger.error('Xfinity bill payment failed', { error: error.message });
    res.status(500).json({ success: false, error: 'Unable to submit the payment.' });
  }
});

router.post('/api/oncall/rogersesim/activations', (req, res, next) => {
  if (!req.body || req.body.accountId !== ROGERS_ESIM_ACCOUNT.id) {
    return res.status(400).json({ success: false, code: 'INVALID_ACTIVATION', error: 'Choose your Rogers account.' });
  }
  next();
}, oncallCap('rogersEsim'), async (req, res) => {
  try {
    const result = await activateEsim(req.body || {});
    res.status(result.statusCode).json(result.body);
  } catch (error) {
    logger.error('Rogers eSIM activation failed', { error: error.message });
    res.status(500).json({ success: false, error: 'Unable to activate the eSIM.' });
  }
});

router.post('/api/oncall/wealthrebalance/submit', (req, res, next) => {
  if (!req.body || req.body.batchId !== WEALTH_REBALANCE.id) {
    return res.status(400).json({ success: false, code: 'INVALID_REBALANCE', error: 'Choose a proposed model rebalance.' });
  }
  next();
}, oncallCap('wealthRebalance'), async (req, res) => {
  try {
    const result = await submitRebalance(req.body || {});
    res.status(result.statusCode).json(result.body);
  } catch (error) {
    logger.error('Advisor Desk rebalance failed', { error: error.message });
    res.status(500).json({ success: false, error: 'Unable to submit the model rebalance.' });
  }
});

router.post('/api/oncall/regions/bill-pay/submit', (req, res, next) => {
  if (!req.body || req.body.batchId !== REGIONS_BILLS.id) {
    return res.status(400).json({ success: false, code: 'INVALID_BATCH', error: 'Choose your scheduled bill payments.' });
  }
  next();
}, oncallCap('regionsBillPay'), async (req, res) => {
  try {
    const result = await submitBillPayments(req.body || {});
    res.status(result.statusCode).json(result.body);
  } catch (error) {
    logger.error('Regions Bank bill payment failed', { error: error.message });
    res.status(500).json({ success: false, error: 'Unable to submit bill payments.' });
  }
});

/**
 * POST /api/oncall/trigger/:vertical — posts the on-call alert card. The
 * shimmed branded pages call this alongside the on-call vertical API, whose
 * telemetry fires normally; the legacy automated-alert pipeline is not used.
 */
router.post('/api/oncall/trigger/:vertical', (req, res, next) => {
  const scenario = ALERT_SCENARIOS[req.params.vertical];
  if (!scenario || scenario.webhookOnly) {
    return res.status(404).json({ ok: false, error: `Unknown vertical: ${req.params.vertical}` });
  }
  next();
}, oncallCap('trigger'), async (req, res) => {
  try {
    const {
      unique, devinEmail, devinUserId, devinOrgId, skin, alertDestination,
    } = req.body || {};
    const skinConfig = getOncallSkin(skin);
    const skinMatches = Boolean(skinConfig && skinConfig.vertical === req.params.vertical);
    if (skinConfig && !skinMatches) {
      logger.warn('On-Call trigger skin/vertical mismatch — using generic alert', {
        skin: skinConfig.slug,
        skinVertical: skinConfig.vertical,
        triggeredVertical: req.params.vertical,
      });
    }
    const result = await postOncallAlert(req.params.vertical, {
      unique: unique !== false,
      devinEmail,
      devinUserId,
      devinOrgId,
      skin: skinMatches ? skinConfig : null,
      destination: normalizeAlertDestination(alertDestination),
    });
    // Scope the presenter's browser to the incident's run, so the responder's
    // per-run config override (POST /api/oncall/config) mitigates their next submit.
    if (result.ok && result.incident) setRunCookie(res, result.runRef);
    res.status(result.ok || result.skipped ? 200 : 400).json(result);
  } catch (error) {
    logger.error('On-Call trigger failed', { error: error.message });
    res.status(500).json({ ok: false, error: error.message });
  }
});

const FLEET_FAILURE_PATH = `/api/oncall/${FLEET.slug}/eta-failure`;

/**
 * POST /api/oncall/26a3d261/eta-failure — invariant failure reported by the
 * native Fleet app when "Share live ETA" computes an arrival that is not
 * after departure. Acknowledged at once with a reference; the alert card and
 * the (macOS) Devin session follow asynchronously.
 */
router.post(FLEET_FAILURE_PATH, (req, res, next) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!isFleetReport(body)) {
    return res.status(400).json({
      received: false,
      error: `Expected a fleet-mobile/<ios|macos> source with service ${FLEET.service}`,
    });
  }
  const report = normalizeFleetReport(body);
  if (!report) {
    return res.status(400).json({
      received: false,
      error: 'Expected assetId plus ISO-8601 departure and arrival, with arrival not after departure',
    });
  }
  req.fleetReport = report;
  next();
}, oncallCap('trigger'), (req, res) => {
  const result = reportEtaFailure(req.fleetReport);
  if (!result) {
    return res.status(400).json({ received: false, error: 'Invalid report' });
  }
  return res.status(202).json({
    received: true,
    reference: result.reference,
    statusToken: result.statusToken,
    service: FLEET.service,
    sessionRequested: true,
    receivedAt: new Date().toISOString(),
  });
});

/**
 * GET /api/oncall/26a3d261/eta-failure/:reference — outcome of a report, so
 * the app can show the alert/session link on its failure card. Requires the
 * statusToken from the 202 response in the `X-Status-Token` header (never
 * the query string, which would land in access logs):
 * the reference itself is printed on the alert card and is not a secret.
 */
router.get(`${FLEET_FAILURE_PATH}/:reference`, (req, res) => {
  const token = req.get('x-status-token');
  const status = getEtaFailureStatus(req.params.reference, token);
  if (!status) return res.status(404).json({ error: 'Unknown reference' });
  return res.json(status);
});

const CARDLOCK_FAILURE_PATH = `/api/oncall/${CARDLOCK.slug}/lock-latency`;

router.post(CARDLOCK_FAILURE_PATH, (req, res, next) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!isCardLockReport(body)) {
    return res.status(400).json({
      received: false,
      error: 'Expected an approved card-lock source with its matching service',
    });
  }
  const report = normalizeCardLockReport(body);
  if (!report) {
    return res.status(400).json({
      received: false,
      error: 'Expected a card-lock latency above its SLO with a valid cardLast4',
    });
  }
  req.cardLockReport = report;
  next();
}, oncallCap('trigger'), (req, res) => {
  const result = reportLockLatency(req.cardLockReport);
  if (!result) {
    return res.status(400).json({ received: false, error: 'Invalid report' });
  }
  return res.status(202).json({
    received: true,
    reference: result.reference,
    statusToken: result.statusToken,
    service: req.cardLockReport.service,
    platform: req.cardLockReport.platform,
    sessionRequested: true,
    receivedAt: new Date().toISOString(),
  });
});

router.get(`${CARDLOCK_FAILURE_PATH}/:reference`, (req, res) => {
  const token = req.get('x-status-token');
  const status = getLockLatencyStatus(req.params.reference, token);
  if (!status) return res.status(404).json({ error: 'Unknown reference' });
  return res.json(status);
});

/**
 * POST /api/oncall/2e790636/mobile/payments — Kestrel Bank "Make a payment"
 * from the native iOS and Android apps (shared kestrel-payments-api). A failed
 * payment raises one alert + one Devin session per cooldown window, only when
 * the app sends `X-Demo-Alerts: on` and the request is not synthetic.
 */
router.post(`/api/oncall/${kestrelMobile.KESTREL.slug}/mobile/payments`, async (req, res, next) => {
  try {
    const payment = kestrelMobile.validatePayment(req.body);
    if (!payment) {
      return res.status(400).json({ status: 'rejected', error: 'Expected the Kestrel Everyday Account, a saved payee and a GBP amount' });
    }
    const platform = kestrelMobile.platformOf(req.get('x-client-platform'));
    const release = kestrelMobile.clientRelease(req.get('x-client-release'));
    const result = await kestrelMobile.makePayment(payment);
    if (result.ok) {
      return res.json({
        status: 'completed',
        confirmationId: result.confirmationId,
        balanceMinor: result.balanceMinor,
        durationMs: result.durationMs,
      });
    }
    const alertsOn = String(req.get('x-demo-alerts') || '').toLowerCase() === 'on' && !req.get('x-synthetic');
    let reference = null;
    if (alertsOn) {
      const raised = kestrelMobile.raiseIncident(result, { platform, release });
      ({ reference } = raised.incident);
    }
    return res.status(504).json({
      status: 'failed',
      error: result.error,
      message: kestrelMobile.CALM_ERROR,
      durationMs: result.durationMs,
      reference,
    });
  } catch (error) {
    return next(error);
  }
});

/**
 * GET /api/oncall/79ab6e09/analytics — last published holdings snapshot for
 * the portfolio analytics workbench (synthetic data).
 */
router.get(`/api/oncall/${portfolioAnalytics.ANALYTICS.slug}/analytics`, (req, res) => {
  res.json(portfolioAnalytics.getSnapshot());
});

/**
 * POST /api/oncall/79ab6e09/analytics/refresh — Run analytics. A refresh over
 * the latency budget raises one alert + one responder per cooldown window,
 * only when the page sends `X-Demo-Alerts: on` and the request is not synthetic.
 */
router.post(`/api/oncall/${portfolioAnalytics.ANALYTICS.slug}/analytics/refresh`, async (req, res, next) => {
  try {
    const { spans, factorReadConcurrency, ...result } = await portfolioAnalytics.refreshAnalytics();
    const alertsOn = String(req.get('x-demo-alerts') || '').toLowerCase() === 'on' && !req.get('x-synthetic');
    let reference = null;
    if (result.overBudget && alertsOn) {
      const raised = portfolioAnalytics.raiseIncident({ ...result, spans, factorReadConcurrency });
      ({ reference } = raised.incident);
    }
    return res.json({ ...result, reference });
  } catch (error) {
    return next(error);
  }
});

const PARTIFUL_FAILURE_PATH = `/api/oncall/${PARTIFUL.slug}/rsvp-page-failure`;

/**
 * POST /api/oncall/205bc15f/rsvp-page-failure — blank RSVP page reported by
 * the native Partiful app when it cannot build the event page a guest
 * opened. Acknowledged at once with a reference; the alert card and the
 * (macOS) Devin session follow asynchronously.
 */
router.post(PARTIFUL_FAILURE_PATH, (req, res, next) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!isPartifulReport(body)) {
    return res.status(400).json({
      received: false,
      error: `Expected a partiful-rsvp/<ios|macos|web> source with service ${PARTIFUL.service}`,
    });
  }
  const report = normalizePartifulReport(body);
  if (!report) {
    return res.status(400).json({
      received: false,
      error: 'Expected an eventId slug plus a known reason code',
    });
  }
  req.partifulReport = report;
  next();
}, oncallCap('trigger'), (req, res) => {
  const result = reportRsvpPageFailure(req.partifulReport);
  if (!result) {
    return res.status(400).json({ received: false, error: 'Invalid report' });
  }
  return res.status(202).json({
    received: true,
    reference: result.reference,
    statusToken: result.statusToken,
    service: PARTIFUL.service,
    sessionRequested: true,
    receivedAt: new Date().toISOString(),
  });
});

/**
 * GET /api/oncall/205bc15f/rsvp-page-failure/:reference — outcome of a
 * report, so the app can show "Devin is investigating" under the blank
 * page. Requires the statusToken from the 202 response in the
 * `X-Status-Token` header (never the query string, which would land in
 * access logs): the reference itself is printed on the alert card and is
 * not a secret.
 */
router.get(`${PARTIFUL_FAILURE_PATH}/:reference`, (req, res) => {
  const token = req.get('x-status-token');
  const status = getRsvpPageFailureStatus(req.params.reference, token);
  if (!status) return res.status(404).json({ error: 'Unknown reference' });
  return res.json(status);
});

const ACCOUNT_OPENING_FAILURE_PATH = `/api/oncall/${ACCOUNT_OPENING.slug}/id-check-failure`;
const accountOpeningTriggerCap = oncallCap('trigger');

/**
 * POST /api/oncall/6c2cc636/id-check-failure — online ID check rejection
 * reported by the native CommBank account-opening app when Agree & Continue
 * cannot accept the selected document. Acknowledged at once with the
 * incident reference; exactly one alert card and one macOS Devin session
 * follow asynchronously, the session linked in the alert's thread.
 */
router.post(ACCOUNT_OPENING_FAILURE_PATH, (req, res, next) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!isAccountOpeningReport(body)) {
    return res.status(400).json({
      received: false,
      error: `Expected an account-opening/<ios|macos> source with service ${ACCOUNT_OPENING.service}`,
    });
  }
  const report = normalizeAccountOpeningReport(body);
  if (!report) {
    return res.status(400).json({
      received: false,
      error: 'Expected a known reason code plus bounded document and applicant facts',
    });
  }
  // A retried report with a reference the pipeline already knows is
  // acknowledged here, before the shared trigger cap, so duplicates
  // never burn quota. Unknown references continue into the cap.
  if (report.reference && isKnownAccountOpeningReference(report.reference)) {
    return res.status(202).json({
      received: true,
      reference: report.reference,
      service: ACCOUNT_OPENING.service,
      sessionRequested: true,
      receivedAt: new Date().toISOString(),
    });
  }
  // A cached but incomplete reference is a retry of the same incident:
  // it bypasses the trigger cap entirely rather than consuming it.
  if (report.reference && hasAccountOpeningReference(report.reference)) {
    req.accountOpeningRetry = true;
  }
  req.accountOpeningReport = report;
  next();
}, (req, res, next) => (req.accountOpeningRetry ? next() : accountOpeningTriggerCap(req, res, next)), (req, res) => {
  const result = reportIdCheckFailure(req.accountOpeningReport);
  if (!result) {
    return res.status(400).json({ received: false, error: 'Invalid report' });
  }
  return res.status(202).json({
    received: true,
    reference: result.reference,
    service: ACCOUNT_OPENING.service,
    sessionRequested: true,
    receivedAt: new Date().toISOString(),
  });
});

/**
 * GET /api/oncall/scenarios — available alert scenarios
 */
router.get('/api/oncall/scenarios', (req, res) => {
  const group = typeof req.query.group === 'string' && req.query.group ? req.query.group : null;
  const scenarios = Object.entries(ALERT_SCENARIOS)
    .filter(([, scenario]) => (group ? scenario.group === group : !scenario.unlisted))
    .map(([id, s]) => ({
      id,
      brand: s.brand,
      endpoint: s.endpoint,
      monitor: s.monitor,
      symptom: s.symptom,
      retryWindow: Boolean(s.retryWindow),
      group: s.group || null,
      summary: s.summary || null,
    }));

  if (group === 'healthcare') {
    const healthcareTeams = isTeamsWebhookUrl(process.env.ONCALL_TEAMS_WEBHOOK_URL_HEALTHCARE);
    return res.json({
      scenarios,
      teamsDefaultWebhook: Boolean(process.env.ONCALL_TEAMS_WEBHOOK_URL) || healthcareTeams,
      teamsChannel: healthcareTeams ? 'HC-oncall-alerts' : 'oncall-demo',
    });
  }

  res.json({ scenarios, teamsDefaultWebhook: Boolean(process.env.ONCALL_TEAMS_WEBHOOK_URL) });
});

/**
 * POST /api/oncall/alert — post an alert card to #oncall-alerts
 * Body: { scenario: 'banking'|'insurance'|'hightech'|'telco', unique?: boolean }
 */
router.post('/api/oncall/alert', oncallCap('alert'), async (req, res) => {
  try {
    const { scenario, unique, devinEmail } = req.body || {};
    const result = await postOncallAlert(scenario, { unique: unique !== false, devinEmail });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    logger.error('On-Call alert post failed', { error: error.message });
    res.status(500).json({ ok: false, error: error.message });
  }
});

/**
 * POST /api/oncall/infra/:kind — fire an infra-style (SRE) incident:
 * activates the matching built-in scenario (auto-reverts after a window)
 * and posts a Datadog-monitor-style alert card.
 * Kinds: latency, dependency-timeout, memory-leak, slo-burn.
 */
router.post('/api/oncall/infra/:kind', (req, res, next) => {
  if (!INFRA_INCIDENTS[req.params.kind]) {
    return res.status(404).json({ ok: false, error: `Unknown infra incident: ${req.params.kind}` });
  }
  next();
}, oncallCap('infra'), async (req, res) => {
  try {
    const result = await postOncallInfraIncident(req.params.kind, { devinEmail: (req.body || {}).devinEmail });
    if (result.ok && result.active) setRunCookie(res, result.runRef, result.windowMinutes);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    logger.error('On-Call infra trigger failed', { kind: req.params.kind, error: error.message });
    res.status(500).json({ ok: false, error: error.message });
  }
});

/**
 * GET /api/oncall/infra/state — live state for the /oncall health strip.
 */
router.get('/api/oncall/infra/state', (_req, res) => {
  res.json(getInfraState());
});

/**
 * POST /api/oncall/latency — back-compat alias for the latency infra incident.
 */
router.post('/api/oncall/latency', oncallCap('infra'), async (req, res) => {
  try {
    const result = await postOncallInfraIncident('latency', { devinEmail: (req.body || {}).devinEmail });
    if (result.ok && result.active) setRunCookie(res, result.runRef, result.windowMinutes);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    logger.error('On-Call latency trigger failed', { error: error.message });
    res.status(500).json({ ok: false, error: error.message });
  }
});

/**
 * GET /api/oncall/config — effective runtime config for the caller's run
 * (oncall_run cookie / x-synthetic-monitor header), or for ?runRef=.
 * Shows the shipped defaults, any live per-run override, and its expiry.
 */
router.get('/api/oncall/config', (req, res) => {
  let runRef = null;
  if (req.query.runRef !== undefined) {
    if (typeof req.query.runRef !== 'string' || !/^[A-Za-z0-9-]+$/.test(req.query.runRef)) {
      return res.status(400).json({ ok: false, error: 'runRef must match [A-Za-z0-9-]+' });
    }
    runRef = req.query.runRef;
  }
  res.json(getOncallConfigView(runRef));
});

/**
 * POST /api/oncall/config — register a per-run runtime config override (the
 * mitigation surface for on-call incidents).
 * Body: { runRef: string, screeningWindowDays?: number, screeningConcurrency?: number }
 * The runRef comes from the incident (Incident Ref) — explicit so a responder
 * acting from the incident channel can mitigate without browser cookies. The
 * override only affects requests scoped to that run and auto-expires with the
 * incident window, so the shipped configuration is never changed.
 */
router.post('/api/oncall/config', oncallCap('config'), (req, res) => {
  const { runRef, ...patch } = req.body || {};
  const result = setOncallConfigOverride(runRef, patch);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

router.use('/api/oncall/batchsettlement', batchSettlementRouter(
  createBatchSettlement({ postAlert: postOncallAlert, getSkin: getOncallSkin }), oncallCap('batchSettlement'),
));

module.exports = router;
