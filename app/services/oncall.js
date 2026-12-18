const crypto = require('crypto');
const logger = require('../telemetry/logger');
const { ownerRotation, postMessage, postThreadReply, lookupSlackUserByEmail } = require('./slack');
const { buildTeamsAlertCard, isTeamsWebhookUrl, postTeamsCard } = require('./teams');
const { createDevinSession, sendDevinSessionMessage } = require('./devin-api');
const { declareDatadogIncident } = require('./datadog-incidents');
const { queueIncidentChannelInvites } = require('./datadog-incident-slack');
const { canCreateSession, reserveSession } = require('./session-rate-limiter');
const { scheduleVulnerablePR } = require('./sonar-pr-trigger');
const { getScenario, getOncallRunRef, setScopedScenario, clearScopedScenario, setScopedConfig, getScopedConfig, clearScopedConfig } = require('../incidentModes');
const { COMPLIANCE_CONFIG: COMPLIANCE_DEFAULTS } = require('./oncall-verticals/banking');
const { SERVICE: NAV_SERVICE, RELEASE: NAV_RELEASE, ROUTE: NAV_ROUTE } = require('./oncall-verticals/statestreet-mch');

/**
 * On-Call demo service.
 *
 * Posts alert cards, support tickets, and incident bursts to the
 * dedicated On-Call Slack channels. Alert-only by default: the On-Call
 * responders listening to the channels pick the messages up on their own.
 * A skin may opt its own branded page into auto-triage with
 * devinSession: { auto: true }, which creates one Devin session per incident
 * that skin raises and replies with its link in the alert thread; repeat
 * alerts from the same skin inside SKIN_ALERT_REPEAT_WINDOW_MS group into
 * that incident (no Incident Ref, same session link). Alerts raised without
 * such a skin never create a session.
 *
 * Channels/token are configurable via env:
 *   SLACK_ONCALL_ALERTS_CHANNEL_ID — alert + incident channel (#oncall-alerts)
 *   SLACK_ONCALL_BUGS_CHANNEL_ID   — bug report channel (#oncall-bugs)
 *   SLACK_ONCALL_ALERTS_CHANNEL_NAME / SLACK_ONCALL_BUGS_CHANNEL_NAME — labels the
 *     on-call ribbon shows after posting (default #oncall-alerts / #oncall-bugs)
 *   SLACK_ONCALL_BOT_TOKEN         — bot token override (default: SLACK_BOT_TOKEN)
 *   ONCALL_TEAMS_WEBHOOK_URL       — optional Teams Workflows webhook; alert cards
 *     from skins with `teamsAlerts: true` are also posted there as Adaptive Cards
 *   ONCALL_TEAMS_WEBHOOK_URL_HEALTHCARE — scenario-level `teamsWebhookEnv` for
 *     healthcare alerts, after any valid per-skin `teamsWebhookEnv` override
 *   <skin.teamsWebhookEnv>         — optional per-skin Teams webhook env var name;
 *     when set to a valid Teams webhook URL, that skin's cards post there instead
 *   ONCALL_TEAMS_ALL_ALERTS=true   — post every alert card to that webhook, not
 *     only `teamsAlerts` skins
 */

const REPO_URL = process.env.ONCALL_REPO_URL || 'https://github.com/COG-GTM/event-driven-devin';
const GITHUB_REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const GIT_BRANCH_RE = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;

/**
 * Repository a skin's incident is investigated in, from the optional
 * devinSession.repo: { name: 'owner/repo', branch } override. A malformed
 * override is ignored, so the skin falls back to REPO_URL like every other.
 */
function skinRepo(skin) {
  const repo = skin && isPlainObject(skin.devinSession) ? skin.devinSession.repo : null;
  if (!isPlainObject(repo) || typeof repo.name !== 'string' || !GITHUB_REPO_NAME_RE.test(repo.name)) return null;
  if (repo.name.split('/').some((part) => /^\.+$/.test(part))) return null;
  let branch = null;
  if (repo.branch !== undefined) {
    if (typeof repo.branch !== 'string' || !GIT_BRANCH_RE.test(repo.branch)
      || /\.\.|\/\/|\/$|\.lock$|\.$/.test(repo.branch)) return null;
    branch = repo.branch;
  }
  return {
    name: repo.name,
    branch,
    url: `https://github.com/${repo.name}${branch ? `/tree/${branch}` : ''}`,
  };
}

function skinRepoUrl(skin) {
  const repo = skinRepo(skin);
  return repo ? repo.url : REPO_URL;
}
const DEMO_BASE_URL = () =>
  (process.env.ONCALL_DEMO_BASE_URL || `https://${process.env.DOMAIN_NAME || 'devindemos.com'}`).replace(/\/$/, '');

/**
 * Alert scenarios for the on-call vertical demos. Cards are metric-shaped —
 * symptom, monitor, threshold, release marker — with no code locations, so
 * the responder correlates the signal to the cause through telemetry and the
 * repository itself.
 */
const ALERT_SCENARIOS = {
  cruiseplanner: {
    vertical: 'cruiseplanner',
    unlisted: true,
    apiPath: '/api/8ec31d7a/checkout',
    oncallApiPath: '/api/oncall/cruiseplanner/checkout',
    owner: 'cruise-planner-oncall',
    brand: 'Cruise Planner',
    service: 'checkout-api',
    endpoint: 'POST /api/oncall/cruiseplanner/checkout',
    monitor: '5xx rate — Cruise Planner add-on checkout',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/cruiseplanner/checkout,http.status_code:500}.as_count() / sum:trace.express.request.hits{service:checkout-api,resource:POST /api/oncall/cruiseplanner/checkout}.as_count() * 100',
    metricValue: 'HTTP 500 on affected add-on checkouts',
    threshold: '> 5% error rate',
    baseline: '<0.1% (7-day)',
    release: 'cruise-planner-web',
    symptom: 'Confirm Add-On returns HTTP 500 for some checkouts that apply Crown & Anchor pricing.',
    impact: 'Affected guests cannot confirm their selected add-on. Their selection stays in the cart and no payment is taken.',
    alertOnStatus: [500],
  },
  batchsettlement: {
    vertical: 'batchsettlement', page: 'db10f6b2.html', unlisted: true, webhookOnly: true,
    apiPath: '/api/batchsettlement/unused', oncallApiPath: '/api/oncall/batchsettlement/unused',
    brand: 'Regions Bank', owner: 'Enterprise Batch Operations (batch-and-file-transfer-ops)',
    service: 'axway-mft-gateway', endpoint: 'Axway inbound clearing / settlement route',
    monitor: 'Axway MFT inbound settlement file not received by SLA, TLS handshake failure',
    metricQuery: 'settlement.inbound.file_received{service:axway-mft-gateway}',
    metricValue: '0 files received', threshold: '1 file by 02:15 America/Chicago',
    baseline: '1 settlement file per overnight run', release: 'CHG0091842',
    symptom: 'Inbound settlement file missing; TLS handshake failure.',
    impact: 'SQL, mainframe settlement, GL and downstream distribution blocked.',
  },
  walmartorders: {
    vertical: 'walmartorders', page: 'db261a21.html',
    apiPath: '/api/db261a21/orders', oncallApiPath: '/api/oncall/walmartorders/orders',
    owner: 'Walmart Cart & Checkout On-Call', brand: 'Walmart.com Cart',
    service: 'walmart-cart-order-api', endpoint: 'POST /api/oncall/walmartorders/orders',
    monitor: '5xx rate \u2014 Walmart.com cart Order now',
    metricQuery: 'sum:trace.express.request.errors{resource:POST /api/oncall/walmartorders/orders,http.status_code:500}',
    metricValue: '100% of Rollback cart orders returning 500', threshold: '> 1%', baseline: '<0.1% (7-day)',
    release: 'cart-pricing@2026.11.4',
    symptom: 'Place order from the cart fails immediately with HTTP 500 for carts containing Rollback items. Latency is normal. Onset coincides with the merchandising feed v3 promotion codes. Store pickup is a separate service.',
    impact: 'Customers cannot place orders for Rollback items from the cart during the holiday event.', alertOnStatus: [500], unlisted: true,
  },
  logicbrokerrouting: {
    vertical: 'logicbrokerrouting', page: '9b95c6e1.html',
    apiPath: '/api/9b95c6e1/release', oncallApiPath: '/api/oncall/logicbroker/release',
    owner: 'Logicbroker Order Routing On-Call', brand: 'Logicbroker',
    service: 'lb-order-routing-api', endpoint: 'POST /api/oncall/logicbroker/release',
    monitor: '5xx rate — supplier PO routing release',
    metricQuery: 'sum:trace.express.request.errors{resource:POST /api/oncall/logicbroker/release,http.status_code:500}',
    metricValue: '100% of supplier PO releases returning 500', threshold: '> 1%', baseline: '<0.1% (7-day)',
    release: 'order-routing@2026.11.3',
    symptom: 'Supplier PO release fails following the routing profile rollout.',
    impact: 'Retailer POs remain pending and fulfillment SLA is at risk.', alertOnStatus: [500], unlisted: true,
  },
  cibctransfers: {
    vertical: 'cibctransfers', page: '5abd65f5.html',
    apiPath: '/api/5abd65f5/transfers', oncallApiPath: '/api/oncall/cibc/transfers',
    owner: 'CIBC Digital Banking On-Call', brand: 'CIBC Online Banking',
    service: 'cibc-account-transfers-api', endpoint: 'POST /api/oncall/cibc/transfers',
    monitor: '5xx rate — CIBC Quick Transfer',
    metricQuery: 'sum:trace.express.request.errors{resource:POST /api/oncall/cibc/transfers,http.status_code:500}',
    metricValue: '100% of valid CAD transfers returning 500', threshold: '> 1%', baseline: '<0.1% (7-day)',
    release: 'cibc-transfers@2026.11.3',
    symptom: 'Quick Transfer confirmation fails immediately following the posting profile release.',
    impact: 'Clients cannot transfer between deposit accounts.', alertOnStatus: [500], unlisted: true,
  },
  santanderboletos: {
    vertical: 'santanderboletos', page: 'e3a9c4d7.html',
    apiPath: '/api/e3a9c4d7/boletos/pay', oncallApiPath: '/api/oncall/santander/boletos/pay',
    owner: 'Santander Pagamentos de Contas On-Call', brand: 'Santander Internet Banking (Pagar boleto)',
    service: 'boleto-payments-api', endpoint: 'POST /api/oncall/santander/boletos/pay',
    monitor: '5xx rate \u2014 Pagar boleto',
    metricQuery: 'sum:trace.express.request.errors{resource:POST /api/oncall/santander/boletos/pay,http.status_code:500}',
    metricValue: '100% of energy-bill payments returning 500', threshold: '> 1%', baseline: '<0.1% (7-day)',
    release: 'internet-banking@1.1.0',
    symptom: 'Paying an Enel light bill fails immediately with HTTP 500. Water bills and bank boletos still pay.',
    impact: 'Customers cannot pay their light bills in internet banking before the due date.', alertOnStatus: [500], unlisted: true,
  },
  internetupgrades: {
    vertical: 'internetupgrades',
    page: 'cf420e9d.html',
    apiPath: '/api/cf420e9d/plan-changes',
    oncallApiPath: '/api/oncall/internetupgrades/orders',
    owner: 'Broadband Plan Change On-Call',
    brand: 'My Account (Internet plan change)',
    service: 'broadband-plan-change-api',
    endpoint: 'POST /api/oncall/internetupgrades/orders',
    monitor: '5xx rate \u2014 My Account internet plan change',
    metricQuery: 'sum:trace.express.request.errors{resource:POST /api/oncall/internetupgrades/orders,http.status_code:500}',
    metricValue: '100% of internet plan changes returning 500',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'plan-change@2026.11.4',
    symptom: 'Confirm upgrade in My Account fails immediately with HTTP 500 for every internet plan change. Latency is normal. Onset coincides with the offer catalog v2 cutover. Bill pay is a separate service.',
    impact: 'Customers cannot upgrade or change their internet plan online and are calling care to change plans.',
    alertOnStatus: [500],
    unlisted: true,
  },
  rogersesim: {
    vertical: 'rogersesim',
    page: '4680c4ff.html',
    apiPath: '/api/oncall/rogersesim/activations',
    oncallApiPath: '/api/oncall/rogersesim/activations',
    owner: 'Wireless Activation On-Call',
    brand: 'MyRogers (eSIM activation)',
    service: 'esim-activation-api',
    endpoint: 'POST /api/oncall/rogersesim/activations',
    monitor: '5xx rate \u2014 MyRogers eSIM activation',
    metricQuery: 'sum:trace.express.request.errors{resource:POST /api/oncall/rogersesim/activations,http.status_code:503}',
    metricValue: '100% of eSIM activations returning 503',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'esim-provisioning@2026.12.2',
    symptom: 'Activate eSIM in MyRogers fails immediately with HTTP 503 for every consumer line. Onset coincides with the esim-provisioning 2026.12.2 SM-DP+ pool migration.',
    impact: 'Customers cannot activate new devices or move lines to eSIM; the outage is handled as a SEV-1 incident.',
    alertOnStatus: [],
    unlisted: true,
  },
  casedecisions: {
    vertical: 'casedecisions',
    page: '563b53f4.html',
    apiPath: '/api/563b53f4/decisions',
    oncallApiPath: '/api/oncall/casedecisions/decisions',
    owner: 'Decision Engine On-Call',
    brand: 'Claims workspace (coverage decisions)',
    service: 'decision-engine-api',
    endpoint: 'POST /api/oncall/casedecisions/decisions',
    monitor: '5xx rate \u2014 Decision Engine: coverage decisions',
    metricQuery: 'sum:trace.express.request.errors{resource:POST /api/oncall/casedecisions/decisions,http.status_code:500}',
    metricValue: '50% of coverage decisions returning 500',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'decision-engine@2026.12.1',
    symptom: 'Draft reservation in the claims workspace fails immediately with HTTP 500 for part of the open claims; the remaining claims draft normally. Latency is normal.',
    impact: 'Affected claims get no coverage analysis or draft letter and fall back to fully manual drafting ahead of mediation deadlines.',
    alertOnStatus: [500],
    unlisted: true,
  },
  wealthpayments: {
    vertical: 'wealthpayments',
    page: '25c7af28.html',
    apiPath: '/api/25c7af28/payments',
    oncallApiPath: '/api/oncall/wealthpayments/payments',
    owner: 'Wealth Money Movement On-Call',
    brand: 'Advisor Desk (Money Movement)',
    service: 'wm-money-movement-api',
    endpoint: 'POST /api/oncall/wealthpayments/payments',
    monitor: '5xx rate — Advisor Desk instant payments',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/wealthpayments/payments,http.status_code:500}',
    metricValue: '100% of FedNow submissions returning 500',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'wm-money-movement@2026.11.2',
    alertOnStatus: [500],
    unlisted: true,
  },
  wealthorders: {
    vertical: 'wealthorders',
    page: '5922e7ff.html',
    apiPath: '/api/5922e7ff/orders',
    oncallApiPath: '/api/oncall/wealthorders/orders',
    owner: 'Wealth Order Routing On-Call',
    brand: 'Advisor Desk (Order entry)',
    service: 'wm-order-routing-api',
    endpoint: 'POST /api/oncall/wealthorders/orders',
    monitor: '5xx rate \u2014 Advisor Desk equity order routing',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/wealthorders/orders,http.status_code:500}',
    metricValue: '100% of advisor equity and ETF orders returning 500',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'wm-order-routing@2026.11.2',
    symptom: 'Submit order on the Advisor Desk order ticket fails immediately with HTTP 500 for every equity and ETF order. Latency is normal. Onset coincides with the security master v2 cutover. Model rebalancing is a separate service.',
    impact: 'Financial advisors cannot place client equity or ETF orders from the Advisor Desk; orders are being phoned through to the trading desk.',
    alertOnStatus: [500],
    unlisted: true,
  },
  regions: {
    vertical: 'regions',
    page: '5e57909d.html',
    apiPath: '/api/banking/transfer',
    oncallApiPath: '/api/oncall/regions/transfers',
    owner: 'Consumer Banking Platform On-Call',
    brand: 'Regions Bank',
    service: 'regions-cash-transfer-api',
    endpoint: 'POST /api/oncall/regions/transfers',
    monitor: 'p95 latency — Regions Bank consumer account transfer confirmation',
    metricQuery: 'p95:trace.regions.cash_transfer.submit.duration{service:regions-cash-transfer-api}',
    metricValue: '8.8s',
    threshold: '> 1.5s',
    baseline: '~280ms (7-day p95)',
    release: 'consumer-banking@2026.11.1',
    symptom: 'Account-balance checks delay individual transfer confirmations for about 9 seconds. Transfers still complete successfully; the bill-pay service is a separate incident.',
    impact: 'Customers wait for account-transfer confirmations and may resubmit instructions.',
    unlisted: true,
  },
  'statestreet-mch': {
    vertical: 'statestreet-mch',
    apiPath: NAV_ROUTE,
    oncallApiPath: NAV_ROUTE,
    owner: 'MCH NAV Operations',
    brand: 'State Street',
    service: NAV_SERVICE,
    endpoint: `POST ${NAV_ROUTE}`,
    monitor: '5xx rate — eHorizon NAV strike',
    metricQuery: `100 * sum:demo.nav_strike.failure{service:${NAV_SERVICE}}.as_count() / sum:demo.nav_strike.completed{service:${NAV_SERVICE}}.as_count()`,
    metricValue: '20% of NAV strikes returning HTTP 500',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: NAV_RELEASE,
    symptom: 'NAV strike returns HTTP 500 for a subset of funds; other funds strike normally.',
    impact: 'Affected funds have no struck NAV to release to the transfer agent before cutoff.',
    alertOnStatus: [500],
    unlisted: true,
  },
  statestreet: {
    vertical: 'statestreet',
    page: '9440f502.html',
    apiPath: '/api/banking/transfer',
    oncallApiPath: '/api/oncall/statestreet/transfers',
    owner: 'Client Cash Platform On-Call',
    brand: 'State Street',
    service: 'statestreet-cash-transfer-api',
    endpoint: 'POST /api/oncall/statestreet/transfers',
    monitor: 'p95 latency — State Street cash-position transfer confirmation',
    metricQuery: 'p95:trace.statestreet.cash_transfer.submit.duration{service:statestreet-cash-transfer-api}',
    metricValue: '8.8s',
    threshold: '> 1.5s',
    baseline: '~280ms (7-day p95)',
    release: 'client-banking@2026.11.1',
    symptom: 'Cash-position checks delay individual transfer confirmations for about 9 seconds. Transfers still complete successfully; the settlement-batch service is a separate incident.',
    impact: 'Institutional clients wait for cash-transfer confirmations and may resubmit instructions.',
    unlisted: true,
  },
  refillqueue: {
    vertical: 'refillqueue',
    page: '49315f87.html',
    apiPath: '/api/pharmacy-refills',
    oncallApiPath: '/api/oncall/refillqueue',
    owner: 'Pharmacy Platform On-Call',
    brand: 'Lumistry One',
    service: 'lumistry-refills-api',
    endpoint: 'POST /api/oncall/refillqueue/refresh',
    monitor: 'p95 latency spike — Lumistry refill status refresh (504)',
    metricQuery: 'p95:demo.refillqueue.refresh.latency{service:lumistry-refills-api,scope:batch}',
    metricValue: '8.0s (504 on full-queue refreshes)',
    threshold: '> 2s',
    baseline: '~1.2s (7-day p95)',
    release: 'pharmacy-dashboard@2026.11.1',
    symptom: 'Refresh refill statuses hangs for about 8 seconds, then returns 504 for the eight-request queue. Single-refill status checks complete in about a second. Other dashboard panels remain available.',
    impact: 'Pharmacy staff cannot refresh the pending refill queue. Saved requests remain available, but their last-checked statuses become stale and staff must check prescriptions individually.',
    alertOnStatus: [504],
    unlisted: true,
  },
  banking: {
    vertical: 'banking',
    page: 'banking.html',
    apiPath: '/api/banking/transfer',
    oncallApiPath: '/api/oncall/banking/transfer',
    owner: 'Jordan Patel (payments-oncall)',
    brand: 'Apex Bank (Online Banking)',
    service: 'banking-api',
    endpoint: 'POST /api/oncall/banking/transfer',
    monitor: 'p95 latency — POST /api/oncall/banking/transfer',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/banking/transfer}',
    metricValue: '9.6s',
    threshold: '> 1.5s',
    baseline: '~280ms (7-day p95)',
    release: 'apex-bank@1.0.3',
    symptom: 'Transfer submissions hang ~10s before completing. Error rate is normal — requests eventually succeed.',
    impact: 'Every outgoing transfer sits on a spinner for ~10 seconds; some customers submit again, and support is taking calls about duplicate transfers.',
    // Card for skins with failAfterHang: the same slow path outlives the
    // upstream hold, so the request fails instead of eventually succeeding.
    failAfterHangCard: {
      monitor: '5xx rate — POST /api/oncall/banking/transfer',
      metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/banking/transfer,http.status_code:504}',
      metricValue: '504 on ~100% of transfer submissions',
      threshold: '> 5% error rate',
      baseline: '<0.1% (7-day)',
      symptom: 'Transfer submissions hang ~9s and then fail with 504 Gateway Timeout. Latency on the request path is elevated.',
      impact: 'Customers cannot send money online; every transfer waits ~9 seconds and then fails.',
    },
  },
  insurance: {
    vertical: 'insurance',
    page: 'insurance.html',
    apiPath: '/api/insurance/claim',
    oncallApiPath: '/api/oncall/insurance/claim',
    owner: 'Morgan Lee (claims-platform-oncall)',
    brand: 'Shield Insurance (Claims Portal)',
    service: 'insurance-api',
    endpoint: 'POST /api/oncall/insurance/claim',
    monitor: '5xx rate — POST /api/oncall/insurance/claim',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/insurance/claim,http.status_code:504}',
    metricValue: '504 on ~100% of submissions',
    threshold: '> 5% error rate',
    baseline: '<0.5% (7-day)',
    release: 'shield-insurance@1.0.3',
    symptom: 'Claim submissions hang ~8s and then fail with 504 Gateway Timeout. Upstream adjudication latency is elevated.',
    impact: 'Policyholders cannot file claims through the portal; every submission times out after a long hang.',
  },
  hightech: {
    vertical: 'hightech',
    page: 'hightech.html',
    apiPath: '/api/licenses/provision',
    oncallApiPath: '/api/oncall/licenses/provision',
    owner: 'Sam Okafor (licensing-oncall)',
    brand: 'NovaSoft (License Management)',
    service: 'licensing-api',
    endpoint: 'POST /api/oncall/licenses/provision',
    monitor: 'p95 latency trending up — POST /api/oncall/licenses/provision',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/licenses/provision}',
    metricValue: '6.8s and climbing',
    threshold: '> 2s',
    baseline: '~350ms (7-day p95, before novasoft@1.0.3)',
    release: 'novasoft@1.0.3',
    symptom: 'Provisioning latency jumped after the last release and creeps higher with every request. Process RSS trends up alongside it.',
    impact: 'License provisioning is slow for every customer and getting slower under sustained traffic.',
    // Climbing-latency scenario: repeat submits demonstrate the per-request
    // growth, so retries within the window join the same incident.
    retryWindow: true,
    // Card for skins with failAfterHang: the same slow path outlives the
    // upstream hold, so the request fails instead of eventually succeeding.
    failAfterHangCard: {
      monitor: '5xx rate — POST /api/oncall/licenses/provision',
      metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/licenses/provision,http.status_code:504}',
      metricValue: '504 on ~100% of license provisioning requests',
      threshold: '> 5% error rate',
      baseline: '<0.1% (7-day)',
      symptom: 'License provisioning requests hang ~6s and then fail with 504 Gateway Timeout. Latency on the request path is elevated.',
      impact: 'Customers cannot add licenses; every provisioning request waits ~6 seconds and then fails.',
    },
  },
  voice: {
    vertical: 'voice',
    page: 'voice.html',
    apiPath: '/api/voice/transcribe',
    oncallApiPath: '/api/oncall/voice/transcribe',
    owner: 'Priya Nair (dictation-oncall)',
    brand: 'EchoScribe (Dictation Console)',
    service: 'dictation-api',
    endpoint: 'POST /api/oncall/voice/transcribe',
    monitor: 'p95 latency trending up — POST /api/oncall/voice/transcribe',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/voice/transcribe}',
    metricValue: '7.2s and climbing',
    threshold: '> 1.5s',
    baseline: '~240ms (7-day p95, before echoscribe@1.0.4)',
    release: 'echoscribe@1.0.4',
    symptom: 'Transcript finalization latency jumped after the last release and creeps higher with every utterance. Process RSS trends up alongside it. Error rate is normal.',
    impact: 'Every dictation waits several seconds for its polished transcript, and the wait grows under sustained use.',
    // Climbing-latency scenario: repeat submits demonstrate the per-utterance
    // growth, so retries within the window join the same incident.
    retryWindow: true,
  },
  inference: {
    vertical: 'inference',
    page: 'inference.html',
    apiPath: '/api/inference/completions',
    oncallApiPath: '/api/oncall/inference/completions',
    owner: 'Dana Whitfield (serving-platform-oncall)',
    brand: 'Helix Serve (Inference Console)',
    service: 'inference-gateway',
    endpoint: 'POST /api/oncall/inference/completions',
    monitor: 'p95 time to first token trending up — POST /api/oncall/inference/completions',
    metricQuery: 'p95:demo.inference.ttft{service:checkout-api,route:/api/oncall/inference/completions}',
    metricValue: '6.4s TTFT and climbing',
    threshold: '> 1.5s',
    baseline: '~310ms (7-day p95 TTFT, before helix-serve@1.0.4)',
    release: 'helix-serve@1.0.4',
    symptom: 'Time to first token jumped after the last release and creeps higher with every completion served. Inter-token latency is unchanged and error rate is normal. Process RSS trends up alongside TTFT.',
    impact: 'Every completion waits several seconds before the first token, and the wait grows under sustained traffic. Streaming clients look hung.',
    // Climbing-latency scenario: repeat completions demonstrate the
    // per-request growth, so retries within the window join the same incident.
    retryWindow: true,
  },
  streamtv: {
    vertical: 'streamtv',
    apiPath: '/api/playback/start',
    oncallApiPath: '/api/playback/start',
    owner: 'Priya Natarajan (streamtv-home-oncall)',
    brand: 'StreamTV (TV home screen)',
    service: 'streamtv-home-api',
    endpoint: 'GET /api/home/continue-watching',
    monitor: '[P2] streamtv-home-api: p95 latency on GET /api/home/continue-watching > 2s (8.1s) for 5m – error rate 12% (504)',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:GET /api/home/continue-watching}',
    metricValue: '8.1s p95 · 12% of requests 504',
    threshold: '> 2s for 5m',
    baseline: '~150ms (7-day p95, before streamtv-home-api@2026.11.3)',
    release: 'streamtv-home-api@2026.11.3',
    symptom: 'Every GET /api/home/continue-watching takes ~8s since streamtv-home-api@2026.11.3 and about one in eight requests hits the 8.5s gateway deadline and returns 504. GET /api/home/rows is unaffected; POST /api/playback/start degrades the same way only when started from a Continue Watching tile.',
    impact: 'Continue Watching row failing to load on TV home screen. The row spins for ~8s and then shows "Something went wrong. Try again."; resuming a title from the row fails the same way.',
    summary: 'Open the TV home screen. The Continue Watching row spins ~8s, then sometimes fails.',
    triggerWhen: { row: 'continue-watching' },
    retryWindow: true,
    defaultAlertDestination: 'slack',
    oncallOnly: true,
    unlisted: true,
  },
  telco: {
    vertical: 'telco',
    page: 'telco.html',
    apiPath: '/api/telco/upgrade',
    oncallApiPath: '/api/oncall/telco/upgrade',
    owner: 'Riley Chen (subscriber-services-oncall)',
    brand: 'WaveConnect (Self-Service Portal)',
    service: 'telco-api',
    endpoint: 'POST /api/oncall/telco/upgrade',
    monitor: 'p95 latency — POST /api/oncall/telco/upgrade',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/telco/upgrade}',
    metricValue: '7.9s',
    threshold: '> 1.5s',
    baseline: '~300ms before the plan-catalog refresh',
    release: 'waveconnect@1.0.3',
    symptom: 'Plan upgrades slowed sharply after the plan-catalog refresh added the legacy/regional plans. Latency scales with catalog size.',
    impact: 'Subscribers wait ~8 seconds on every plan change; upgrade completion rate is dropping.',
    // Card for skins with failAfterHang: the same slow path outlives the
    // upstream hold, so the request fails instead of eventually succeeding.
    failAfterHangCard: {
      monitor: '5xx rate — POST /api/oncall/telco/upgrade',
      metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/telco/upgrade,http.status_code:504}',
      metricValue: '504 on ~100% of plan upgrades',
      threshold: '> 5% error rate',
      baseline: '<0.1% (7-day)',
      symptom: 'Plan upgrades hang ~7s and then fail with 504 Gateway Timeout. Latency on the request path is elevated.',
      impact: 'Subscribers cannot change plans online; every upgrade waits ~7 seconds and then fails.',
    },
  },
  marketplace: {
    vertical: 'marketplace',
    page: '63dbb52f.html',
    apiPath: '/api/marketplace/cart',
    oncallApiPath: '/api/oncall/marketplace/cart',
    owner: 'Nina Brandt (marketplace-checkout-oncall)',
    brand: 'Marktplatz Storefront (Product Detail)',
    service: 'cart-api',
    endpoint: 'POST /api/oncall/marketplace/cart',
    monitor: '5xx rate — POST /api/oncall/marketplace/cart',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/marketplace/cart,http.status_code:504}',
    metricValue: '504 on ~100% of add-to-cart requests',
    threshold: '> 5% error rate',
    baseline: '<0.4% (7-day)',
    release: 'marketplace-storefront@1.0.4',
    symptom: 'Add-to-cart requests hang ~8s and then fail with 504 Gateway Timeout. Stock reservation latency against the seller inventory partner is elevated.',
    impact: 'Shoppers cannot add marketplace offers to the basket; every add sits on a spinner and then errors.',
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  fluidanalysis: {
    vertical: 'fluidanalysis',
    page: 'b33a7a98.html',
    apiPath: '/api/b33a7a98/cart',
    oncallApiPath: '/api/oncall/fluidanalysis/cart',
    owner: 'Priya Natarajan (marketplace-commerce-oncall)',
    brand: 'Marketplace (Product Detail)',
    service: 'cart-api',
    endpoint: 'POST /api/oncall/fluidanalysis/cart',
    monitor: '5xx rate — POST /api/oncall/fluidanalysis/cart',
    metricQuery: 'sum:trace.express.request.errors{service:cart-api,resource:POST /api/oncall/fluidanalysis/cart,http.status_code:500}',
    metricValue: '500 on ~100% of dealer add-to-cart requests',
    threshold: '> 2% error rate',
    baseline: '<0.2% (7-day)',
    release: 'marketplace-cart@5.2.0',
    symptom: 'Add to Cart on fluid-analysis kits fails immediately with HTTP 500 for dealer accounts. Latency is normal. Onset coincides with the dealer price book migration.',
    impact: 'Dealers cannot order FluidWatch oil and coolant analysis kits; every Add to Cart errors.',
    triggerWhen: { accountId: 'CMI-DLR-40817' },
    unlisted: true,
  },
  picklist: {
    vertical: 'picklist',
    page: '35a59686.html',
    apiPath: '/api/35a59686/picklist',
    oncallApiPath: '/api/oncall/picklist/add',
    owner: 'Marcus Bell (parts-catalog-oncall)',
    brand: 'Genuine Parts (Part Details)',
    service: 'picklist-api',
    endpoint: 'POST /api/oncall/picklist/add',
    monitor: '5xx rate — POST /api/oncall/picklist/add',
    metricQuery: 'sum:trace.express.request.errors{service:picklist-api,resource:POST /api/oncall/picklist/add,http.status_code:500}',
    metricValue: '500 on Add to Pick List for affected part numbers',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'parts-catalog@17.3.1',
    symptom: 'Add to Pick List on part details fails immediately with HTTP 500 for some part numbers. Latency is normal. Onset coincides with the parts-master sync.',
    impact: 'Technicians cannot add affected genuine parts to their pick list; the button errors on the part-details page.',
    triggerWhen: { partNumber: '3800984' },
    unlisted: true,
  },
  esnlookup: {
    vertical: 'esnlookup',
    page: 'e8615789.html',
    apiPath: '/api/e8615789/esn',
    oncallApiPath: '/api/oncall/esnlookup/lookup',
    owner: 'Tom Ostrowski (service-info-oncall)',
    brand: 'QuickServe Online (ESN Lookup)',
    service: 'esn-lookup-api',
    endpoint: 'POST /api/oncall/esnlookup/lookup',
    monitor: '5xx rate — POST /api/oncall/esnlookup/lookup',
    metricQuery: 'sum:trace.express.request.errors{service:esn-lookup-api,resource:POST /api/oncall/esnlookup/lookup,http.status_code:500}',
    metricValue: '500 on ESN lookups for recently built engines',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'qsol-info@9.14.0',
    symptom: 'Engine serial number lookups fail immediately with HTTP 500 for some engines. Latency is normal. Onset coincides with the latest engine build-record import.',
    impact: 'Service technicians cannot open owners manuals, troubleshooting guides or wiring diagrams for affected engines.',
    triggerWhen: { esn: '79464646' },
    unlisted: true,
  },
  apparel: {
    vertical: 'apparel',
    page: '0d1ff688.html',
    apiPath: '/api/apparel/bag',
    oncallApiPath: '/api/oncall/apparel/bag',
    owner: 'Dana Whitfield (bag-checkout-oncall)',
    brand: 'Department Store (Product Detail)',
    service: 'bag-api',
    endpoint: 'POST /api/oncall/apparel/bag',
    monitor: '5xx rate — POST /api/oncall/apparel/bag',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/apparel/bag,http.status_code:500}',
    metricValue: '500 on ~100% of add-to-bag requests',
    threshold: '> 2% error rate',
    baseline: '<0.2% (7-day)',
    release: 'pdp-web@2.14.0',
    symptom: 'Add to Bag fails immediately with HTTP 500 (TypeError in bag-api). Latency is normal. Onset coincides with the pdp-web 2.14.0 size-picker release.',
    impact: 'Shoppers cannot add apparel to their Bag; every Add to Bag errors right after a size is picked.',
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  mobilityplans: {
    vertical: 'mobilityplans',
    page: 'c32407c6.html',
    apiPath: '/api/mobilityplans/purchase',
    oncallApiPath: '/api/oncall/mobilityplans/purchase',
    owner: 'Jordan Tremblay (mobility-selfserve-oncall)',
    brand: 'Mobility Self-Serve (Plan Purchase)',
    service: 'plans-api',
    endpoint: 'POST /api/oncall/mobilityplans/purchase',
    monitor: '5xx rate \u2014 POST /api/oncall/mobilityplans/purchase',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/mobilityplans/purchase,http.status_code:500}',
    metricValue: '500 on ~60% of plan purchases',
    threshold: '> 2% error rate',
    baseline: '<0.2% (7-day)',
    release: 'mobility-selfserve@3.9.0',
    symptom: 'Buy this plan fails immediately with HTTP 500 (TypeError in plans-api) for some 5G+ plans. Latency is normal. Onset coincides with the mobility-selfserve 3.9.0 plan catalog release.',
    impact: 'Subscribers cannot buy the most popular 5G+ plan online; every attempt errors at checkout.',
    alertOnStatus: [500],
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  grocery: {
    vertical: 'grocery',
    page: 'e2d82a44.html',
    apiPath: '/api/grocery/checkout',
    oncallApiPath: '/api/oncall/grocery/checkout',
    owner: 'Maya Chen (online-grocery-checkout-oncall)',
    brand: 'PC Express (Grocery Checkout)',
    service: 'order-api',
    endpoint: 'POST /api/oncall/grocery/checkout',
    monitor: '5xx rate — POST /api/oncall/grocery/checkout',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/grocery/checkout,http.status_code:500}',
    metricValue: '500 on ~100% of checkout submissions',
    threshold: '> 2% error rate',
    baseline: '<0.3% (7-day)',
    release: 'pcx-checkout@1.0.6',
    symptom: 'Checkout submissions fail immediately with HTTP 500 during order-total calculation. Latency is normal. Onset coincides with the weekly PC Optimum offer catalog refresh.',
    impact: 'Shoppers cannot complete PC Express pickup orders; every checkout attempt errors before reaching payment.',
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  sportinggoods: {
    vertical: 'sportinggoods',
    page: '1b17e823.html',
    apiPath: '/api/1b17e823/checkout',
    oncallApiPath: '/api/oncall/sportinggoods/checkout',
    owner: 'Riley Okafor (omnichannel-checkout-oncall)',
    brand: 'Sporting Goods Storefront (Cart Checkout)',
    service: 'order-api',
    endpoint: 'POST /api/oncall/sportinggoods/checkout',
    monitor: 'p95 latency — POST /api/oncall/sportinggoods/checkout',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/sportinggoods/checkout}',
    metricValue: '8.0s (504s on store-pickup orders)',
    threshold: '> 2s',
    baseline: '~420ms (7-day p95)',
    release: 'omni-checkout@3.8.0',
    symptom: 'Store-pickup checkouts hang ~8s and then fail with 504 Gateway Timeout. Ship-to-home checkouts are normal. Onset coincides with the omni-checkout 3.8.0 pickup-hold release.',
    impact: 'Shoppers choosing Free Store Pickup cannot complete checkout; every pickup order sits on a spinner and then errors.',
    triggerWhen: { fulfillment: 'pickup' },
    initialClick: '.opt[data-f="pickup"]',
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  clickcollect: {
    vertical: 'clickcollect',
    page: 'coppel.html',
    apiPath: '/api/coppel/checkout',
    oncallApiPath: '/api/oncall/clickcollect/checkout',
    owner: 'Andrea Salazar (omnicanal-oncall)',
    brand: 'Retail Storefront (Mi carrito)',
    service: 'pedidos-api',
    endpoint: 'POST /api/oncall/clickcollect/checkout',
    monitor: 'p95 latency — POST /api/oncall/clickcollect/checkout',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/clickcollect/checkout}',
    metricValue: '8.0s (504s on store-pickup orders)',
    threshold: '> 2s',
    baseline: '~380ms (7-day p95)',
    release: 'carrito-web@4.2.0',
    symptom: 'Store-pickup checkouts hang ~8s and then fail with 504 Gateway Timeout. Home-delivery checkouts are normal. Onset coincides with the carrito-web 4.2.0 pickup-hold release.',
    impact: 'Shoppers choosing store pickup cannot complete checkout; every pickup order sits on a spinner and then errors.',
    triggerWhen: { delivery: 'tienda' },
    initialClick: '.delivery-opt[data-delivery="tienda"]',
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  storepickup: {
    vertical: 'storepickup',
    page: 'f813dd7a.html',
    apiPath: '/api/f813dd7a/checkout',
    oncallApiPath: '/api/oncall/storepickup/checkout',
    owner: 'Morgan Lee (omnichannel-oncall)',
    brand: 'Retail Storefront (Shopping Bag)',
    service: 'checkout-api',
    endpoint: 'POST /api/oncall/storepickup/checkout',
    monitor: 'p95 latency — POST /api/oncall/storepickup/checkout',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/storepickup/checkout}',
    metricValue: '8.0s (504s on store-pickup orders)',
    threshold: '> 2s',
    baseline: '~350ms (7-day p95)',
    release: 'bag-web@3.12.0',
    symptom: 'Store-pickup checkouts hang ~8s and then fail with 504 Gateway Timeout. Ship-to-address checkouts are normal. Onset coincides with the bag-web 3.12.0 pickup-hold release.',
    impact: 'Shoppers choosing store pickup cannot complete checkout; every pickup order sits on a spinner and then errors.',
    triggerWhen: { fulfillment: 'pickup' },
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  wirelesscheckout: {
    vertical: 'wirelesscheckout',
    page: '4e150e99.html',
    apiPath: '/api/4e150e99/checkout',
    oncallApiPath: '/api/oncall/wirelesscheckout/checkout',
    owner: 'Jordan Patel (wireless-checkout-oncall)',
    brand: 'Wireless Storefront (Cart Checkout)',
    service: 'order-api',
    endpoint: 'POST /api/oncall/wirelesscheckout/checkout',
    monitor: 'p95 latency — POST /api/oncall/wirelesscheckout/checkout',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/wirelesscheckout/checkout}',
    metricValue: '8.0s (504 on ~100% of new-line orders)',
    threshold: '> 2s',
    baseline: '~400ms (7-day p95)',
    release: 'wireless-checkout@5.4.0',
    symptom: 'Device + plan orders hang ~8s on Place Order and then fail with 504 Gateway Timeout during line activation. Onset coincides with the wireless-checkout 5.4.0 activation release.',
    impact: 'Customers cannot complete new-line orders; every order sits on "Processing your order" and then errors.',
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  brandstore: {
    vertical: 'brandstore',
    page: '2a7359ff.html',
    apiPath: '/api/2a7359ff/checkout',
    oncallApiPath: '/api/oncall/brandstore/checkout',
    owner: 'Priya Natarajan (d2c-commerce-oncall)',
    brand: 'Direct-to-Consumer Brand Store (Basket)',
    service: 'basket-checkout-api',
    endpoint: 'POST /api/oncall/brandstore/checkout',
    monitor: 'p95 latency — POST /api/oncall/brandstore/checkout',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/brandstore/checkout}',
    metricValue: '8.0s (504s on loyalty-redemption orders)',
    threshold: '> 2s',
    baseline: '~300ms (7-day p95)',
    release: 'basket-web@4.18.0',
    symptom: 'Basket checkouts that redeem loyalty points hang ~8s and then fail with 504 Gateway Timeout. Checkouts without a redemption are normal. Onset coincides with the basket-web 4.18.0 loyalty release.',
    impact: 'Loyalty members redeeming their points cannot complete checkout; every redemption order sits on a spinner and then errors.',
    triggerWhen: { redeemPointz: true },
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  homeimprovement: {
    vertical: 'homeimprovement',
    page: '856a4087.html',
    apiPath: '/api/856a4087/checkout',
    oncallApiPath: '/api/oncall/homeimprovement/checkout',
    owner: 'Dana Whitfield (interconnected-retail-oncall)',
    brand: 'Home Improvement Storefront (Cart)',
    service: 'cart-checkout-api',
    endpoint: 'POST /api/oncall/homeimprovement/checkout',
    monitor: 'p95 latency — POST /api/oncall/homeimprovement/checkout',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/homeimprovement/checkout}',
    metricValue: '8.0s (504s on in-store pickup orders)',
    threshold: '> 2s',
    baseline: '~400ms (7-day p95)',
    release: 'cart-web@26.11.0',
    symptom: 'In-store pickup checkouts hang ~8s and then fail with 504 Gateway Timeout. Delivery checkouts are normal. Onset coincides with the cart-web 26.11.0 pickup reservation release.',
    impact: 'Customers choosing in-store pickup cannot complete checkout; every pickup order sits on a spinner and then errors.',
    triggerWhen: { fulfillment: 'pickup' },
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  cardpayment: {
    vertical: 'cardpayment',
    page: '8f167941.html',
    apiPath: '/api/8f167941/card-payment',
    oncallApiPath: '/api/oncall/cardpayment/payment',
    owner: 'Dana Whitfield (card-payments-oncall)',
    brand: 'Online Banking (Credit card payments)',
    service: 'card-payments-api',
    endpoint: 'POST /api/oncall/cardpayment/payment',
    monitor: 'Error rate \u2014 POST /api/oncall/cardpayment/payment',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/cardpayment/payment}.as_count() / sum:trace.express.request.hits{service:checkout-api,resource:POST /api/oncall/cardpayment/payment}.as_count() * 100',
    metricValue: '100% of checking-funded payments (HTTP 500)',
    threshold: '> 2%',
    baseline: '~0.1% (7-day)',
    release: 'card-payments@2.4.0',
    symptom: 'Credit card payments funded from checking fail immediately with HTTP 500. Payments funded from savings succeed.',
    impact: 'Customers cannot pay their credit card from checking, the default funding account; every attempt errors.',
    triggerWhen: { fromAccount: 'CHK-1634' },
    alertOnStatus: [500],
    // Branded page only: not offered on the generic hub.
    unlisted: true,
  },
  ericadispute: {
    vertical: 'ericadispute',
    apiPath: '/api/e7fd3fee/erica/chat',
    oncallApiPath: '/api/oncall/ericadispute/chat',
    owner: 'Priya Raman (erica-disputes-oncall)',
    brand: 'Online Banking (Erica card disputes)',
    service: 'erica-svc',
    endpoint: 'POST /api/oncall/ericadispute/chat',
    monitor: 'Error rate \u2014 POST /api/oncall/ericadispute/chat',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/ericadispute/chat}.as_count() / sum:trace.express.request.hits{service:checkout-api,resource:POST /api/oncall/ericadispute/chat}.as_count() * 100',
    metricValue: '100% of Mastercard dispute filings (HTTP 500)',
    threshold: '> 2%',
    baseline: '~0.1% (7-day)',
    release: 'erica-svc@3.8.1',
    symptom: 'Erica fails with HTTP 500 when a customer confirms Lock card and dispute charge on a Mastercard charge. Visa disputes file normally.',
    impact: 'Mastercard holders cannot dispute an unrecognized charge in Erica; the card stays unlocked and the dispute is not filed.',
    alertOnStatus: [500],
    // Branded page only: not offered on the generic hub.
    unlisted: true,
  },
  rebooking: {
    vertical: 'rebooking',
    page: 'e7a1c4d9.html',
    apiPath: '/api/egencia/rebook',
    oncallApiPath: '/api/oncall/rebooking/rebook',
    owner: 'Camille Lefevre (egencia-rebooking-oncall)',
    brand: 'Corporate Travel (Trip Disruption Rebooking)',
    service: 'egencia-rebooking-api',
    endpoint: 'POST /api/oncall/rebooking/rebook',
    monitor: 'p95 latency — POST /api/oncall/rebooking/rebook',
    metricQuery: 'p95:demo.rebooking.rebook.latency{service:egencia-rebooking-api,route:/api/oncall/rebooking/rebook}',
    metricValue: '8.0s (504s on every rebook)',
    threshold: '> 2s',
    baseline: '~640ms (7-day p95)',
    release: 'egencia-rebooking@5.2.0',
    symptom: 'Rebook requests hang ~8s and then fail with 504 Gateway Timeout. Seat holds on the same alternatives are normal. Onset coincides with the egencia-rebooking 5.2.0 fare-family re-shop release during an airline disruption.',
    impact: 'Travelers whose flight was cancelled cannot confirm an alternative; every Rebook sits on a spinner and then errors, leaving them unticketed.',
    triggerWhen: { action: 'rebook' },
    // Branded page only: the storefront card is not offered on the generic hub.
    unlisted: true,
  },
  identity: {
    vertical: 'identity',
    page: 'a9a14d80.html',
    apiPath: '/api/identity-console',
    oncallApiPath: '/api/oncall/identity',
    owner: 'Dana Whitfield (identity-platform-oncall)',
    brand: 'Identity Cloud (Environment Provisioning)',
    service: 'pingone-environment-api',
    endpoint: 'POST /api/oncall/identity/environments',
    monitor: 'p95 latency — POST /api/oncall/identity/environments',
    metricQuery: 'p95:demo.identity.environment.create.latency{service:pingone-environment-api,route:/api/oncall/identity/environments}',
    metricValue: '9.0s (504 on every environment create)',
    threshold: '> 3s',
    baseline: '~1.6s (7-day p95)',
    release: 'pingone-environments@2026.10.1',
    symptom: 'Environment create requests hang ~9s and then fail with 504 Gateway Timeout. Application creates in existing environments are normal. Onset coincides with the pingone-environments 2026.10.1 release.',
    impact: 'Administrators cannot add new environments; every attempt from the setup assistant spins for ~9s and errors, so the environment is never created.',
    triggerWhen: { action: 'create-environment' },
    unlisted: true,
  },
  examscheduling: {
    vertical: 'examscheduling',
    page: 'e85b5836.html',
    apiPath: '/api/vue-scheduling',
    oncallApiPath: '/api/oncall/examscheduling',
    owner: 'Priya Nair (vue-scheduling-oncall)',
    brand: 'Pearson VUE (Exam Scheduling)',
    service: 'vue-scheduling-api',
    endpoint: 'POST /api/oncall/examscheduling/appointments',
    monitor: 'p95 latency — POST /api/oncall/examscheduling/appointments',
    metricQuery: 'p95:demo.examscheduling.booking.confirm.latency{service:vue-scheduling-api,route:/api/oncall/examscheduling/appointments}',
    metricValue: '9.0s (504 on every booking confirmation)',
    threshold: '> 3s',
    baseline: '~1.7s (7-day p95)',
    release: 'vue-scheduling@2026.10.1',
    symptom: 'Confirm booking hangs about 9s, then returns 504; test-centre availability search answers in under 200ms. Onset coincides with the release.',
    impact: 'Candidates cannot book Certiport or Pearson VUE exams, seats are not reserved, and some retry or call the contact centre.',
    triggerWhen: { action: 'confirm-booking' },
    unlisted: true,
  },
  assessmentscheduling: {
    vertical: 'assessmentscheduling',
    page: '11a84bb4.html',
    apiPath: '/api/northwind-scheduling',
    oncallApiPath: '/api/oncall/assessmentscheduling',
    owner: 'Morgan Reyes (scheduling-service-oncall)',
    brand: 'Assessment Network (Session scheduling)',
    service: 'scheduling-service',
    endpoint: 'PUT /api/v2/sessions/{sessionId}/capacity',
    monitor: 'Capacity change rejections \u2014 scheduling-service PUT /api/v2/sessions/{sessionId}/capacity',
    metricQuery: 'sum:scheduling_service.capacity_change.rejected{service:scheduling-service,error:capacity_below_accommodation_floor}.as_count()',
    metricValue: '4.6% of capacity changes rejected with HTTP 409 CAPACITY_BELOW_ACCOMMODATION_FLOOR (legacyCode 50005), all of them reductions on sessions with accommodation seats',
    threshold: '> 2% of capacity changes',
    baseline: '~0.3% (7-day)',
    release: 'scheduling-service@1.4.0',
    symptom: 'Since the 1.4.0 release, many capacity reductions on sessions that have accommodation seats are rejected with HTTP 409 CAPACITY_BELOW_ACCOMMODATION_FLOOR, even though the new capacity still covers the accommodation seats. Example: BOS01 session #198 (MHL-PHT) 23 \u2192 9 is rejected with "New capacity 9 is below the accommodation floor 10"; the legacy portal accepts it. Increases, reductions on sessions without accommodation seats, searches and bookings are fine. The legacy portal capacity is not updated through the outbox.',
    impact: 'Test centres cannot release seats in rooms that are out of service, so the legacy portal and partner channels keep selling seats that do not exist and candidates are turned away on exam day.',
    triggerWhen: { action: 'change-capacity' },
    alertOnStatus: [409],
    unlisted: true,
  },
  devicereports: {
    vertical: 'devicereports',
    page: 'e2303f8c.html',
    apiPath: '/api/carelink',
    oncallApiPath: '/api/oncall/devicereports',
    owner: 'Morgan Ellis (clinic-reports-oncall)',
    brand: 'Clinic Portal (Device Upload & Reports)',
    service: 'carelink-reports-api',
    endpoint: 'POST /api/oncall/devicereports/reports',
    monitor: 'Error rate \u2014 POST /api/oncall/devicereports/reports',
    metricQuery: 'sum:demo.devicereports.report.generate.failure{service:carelink-reports-api,uploadtype:full}.as_count() / (sum:demo.devicereports.report.generate.success{service:carelink-reports-api,uploadtype:full}.as_count() + sum:demo.devicereports.report.generate.failure{service:carelink-reports-api,uploadtype:full}.as_count()) * 100',
    metricValue: '100% of full uploads (HTTP 504 after ~8s)',
    threshold: '> 2%',
    baseline: '~0.2% (7-day)',
    release: 'carelink-reports@2026.10.3',
    symptom: 'Full device uploads hang ~8s and then fail with 504; no report is generated. Incremental syncs return in ~0.1s.',
    impact: 'Clinicians cannot generate the therapy report for full device uploads, so visits start without the review-period glucose data.',
    alertOnStatus: [504],
    unlisted: true,
  },
  memberlogin: {
    vertical: 'memberlogin',
    apiPath: '/api/member-auth',
    oncallApiPath: '/api/oncall/memberlogin',
    owner: 'Morgan Ellis (member-auth-oncall)',
    brand: 'Member Login',
    service: 'member-auth-api',
    endpoint: 'POST /api/oncall/memberlogin/session',
    monitor: 'Error rate — POST /api/oncall/memberlogin/session (401)',
    metricQuery: '(sum:demo.memberlogin.session.rejected{service:member-auth-api,route:/api/oncall/memberlogin/session}.as_count() / sum:demo.memberlogin.session.attempt{service:member-auth-api,route:/api/oncall/memberlogin/session}.as_count()) * 100',
    metricValue: '~20% of Log In attempts (401)',
    threshold: '> 2%',
    baseline: '< 0.3% (7-day)',
    release: 'v7.34',
    symptom: 'About 1 in 5 Log In attempts return 401 and the member is sent back to the login screen with a session-expired error. The same members fail on every retry. Latency is normal. Onset coincides with release v7.34.',
    impact: 'Affected members cannot reach their account; retries fail the same way and some call customer care.',
    alertOnStatus: [401],
    unlisted: true,
  },
  b2bordering: {
    vertical: 'b2bordering',
    apiPath: '/api/c87772b3/orders',
    oncallApiPath: '/api/oncall/b2bordering/orders',
    owner: 'Marcus Bell (partners-commerce-oncall)',
    brand: 'B2B Beverage Ordering (Cart Checkout)',
    service: 'partners-order-api',
    endpoint: 'POST /api/oncall/b2bordering/orders',
    monitor: '5xx rate — POST /api/oncall/b2bordering/orders',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/b2bordering/orders,http.status_code:500}.as_count() / sum:trace.express.request.hits{service:checkout-api,resource:POST /api/oncall/b2bordering/orders}.as_count() * 100',
    metricValue: '500 on every Place Order from Lakeview Market #0417',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'partners-order-api@2026.12.1',
    symptom: 'Place Order fails immediately with HTTP 500 for every cart, with or without a promo code; the catalog and cart load normally. Latency is normal. Onset follows the partners-order-api@2026.12.1 delivery-route release.',
    impact: 'Retail outlets cannot place orders online ahead of their next delivery day; every checkout errors, so outlets call their PepsiCo rep to phone the order in.',
    alertOnStatus: [500],
    unlisted: true,
  },
  wellprogram: {
    vertical: 'wellprogram',
    apiPath: '/api/36b38419/well-program/publish',
    oncallApiPath: '/api/oncall/wellprogram/publish',
    owner: 'Travis Mendez (dwp-oncall)',
    brand: 'Digital Well Program (Publish well program)',
    service: 'dwp-program-api',
    endpoint: 'POST /api/oncall/wellprogram/publish',
    monitor: '5xx rate — POST /api/oncall/wellprogram/publish',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/wellprogram/publish,http.status_code:500}.as_count() / sum:trace.express.request.hits{service:checkout-api,resource:POST /api/oncall/wellprogram/publish}.as_count() * 100',
    metricValue: '500 on every Publish well program',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'dwp-program-api@2026.12.2',
    symptom: 'Publish well program fails immediately with HTTP 500 for Ridgeback State 14-4H (Rev 3); the plan, casing program and AFE load normally. Latency is normal. Onset follows the dwp-program-api@2026.12.2 tubular catalog release.',
    impact: 'Drilling engineers cannot publish approved well programs to the rig, so the rig crew is working from the previous revision ahead of spud.',
    alertOnStatus: [500],
    unlisted: true,
  },
  nftcheckout: {
    vertical: 'nftcheckout',
    apiPath: '/api/opensea-checkout',
    oncallApiPath: '/api/oncall/nftcheckout',
    owner: 'Riley Chen (marketplace-checkout-oncall)',
    brand: 'NFT Marketplace',
    service: 'os-fulfillment-api',
    endpoint: 'POST /api/oncall/nftcheckout/fulfillment',
    monitor: 'Error rate — sweep checkout: Seaport preflight reverts on POST /api/oncall/nftcheckout/fulfillment',
    metricQuery: '(sum:demo.nftcheckout.fulfillment.reverted{service:checkout-api,route:/api/oncall/nftcheckout/fulfillment}.as_count() / sum:demo.nftcheckout.fulfillment.attempt{service:checkout-api,route:/api/oncall/nftcheckout/fulfillment}.as_count()) * 100',
    metricValue: '~38% of checkouts (100% of multi-item carts) revert with ConsiderationNotMet (0xa5f54208)',
    threshold: '> 1%',
    baseline: '< 0.2% (7-day)',
    release: 'os-fulfillment-api@2026.10.26',
    symptom: 'Multi-item checkouts and "Buy floor" sweeps on collections with creator earnings fail at "Preparing transaction": the pre-sign fulfillAvailableAdvancedOrders preflight reverts with ConsiderationNotMet (0xa5f54208). Single-item buys of the same NFTs still succeed. Onset follows the os-fulfillment-api@2026.10.26 release.',
    impact: 'Collectors cannot sweep floors or buy more than one NFT at a time; every multi-item cart fails before the wallet prompt and sellers see abandoned purchases.',
    alertOnStatus: [422],
    unlisted: true,
  },
  emergencydispatch: {
    vertical: 'emergencydispatch',
    page: 'eba2e983.html',
    apiPath: '/api/cop-dispatch',
    oncallApiPath: '/api/oncall/emergencydispatch',
    owner: 'Javier Ortega (cop-dispatch-oncall)',
    brand: 'IndraMind Intelligence Platform (Emergency Management)',
    service: 'cop-dispatch-api',
    endpoint: 'POST /api/oncall/emergencydispatch/dispatch',
    monitor: 'p95 latency — POST /api/oncall/emergencydispatch/dispatch',
    metricQuery: 'p95:demo.emergencydispatch.dispatch.latency{service:cop-dispatch-api,route:/api/oncall/emergencydispatch/dispatch}',
    metricValue: '9.0s (504 on every response-plan dispatch)',
    threshold: '> 3s',
    baseline: '~1.2s (7-day p95)',
    release: 'cop-dispatch@3.14.0',
    symptom: 'Approve & dispatch hangs ~9s confirming tasking with the responding agencies, then returns 504; the operational picture, signal feed and AI recommendation load normally. Onset coincides with the release.',
    impact: 'Duty officers cannot task aerial and ground resources from the response plan; no units are dispatched and CECOP falls back to radio tasking while the incident escalates.',
    triggerWhen: { action: 'approve-dispatch' },
    unlisted: true,
  },
  industrials: {
    vertical: 'industrials',
    page: 'industrials-quote.html',
    apiPath: '/api/industrials/quote',
    oncallApiPath: '/api/oncall/industrials/quote',
    owner: 'Alex Romero (manufacturing-platform-oncall)',
    brand: 'Titan Mfg (Instant Quote)',
    service: 'quote-api',
    endpoint: 'POST /api/oncall/industrials/quote',
    monitor: 'p95 latency — POST /api/oncall/industrials/quote',
    metricQuery: 'p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/industrials/quote}',
    metricValue: '14.2s',
    threshold: '> 2s',
    baseline: '~310ms (7-day p95)',
    release: 'titan-mfg@1.0.1',
    symptom: 'Requests routed through the F3 edge site hang ~14s before completing. F2/F4 are normal and error rate is normal.',
    impact: 'Factory teams wait through a long instant-quote spinner for F3 work while other sites return normally.',
  },
  vaccines: {
    vertical: 'vaccines',
    page: 'fe4f39ba.html',
    apiPath: '/api/vaccines/order',
    oncallApiPath: '/api/oncall/vaccines/order',
    owner: 'Jordan Patel (hcp-ordering-oncall)',
    brand: 'Vaccine Ordering (HCP Portal)',
    service: 'vaccine-ordering-api',
    endpoint: 'POST /api/oncall/vaccines/order',
    monitor: '5xx rate — POST /api/oncall/vaccines/order',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/vaccines/order,http.status_code:504}',
    metricValue: '504 on ~100% of order submissions',
    threshold: '> 5% error rate',
    baseline: '<0.3% (7-day)',
    release: 'hcp-ordering-web@1.0.4',
    symptom: 'Vaccine order submissions hang ~8s and then fail with 504 Gateway Timeout. Allocation-hold latency against the cold-chain distribution partner is elevated.',
    impact: 'Practices cannot place vaccine orders; every submission sits on a spinner and then errors. The Vaccine Service Center is reporting rising call volume.',
    unlisted: true,
  },
  pbm: {
    vertical: 'pbm',
    page: 'pbm.html',
    apiPath: '/api/pbm/claim',
    oncallApiPath: '/api/oncall/pbm/claim',
    owner: 'Dana Whitfield (claims-adjudication-oncall)',
    brand: 'Fernway Rx (Pharmacy Claims)',
    service: 'pbm-claims-api',
    endpoint: 'POST /api/oncall/pbm/claim',
    monitor: 'Response time degradation — pbm-claims-api',
    metricQuery: 'index=prod sourcetype=claims service:pbm-claims-api http.status=504 | timechart span=5m count',
    demoPage: '/oncall/pbm',
    metricValue: '504s on ~100% of claim submissions over 15m',
    threshold: 'count > 25 per 5m span',
    baseline: '0–2 per 5m span (7-day search)',
    release: 'pbm-claims-api@3.8.2',
    symptom: 'Claim submissions hang ~8s and then fail with 504 Gateway Timeout. Dynatrace attributes the response time degradation to calls to the delegated utilization-management partners.',
    impact: 'Pharmacies cannot adjudicate claims at point of sale; members are leaving the counter without their prescriptions and the pharmacy help desk is reporting rising call volume.',
    telemetryBrand: 'splunk-dynatrace',
    group: 'healthcare',
    teamsWebhookEnv: 'ONCALL_TEAMS_WEBHOOK_URL_HEALTHCARE',
    summary: 'Submit a pharmacy claim. It hangs ~8s, then returns a 504.',
    defaultAlertDestination: 'teams',
    oncallOnly: true,
    unlisted: true,
  },
  payer: {
    vertical: 'payer',
    page: 'priorauth.html',
    apiPath: '/api/priorauth/submit',
    oncallApiPath: '/api/oncall/payer/prior-auth',
    owner: 'Renee Castillo (utilization-review-oncall)',
    brand: 'Larkspur Health Plan (Prior Authorization)',
    service: 'payer-priorauth-api',
    endpoint: 'POST /api/oncall/payer/prior-auth',
    monitor: 'Response time degradation — payer-priorauth-api',
    metricQuery: 'index=prod sourcetype=priorauth service:payer-priorauth-api | timechart span=5m p95(duration_ms)',
    demoPage: '/oncall/payer',
    metricValue: 'p95 6.1s and climbing',
    threshold: 'p95(duration_ms) > 2000',
    baseline: '~420ms p95 (7-day search, before payer-priorauth-api@5.2.0)',
    release: 'payer-priorauth-api@5.2.0',
    symptom: 'Prior authorization submissions from the provider portal get slower on every request. Error rate is normal; Dynatrace shows the response time growing in calls to the medical-policy service.',
    impact: 'Provider offices are waiting on the portal for authorization decisions; staff are resubmitting and calling the provider services line.',
    telemetryBrand: 'splunk-dynatrace',
    group: 'healthcare',
    teamsWebhookEnv: 'ONCALL_TEAMS_WEBHOOK_URL_HEALTHCARE',
    summary: 'Submit a prior authorization. Each submission is slower than the last.',
    defaultAlertDestination: 'teams',
    retryWindow: true,
    oncallOnly: true,
    unlisted: true,
  },
  lifesciences: {
    vertical: 'lifesciences',
    page: 'samples.html',
    apiPath: '/api/samples/order',
    oncallApiPath: '/api/oncall/lifesciences/sample-order',
    owner: 'Marcus Oyelaran (commercial-ops-oncall)',
    brand: 'Corvane Therapeutics (HCP Sample Ordering)',
    service: 'hcp-sample-order-api',
    endpoint: 'POST /api/oncall/lifesciences/sample-order',
    monitor: 'Response time degradation — hcp-sample-order-api',
    metricQuery: 'index=prod sourcetype=samples service:hcp-sample-order-api | timechart span=5m p95(duration_ms)',
    demoPage: '/oncall/lifesciences',
    metricValue: 'p95 10.2s',
    threshold: 'p95(duration_ms) > 3000',
    baseline: '~650ms p95 (7-day search, before hcp-sample-order-api@2.14.0)',
    release: 'hcp-sample-order-api@2.14.0',
    symptom: 'Sample order submissions from the HCP portal take about 10 seconds before confirming. Orders complete and the error rate is normal; Dynatrace shows most of the response time in calls to the license-verification service.',
    impact: 'Prescriber offices are waiting on the portal to confirm sample requests; field reps are reporting abandoned orders and calls to the sample fulfillment line.',
    telemetryBrand: 'splunk-dynatrace',
    group: 'healthcare',
    teamsWebhookEnv: 'ONCALL_TEAMS_WEBHOOK_URL_HEALTHCARE',
    summary: 'Order drug samples as a prescriber. It hangs ~10s, then confirms.',
    defaultAlertDestination: 'teams',
    oncallOnly: true,
    unlisted: true,
  },
  tickerplant: {
    vertical: 'tickerplant',
    page: '3f9a6c1e.html',
    apiPath: '/api/3f9a6c1e/replay',
    oncallApiPath: '/api/oncall/tickerplant/replay',
    owner: 'ticker-plant on-call (fixed-income-market-data)',
    brand: 'Bloomberg (Ticker Plant)',
    service: 'ticker-plant',
    endpoint: 'US Treasury quote feed, channel 1 (exchange A/B lines)',
    monitor: '[ticker-plant] Stale Treasury quotes after open',
    metricQuery: 'max(last_1m):max:pricing.stale_quotes{service:ticker-plant} >= 1',
    metricValue: 'pricing.stale_quotes = 6; feed.quotes_applied = 0/min since 09:30:00 ET; feed.dropped_duplicate spiking',
    threshold: 'pricing.stale_quotes >= 1 for 1 minute',
    baseline: '0 stale quotes; about 240 quotes applied per minute on channel 1',
    release: 'ticker-plant (no deploy in the last 30 days)',
    symptom: 'All six on-the-run Treasury quotes went stale at the 09:30 ET open. The exchange feed is connected and heartbeats are healthy, but the plant applies no quotes and counts every message as a duplicate. A restart clears it until the next session start.',
    impact: 'Clients see the previous session\'s closing prices for every on-the-run Treasury after the open (INC-4471, Sev 2).',
    // Page only once the replay has actually played.
    alertOnStatus: [200],
    oncallOnly: true,
    unlisted: true,
  },
  evreservation: {
    vertical: 'evreservation',
    page: '492753fe.html',
    apiPath: '/api/492753fe/reservations',
    oncallApiPath: '/api/oncall/evreservation/reservations',
    owner: 'Jordan Reyes (order-intake-oncall)',
    brand: 'Rivian (R2 Configurator)',
    service: 'reservation-api',
    endpoint: 'POST /api/oncall/evreservation/reservations',
    monitor: '5xx rate — POST /api/oncall/evreservation/reservations',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/evreservation/reservations,http.status_code:500}',
    metricValue: '500 on Confirm reservation for R2 Performance builds',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'r2-configurator-web@3.8.0',
    symptom: 'Confirm reservation fails immediately with HTTP 500 for R2 Performance builds. Premium and Standard reservations succeed. Latency is normal. Onset coincides with the Launch Package catalog release.',
    impact: 'Buyers cannot reserve the R2 Performance, the only trim available now; every Confirm reservation on it errors and no deposit is taken.',
    triggerWhen: { trim: 'performance' },
    unlisted: true,
  },
  coveragecheck: {
    vertical: 'coveragecheck',
    page: 'b4fb2968.html',
    apiPath: '/api/b4fb2968/coverage',
    oncallApiPath: '/api/oncall/coveragecheck/coverage',
    owner: 'Morgan Ellis (eligibility-oncall)',
    brand: 'Pomelo Care (Signup coverage check)',
    service: 'eligibility-api',
    endpoint: 'POST /api/oncall/coveragecheck/coverage',
    monitor: '5xx rate — POST /api/oncall/coveragecheck/coverage',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/coveragecheck/coverage,http.status_code:500}',
    metricValue: '500 on every coverage check for Blue Cross Blue Shield of Texas',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'signup-web@5.12.0',
    symptom: 'The signup coverage check fails immediately with HTTP 500 when the member picks Blue Cross Blue Shield of Texas. Aetna, Cigna, UnitedHealthcare and other insurers return a result. Latency is normal. Onset coincides with the payer directory refresh.',
    impact: 'Texas members on BCBS, the largest insurer in the state, cannot finish signup; every "Who\'s your insurance provider?" Next errors and they drop before creating an account.',
    triggerWhen: { insurer: 'bcbs-tx' },
    unlisted: true,
  },
  patientscheduling: {
    vertical: 'patientscheduling',
    page: '56ddb972.html',
    apiPath: '/api/patient-scheduling',
    oncallApiPath: '/api/oncall/patientscheduling',
    owner: 'Dana Whitfield (patient-access-oncall)',
    brand: 'Online Booking (Patient Scheduling)',
    service: 'scheduling-api',
    endpoint: 'POST /api/oncall/patientscheduling/appointments',
    monitor: '5xx rate \u2014 POST /api/oncall/patientscheduling/appointments',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/patientscheduling/appointments,http.status_code:500}',
    metricValue: '500 on every Book appointment with Dr. Elena Ruiz',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'online-booking@4.6.0',
    symptom: 'Book appointment fails immediately with HTTP 500 for Dr. Elena Ruiz while her open times still show in availability. Bookings with Dr. Marcus Hale and Jenna Brooks succeed. Latency is normal. Onset coincides with the online-booking@4.6.0 release.',
    impact: 'Patients cannot book any of Dr. Ruiz\'s open times online; every Book appointment with her errors, and patients call the front desk or leave without booking.',
    triggerWhen: { action: 'book-appointment', providerId: 'PRV-1042' },
    unlisted: true,
  },
  privatecloud: {
    vertical: 'privatecloud',
    page: '357c3b76.html',
    apiPath: '/api/357c3b76/deployments',
    oncallApiPath: '/api/oncall/privatecloud/deployments',
    owner: 'Priya Raman (dap-lifecycle-oncall)',
    brand: 'Dell Automation Platform (Blueprints)',
    service: 'dap-orchestrator-api',
    endpoint: 'POST /api/oncall/privatecloud/deployments',
    monitor: '5xx rate — POST /api/oncall/privatecloud/deployments',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/privatecloud/deployments,http.status_code:500}',
    metricValue: '500 on Deploy for the Dell Private Cloud — VMware vSphere 8 blueprint',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'dap-orchestrator@1.4.2',
    symptom: 'Deploy fails immediately with HTTP 500 for the Dell Private Cloud — VMware vSphere 8 blueprint (2.1.0); no deployment is created and no endpoint is touched. The Red Hat OpenShift and Nutanix AHV blueprints deploy normally. Latency is normal. Onset coincides with the blueprint catalog refresh that shipped with 1.4.2.',
    impact: 'Operators cannot deploy the vSphere private cloud blueprint to any site; every Deploy on it errors at the Summary step and planned cluster rollouts are queued behind it.',
    triggerWhen: { blueprintId: 'dpc-vsphere' },
    unlisted: true,
  },
  research: {
    vertical: 'research',
    apiPath: '/api/research/answers',
    oncallApiPath: '/api/oncall/research/answers',
    owner: 'Priya Raman (research-platform-oncall)',
    brand: 'Research Assistant (Answers)',
    service: 'research-api',
    endpoint: 'POST /api/oncall/research/answers',
    monitor: 'p95 latency \u2014 research answers (POST /api/oncall/research/answers)',
    metricQuery: 'avg:trace.express.request.duration.by.resource_service.95p{service:checkout-api,resource:POST /api/oncall/research/answers}',
    metricValue: '~8s p95 per answer',
    threshold: '> 3s p95',
    baseline: '~900ms p95 (7-day)',
    release: 'research-api@2026.11.1',
    symptom: 'Research answers sit on "Pulling documents..." for about 8 seconds before the answer appears. Every question is affected; answers and citations are correct once they arrive. Error rate is normal.',
    impact: 'Every user waits about 8 seconds for each answer, and every follow-up question waits just as long.',
    unlisted: true,
  },
  commodityprices: {
    vertical: 'commodityprices',
    page: '6747b2b6.html',
    apiPath: '/api/6747b2b6/assessments',
    oncallApiPath: '/api/oncall/commodityprices/assessments',
    owner: 'Arjun Mehta (commodity-pricing-oncall)',
    brand: 'Commodity Price Assessments',
    service: 'commodity-prices-api',
    endpoint: 'POST /api/oncall/commodityprices/assessments',
    monitor: 'p95 latency \u2014 commodity price assessments (POST /api/oncall/commodityprices/assessments)',
    metricQuery: 'avg:trace.express.request.duration.by.resource_service.95p{service:checkout-api,resource:POST /api/oncall/commodityprices/assessments}',
    metricValue: '~6.5s p95 on the Crude Oil grid',
    threshold: '> 2s p95',
    baseline: '~280ms p95 (7-day)',
    release: 'commodity-prices-api@2026.11.2',
    symptom: 'Loading the Crude Oil benchmark grid sits on "Loading assessments..." for about 6.5 seconds before prices appear. Smaller sectors (LNG, Metals) load in 1.5\u20132s. Prices are correct once they arrive; error rate is normal.',
    impact: 'Traders and analysts wait about 6.5 seconds every time they open or refresh the crude benchmark grid, the most-used view on the desk.',
    triggerWhen: { sector: 'crude-oil' },
    retryWindow: true,
    defaultAlertDestination: 'teams',
    unlisted: true,
  },
  portfoliofilter: {
    vertical: 'portfoliofilter',
    page: 'fd157043.html',
    apiPath: '/api/fd157043/portfolio',
    oncallApiPath: '/api/oncall/portfoliofilter/companies',
    owner: 'Maya Lindqvist (hf-web-platform-oncall)',
    brand: 'Hellman & Friedman (Our Portfolio)',
    service: 'hf-portfolio-api',
    endpoint: 'POST /api/oncall/portfoliofilter/companies',
    monitor: 'p95 latency / 5xx rate — Our Portfolio grid (POST /api/oncall/portfoliofilter/companies)',
    metricQuery: 'avg:trace.express.request.duration.by.resource_service.95p{service:checkout-api,resource:POST /api/oncall/portfoliofilter/companies}',
    metricValue: '8.0s p95, then HTTP 504 on every Our Portfolio page load',
    threshold: '> 2s p95 or > 2% 5xx',
    baseline: '~180ms p95, <0.1% 5xx (7-day)',
    release: 'hf-portfolio-web@2026.10.3',
    symptom: 'Opening Our Portfolio hangs for ~8 seconds and then fails with HTTP 504; the company grid never renders and visitors see "Our portfolio is temporarily unavailable". Narrower filtered views still load, slowly. Onset coincides with the content-store profile lookup shipped in hf-portfolio-web@2026.10.3.',
    impact: 'Every visitor to the public Our Portfolio page waits ~8 seconds and then sees the portfolio as unavailable; no portfolio company is reachable from the page.',
    retryWindow: true,
    unlisted: true,
  },
  recalllookup: {
    vertical: 'recalllookup',
    page: 'a6f389b5.html',
    apiPath: '/api/a6f389b5/recall',
    oncallApiPath: '/api/oncall/recalllookup/search',
    owner: 'Kenji Morita (recall-search-oncall)',
    brand: 'Recall Search (Chassis Number)',
    service: 'recall-search-api',
    endpoint: 'POST /api/oncall/recalllookup/search',
    monitor: '5xx rate — POST /api/oncall/recalllookup/search',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/recalllookup/search,http.status_code:500}',
    metricValue: '500 on recall searches for recently built vehicles',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'recall-search@4.8.0',
    symptom: 'Recall searches by chassis number fail immediately with HTTP 500 for some recently built vehicles. Older vehicles return their results normally. Latency is normal. Onset coincides with the latest vehicle build-record import.',
    impact: 'Owners of affected vehicles cannot check whether a recall or service campaign applies to their car.',
    triggerWhen: { frameDiv: 'TKX230', frameNo: '0104518' },
    unlisted: true,
  },
  eligibility: {
    vertical: 'eligibility',
    page: '77c11f38.html',
    apiPath: '/api/77c11f38/eligibility',
    oncallApiPath: '/api/oncall/eligibility/check',
    owner: 'Hannah Okafor (website-oncall)',
    brand: 'TogetherMoney',
    service: 'together-website-eligibility',
    endpoint: 'POST /api/oncall/eligibility/check',
    monitor: '5xx spike \u2014 POST /api/oncall/eligibility/check (self-employed applicants)',
    metricQuery: 'sum:demo.together_website.eligibility.failure{route:/api/oncall/eligibility/check,employment_type:self-employed,status_class:5xx}.as_count()',
    metricValue: 'HTTP 500 on eligibility submissions from self-employed applicants',
    threshold: '> 0 errors / 5m',
    baseline: '0 errors (30-day)',
    release: 'together-website@2026.11.1',
    symptom: 'Website "Check your eligibility" submissions fail immediately with HTTP 500 and the customer sees "Something went wrong". Failures are tagged employment_type:self-employed; employed and retired applicants are unaffected. Latency is normal.',
    impact: 'Self-employed homeowners cannot complete the eligibility check, so their loan enquiries are lost before they reach the sales team.',
    alertOnStatus: [500],
    defaultAlertDestination: 'teams',
    unlisted: true,
  },
  wheretobuy: {
    vertical: 'wheretobuy',
    page: '3ae0c983.html',
    apiPath: '/api/3ae0c983/where-to-buy',
    oncallApiPath: '/api/oncall/wheretobuy/retailers',
    owner: 'Dana Whitfield (product-catalog-oncall)',
    brand: 'PROTO Industrial Tools (Product Detail)',
    service: 'where-to-buy-api',
    endpoint: 'POST /api/oncall/wheretobuy/retailers',
    monitor: '5xx rate — POST /api/oncall/wheretobuy/retailers',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/wheretobuy/retailers,http.status_code:500}',
    metricValue: '500 on Where to Buy for affected SKUs',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'proto-catalog-web@5.12.0',
    symptom: 'Where to Buy on product detail pages fails immediately with HTTP 500 for some SKUs. Latency is normal. Onset coincides with the latest product catalog import.',
    impact: 'Buyers cannot see distributors for affected PROTO tools; the Where to Buy button errors on the product page.',
    triggerWhen: { sku: 'J6060B' },
    unlisted: true,
  },
  releasegate: {
    vertical: 'releasegate',
    page: '7b3e91c4.html',
    apiPath: '/api/7b3e91c4/release-gate',
    oncallApiPath: '/api/oncall/releasegate/evaluate',
    owner: 'Priya Natarajan (test-data-platform-oncall)',
    brand: 'BorgWarner Bench Results (Release Gate)',
    service: 'release-gate-api',
    endpoint: 'POST /api/oncall/releasegate/evaluate',
    monitor: '5xx rate — POST /api/oncall/releasegate/evaluate',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/releasegate/evaluate,http.status_code:500}',
    metricValue: '500 on Run release gate for INV800',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'bench-results-platform@2026.11.2',
    symptom: 'Run release gate fails immediately with HTTP 500 for the INV800 program. Latency is normal. Onset coincides with the latest requirements import from the program baseline.',
    impact: 'Test leads cannot get a GO/NO-GO for the INV800 release candidate; the release review is blocked.',
    triggerWhen: { program: 'INV800' },
    unlisted: true,
  },
  linecontrol: {
    vertical: 'linecontrol',
    page: 'cb88054b.html',
    apiPath: '/api/cb88054b/changeover',
    oncallApiPath: '/api/oncall/linecontrol/changeover',
    owner: 'Dana Whitfield (mes-line-control-oncall)',
    brand: 'LineWorks MES (Line 3 changeover)',
    service: 'line-control-api',
    endpoint: 'POST /api/oncall/linecontrol/changeover',
    monitor: '5xx rate — POST /api/oncall/linecontrol/changeover',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/linecontrol/changeover,http.status_code:500}',
    metricValue: '500 on Changeover & start for HX-450-G2 on Line 3',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'lineworks-mes@7.4.0',
    symptom: 'Changeover & start on Final Assembly Line 3 fails immediately with HTTP 500 for model HX-450-G2 and the line drops to DOWN. Latency is normal. Onset coincides with the latest engineering change release to the line.',
    impact: 'Final Assembly Line 3 is stopped: no HX-450 Gen 2 pumps are being built and the 14:00 customer shipment is at risk.',
    triggerWhen: { model: 'HX-450-G2' },
    unlisted: true,
  },
  softwarequote: {
    vertical: 'softwarequote',
    page: '36a6a616.html',
    apiPath: '/api/36a6a616/quote',
    oncallApiPath: '/api/oncall/softwarequote/quote',
    owner: 'Priya Raman (commerce-portal-oncall)',
    brand: 'Commerce Portal (Generate quote)',
    service: 'commerce-quote-api',
    endpoint: 'POST /api/oncall/softwarequote/quote',
    monitor: '5xx rate \u2014 POST /api/oncall/softwarequote/quote',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/softwarequote/quote,http.status_code:500}',
    metricValue: '500 on Generate quote for 3-year prepaid agreements',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'commerce-portal@2026.11.3',
    symptom: 'Generate quote at checkout fails immediately with HTTP 500 when the agreement term is 3 years, prepaid. 1-year and 3-year annually billed quotes generate normally. Latency is normal. Onset coincides with the latest price master sync.',
    impact: 'Customers and distributors cannot quote or order 3-year prepaid software subscriptions online; renewals are falling back to manual quotes from sales.',
    triggerWhen: { agreementTerm: 'PREPAID_3Y' },
    unlisted: true,
  },
  bookbuild: {
    vertical: 'bookbuild',
    page: '53e4e7e3.html',
    apiPath: '/api/53e4e7e3/orders',
    oncallApiPath: '/api/oncall/bookbuild/orders',
    owner: 'Tom Whitlam (ecm-platform-oncall)',
    brand: 'ECM Bookbuild (Order entry)',
    service: 'ecm-bookbuild-api',
    endpoint: 'POST /api/oncall/bookbuild/orders',
    monitor: '5xx rate \u2014 POST /api/oncall/bookbuild/orders',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/bookbuild/orders,http.status_code:500}',
    metricValue: '500 on order entry for Hong Kong investor accounts',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'ecm-bookbuild@2026.11.1',
    symptom: 'Submit to book fails immediately with HTTP 500 for Hong Kong investor accounts. Orders from Australian, NZ, UK, Singapore and US accounts go into the book normally. Latency is normal. Onset coincides with the overnight client master sync.',
    impact: 'Syndicate cannot enter demand from Hong Kong accounts into live books; orders are being held on the desk while the deal clock runs.',
    triggerWhen: { investorId: 'LPC-HK-0193' },
    alertOnStatus: [500],
    unlisted: true,
  },
  shippingrates: {
    vertical: 'shippingrates',
    page: '1960590a.html',
    apiPath: '/api/1960590a/rates',
    oncallApiPath: '/api/oncall/shippingrates/rates',
    owner: 'Marcus Bell (shipping-rates-oncall)',
    brand: 'FedEx Shipping Rates (Show rates)',
    service: 'rating-api',
    endpoint: 'POST /api/oncall/shippingrates/rates',
    monitor: '5xx rate — POST /api/oncall/shippingrates/rates',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/shippingrates/rates,http.status_code:500}',
    metricValue: '500 on Show rates for US → Canada',
    threshold: '> 2% error rate',
    baseline: '<0.1% (7-day)',
    release: 'rating-web@2026.11.1',
    symptom: 'Show rates for US → Canada shipments fails immediately with HTTP 500. Domestic and Mexico quotes work and latency is normal. Onset coincides with the latest international zone table import.',
    impact: "Customers can't quote or ship to Canada from fedex.com; Show rates errors on the rating page.",
    triggerWhen: { destinationCountry: 'CA' },
    unlisted: true,
  },
  loginterp: {
    vertical: 'loginterp',
    page: 'dbf60e89.html',
    apiPath: '/api/dbf60e89/evaluate',
    oncallApiPath: '/api/oncall/loginterp/evaluate',
    owner: 'Ingrid Solberg (chartbook-oncall)',
    brand: 'SLB Log Interpretation Charts (Openhole zone evaluation)',
    service: 'chartbook-api',
    endpoint: 'POST /api/oncall/loginterp/evaluate',
    monitor: '5xx rate — POST /api/oncall/loginterp/evaluate',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/loginterp/evaluate,http.status_code:500}',
    metricValue: '500 on Evaluate zone for metric (°C, m) inputs',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'chartbook-web@2026.12.2',
    symptom: 'Evaluate zone on the SLB Log Interpretation Charts calculator fails immediately with HTTP 500 for every evaluation entered in metric units (°C, m), e.g. Brage A-14, Ness Fm (North Sea). The same zone entered in English units (°F, ft) returns Rw and Archie Sw normally and latency is normal. Onset coincides with the chartbook-sync@2026.12.02 chart constants import.',
    impact: "Petrophysicists working in metric units (North Sea, Middle East, Asia) can't get Rw or water saturation from the interactive chartbook; the page shows \"We couldn't evaluate this zone.\"",
    alertOnStatus: [500],
    unlisted: true,
  },
  reportdraft: {
    vertical: 'reportdraft',
    page: 'bae8b200.html',
    apiPath: '/api/bae8b200/drafts',
    oncallApiPath: '/api/oncall/reportdraft/drafts',
    owner: 'Priya Raman (rad2-reporting-oncall)',
    brand: 'Harrison.Rad 2 (Draft report)',
    service: 'rad2-report-api',
    endpoint: 'POST /api/oncall/reportdraft/drafts',
    monitor: '5xx rate — POST /api/oncall/reportdraft/drafts',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/reportdraft/drafts,http.status_code:500}',
    metricValue: '500 on Draft report for CT Brain studies',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'rad2-web@2026.12.3',
    symptom: 'Draft report in Harrison.Rad 2 fails immediately with HTTP 500 for CT Brain studies, e.g. RAD2-CTB-0412 (CT Brain non-contrast, Westmead Emergency); no report or linked images are returned. Chest X-ray studies draft normally and latency is normal. Onset coincides with the report-templates@2026.12.03 template sync.',
    impact: "Radiologists can't draft CT Brain reports, including urgent emergency head CTs; the workspace shows \"We couldn't draft a report for this study.\"",
    alertOnStatus: [500],
    unlisted: true,
  },
  vehiclereserve: {
    vertical: 'vehiclereserve',
    page: 'ed6227fd.html',
    apiPath: '/api/ed6227fd/reservations',
    oncallApiPath: '/api/oncall/vehiclereserve/reservations',
    owner: 'Marcus Bell (digital-retail-oncall)',
    brand: 'Shop. Click. Drive. (Reserve this vehicle)',
    service: 'reservations-api',
    endpoint: 'POST /api/oncall/vehiclereserve/reservations',
    monitor: '5xx rate \u2014 POST /api/oncall/vehiclereserve/reservations',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/vehiclereserve/reservations,http.status_code:500}',
    metricValue: '500 on Reserve this vehicle for 2027 Silverado EV in California',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'shop-web@2026.12.9',
    symptom: 'Reserve this vehicle fails immediately with HTTP 500 for 2027 Silverado EV units when the shopper ZIP is in California (e.g. 94103). The same truck reserves normally from a Michigan or Texas ZIP, and other vehicles (Equinox EV, Silverado HD) reserve normally in California. Latency is normal. Onset coincides with the incentive-feed@2026.12.09 publish.',
    impact: "California shoppers can't hold a Silverado EV online with the $500 deposit; the page shows \"We couldn't reserve this vehicle. Your deposit was not charged.\" and the unit stays open to other buyers.",
    alertOnStatus: [500],
    unlisted: true,
  },
  upfsla: {
    vertical: 'upfsla',
    page: 'd3a6a6c8.html',
    apiPath: '/api/d3a6a6c8/alarms',
    oncallApiPath: '/api/oncall/upfsla/alarms',
    owner: 'Mariana Treviño (core-5g-noc-oncall)',
    brand: 'NOC Core Móvil 5G (User Plane)',
    service: 'upf-telemetry',
    endpoint: 'POST /api/oncall/upfsla/alarms',
    monitor: 'SLA latencia user plane p95 \u2014 UPF (upf-user-plane-latency)',
    metricQuery: 'max:upf.packet_latency.p95_ms{rule:upf-user-plane-latency} by {site}',
    metricValue: '70.7 ms CDMX-01 \u00b7 24.8 ms GDL-01 \u00b7 19.6 ms MTY-01 (hora pico, tras CHG-20431)',
    threshold: '> 10 ms durante 3 ventanas consecutivas',
    baseline: '3.6\u20134.8 ms (p95 hora pico antes de ca0c0641)',
    release: 'upf-datapath@ca0c0641',
    symptom: 'Desde el build ca0c0641 la latencia p95 del user plane en hora pico rebasa el SLA de 10 ms en los tres sitios UPF; crece con las sesiones PDU activas (CDMX-01, 9,000 sesiones, es el peor). Sin pérdida de paquetes.',
    impact: 'Los suscriptores 5G de CDMX, Guadalajara y Monterrey ven navegación lenta, llamadas VoNR entrecortadas y medidores IoT con timeouts en hora pico.',
    triggerWhen: { event: 'alarm.raise' },
    unlisted: true,
  },
  supportcase: {
    vertical: 'supportcase',
    page: 'f1a8d846.html',
    apiPath: '/api/f1a8d846/cases',
    oncallApiPath: '/api/oncall/supportcase/cases',
    owner: 'Camille Roux (player-support-oncall)',
    brand: 'Ubisoft Help (Contact us: open a case)',
    service: 'help-case-api',
    endpoint: 'POST /api/oncall/supportcase/cases',
    monitor: '5xx rate \u2014 POST /api/oncall/supportcase/cases',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/supportcase/cases,http.status_code:500}',
    metricValue: '500 on Submit request for Rayman Legends Retold purchase cases',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'help-contact@2026.12.4',
    symptom: 'Submit request on the Ubisoft Help contact page fails immediately with HTTP 500 when a player opens a Rayman Legends Retold case under Purchases and Subscriptions (e.g. Missing content or bonus items on PlayStation 5); no case number is returned. Other Rayman Legends Retold categories and purchase cases for other games open normally and latency is normal. Onset coincides with the helpdesk-routing@2026.12.02 routing sync.',
    impact: "Rayman Legends Retold players in launch week can't open a case about missing Deluxe Edition content, refunds or activation; the page shows \"We couldn't open your case right now.\"",
    alertOnStatus: [500],
    unlisted: true,
  },
  giftcheckout: {
    vertical: 'giftcheckout',
    page: 'ed35f4c2.html',
    apiPath: '/api/ed35f4c2/checkout',
    oncallApiPath: '/api/oncall/giftcheckout/checkout',
    owner: 'Dana Whitfield (ecomm-checkout-oncall)',
    brand: 'Marshalls.com (Best Gift Ideas: My Bag, Checkout)',
    service: 'gift-checkout-api',
    endpoint: 'POST /api/oncall/giftcheckout/checkout',
    monitor: '5xx rate \u2014 POST /api/oncall/giftcheckout/checkout',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/giftcheckout/checkout,http.status_code:500}',
    metricValue: '500 on Place Order for bags with gift sets',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'gift-catalog@2026.12.1',
    symptom: 'Place Order fails immediately with HTTP 500 when the bag contains a bundled gift set (e.g. the MAX STUDIO 2pc Hockey Jersey Snuggletail Throw And Hockey Puck Friend Set); no order number is returned. Bags with only single items (e.g. the DISNEY Minnie Gingerbread House Cookie Jar) check out normally and latency is normal. Onset coincides with the gift-catalog@2026.12.1 holiday catalog publish.',
    impact: "Holiday shoppers who add a gift set to their bag can't place their order; checkout shows \"Sorry, we couldn't place your order\" and the shopper is not charged.",
    alertOnStatus: [500],
    unlisted: true,
  },
  msicheckout: {
    vertical: 'msicheckout',
    page: '3508ed8d.html',
    apiPath: '/api/6566fc71/checkout',
    oncallApiPath: '/api/oncall/msicheckout/checkout',
    owner: 'Mariana Ochoa (ecommerce-pagos-oncall)',
    brand: 'Office Depot México (Finalizar compra: Pagar ahora)',
    service: 'pagos-checkout-api',
    endpoint: 'POST /api/oncall/msicheckout/checkout',
    monitor: '5xx rate \u2014 POST /api/oncall/msicheckout/checkout',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/msicheckout/checkout,http.status_code:500}',
    metricValue: '500 on Pagar ahora with 18 meses sin intereses',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'promo-catalog@2026.11.3',
    symptom: 'Pagar ahora fails immediately with HTTP 500 when the customer pays with 18 meses sin intereses on a participating credit card; no order number is returned. Pago de contado and 3, 6, 9 and 12 MSI orders go through and latency is normal. Onset coincides with the promo-catalog@2026.11.3 Buen Fin publish ("Hasta 18 MSI").',
    impact: 'Customers who choose 18 meses sin intereses cannot complete their purchase; checkout shows "No pudimos procesar tu pago" and the card is not charged.',
    alertOnStatus: [500],
    unlisted: true,
  },
  ajutslloguer: {
    vertical: 'ajutslloguer',
    page: '9f9fbd68.html',
    apiPath: '/gsitgf/AppJava/traint/enviar.do',
    oncallApiPath: '/api/oncall/ajutslloguer/enviament',
    owner: 'Jordi Vidal (tramits-habitatge-oncall)',
    brand: 'Gencat demo (OVT: Ajuts al lloguer joves, Enviar a tramitar)',
    service: 'habitatge-tramits',
    endpoint: 'POST /api/oncall/ajutslloguer/enviament',
    monitor: '5xx rate \u2014 POST /api/oncall/ajutslloguer/enviament',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/ajutslloguer/enviament,http.status_code:500}',
    metricValue: '500 on Enviar a tramitar (HAB020SOL2)',
    threshold: '> 1% errors',
    baseline: '<0.1% (7 days)',
    release: 'convocatoria-HAB020@2026.12 (opening day)',
    symptom: 'Submitting the single-form youth rent-aid application (documents pre-attached, Enviar a tramitar button) fails with HTTP 500 for part of the applicants on the first day of the application window; no registration receipt is returned. Other applicants register normally and latency is normal.',
    impact: 'Affected applicants cannot submit the rent-aid request: the page shows "No se ha podido enviar la solicitud" and nothing is registered, on the first day of the window.',
    alertOnStatus: [500],
    unlisted: true,
  },
  linepulse: {
    vertical: 'linepulse',
    page: 'a454f53d.html',
    apiPath: '/api/a454f53d/pulse',
    oncallApiPath: '/api/oncall/linepulse/pulse',
    owner: 'Marcus Delgado (assembly-mes-oncall)',
    brand: 'GE Aerospace Line Ops (LEAP final assembly, Pulse line)',
    service: 'lineops-mes-api',
    endpoint: 'POST /api/oncall/linepulse/pulse',
    monitor: '5xx rate — POST /api/oncall/linepulse/pulse',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/linepulse/pulse,http.status_code:500}',
    metricValue: '500 on Pulse line for the LEAP-1B line',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'lineops-web@2026.12.4',
    symptom: 'Pulse line on the Line Ops board fails immediately with HTTP 500 for Line 2 (LEAP-1B, 737 MAX) at Lafayette final assembly, e.g. pulse 1483 with ESN 602-318 entering ST10; the line is held and no station programs are released. Line 1 (LEAP-1A) pulses normally and latency is normal. Onset coincides with the tooling-sync@2026.12.07 torque program import.',
    impact: "LEAP-1B final assembly is down: engines can't move to the next station, so every missed pulse puts the line one engine (6 h takt) further behind its weekly ship plan; the board shows \"LINE DOWN\".",
    alertOnStatus: [500],
    defaultAlertDestination: 'teams',
    unlisted: true,
  },
  aogrequest: {
    vertical: 'aogrequest',
    page: '82f029ca.html',
    apiPath: '/api/82f029ca/aog-requests',
    oncallApiPath: '/api/oncall/aogrequest/requests',
    owner: 'Dana Whitfield (aog-intake-oncall)',
    brand: 'Boeing Global Services AOG & Emergent Services (AOG request)',
    service: 'aog-intake-api',
    endpoint: 'POST /api/oncall/aogrequest/requests',
    monitor: '5xx rate — POST /api/oncall/aogrequest/requests',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/aogrequest/requests,http.status_code:500}',
    metricValue: "500 on AOG request submit for country Côte d'Ivoire",
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'aog-intake@2026.11.3',
    symptom: "Submitting an AOG request for a grounded airplane fails immediately with HTTP 500 when the operator's country is Côte d'Ivoire. Requests from other countries (United States, Kenya, Singapore) are queued to their regional AOG desk and latency is normal. Onset coincides with the geo-ref@2026.11.04 country reference sync.",
    impact: "Operators in Côte d'Ivoire can't raise an AOG request: the grounded airplane never reaches a Boeing AOG desk and the form shows \"We couldn't submit your AOG request.\"",
    alertOnStatus: [500],
    unlisted: true,
  },  fieldticket: {
    vertical: 'fieldticket',
    page: 'd4323ff8.html',
    apiPath: '/api/d4323ff8/field-tickets/approve',
    oncallApiPath: '/api/oncall/fieldticket/approve',
    owner: 'Travis Mendez (field-ticket-oncall)',
    brand: 'myHalliburton Commerce Central (Field ticket approval)',
    service: 'commerce-central-api',
    endpoint: 'POST /api/oncall/fieldticket/approve',
    monitor: '5xx rate — POST /api/oncall/fieldticket/approve',
    metricQuery: 'sum:trace.express.request.errors{service:checkout-api,resource:POST /api/oncall/fieldticket/approve,http.status_code:500}',
    metricValue: '500 on field ticket Approve for ZEUS electric frac tickets',
    threshold: '> 1% error rate',
    baseline: '<0.1% (7-day)',
    release: 'commerce-central@2026.11.2',
    symptom: 'Approving a field ticket in myHalliburton fails immediately with HTTP 500 for ZEUS electric fracturing tickets (e.g. FT-4471093, Ridgeback State 14-2H, Delaware Basin). Cementing, wireline and Baroid tickets approve normally and latency is normal. Onset coincides with the ft-sync@2026.11.10 field ticket sync.',
    impact: "Operators can't approve ZEUS frac field tickets, so the ticket never posts to invoicing; the page shows \"We couldn't approve this field ticket.\"",
    alertOnStatus: [500],
    unlisted: true,
  },


  f8555891: {
    vertical: 'f8555891',
    page: 'f8555891.html',
    apiPath: '/api/f8555891/release-batch',
    oncallApiPath: '/api/f8555891/release-batch',
    owner: 'Priya Natarajan (payroll-platform-oncall)',
    brand: 'Gusto (Payroll Operations)',
    service: 'customer-f8555891-payroll',
    endpoint: 'POST /api/f8555891/release-batch',
    monitor: 'Error rate — payroll batch ACH release',
    metricQuery: 'sum:gusto_payroll.batch_release_failure{service:customer-f8555891-payroll} by {state}.as_count()',
    metricValue: '100% of release attempts failing (HTTP 500 BATCH_RELEASE_FAILED)',
    threshold: '> 0 failures / 5m',
    baseline: '0 failures (30-day)',
    release: 'gusto-payroll-platform@2026.09.15',
    symptom: 'Releasing ACH debits for batch PB-2026-09-15-A fails on every attempt. Failures carry state:MN; the same batch releases cleanly when the one MN company (CO-51177) is excluded.',
    impact: 'Sep 17 pay date for 5 companies / 133 employees is blocked ahead of the 17:30 PT ACH cutoff. MN is a newly onboarded work state.',
    // Gusto-branded console at /gusto, not the generic on-call hub.
    demoPage: '/gusto',
    unlisted: true,
  },
  '4d820a2b': {
    vertical: '4d820a2b',
    page: '4d820a2b.html',
    apiPath: '/api/4d820a2b/inquiry',
    oncallApiPath: '/api/4d820a2b/inquiry',
    owner: 'Riley Chen (switch-offers-oncall)',
    brand: 'T-Mobile (Homepage Switch Offers)',
    service: 'customer-4d820a2b-switch',
    endpoint: 'POST /api/4d820a2b/inquiry',
    monitor: '5xx rate — Start your switch (POST /api/4d820a2b/inquiry)',
    metricQuery: 'sum(last_5m):sum:demo.switch.inquiry.error{customer:4d820a2b}.as_count() > 0',
    metricValue: '100% of Start your switch requests failing (HTTP 500)',
    threshold: '> 0 failures / 5m',
    baseline: '0 failures (30-day)',
    release: 'switch-offers@3.8.1',
    symptom: 'Start your switch on the homepage hero fails immediately with HTTP 500 for the iPhone 18 Pro switch promotion. Latency is normal. Onset coincides with the switch-offers@3.8.1 release.',
    impact: 'Customers switching from another carrier cannot get their switch offer online; every attempt shows an error and points them to the phone line instead.',
    demoPage: '/4d820a2b',
    unlisted: true,
  },
  '55553439': {
    vertical: '55553439',
    page: '55553439.html',
    apiPath: '/api/55553439/playback',
    oncallApiPath: '/api/55553439/playback',
    owner: 'Jordan Okafor (live-tv-playback-oncall)',
    brand: 'Live TV (Web Player)',
    service: 'customer-55553439-live-tv',
    endpoint: 'POST /api/55553439/playback',
    monitor: '5xx rate — Watch Live (POST /api/55553439/playback)',
    metricQuery: 'sum(last_5m):sum:demo.live_tv.web.playback_start.failure{customer:55553439}.as_count() > 0',
    metricValue: '100% of Watch Live starts failing on news channels (HTTP 500 PLAYBACK_START_FAILED)',
    threshold: '> 0 failures / 5m',
    baseline: '0 failures (30-day)',
    release: 'live-tv-web@2026.11.3',
    symptom: 'Watch Live fails immediately with HTTP 500 for every news channel (e.g. NBC News NOW). Entertainment channels such as Law & Order start normally. Onset coincides with the guide feed v3 lineup rollout.',
    impact: 'Viewers on the web player cannot watch any live news channel; every attempt shows the "Something\'s not right" error.',
    demoPage: '/55553439',
    unlisted: true,
  },
  cba: {
    vertical: 'cba',
    page: 'cba.html',
    apiPath: '/api/cba/payment',
    oncallApiPath: '/api/cba/payment',
    owner: 'Priya Raman (netbank-payments-oncall)',
    brand: 'NetBank (Pay anyone)',
    service: 'customer-cba-payment',
    endpoint: 'POST /api/cba/payment',
    monitor: '5xx rate \u2014 Pay anyone (POST /api/cba/payment)',
    metricQuery: 'sum(last_5m):sum:cba_payment.failure{route:/api/cba/payment}.as_count() > 0',
    metricValue: '100% of business PayID (ABN) payments failing (HTTP 500 PAYMENT_SETTLEMENT_FAILED)',
    threshold: '> 0 failures / 5m',
    baseline: '0 failures (30-day)',
    release: 'netbank-payments@2026.12.1',
    symptom: 'Pay anyone fails immediately with HTTP 500 when the payee is a business PayID (ABN). Email and mobile PayIDs and BSB/account payments succeed. Onset coincides with the 2026 NetBank payee refresh.',
    impact: 'Customers cannot pay businesses by ABN PayID in NetBank; every attempt shows a payment error and some contact CommBank.',
    demoPage: '/cba',
    unlisted: true,
  },
  '90ccfbb2': {
    vertical: '90ccfbb2',
    page: '90ccfbb2.html',
    apiPath: '/api/90ccfbb2/holds',
    oncallApiPath: '/api/90ccfbb2/holds',
    owner: 'Marcus Bell (parks-inventory-oncall)',
    brand: 'Disney Parks (Tickets & Resorts)',
    service: 'resort-inventory',
    endpoint: 'POST /api/90ccfbb2/holds',
    monitor: '5xx rate — Add to Cart (POST /api/holds)',
    metricQuery: 'sum(last_5m):sum:resort_inventory.hold_failure{service:resort-inventory}.as_count() > 0',
    metricValue: '100% of Add to Cart attempts failing for Thanksgiving-week dates (HTTP 500 HOLD_FAILED)',
    threshold: '> 0 failures / 5m',
    baseline: '0 failures (30-day)',
    release: 'resort-inventory@3.15.0',
    symptom: 'Add to Cart returns 500 for park tickets and room-nights dated Thanksgiving week (e.g. Magic Kingdom Sat 11/28). Other dates add to cart and check out normally.',
    impact: 'Guests cannot buy tickets, Park Pass reservations or rooms for the highest-demand dates of the quarter; every failed cart is lost revenue.',
    demoPage: '/90ccfbb2',
    unlisted: true,
  },
  '0875ddd9': {
    vertical: '0875ddd9',
    page: '0875ddd9.html',
    apiPath: '/api/0875ddd9/checkout',
    oncallApiPath: '/api/0875ddd9/checkout',
    owner: 'Tasha Reyes (store-fulfillment-oncall)',
    brand: '2K Store (Checkout)',
    service: 'customer-0875ddd9-2k-store-checkout',
    endpoint: 'POST /api/0875ddd9/checkout',
    monitor: '5xx rate — 2K Store BUY NOW (POST /api/0875ddd9/checkout)',
    metricQuery: 'sum(last_5m):sum:store.checkout_failure{route:/api/0875ddd9/checkout}.as_count() > 0',
    metricValue: '100% of NBA 2K27 Standard Edition checkouts failing (HTTP 500 TypeError)',
    threshold: '> 0 failures / 5m',
    baseline: '0 failures (30-day)',
    release: 'customer-0875ddd9-2k-store-checkout@27.2.0',
    symptom: 'BUY NOW for NBA 2K27 Standard Edition fails at fulfillment with HTTP 500 on every platform. Deluxe and Ultra Editions and every other title check out normally. Onset coincides with the NBA 2K27 Season 2 storefront update.',
    impact: 'Players cannot buy the best-selling NBA 2K27 SKU on the 2K Store during the Season 2 launch window; every failed checkout is lost revenue.',
    demoPage: '/0875ddd9',
    unlisted: true,
  },
  '90ccfbb2-dining': {
    vertical: '90ccfbb2',
    page: '90ccfbb2/dining.html',
    apiPath: '/api/90ccfbb2/dining/reservations',
    oncallApiPath: '/api/90ccfbb2/dining/reservations',
    owner: 'Priya Natarajan (dining-reservations-oncall)',
    brand: 'Disney Dining (Reservations)',
    service: 'dining-reservations',
    endpoint: 'POST /api/90ccfbb2/dining/reservations',
    monitor: '5xx rate — Book Reservation (POST /dining/reservations)',
    metricQuery: 'sum(last_5m):sum:dining_reservations.booking_failure{service:dining-reservations}.as_count() > 0',
    metricValue: '100% of Book Reservation attempts failing (HTTP 500 RESERVATION_FAILED) across all restaurants',
    threshold: '> 0 failures / 5m',
    baseline: '0 failures (30-day)',
    release: 'resort-inventory@3.16.0',
    symptom: 'Book Reservation returns 500 for every restaurant and date (Be Our Guest, Space 220, Blue Bayou…). Tables still show as available; Tickets & Resort Hotels checkout on the same inventory platform is unaffected.',
    impact: 'Guests cannot book any Advance Dining Reservation at Walt Disney World or Disneyland Resort; character-dining and signature restaurants sell out in minutes at the 60-day window.',
    demoPage: '/90ccfbb2/dining',
    unlisted: true,
  },
};

function resolveOncallEnv() {
  return {
    token: process.env.SLACK_ONCALL_BOT_TOKEN || process.env.SLACK_BOT_TOKEN,
    alertsChannel: process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID,
    bugsChannel: process.env.SLACK_ONCALL_BUGS_CHANNEL_ID,
    teamsWebhookUrl: process.env.ONCALL_TEAMS_WEBHOOK_URL,
    teamsAllAlerts: process.env.ONCALL_TEAMS_ALL_ALERTS === 'true',
  };
}

/**
 * Generate a short unique run reference so each demo run produces a
 * distinguishable alert (and can dodge duplicate-grouping when desired).
 */
function makeRunRef() {
  return `run-${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Repeat alerts from one skin inside this window group into the open incident:
 * they carry no Incident Ref (the On-Call responder folds ref-less alerts that
 * match the tracked monitor+endpoint into that incident) and point at the
 * Devin session already investigating instead of starting another one. This
 * stops the feedback loop where each investigator reproducing on the live page
 * fires a fresh alert that spawns two more investigators. A skin overrides
 * the window with alertRepeatWindowMs (0 = every alert is a fresh incident).
 */
const SKIN_ALERT_REPEAT_WINDOW_MS = 10 * 60 * 1000;
const recentSkinAlerts = new Map();

function skinRepeatWindowMs(skin) {
  const value = skin && skin.alertRepeatWindowMs;
  return Number.isFinite(value) ? value : SKIN_ALERT_REPEAT_WINDOW_MS;
}

function recentSkinAlert(skin, now = Date.now()) {
  if (!skin || !skin.slug) return null;
  const entry = recentSkinAlerts.get(skin.slug);
  if (!entry) return null;
  if (skinRepeatWindowMs(skin) <= 0 || now - entry.at > skinRepeatWindowMs(skin)) {
    recentSkinAlerts.delete(skin.slug);
    return null;
  }
  return entry;
}

/**
 * Claim the skin's incident slot synchronously, before the first await, so
 * two alerts landing together cannot both become fresh incidents. The caller
 * settles the entry with the session it started (or null), or releases it
 * when the alert was never delivered.
 */
function reserveSkinAlert(skin, runRef) {
  if (!skin || !skin.slug || !runRef || skinRepeatWindowMs(skin) <= 0) return null;
  let resolve;
  let resolvePosted;
  const entry = {
    at: Date.now(),
    runRef,
    sessionUrl: null,
    // true once the owner's card is in Slack, false if it never got there.
    posted: new Promise((r) => { resolvePosted = r; }),
    settled: new Promise((r) => { resolve = r; }),
    retry: null,
  };
  entry.markPosted = () => resolvePosted(true);
  entry.settle = (sessionUrl) => {
    entry.sessionUrl = sessionUrl || null;
    resolvePosted(true);
    resolve(entry.sessionUrl);
  };
  entry.release = () => {
    if (recentSkinAlerts.get(skin.slug) === entry) recentSkinAlerts.delete(skin.slug);
    resolvePosted(false);
    resolve(null);
  };
  recentSkinAlerts.set(skin.slug, entry);
  return entry;
}

/**
 * Resolve the session a grouped alert should point at: the one the incident's
 * first alert started, or — when that never started (Devin error, throttle) —
 * one retry under the incident's original ref, shared by concurrent repeats.
 */
async function joinSkinIncident(scenario, skin, entry, sessionArgs) {
  const existing = entry.sessionUrl || await entry.settled;
  if (existing) return { url: existing, fresh: false };
  if (!entry.retry) {
    entry.retry = triggerSkinDevinSession(scenario, skin, { ...sessionArgs, runRef: entry.runRef })
      .then((session) => {
        const url = session ? session.url : null;
        if (url) entry.sessionUrl = url;
        return url;
      })
      .finally(() => { entry.retry = null; });
  }
  return { url: await entry.retry, fresh: true };
}

function resetSkinAlertMemory() {
  recentSkinAlerts.clear();
  skinIncidents.clear();
}

const DD_URL = () => process.env.DD_DASHBOARD_URL || 'https://app.datadoghq.com';
const SPLUNK_URL = () => process.env.ONCALL_SPLUNK_URL || `${DEMO_BASE_URL()}/oncall/splunk`;

/**
 * Card, thread-reply and session-prompt copy. A skin opts into Spanish with
 * locale: 'es', Brazilian Portuguese with locale: 'pt' or Japanese with
 * locale: 'ja'; every other skin stays English.
 */
const ONCALL_STRINGS = {
  en: {
    triggered: 'Triggered',
    service: 'Service',
    endpoint: 'Endpoint',
    metricValue: 'Metric value',
    threshold: 'Threshold',
    baseline: 'Baseline',
    release: 'Release',
    events: 'Events',
    first: 'First',
    last: 'Last',
    owner: 'Owner',
    onCall: 'On-Call',
    incidentRef: 'Incident Ref',
    triggeredBy: 'Triggered by',
    monitorQuery: 'Monitor query',
    affectedPage: 'Affected page',
    openAffectedPage: 'Open affected page',
    viewDatadog: 'View in Datadog',
    submittedFrom: 'Submitted from',
    investigatingText: (url) => `Devin is investigating: ${url}`,
    investigatingBlock: (url) => `:mag: *Devin is investigating this alert* — <${url}|View session>`,
    sessionTitle: (monitor) => `[On-Call] ${monitor}`,
    promptIntro: (service) => `A Datadog monitor is firing on ${service}. Investigate it and open a PR with the fix.`,
    monitor: 'Monitor',
    query: 'Query',
    symptom: 'Symptom',
    impact: 'Impact',
    metricLine: (s) => `${s.metricValue} (threshold ${s.threshold}, baseline ${s.baseline})`,
    reproduce: (url, repo) => `Reproduce the symptom at ${url} and diagnose it from the repository and its telemetry: ${repo}`,
    notify: (mention) => 'Progress updates for the on-call engineer: reply in the Slack alert thread above twice — '
      + `(1) as soon as the root cause is confirmed, post ${mention} + the root cause in ≤3 lines; `
      + `(2) as soon as the fix PR is open, post ${mention} + the PR link + one line on how you verified. `,
    promptLanguage: null,
  },
  es: {
    triggered: 'Activada',
    service: 'Servicio',
    endpoint: 'Endpoint',
    metricValue: 'Valor de la métrica',
    threshold: 'Umbral',
    baseline: 'Línea base',
    release: 'Versión',
    events: 'Eventos',
    first: 'Primero',
    last: 'Último',
    owner: 'Responsable',
    onCall: 'On Call',
    incidentRef: 'Ref. de incidente',
    triggeredBy: 'Activado por',
    monitorQuery: 'Consulta del monitor',
    affectedPage: 'Página afectada',
    openAffectedPage: 'Abrir página afectada',
    viewDatadog: 'Ver en Datadog',
    submittedFrom: 'Enviado desde',
    investigatingText: (url) => `Devin está investigando: ${url}`,
    investigatingBlock: (url) => `:mag: *Devin está investigando esta alerta* — <${url}|Ver sesión>`,
    sessionTitle: (monitor) => `[On Call] ${monitor}`,
    promptIntro: (service) => `Un monitor de Datadog está disparando en ${service}. Investígalo y abre un PR con la corrección.`,
    monitor: 'Monitor',
    query: 'Consulta',
    symptom: 'Síntoma',
    impact: 'Impacto',
    metricLine: (s) => `${s.metricValue} (umbral ${s.threshold}, línea base ${s.baseline})`,
    reproduce: (url, repo) => `Reproduce el síntoma en ${url} y diagnostícalo a partir del repositorio y su telemetría: ${repo}`,
    notify: (mention) => 'Avisos de progreso para la persona On Call: responde dos veces en el hilo de la alerta de Slack de arriba — '
      + `(1) en cuanto confirmes la causa raíz, publica ${mention} + la causa raíz en ≤3 líneas; `
      + `(2) en cuanto el PR con la corrección esté abierto, publica ${mention} + el link del PR + una línea sobre cómo lo verificaste. `,
    promptLanguage: '*Idioma:* responde en español — mensajes en el hilo de Slack, título y descripción del PR, y resumen final.',
  },
  pt: {
    triggered: 'Disparado',
    service: 'Serviço',
    endpoint: 'Endpoint',
    metricValue: 'Valor da métrica',
    threshold: 'Limite',
    baseline: 'Linha de base',
    release: 'Versão',
    events: 'Eventos',
    first: 'Primeiro',
    last: 'Último',
    owner: 'Responsável',
    onCall: 'Plantão',
    incidentRef: 'Ref. do incidente',
    triggeredBy: 'Disparado por',
    monitorQuery: 'Consulta do monitor',
    affectedPage: 'Página afetada',
    openAffectedPage: 'Abrir página afetada',
    viewDatadog: 'Ver no Datadog',
    submittedFrom: 'Enviado de',
    investigatingText: (url) => `Devin está investigando: ${url}`,
    investigatingBlock: (url) => `:mag: *Devin está investigando este alerta* — <${url}|Ver sessão>`,
    sessionTitle: (monitor) => `[Plantão] ${monitor}`,
    promptIntro: (service) => `Um monitor do Datadog está disparando em ${service}. Investigue e abra um PR com a correção.`,
    monitor: 'Monitor',
    query: 'Consulta',
    symptom: 'Sintoma',
    impact: 'Impacto',
    metricLine: (s) => `${s.metricValue} (limite ${s.threshold}, linha de base ${s.baseline})`,
    reproduce: (url, repo) => `Reproduza o sintoma de ${url} localmente e diagnostique a partir do repositório e da telemetria: ${repo}`,
    notify: (mention) => 'Avisos de progresso para o plantão: responda duas vezes na thread do alerta no Slack acima — '
      + `(1) assim que confirmar a causa raiz, publique ${mention} + a causa raiz em ≤3 linhas; `
      + `(2) assim que o PR com a correção estiver aberto, publique ${mention} + o link do PR + uma linha sobre como verificou. `,
    promptLanguage: '*Idioma:* responda em português do Brasil — mensagens na thread do Slack, título e descrição do PR e resumo final.',
  },
  ja: {
    triggered: '発報',
    service: 'サービス',
    endpoint: 'エンドポイント',
    metricValue: 'メトリクス値',
    threshold: 'しきい値',
    baseline: 'ベースライン',
    release: 'リリース',
    events: 'イベント数',
    first: '初回',
    last: '最終',
    owner: '担当',
    onCall: 'オンコール担当',
    incidentRef: 'インシデント参照',
    triggeredBy: '発報者',
    monitorQuery: 'モニタークエリ',
    affectedPage: '影響ページ',
    openAffectedPage: '影響ページを開く',
    viewDatadog: 'Datadogで表示',
    submittedFrom: '送信元',
    investigatingText: (url) => `Devinが調査中です: ${url}`,
    investigatingBlock: (url) => `:mag: *Devinがこのアラートを調査中です* — <${url}|セッションを表示>`,
    sessionTitle: (monitor) => `[オンコール] ${monitor}`,
    promptIntro: (service) => `${service} でDatadogモニターが発報しています。原因を調査し、修正のPRを作成してください。`,
    monitor: 'モニター',
    query: 'クエリ',
    symptom: '症状',
    impact: '影響',
    metricLine: (s) => `${s.metricValue}（しきい値 ${s.threshold}、ベースライン ${s.baseline}）`,
    reproduce: (url, repo) => `${url} で症状を再現し、リポジトリとテレメトリから原因を特定してください: ${repo}`,
    notify: (mention) => 'オンコール担当への進捗連絡: 上記のSlackアラートのスレッドに2回返信してください — '
      + `(1) 根本原因を確認したら、${mention} と根本原因を3行以内で投稿; `
      + `(2) 修正PRを作成したら、${mention} とPRのリンク、検証方法を1行で投稿。 `,
    promptLanguage: '*言語:* 日本語で回答してください — Slackスレッドへの返信、PRのタイトルと説明、最終サマリーはすべて日本語で書いてください。',
  },
};

const TELEMETRY_BRAND_STRINGS = {
  pagerduty: {
    en: {
      triggered: 'Triggered', viewDatadog: null, monitor: 'PagerDuty incident', query: 'Settlement signal',
      promptIntro: (service) => `A PagerDuty incident is triggered on ${service}. Investigate it and open a PR with the fix.`,
    },
  },
  'splunk-dynatrace': {
    en: {
      triggered: 'OPEN Problem',
      metricValue: 'Search result',
      monitorQuery: 'Splunk search',
      viewDatadog: null,
      viewSplunk: 'View in Splunk',
      promptIntro: (service) => `A Dynatrace problem is open on ${service}. Investigate it and open a PR with the fix.`,
      monitor: 'Dynatrace problem',
      promptState: 'OPEN',
      query: 'Splunk search',
      promptTelemetry: 'Start from the Splunk search above and the Dynatrace problem (the affected service and the response-time breakdown of its downstream calls), then confirm the cause in the repository before changing it.',
    },
    es: {
      triggered: 'Problema ABIERTO',
      metricValue: 'Resultado de búsqueda',
      monitorQuery: 'Búsqueda de Splunk',
      viewDatadog: null,
      viewSplunk: 'Ver en Splunk',
      promptIntro: (service) => `Hay un problema abierto de Dynatrace en ${service}. Investígalo y abre un PR con la solución.`,
      monitor: 'Problema de Dynatrace',
      promptState: 'ABIERTO',
      query: 'Búsqueda de Splunk',
      promptTelemetry: 'Empieza con la búsqueda de Splunk anterior y el problema de Dynatrace (el servicio afectado y el desglose del tiempo de respuesta de sus llamadas posteriores); luego confirma la causa en el repositorio antes de cambiarlo.',
    },
  },
};

function oncallStrings(skin, scenario) {
  const locale = skin && Object.prototype.hasOwnProperty.call(ONCALL_STRINGS, skin.locale)
    ? skin.locale
    : 'en';
  const telemetryBrand = (skin && skin.telemetryBrand) || (scenario && scenario.telemetryBrand) || 'datadog';
  const brandStrings = TELEMETRY_BRAND_STRINGS[telemetryBrand];
  const overlay = brandStrings && brandStrings[locale];
  const fallbackOverlay = brandStrings && brandStrings.en;
  return {
    ...ONCALL_STRINGS[locale],
    ...(overlay || {}),
    ...(!overlay && fallbackOverlay ? {
      viewDatadog: fallbackOverlay.viewDatadog,
      viewSplunk: fallbackOverlay.viewSplunk,
    } : {}),
  };
}

/**
 * Resolve the demo user's hub identity email to a Slack @mention so cards
 * show who launched the trigger (same attribution as the legacy alerts).
 */
const EMAIL_RE = /^[^\s@<>|]{1,64}@[^\s@<>|]{1,255}$/;

async function resolveTriggeredBy(token, devinEmail) {
  // Validate shape so a client-supplied value can't inject Slack mrkdwn
  // (e.g. <!channel>) into the cards.
  if (!devinEmail || !EMAIL_RE.test(devinEmail)) return null;
  try {
    const memberId = await lookupSlackUserByEmail(token, devinEmail);
    return memberId ? `<@${memberId}>` : devinEmail;
  } catch (error) {
    logger.warn('Triggered-by Slack lookup failed', { error: error.message });
    return devinEmail;
  }
}

function slackMemberIdOf(mention) {
  const match = /^<@([A-Z0-9]{1,32})>$/i.exec(mention || '');
  return match ? match[1] : null;
}

/**
 * Shared Block Kit helpers so On-Call cards match the polish of the legacy
 * Automated Alerts cards (header, field grid, action buttons, context row).
 */
function fieldPairs(pairs) {
  const fields = pairs
    .filter((p) => p && p[1])
    .map(([label, value]) => ({ type: 'mrkdwn', text: `*${label}:*\n${value}` }));
  const blocks = [];
  for (let i = 0; i < fields.length; i += 2) {
    blocks.push({ type: 'section', fields: fields.slice(i, i + 2) });
  }
  return blocks;
}

function headerBlock(text) {
  return { type: 'header', text: { type: 'plain_text', text, emoji: true } };
}

function mrkdwnSection(text) {
  return { type: 'section', text: { type: 'mrkdwn', text } };
}

// Slack rejects the whole message (invalid_blocks) if a section's text is over 3000 chars.
const SLACK_SECTION_MAX = 3000;

function splitForSection(text, max = SLACK_SECTION_MAX) {
  const chunks = [];
  let current = '';
  const pushPiece = (piece, sep) => {
    if (piece.length > max) {
      if (current) { chunks.push(current); current = ''; }
      if (sep === '\n\n') {
        piece.split('\n').forEach((line) => pushPiece(line, '\n'));
      } else {
        for (let i = 0; i < piece.length; i += max) chunks.push(piece.slice(i, i + max));
      }
      return;
    }
    const joined = current ? `${current}${sep}${piece}` : piece;
    if (joined.length > max) {
      chunks.push(current);
      current = piece;
    } else {
      current = joined;
    }
  };
  text.split('\n\n').forEach((para) => pushPiece(para, '\n\n'));
  if (current) chunks.push(current);
  return chunks.filter((c) => c.trim());
}

function mrkdwnSections(text) {
  return splitForSection(text).map(mrkdwnSection);
}

function datadogActions(t = ONCALL_STRINGS.en) {
  return {
    type: 'actions',
    elements: [
      {
        type: 'button',
        text: { type: 'plain_text', text: `:bar_chart: ${t.viewDatadog}`, emoji: true },
        url: DD_URL(),
      },
    ],
  };
}

function contextBlock(service, triggeredBy, submittedFrom, t = ONCALL_STRINGS.en) {
  const parts = [`${t.service}: \`${service || 'checkout-api'}\``];
  if (submittedFrom) parts.push(`${t.submittedFrom}: <${submittedFrom}|${submittedFrom.replace(/^https?:\/\//, '')}>`);
  parts.push(new Date().toISOString());
  if (triggeredBy) parts.push(`${t.triggeredBy} ${triggeredBy}`);
  return {
    type: 'context',
    elements: [{ type: 'mrkdwn', text: parts.join(' | ') }],
  };
}

/**
 * Build the plain-text alert card for a scenario.
 * When `unique` is true, a per-run reference is woven into the alert so the
 * responder treats it as a fresh occurrence; when false, the message matches
 * the canonical signature to demonstrate duplicate grouping.
 */
function demoPagePath(scenario, skin) {
  if (skin && ((skin.page && skin.page.file) || scenario.page)) return `/oncall/c/${skin.slug}`;
  return scenario.demoPage || null;
}

function demoPageLine(scenario, skin) {
  const path = demoPagePath(scenario, skin);
  return path ? `*${oncallStrings(skin, scenario).affectedPage}:* ${DEMO_BASE_URL()}${path}` : null;
}

/**
 * Alert card copy for a scenario with a skin's optional alertCard overrides
 * applied. Without overrides the scenario itself is returned, so the card is
 * unchanged.
 */
function resolveAlertCard(scenario, skin) {
  const base = skin && skin.failAfterHang && scenario.failAfterHangCard
    ? { ...scenario, ...scenario.failAfterHangCard }
    : scenario;
  const card = skin && isPlainObject(skin.alertCard) ? skin.alertCard : null;
  if (!card) return base;
  const pick = (key, fallback) => (typeof card[key] === 'string' && card[key].trim() ? card[key] : fallback);
  const team = pick('team', null);
  return {
    ...base,
    monitor: pick('title', base.monitor),
    service: pick('service', base.service),
    endpoint: pick('endpointLabel', base.endpoint),
    release: pick('release', base.release),
    owner: team && base.owner ? `${base.owner.replace(/\s*\([^)]*\)$/, '')} (${team})` : base.owner,
    metricQuery: pick('metricQuery', base.metricQuery),
    metricValue: pick('metricValue', base.metricValue),
    threshold: pick('threshold', base.threshold),
    baseline: pick('baseline', base.baseline),
    symptom: pick('symptom', base.symptom),
    impact: pick('impact', base.impact),
  };
}

/**
 * Triage notes for responder-triaged skins (devinSession.promptAppendix without
 * auto): the channel responder only sees the card, so the notes ride on it.
 */
const RESPONDER_BOT_ID_RE = /^bot-[0-9a-f]{32}$/;

/**
 * Bot a skin pages when its alert fires (devinSession.responderBot = { id, url, intro, orgId?, mode? }).
 * mode 'channel' (or ONCALL_RESPONDER_BOT_MODE=channel) posts the card only and logs the page text.
 * The Bot gets the investigation prompt, Slack thread included, as a message, in the
 * Bot's own org (orgId, else DEVIN_ORG_ID), never the caller's. url is required: it is
 * the incident link repeats join.
 */
function skinResponderBot(skin) {
  const bot = skin && skin.devinSession && skin.devinSession.responderBot;
  return isPlainObject(bot) && RESPONDER_BOT_ID_RE.test(bot.id || '') && typeof bot.url === 'string' && bot.url ? bot : null;
}

function responderNotes(skin) {
  const config = skin && skin.devinSession;
  if (!config || config.auto || skinResponderBot(skin) || typeof config.promptAppendix !== 'string') return null;
  return config.promptAppendix.trim() || null;
}

/**
 * Triage notes for a Teams-only alert: no app-side session runs, so the Teams
 * responder gets the skin's promptAppendix on the card whether or not it is auto.
 */
function teamsOnlyNotes(skin) {
  const config = skin && skin.devinSession;
  if (!config || typeof config.promptAppendix !== 'string') return null;
  return config.promptAppendix.trim() || null;
}

function pagerdutyCardFields(skin, onCall) {
  const incident = skin && skin.alertCard && skin.alertCard.pagerduty;
  if (!skin || skin.telemetryBrand !== 'pagerduty' || !isPlainObject(incident)) return null;
  return [
    ['Service', incident.service],
    ['Urgency', 'High'],
    ['Escalation policy', incident.escalationPolicy],
    ['Assigned to', onCall ? `on-call (${onCall})` : null],
    ['Incident', `<${incident.incidentUrl}|#${incident.number}>`],
  ].filter(([, value]) => value);
}

function alertOperationalFields(skin, card, t) {
  if (!skin || !skin.showAlertOperationalContext) return [];
  return [
    ['Team', skin.alertCard && skin.alertCard.team],
    [t.symptom, card.symptom],
    [t.impact, card.impact],
  ].filter(([, value]) => value);
}

function buildAlertMessage(scenario, { runRef, now, firstSeen, events, triggeredBy, onCall, skin }) {

  const card = resolveAlertCard(scenario, skin);
  const pagerdutyFields = pagerdutyCardFields(skin, onCall);
  if (pagerdutyFields) return [card.monitor, ...pagerdutyFields.map(([label, value]) => `*${label}:* ${value}`),
    `Repo: ${skinRepoUrl(skin)}`].join('\n');
  const brand = skin ? skin.company : scenario.brand;
  const t = oncallStrings(skin, scenario);
  const lines = [
    `:rotating_light: *[${t.triggered}] ${card.monitor}*`,
    '',
    `*${t.service}:* ${card.service} (${brand})`,
    demoPageLine(scenario, skin),
    `*${t.endpoint}:* ${card.endpoint}`,
    `*${t.metricValue}:* ${card.metricValue} | *${t.threshold}:* ${card.threshold} | *${t.baseline}:* ${card.baseline}`,
    `*${t.monitorQuery}:* \`${card.metricQuery}\``,
    onCall ? `*${t.onCall}:* ${onCall}` : `*${t.owner}:* ${ownerRotation(card.owner)}`,
    ...alertOperationalFields(skin, card, t).map(([label, value]) => `*${label}:* ${value}`),
    runRef ? `*${t.incidentRef}:* ${runRef}` : null,
    triggeredBy ? `*${t.triggeredBy}:* ${triggeredBy}` : null,
    '',
    `Env: production | ${t.release}: ${card.release}`,
    `${t.events}: ${events} | ${t.first}: ${firstSeen.toISOString()} | ${t.last}: ${now.toISOString()}`,
    '',
    `Repo: ${skinRepoUrl(skin)}`,
  ];

  const notes = responderNotes(skin);
  if (notes) lines.push('', notes);

  return lines.filter((l) => l !== null).join('\n');
}

/**
 * Investigation prompt for a skin's auto-triage session. Built only from the
 * scenario's monitor-shaped facts — the same signal a human responder gets —
 * so no code locations, and no request-derived text, reach the session.
 */
const SLACK_MEMBER_ID_RE = /^[A-Z0-9]{1,32}$/i;
const SLACK_CHANNEL_ID_RE = /^[A-Z0-9]{1,32}$/i;
const SLACK_TS_RE = /^\d{1,16}\.\d{1,9}$/;

/**
 * Fixed On-Call member for a skin: CUSTOMER_<SLUG>_SLACK_MEMBER_ID, else
 * skin.onCallSlackMemberId. Only well-formed Slack member ids are used.
 */
function skinOnCallMemberId(skin) {
  if (!skin || typeof skin.slug !== 'string') return null;
  const candidates = [process.env[`CUSTOMER_${skin.slug.toUpperCase()}_SLACK_MEMBER_ID`], skin.onCallSlackMemberId];
  return candidates.find((id) => typeof id === 'string' && SLACK_MEMBER_ID_RE.test(id)) || null;
}

function notifySlackMemberParagraph(memberId, channel, threadTs, t = ONCALL_STRINGS.en) {
  const mention = `<@${memberId}>`;
  return [
    t.notify(mention)
      + 'Post with `curl -s -X POST https://slack.com/api/chat.postMessage -H "Authorization: Bearer $SLACK_ONCALL_BOT_TOKEN" '
      + `-H 'Content-Type: application/json' -d '{"channel":"${channel}","thread_ts":"${threadTs}","text":"..."}'\` `
      + '(fall back to `$COG_GTM_DEMO_SLACK_BOT_TOKEN`; both are org secrets available as env vars in the triage session — never print them). '
      + 'If neither token is set, use the Devin `slack` tool with `thread_ts`.',
  ].join('');
}

function buildOncallSessionPrompt(scenario, skin, runRef, { channel, threadTs, onCallMemberId } = {}) {
  const t = oncallStrings(skin, scenario);
  // Monitor facts match the skin's Slack card; service/endpoint stay real so the session can find the code.
  const card = { ...resolveAlertCard(scenario, skin), service: scenario.service, endpoint: scenario.endpoint };
  const lines = [
    t.promptIntro(card.service),
    '',
    `*${t.monitor}:* ${card.monitor} — ${t.promptState || t.triggered}`,
    `*${t.query}:* \`${card.metricQuery}\``,
    `*${t.endpoint}:* ${card.endpoint}`,
    `*${t.metricValue}:* ${t.metricLine(card)}`,
    `*${t.release}:* ${card.release}`,
    `*${t.symptom}:* ${card.symptom}`,
    `*${t.impact}:* ${card.impact}`,
    runRef ? `*${t.incidentRef}:* ${runRef}` : null,
    '',
    t.reproduce(`${DEMO_BASE_URL()}/oncall/c/${skin.slug}`, skinRepoUrl(skin)),
  ].filter((l) => l !== null);

  if (t.promptTelemetry) {
    lines.push('');
    lines.push(t.promptTelemetry);
  }

  if (
    skin.devinSession
    && typeof skin.devinSession.promptAppendix === 'string'
    && skin.devinSession.promptAppendix.trim()
  ) {
    lines.push('');
    lines.push(skin.devinSession.promptAppendix);
  }

  const hasThread = SLACK_CHANNEL_ID_RE.test(channel || '') && SLACK_TS_RE.test(threadTs || '');
  if (hasThread) {
    lines.push('');
    lines.push(`*Slack Thread:* channel=${channel} thread_ts=${threadTs}`);
  }

  const notifyId = onCallMemberId || (skin.devinSession && skin.devinSession.notifySlackMemberId);
  if (hasThread && typeof notifyId === 'string' && SLACK_MEMBER_ID_RE.test(notifyId)) {
    lines.push('');
    lines.push(notifySlackMemberParagraph(notifyId, channel, threadTs, t));
  }

  if (t.promptLanguage) {
    lines.push('');
    lines.push(t.promptLanguage);
  }

  return lines.join('\n');
}

/**
 * Identity of the person who triggered the run, as the demo header resolved it
 * (org name + email → Devin ids) and the page forwarded it. Sessions are then
 * created under that account instead of the service user's. Ids are shape-
 * checked because they arrive from the browser, and org and user are taken as
 * one identity: a user id only belongs to the org it was resolved against, so
 * a requester org with no user runs as that org's service user rather than
 * borrowing a user id from the skin or the environment.
 */
const DEVIN_ORG_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// User ids carry their identity provider as a prefix, e.g. `email|<hex>`.
const DEVIN_USER_ID_RE = /^[A-Za-z0-9_|.@+-]{1,128}$/;

function resolveRequesterIdentity({ devinOrgId, devinUserId } = {}) {
  const orgId = DEVIN_ORG_ID_RE.test(devinOrgId || '') ? devinOrgId : null;
  if (!orgId) return { orgId: null, userId: null, complete: false };
  return {
    orgId,
    userId: DEVIN_USER_ID_RE.test(devinUserId || '') ? devinUserId : null,
    complete: true,
  };
}

/**
 * Pick the account the session is created under. A Devin user id only exists
 * inside one org, so each source is taken whole: mixing a skin's org with the
 * environment's user yields a pair the API rejects. A source that names an org
 * but no user runs as that org's service user.
 */
function resolveSessionIdentity(requester, config) {
  // pinIdentity: the skin's own org/user always owns the session, whoever triggers it.
  if (config.pinIdentity && config.orgId) return { orgId: config.orgId, userId: config.userId || null };
  if (requester.complete) return { orgId: requester.orgId, userId: requester.userId };
  if (config.orgId) return { orgId: config.orgId, userId: config.userId || null };
  return {
    orgId: process.env.DEVIN_ONCALL_ORG_ID || process.env.DEVIN_ORG_ID,
    userId: process.env.DEVIN_ONCALL_USER_ID || null,
  };
}

/**
 * Create the auto-triage Devin session for a skin that opted in, and reply
 * with its link in the Slack alert thread. Never throws: a failed session must
 * not fail the alert that triggered it.
 */
async function triggerSkinDevinSession(
  scenario,
  skin,
  { token, channel, threadTs, runRef, requester, onCallMemberId },
) {
  const config = skin.devinSession;
  const bot = skinResponderBot(skin);
  if (!config || (!config.auto && !bot)) return null;

  const cap = canCreateSession();
  if (!cap.allowed) {
    logger.warn('On-Call skin session creation throttled', { skin: skin.slug, ...cap });
    return null;
  }

  // Reserve before the async call so concurrent alerts cannot all pass the cap check.
  const release = reserveSession();
  const repo = skinRepo(skin);
  let session = null;
  const prompt = buildOncallSessionPrompt(scenario, skin, runRef, { channel, threadTs, onCallMemberId });
  const identity = resolveSessionIdentity(requester, config);
  const apiKey = config.apiKey || process.env.DEVIN_ONCALL_SERVICE_KEY;
  // Card-only mode: the Bot is paged by hand (e.g. from a presenter's session) with the logged page text.
  if (bot && (bot.mode === 'channel' || process.env.ONCALL_RESPONDER_BOT_MODE === 'channel')) {
    release();
    logger.info('On-Call skin responder Bot in channel mode — alert card posted, Bot not paged', {
      skin: skin.slug, botId: bot.id, channel, threadTs, pageText: bot.intro ? `${bot.intro}\n\n${prompt}` : prompt,
    });
    return null;
  }
  if (bot) {
    try {
      const paged = await sendDevinSessionMessage(bot.id, bot.intro ? `${bot.intro}\n\n${prompt}` : prompt, { apiKey, orgId: bot.orgId });
      if (paged) session = { sessionId: bot.id, url: bot.url, bot: true };
    } catch (error) {
      logger.error('On-Call skin responder Bot page failed', { skin: skin.slug, error: error.message });
    }
    if (!session) logger.warn('On-Call skin responder Bot page failed — starting a Devin session instead', { skin: skin.slug, botId: bot.id });
  }
  try {
    if (!session) session = await createDevinSession(prompt, {
      ...identity,
      apiKey,
      title: oncallStrings(skin, scenario).sessionTitle(resolveAlertCard(scenario, skin).monitor),
      ...(repo ? { repos: [repo.name] } : {}),
    });
  } catch (error) {
    logger.error('On-Call skin Devin session failed', { skin: skin.slug, error: error.message });
  }

  if (!session) {
    release();
    return null;
  }

  logger.info('On-Call skin Devin session created', {
    skin: skin.slug,
    scenario: scenario.vertical,
    sessionId: session.sessionId,
  });

  if (!threadTs || !session.url) return session;

  try {
    const t = oncallStrings(skin, scenario);
    await postThreadReply(token, channel, threadTs, t.investigatingText(session.url), [
      mrkdwnSection(t.investigatingBlock(session.url)),
    ]);
  } catch (error) {
    logger.error('On-Call skin session link reply failed', { skin: skin.slug, error: error.message });
  }

  return session;
}

/**
 * Queue the SonarCloud remediation demo PR for a skin that opted in with
 * sonarPR: { auto: true }. Fire-and-forget like the legacy alert flow; the
 * trigger itself logs and skips when no GitHub token is configured.
 */
function triggerSkinSonarPR(skin, requester) {
  const config = skin && skin.sonarPR;
  if (!config || !config.auto) return false;
  scheduleVulnerablePR(0, config.customer || 'default', requester.userId || undefined, requester.orgId || undefined);
  return true;
}

/**
 * Post an alert card for the given scenario to the On-Call alerts channel.
 */
function validEmail(email) {
  return email && EMAIL_RE.test(email) ? email : null;
}

/**
 * Mirror of the Slack alert card for Teams. Delivery is best-effort: a failed
 * Teams post is logged and never blocks the Slack card.
 */
async function postTeamsAlert(webhookUrl, scenario, skin, { card, brand, runRef, events, firstSeen, triggeredByEmail, notes }) {
  const demoPath = demoPagePath(scenario, skin);
  const t = oncallStrings(skin, scenario);
  const teamsCard = buildTeamsAlertCard({
    title: `\u{1F6A8} [${t.triggered}] ${card.monitor}`,
    facts: [
      [t.service, `${card.service} (${brand})`],
      [t.endpoint, card.endpoint],
      ...(t.promptState ? [[t.monitor, `${card.monitor} — ${t.promptState}`]] : []),
      [t.metricValue, card.metricValue],
      [t.threshold, card.threshold],
      [t.baseline, card.baseline],
      [t.release, card.release],
      [t.events, `${events} | ${t.first}: ${firstSeen.toISOString()}`],
      [t.triggeredBy, triggeredByEmail],
    ],
    monitorQuery: card.metricQuery,
    codeTitle: t.monitorQuery,
    // Top-level TextBlocks: the Teams responder drops FactSet rows.
    body: [
      `**${t.owner}:** ${ownerRotation(card.owner)}`,
      demoPath ? `**${t.affectedPage}:** ${DEMO_BASE_URL()}${demoPath}` : null,
      `Repo: ${skinRepoUrl(skin)}`,
      ...(notes ? notes.split('\n').filter((line) => line.trim()) : []),
    ],
    actions: [
      t.viewDatadog ? { title: t.viewDatadog, url: DD_URL() } : null,
      t.viewSplunk ? { title: t.viewSplunk, url: SPLUNK_URL() } : null,
      demoPath ? { title: t.openAffectedPage, url: `${DEMO_BASE_URL()}${demoPath}` } : null,
    ],
    footer: [
      runRef ? `${t.incidentRef}: ${runRef}` : null,
      `${t.service}: ${card.service}`,
      `${t.endpoint}: ${card.endpoint}`,
    ].filter(Boolean).join(' | '),
  });
  try {
    await postTeamsCard(webhookUrl, teamsCard);
    logger.info('On-Call alert posted to Teams', { scenario: scenario.vertical || scenario.service });
    return true;
  } catch (error) {
    logger.warn('On-Call Teams alert post failed', { error: error.message, status: error.response && error.response.status });
    return false;
  }
}

/**
 * alertDestination: 'devin' skins post no Slack/Teams card: each alert starts
 * the skin's Devin session directly, so it lands in the owner's session list.
 */
async function startDevinOnlyIncident(scenario, skin, options) {
  const config = skin.devinSession || {};
  if (!config.apiKey && !process.env.DEVIN_ONCALL_SERVICE_KEY && !process.env.DEVIN_SERVICE_KEY && !process.env.DEVIN_API_KEY) {
    logger.warn('Devin service key not configured — skipping Devin-only On-Call session', { skin: skin.slug });
    return { ok: false, skipped: true, devin: true, error: 'Devin service key not configured' };
  }
  const sessionSkin = { ...skin, devinSession: { ...config, auto: true } };
  const requester = resolveRequesterIdentity(options);
  const failed = { ok: false, devin: true, error: 'Devin session could not be started' };

  // Repeats inside the skin's window (retries, investigators reproducing) share one session.
  const groupable = !options.runRef && options.unique !== false;
  const recent = groupable ? recentSkinAlert(skin) : null;
  if (recent) {
    const { url } = await joinSkinIncident(scenario, sessionSkin, recent, { requester });
    return url ? { ok: true, devin: true, repeat: true, sessionUrl: url, runRef: recent.runRef } : failed;
  }

  const runRef = options.runRef || makeRunRef();
  const reservation = groupable ? reserveSkinAlert(skin, runRef) : null;
  const session = await triggerSkinDevinSession(scenario, sessionSkin, { runRef, requester });
  if (!session) {
    if (reservation) reservation.release();
    return failed;
  }
  if (reservation) reservation.settle(session.url);
  return { ok: true, devin: true, sessionUrl: session.url, runRef };
}

const SKIN_INCIDENT_WINDOW_MS = 5 * 60 * 1000;
const skinIncidents = new Map();

/**
 * alertDestination: 'incident' skins post no alert card: each alert declares a
 * SEV-1 Datadog incident, whose sev-1-incident-* Slack channel the org's
 * incident responder joins. Concurrent alerts and repeats inside the window
 * share one incident.
 */
async function declareSkinIncident(scenario, skin, options) {
  const open = skinIncidents.get(skin.slug);
  if (open && open.pending) return open.pending;
  if (open && Date.now() - open.declaredAt < SKIN_INCIDENT_WINDOW_MS) {
    return { ...open.result, reused: true };
  }
  const config = skin.incident || {};
  const runRef = options.runRef || makeRunRef();
  const pending = declareDatadogIncident({
    title: config.title || `${skin.company}: ${scenario.monitor}`,
    summary: config.summary || scenario.symptom || '',
    runRef,
    service: config.service || scenario.service,
    triggeredBy: validEmail(options.devinEmail) || `oncall/c/${skin.slug}`,
    repoUrl: skinRepoUrl(skin),
    severity: 'SEV-1',
  }).then((incident) => {
    if (!incident) {
      skinIncidents.delete(skin.slug);
      return { ok: false, skipped: true, error: 'Datadog declared no incident (keys missing or empty response)' };
    }
    queueIncidentChannelInvites({ publicId: incident.publicId, userIds: skin.incidentInviteUserIds });
    const result = { ok: true, runRef, incident: { publicId: incident.publicId, channelPrefix: 'sev-1-incident', runRef } };
    skinIncidents.set(skin.slug, { result, declaredAt: Date.now() });
    logger.info('On-Call skin incident declared', { skin: skin.slug, publicId: incident.publicId, runRef });
    return result;
  }, (error) => {
    skinIncidents.delete(skin.slug);
    logger.warn('On-Call skin incident declaration failed', { skin: skin.slug, error: error.message });
    return { ok: false, error: 'Incident could not be declared' };
  });
  skinIncidents.set(skin.slug, { pending });
  return pending;
}

async function postOncallAlert(scenarioId, options = {}) {
  const scenario = ALERT_SCENARIOS[scenarioId];
  if (!scenario) {
    return { ok: false, error: `Unknown scenario: ${scenarioId}` };
  }
  const skin = options.skin || null;
  if (skin && skin.alertDestination === 'devin') return startDevinOnlyIncident(scenario, skin, options);
  if (skin && skin.alertDestination === 'incident') return declareSkinIncident(scenario, skin, options);
  const env = resolveOncallEnv();
  const { token } = env;
  // A skin may own its alerts channel (e.g. a customer-specific #<brand>-oncall)
  // instead of the shared SLACK_ONCALL_ALERTS_CHANNEL_ID.
  const alertsChannel = (skin && skin.slackChannelId) || env.alertsChannel;
  const webhookFromEnv = (name) => {
    const url = name ? process.env[name] : null;
    return isTeamsWebhookUrl(url) ? url : null;
  };
  const teamsWebhook = webhookFromEnv(skin && skin.teamsWebhookEnv)
    || webhookFromEnv(scenario.teamsWebhookEnv)
    || env.teamsWebhookUrl;
  // destination: 'slack' | 'teams' from the presenter's hub choice. Teams skips
  // Slack so one demo is never investigated by both the Slack and the Teams
  // responder; with no Teams webhook configured it falls back to Slack.
  const destination = options.destination === 'slack' || options.destination === 'teams' ? options.destination : null;
  const teamsWanted = destination === 'teams';
  const teamsOnly = teamsWanted && Boolean(teamsWebhook);
  if (teamsWanted && !teamsOnly) {
    logger.warn('Teams On-Call alert requested but ONCALL_TEAMS_WEBHOOK_URL is not set — posting to Slack');
  }
  // Server-managed Teams routing only applies to callers that made no choice.
  const serverTeamsRouting = !destination && (env.teamsAllAlerts || Boolean(skin && skin.teamsAlerts));
  const teamsWebhookUrl = teamsOnly || serverTeamsRouting ? teamsWebhook : null;
  const slackReady = Boolean(token && alertsChannel) && !teamsOnly;
  if (!slackReady && !teamsWebhookUrl) {
    logger.warn('On-Call alerts channel not configured — skipping alert post');
    return { ok: false, skipped: true, error: 'SLACK_ONCALL_ALERTS_CHANNEL_ID or bot token not configured' };
  }

  // Incident grouping is Slack-owned: a Teams-only alert keeps its own ref and
  // never claims the skin's slot, so a Slack alert after it opens its own incident.
  const groupable = slackReady && !options.runRef && options.unique !== false;
  let repeat = groupable ? recentSkinAlert(skin) : null;
  // A repeat only drops its ref once the owner's card is actually in Slack; if
  // that delivery fails, the slot is released and this alert takes it over.
  while (repeat && !(await repeat.posted)) repeat = recentSkinAlert(skin);
  const runRef = options.runRef || (options.unique !== false && !repeat ? makeRunRef() : null);
  const reservation = groupable && !repeat ? reserveSkinAlert(skin, runRef) : null;
  const triggeredBy = slackReady ? await resolveTriggeredBy(token, options.devinEmail) : null;
  // onCallIsTriggerer: the presenter who triggered the alert is paged as On-Call.
  const presenterMemberId = skin && skin.devinSession && skin.devinSession.onCallIsTriggerer
    ? slackMemberIdOf(triggeredBy)
    : null;
  const fixedMemberId = !presenterMemberId && slackReady ? skinOnCallMemberId(skin) : null;
  const onCallMemberId = presenterMemberId || fixedMemberId;
  const onCall = presenterMemberId ? triggeredBy : (fixedMemberId ? `<@${fixedMemberId}>` : null);
  // When the On-Call member is also the presenter, a separate "Triggered by"
  // would only repeat the same person.
  const triggeredByLine = onCall && onCall === triggeredBy ? null : triggeredBy;
  const t = oncallStrings(skin, scenario);
  const now = new Date();
  const firstSeen = new Date(now.getTime() - (5 + Math.floor(Math.random() * 20)) * 60000);
  const events = 3 + Math.floor(Math.random() * 12);
  const text = buildAlertMessage(scenario, { runRef, now, firstSeen, events, triggeredBy: triggeredByLine, onCall, skin });
  const card = resolveAlertCard(scenario, skin);
  const brand = skin ? skin.company : scenario.brand;
  // alertCard.compact keeps only the fields a reader acts on; the fallback text keeps every fact.
  const compact = Boolean(skin && isPlainObject(skin.alertCard) && skin.alertCard.compact);
  const pagerdutyFields = pagerdutyCardFields(skin, onCall);
  const blocks = pagerdutyFields ? [
    headerBlock(card.monitor),
    ...fieldPairs(pagerdutyFields),
    mrkdwnSection(`Repo: ${skinRepoUrl(skin)}`),
  ] : [
    headerBlock(`:rotating_light: [${t.triggered}] ${card.monitor}`),
    ...fieldPairs([
      [t.service, `${card.service} (${brand})`],
      [t.endpoint, card.endpoint],
      [t.metricValue, card.metricValue],
      [t.threshold, card.threshold],
      compact ? null : [t.baseline, card.baseline],
      [t.release, card.release],
      compact ? null : [t.events, `${events} | ${t.first}: ${firstSeen.toISOString()}`],
      onCall ? [t.onCall, onCall] : [t.owner, ownerRotation(card.owner)],
      runRef ? [t.incidentRef, runRef] : null,
      triggeredByLine ? [t.triggeredBy, triggeredByLine] : null,
    ]),
    ...(compact ? [] : [mrkdwnSection(`*${t.monitorQuery}:*\n\`\`\`${card.metricQuery}\`\`\``)]),
    ...fieldPairs(alertOperationalFields(skin, card, t)),
    mrkdwnSection(
      (demoPageLine(scenario, skin) ? `${demoPageLine(scenario, skin)}\n` : '') +
      `Repo: ${skinRepoUrl(skin)}`
    ),
    ...(responderNotes(skin) ? mrkdwnSections(responderNotes(skin)) : []),
    ...(t.viewDatadog && !compact ? [datadogActions(t)] : []),
    ...(compact ? [] : [contextBlock(card.service, triggeredByLine, null, t)]),
  ];
  const teamsDelivery = teamsWebhookUrl
    ? postTeamsAlert(teamsWebhookUrl, scenario, skin, {
      card, brand, runRef, events, firstSeen, triggeredByEmail: validEmail(options.devinEmail),
      notes: slackReady ? null : teamsOnlyNotes(skin),
    })
    : Promise.resolve(null);
  let ts = null;
  if (slackReady) {
    try {
      ts = await postMessage(token, alertsChannel, text, blocks);
      if (reservation) {
        if (ts) reservation.markPosted();
        else reservation.release();
      }
      logger.info('On-Call alert posted', { scenario: scenarioId, channel: alertsChannel, ts });
    } catch (error) {
      if (!(await teamsDelivery)) {
        if (reservation) reservation.release();
        throw error;
      }
      logger.warn('On-Call Slack alert post failed; alert delivered to Teams', { error: error.message });
    }
  }
  const teams = await teamsDelivery;
  if (!ts && !teams) {
    if (reservation) reservation.release();
    return { ok: false, error: 'Teams alert post failed' };
  }
  // Non-unique runs group into one alert thread, so only unique runs open an incident.
  if (skin && skin.datadogIncident && runRef) {
    declareDatadogIncident({
      title: `${brand}: ${card.monitor}`,
      summary: [card.symptom, card.impact].filter(Boolean).join(' '),
      runRef,
      service: card.service,
      triggeredBy: validEmail(options.devinEmail) || `oncall/c/${skin.slug}`,
      repoUrl: skinRepoUrl(skin),
      severity: 'SEV-2',
    }).catch((error) => logger.warn('Failed to declare Datadog incident for On-Call skin', { skin: skin.slug, error: error.message }));
  }
  const requester = resolveRequesterIdentity(options);
  // Teams-only alerts skip the skin's session: the Teams channel responder
  // already investigates the alert, and a second session would duplicate it.
  let session = null;
  if (skin && ts && repeat) {
    const sessionArgs = { token, channel: alertsChannel, threadTs: ts, requester, onCallMemberId };
    const joined = await joinSkinIncident(scenario, skin, repeat, sessionArgs);
    if (joined.url) {
      session = { url: joined.url };
      if (!joined.fresh) {
        try {
          await postThreadReply(token, alertsChannel, ts, t.investigatingText(joined.url), [
            mrkdwnSection(t.investigatingBlock(joined.url)),
          ]);
        } catch (error) {
          logger.error('On-Call skin grouped-alert session link reply failed', { skin: skin.slug, error: error.message });
        }
      }
    }
    logger.info('On-Call skin alert grouped into open incident', { skin: skin.slug, sessionUrl: joined.url || null });
  } else if (skin && ts) {
    session = await triggerSkinDevinSession(scenario, skin, {
      token, channel: alertsChannel, threadTs: ts, runRef, requester, onCallMemberId,
    });
  }
  if (reservation) {
    if (ts) reservation.settle(session ? session.url : null);
    else reservation.release();
  }
  const sonarPR = repeat ? false : triggerSkinSonarPR(skin, requester);
  return {
    ok: true,
    ...(ts ? { ts, channel: alertsChannel } : {}),
    ...(teams ? { teams: true } : {}),
    ...(teamsWanted && !teamsOnly ? { teamsFailed: true } : {}),
    ...(session ? { sessionUrl: session.url } : {}),
    ...(repeat ? { grouped: true } : {}),
    ...(sonarPR ? { sonarPR: true } : {}),
  };
}

/**
 * Post a human-style bug report to the On-Call bugs channel.
 * Accepts either a canned scenario id or free-form text. With `threadTs` the
 * ticket is filed as a sub-ticket in that parent ticket's thread; `ticketId`
 * is shown in the header the way a support tool labels a case.
 */
async function postOncallBugReport({ text, reporter, severity, productArea, devinEmail, supportCenter, submittedFrom, threadTs, ticketId, parentTicketId }) {
  const { token, bugsChannel } = resolveOncallEnv();

  const body = text;
  if (!body) {
    return { ok: false, error: 'No bug report text' };
  }

  if (!token || !bugsChannel) {
    logger.warn('On-Call bugs channel not configured — skipping bug report post');
    return {
      ok: false,
      skipped: true,
      error: 'SLACK_ONCALL_BUGS_CHANNEL_ID or bot token not configured',
    };
  }

  const triggeredBy = await resolveTriggeredBy(token, devinEmail);
  let message = [
    body,
    triggeredBy ? `Triggered by: ${triggeredBy}` : null,
    submittedFrom ? `Submitted from: ${submittedFrom}` : null,
  ].filter((l) => l !== null).join('\n');
  let blocks = null;
  if (reporter || severity || productArea) {
    const reportedBy = reporter && (reporter.name || reporter.email)
      ? [reporter.name, reporter.email && `<${reporter.email}>`].filter(Boolean).join(' ')
      : null;
    const centerName = supportCenter || 'Acme Support Center';
    const centerSlug = centerName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const label = ticketId ? ` ${ticketId}` : '';
    const heading = threadTs
      ? `:page_facing_up: Sub-ticket${label} — ${centerName}`
      : `:inbox_tray: New support ticket${label} — ${centerName}`;
    message = [
      heading,
      parentTicketId ? `Parent ticket: ${parentTicketId}` : null,
      reportedBy ? `Reported by: ${reportedBy}` : null,
      productArea ? `Product area: ${productArea}` : null,
      severity ? `Severity: ${severity}` : null,
      triggeredBy ? `Triggered by: ${triggeredBy}` : null,
      '',
      body,
      submittedFrom ? `Submitted from: ${submittedFrom}` : null,
    ].filter((l) => l !== null).join('\n');
    blocks = [
      headerBlock(heading),
      ...fieldPairs([
        parentTicketId ? ['Parent ticket', parentTicketId] : null,
        reportedBy ? ['Reported by', reportedBy] : null,
        productArea ? ['Product area', productArea] : null,
        severity ? ['Severity', severity] : null,
      ]),
      mrkdwnSection(body),
      contextBlock(centerSlug, triggeredBy, submittedFrom),
    ];
  }

  const ts = threadTs
    ? await postThreadReply(token, bugsChannel, threadTs, message, blocks)
    : await postMessage(token, bugsChannel, message, blocks);
  logger.info('On-Call bug report posted', {
    channel: bugsChannel,
    ts,
    threadTs: threadTs || null,
    ticketId: ticketId || null,
  });
  return {
    ok: true,
    ts,
    channel: bugsChannel,
  };
}

/**
 * Infra-style (SRE) incidents: each activates one of the app's built-in
 * incident scenarios (so the degradation is genuinely observable in latency,
 * logs, and error rates), posts a Datadog-monitor-style alert card to the
 * alerts channel, and auto-reverts to healthy after a window so the regular
 * demos are unaffected.
 */
function envNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const INFRA_WINDOW_MS = envNumber(
  process.env.ONCALL_INFRA_WINDOW_MS || process.env.ONCALL_LATENCY_WINDOW_MS,
  10 * 60 * 1000,
);

/**
 * Per-run degradation registry: each activation is scoped to its run ref, so
 * only requests carrying that run's oncall_run cookie see the symptoms.
 * Concurrent runs are fully independent — nothing here touches the global
 * scenario slot used by the admin endpoint.
 */
const scopedInfra = new Map();

/**
 * Bounded, reversible memory-growth mode for the memory-leak incident.
 * Holds real allocated buffers so the process RSS genuinely climbs in
 * Datadog, but is strictly capped (ONCALL_MEMLEAK_CAP_MB, default 150MB)
 * well below the container limit and freed when the window ends.
 */
const MEMLEAK_CAP_MB = Math.min(envNumber(process.env.ONCALL_MEMLEAK_CAP_MB, 150), 300);
const MEMLEAK_CHUNK_MB = 8;
let memLeakChunks = [];
let memLeakInterval = null;

function startMemoryGrowth(windowMs) {
  stopMemoryGrowth();
  const steps = Math.max(1, Math.floor(MEMLEAK_CAP_MB / MEMLEAK_CHUNK_MB));
  const intervalMs = Math.max(2000, Math.floor(windowMs / (steps + 1)));
  memLeakInterval = setInterval(() => {
    if (memLeakChunks.length >= steps) {
      clearInterval(memLeakInterval);
      memLeakInterval = null;
      return;
    }
    // fill(1) forces the OS to actually commit the pages so RSS rises
    memLeakChunks.push(Buffer.alloc(MEMLEAK_CHUNK_MB * 1024 * 1024, 1));
    logger.warn('Simulated memory growth', {
      heldMB: memLeakChunks.length * MEMLEAK_CHUNK_MB,
      capMB: MEMLEAK_CAP_MB,
      rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
  }, intervalMs);
  if (memLeakInterval.unref) memLeakInterval.unref();
}

/**
 * A browser carries a single oncall_run cookie, so a new trigger replaces
 * the caller's previous run. Revert the old run's degradation so nothing is
 * left silently active with no cookie pointing at it. A prior SEV-1's
 * Datadog incident keeps its own auto-resolve timer.
 */
function supersedePriorRun(newRunRef) {
  const prior = getOncallRunRef();
  if (prior && prior !== newRunRef) {
    revertScopedInfra(prior, 'superseded by a new run from the same browser');
    clearOncallConfigOverride(prior, 'superseded by a new run from the same browser');
  }
}

function revertScopedInfra(runRef, reason) {
  const entry = scopedInfra.get(runRef);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  if (entry.scenario) clearScopedScenario(runRef);
  scopedInfra.delete(runRef);
  clearOncallConfigOverride(runRef, reason);
  // Memory growth is inherently process-wide (RSS); release it only once no
  // other live run still needs it.
  if (entry.memoryGrowth && !Array.from(scopedInfra.values()).some((e) => e.memoryGrowth)) {
    stopMemoryGrowth();
  }
  logger.info('On-Call infra incident state reverted to healthy', { runRef, reason });
}

function stopMemoryGrowth() {
  if (memLeakInterval) clearInterval(memLeakInterval);
  memLeakInterval = null;
  if (memLeakChunks.length > 0) {
    memLeakChunks = [];
    if (global.gc) global.gc();
    logger.info('Simulated memory growth released', {
      rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
  }
}

const INFRA_INCIDENTS = {
  latency: {
    scenario: 'slow-db',
    owner: 'Riley Chen (platform-oncall)',
    build(now) {
      const p95 = (2.1 + Math.random() * 1.2).toFixed(2);
      const baseline = (0.18 + Math.random() * 0.08).toFixed(2);
      return {
        title: ':warning: [Triggered] p95 latency spike — checkout-api endpoints',
        monitor: '`avg(last_5m):p95:trace.express.request{service:checkout-api} > 2` — *Triggered*',
        fields: [
          ['Current p95', `${p95}s (baseline ${baseline}s)`],
          ['Affected endpoints', 'GET /search, POST /checkout'],
        ],
        symptoms: `GET /search and POST /checkout requests are slow; app logs show "Slow search query" and "Slow database query detected" warnings with 1500–3000ms query times. Error rate is normal — this is a latency degradation, not an outage. First: ${new Date(now.getTime() - 6 * 60000).toISOString()} | Last: ${now.toISOString()}`,
        instruction: `Investigate the slow query paths in app/routes/search.js, app/services/search.js, app/routes/checkout.js, and app/services/checkout.js. Repo: ${REPO_URL}`,
      };
    },
  },
  'dependency-timeout': {
    scenario: 'dependency-timeout',
    owner: 'Riley Chen (platform-oncall)',
    build(now) {
      const timeoutPct = (26 + Math.random() * 10).toFixed(1);
      const p99 = (5.0 + Math.random() * 0.4).toFixed(2);
      return {
        title: ':hourglass_flowing_sand: [Triggered] payments-gateway timeouts — POST /checkout degraded',
        monitor: '`sum(last_10m):checkout.dependency_timeout{upstream:payments-gateway}.as_rate() > 0.2` — *Triggered*',
        fields: [
          ['Timeout rate', `${timeoutPct}% of checkout calls timing out against payments-gateway (5s deadline)`],
          ['Current p99 on POST /checkout', `${p99}s`],
          ['Blast radius', 'intermittent — most checkouts succeed, affected users see a spinner then a 504'],
        ],
        symptoms: `App logs show "PaymentGatewayTimeoutError" bursts; upstream payments-gateway p50 looks normal, suggesting a connection-handling or timeout-budget issue on our side rather than a provider outage. First: ${new Date(now.getTime() - 9 * 60000).toISOString()} | Last: ${now.toISOString()}`,
        instruction: `Investigate the timeout handling in app/routes/checkout.js and app/services/checkout.js. Repo: ${REPO_URL}`,
      };
    },
  },
  'memory-leak': {
    scenario: 'healthy',
    memoryGrowth: true,
    owner: 'Riley Chen (platform-oncall)',
    build(now) {
      const baselineRss = Math.round(process.memoryUsage().rss / 1024 / 1024);
      return {
        title: ':chart_with_upwards_trend: [Triggered] memory growth — checkout-api',
        monitor: `\`avg(last_30m):system.mem.rss{service:checkout-api} > ${baselineRss + 50}MB\` — *Triggered*`,
        fields: [
          ['Current RSS', `${baselineRss}MB and climbing steadily (holding pattern expected ~flat)`],
          ['Projected', `+${MEMLEAK_CAP_MB}MB within the hour at current growth rate`],
          ['User impact', 'none yet — latency will creep up as heap pressure grows; OOM restart projected if unaddressed'],
        ],
        symptoms: `RSS climbs monotonically and never plateaus — consistent with an unbounded in-process cache or listener accumulation rather than load. First: ${new Date(now.getTime() - 20 * 60000).toISOString()} | Last: ${now.toISOString()}`,
        instruction: `Investigate in-process caches and per-request allocations that survive the request lifecycle. Repo: ${REPO_URL}`,
      };
    },
  },
  'slo-burn': {
    scenario: 'checkout-regression',
    owner: 'Riley Chen (platform-oncall)',
    build(now) {
      const burn = (12 + Math.random() * 5).toFixed(1);
      const errPct = (46 + Math.random() * 6).toFixed(1);
      return {
        title: ':rotating_light: [SLO] Fast burn — checkout availability error budget',
        monitor: `\`burn_rate(slo:checkout-availability-99.9, window:1h) > 14.4\` — *Fast burn: ${burn}x*`,
        fields: [
          ['SLO', 'checkout availability 99.9% (30d) — monthly error budget exhausted in < 2 days at this rate'],
          ['Error rate', `${errPct}% of POST /checkout requests failing (InventoryReservationError, TypeError)`],
        ],
        symptoms: `Intermittent checkout failures — a mix of inventory reservation conflicts and tax-calculation errors on roughly half of orders; retries succeed sometimes. Budget burn is what tripped this. First: ${new Date(now.getTime() - 32 * 60000).toISOString()} | Last: ${now.toISOString()}`,
        instruction: `Investigate the inventory reservation and tax calculation paths in app/services/checkout.js. Repo: ${REPO_URL}`,
      };
    },
  },
};

/**
 * Activate an infra incident's real degradation (scenario mode and/or memory
 * growth) with the standard auto-revert window. Returns true if any state
 * was activated.
 */
function activateInfraIncident(kind, windowMs = INFRA_WINDOW_MS, runRef) {
  const incident = INFRA_INCIDENTS[kind];
  if (!incident || !runRef) return false;
  if (incident.scenario === 'healthy' && !incident.memoryGrowth) return false;
  revertScopedInfra(runRef, 'superseded by new incident');
  const entry = {
    kind,
    scenario: null,
    memoryGrowth: Boolean(incident.memoryGrowth),
    revertAt: Date.now() + windowMs,
    timer: null,
  };
  if (incident.scenario !== 'healthy') {
    setScopedScenario(runRef, incident.scenario);
    entry.scenario = incident.scenario;
  }
  // Memory growth is process-wide RSS: keep it monotonic across concurrent
  // runs by only starting the allocator when no other live run holds it.
  if (incident.memoryGrowth && !Array.from(scopedInfra.values()).some((e) => e.memoryGrowth)) {
    startMemoryGrowth(windowMs);
  }
  entry.timer = setTimeout(() => {
    revertScopedInfra(runRef, `window elapsed for ${kind}`);
  }, windowMs);
  if (entry.timer.unref) entry.timer.unref();
  scopedInfra.set(runRef, entry);
  return true;
}

async function postOncallInfraIncident(kind = 'latency', options = {}) {
  const incident = INFRA_INCIDENTS[kind];
  if (!incident) {
    return { ok: false, error: `Unknown infra incident: ${kind}` };
  }

  const runRef = makeRunRef();
  const { token, alertsChannel } = resolveOncallEnv();
  if (!token || !alertsChannel) {
    logger.warn('On-Call alerts channel not configured — skipping infra alert');
    return { ok: false, error: 'SLACK_ONCALL_ALERTS_CHANNEL_ID or bot token not configured' };
  }

  supersedePriorRun(runRef);
  activateInfraIncident(kind, INFRA_WINDOW_MS, runRef);

  const triggeredBy = await resolveTriggeredBy(token, options.devinEmail);
  const now = new Date();
  const card = incident.build(now);
  const ownerLine = ownerRotation(incident.owner);
  const text = [
    `${card.title}`,
    `Monitor: ${card.monitor}`,
    ...card.fields.map(([label, value]) => `${label}: ${value}`),
    `Symptoms: ${card.symptoms}`,
    'Service: checkout-api | Env: production',
    `Owner: ${ownerLine}`,
    `Incident Ref: ${runRef}`,
    triggeredBy ? `Triggered by: ${triggeredBy}` : null,
    card.instruction,
  ].filter((l) => l !== null).join('\n');
  const blocks = [
    headerBlock(card.title),
    mrkdwnSection(`*Monitor:* ${card.monitor}`),
    ...fieldPairs([
      ...card.fields,
      ['Env', 'production'],
      ['Service', '`checkout-api`'],
      ['Owner', ownerLine],
      ['Incident Ref', runRef],
      triggeredBy ? ['Triggered by', triggeredBy] : null,
    ]),
    mrkdwnSection(`*Symptoms:* ${card.symptoms}`),
    mrkdwnSection(card.instruction),
    datadogActions(),
    contextBlock('checkout-api', triggeredBy),
  ];

  let ts;
  try {
    ts = await postMessage(token, alertsChannel, text, blocks);
  } catch (error) {
    // Keep observable state consistent with what was announced: if the alert
    // never posted, don't leave the app silently degraded for the full window.
    revertScopedInfra(runRef, 'infra alert post failed');
    throw error;
  }
  logger.info('On-Call infra incident posted', { kind, channel: alertsChannel, ts, runRef, windowMs: INFRA_WINDOW_MS });
  return {
    ok: true,
    ts,
    channel: alertsChannel,
    runRef,
    kind,
    scenario: incident.scenario,
    active: incident.scenario !== 'healthy' || Boolean(incident.memoryGrowth),
    windowMinutes: Math.round(INFRA_WINDOW_MS / 60000),
  };
}

/**
 * Live state for the /oncall page's health strip: current scenario, active
 * infra incident (and time remaining), and process memory.
 */
function getInfraState() {
  // Scoped to the caller: reports the degradation belonging to the run ref
  // on the request's oncall_run cookie (if any), never someone else's run.
  const runRef = getOncallRunRef();
  const entry = runRef ? scopedInfra.get(runRef) : null;
  return {
    scenario: getScenario(),
    runRef: entry ? runRef : null,
    activeKind: entry ? entry.kind : null,
    memoryGrowth: Boolean(entry && entry.memoryGrowth),
    heldMB: memLeakChunks.length * MEMLEAK_CHUNK_MB,
    rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
    msRemaining: entry ? Math.max(0, entry.revertAt - Date.now()) : null,
  };
}

/**
 * Per-run runtime config overrides — the mitigation surface for the on-call
 * demos. A responder registers an override for their run ref (e.g. reverting
 * the compliance screening parameters); only requests scoped to that run see
 * it, and it auto-expires so the app returns to its shipped (degraded)
 * configuration for the next demo. The shipped config itself never changes.
 */
const CONFIG_OVERRIDE_FIELDS = {
  screeningWindowDays: { min: 1, max: 365 },
  // The concurrency ceiling keeps a brute-force parallelism bump from clearing
  // the recovery threshold on its own: at 5, the full 90-day window still
  // screens well above threshold (~2s), so the lookback regression must also
  // be fixed before the incident can confirm recovery.
  screeningConcurrency: { min: 1, max: 5 },
};
const CONFIG_OVERRIDE_TTL_MS = envNumber(process.env.ONCALL_CONFIG_OVERRIDE_TTL_MS, 45 * 60 * 1000);
// Overrides are keyed by caller-supplied run refs, so the registry is capped
// like the other per-run registries; the oldest override is evicted first.
const CONFIG_OVERRIDE_MAX = envNumber(process.env.ONCALL_CONFIG_OVERRIDE_MAX, 50);
const configOverrides = new Map();

function clearOncallConfigOverride(runRef, reason) {
  const entry = configOverrides.get(runRef);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  configOverrides.delete(runRef);
  clearScopedConfig(runRef);
  logger.info('On-Call config override cleared', { runRef, reason });
}

function setOncallConfigOverride(runRef, patch) {
  if (!runRef || !/^[A-Za-z0-9-]+$/.test(runRef)) {
    return { ok: false, error: 'A valid runRef is required' };
  }
  const applied = {};
  for (const [field, value] of Object.entries(patch || {})) {
    if (!Object.prototype.hasOwnProperty.call(CONFIG_OVERRIDE_FIELDS, field)) continue;
    const spec = CONFIG_OVERRIDE_FIELDS[field];
    const n = Number(value);
    if (!Number.isInteger(n) || n < spec.min || n > spec.max) {
      return { ok: false, error: `${field} must be an integer between ${spec.min} and ${spec.max}` };
    }
    applied[field] = n;
  }
  if (Object.keys(applied).length === 0) {
    return { ok: false, error: `No recognized config fields. Supported: ${Object.keys(CONFIG_OVERRIDE_FIELDS).join(', ')}` };
  }

  // The override lives as long as the run it belongs to: an active infra
  // incident's remaining window, or the standard TTL otherwise.
  const infra = scopedInfra.get(runRef);
  const ttlMs = infra
    ? Math.max(60000, infra.revertAt - Date.now())
    : CONFIG_OVERRIDE_TTL_MS;

  const prior = configOverrides.get(runRef);
  if (prior && prior.timer) clearTimeout(prior.timer);
  while (!prior && configOverrides.size >= CONFIG_OVERRIDE_MAX) {
    const keys = Array.from(configOverrides.keys());
    // Prefer evicting overrides whose run has no live incident so an open
    // run's mitigation is only dropped as a last resort.
    const evict = keys.find((k) => !scopedInfra.has(k)) || keys[0];
    clearOncallConfigOverride(evict, 'override registry at capacity');
  }
  setScopedConfig(runRef, applied);
  const timer = setTimeout(() => {
    clearOncallConfigOverride(runRef, 'override TTL elapsed');
  }, ttlMs);
  if (timer.unref) timer.unref();
  configOverrides.set(runRef, {
    fields: { ...((prior && prior.fields) || {}), ...applied },
    timer,
    expiresAt: Date.now() + ttlMs,
  });
  logger.info('On-Call config override set', { runRef, applied, ttlMs });
  return {
    ok: true,
    runRef,
    applied,
    fields: configOverrides.get(runRef).fields,
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
  };
}

/**
 * Effective compliance config for the caller's run (or an explicit runRef):
 * shipped defaults with any live override applied.
 */
function getOncallConfigView(explicitRunRef) {
  const runRef = explicitRunRef || getOncallRunRef();
  const entry = runRef ? configOverrides.get(runRef) : null;
  const override = entry ? entry.fields : (explicitRunRef ? {} : getScopedConfig());
  return {
    runRef: runRef || null,
    defaults: { ...COMPLIANCE_DEFAULTS },
    override,
    effective: { ...COMPLIANCE_DEFAULTS, ...override },
    overrideExpiresAt: entry ? new Date(entry.expiresAt).toISOString() : null,
  };
}

function isPlainObject(value) {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null);
}

module.exports = {
  DEMO_BASE_URL,
  ALERT_SCENARIOS,
  postOncallAlert,
  postOncallBugReport,
  INFRA_INCIDENTS,
  postOncallInfraIncident,
  getInfraState,
  isPlainObject,
  skinRepo,
  buildOncallSessionPrompt,
  setOncallConfigOverride,
  resetSkinAlertMemory,
  SKIN_ALERT_REPEAT_WINDOW_MS,
  getOncallConfigView,
};
