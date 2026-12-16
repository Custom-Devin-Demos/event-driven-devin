/**
 * Lowe's alert path: Grafana alert -> mock "Vanguard" event orchestration ->
 * Microsoft Teams channel and/or the Devin Oncall webhook responder.
 * Synthetic data only. Each target is used only when its env var is set.
 */
const axios = require('axios');
const { createHash, randomUUID } = require('crypto');
const { isTeamsWebhookUrl, postTeamsCard } = require('../teams');

const REPO = 'COG-GTM/event-driven-devin';
const TARGETS = ['teams', 'webhook'];
const SEVERITY_PRIORITY = { critical: 'P1', high: 'P2', warning: 'P3' };

const SCENARIOS = {
  'cart-500s-after-deploy': {
    alertname: 'LowesCheckoutPickup5xxRateHigh',
    severity: 'critical',
    service: 'cart-checkout-api',
    team: 'digital-cart-checkout',
    namespace: 'digital-commerce',
    cluster: 'gke-prod-use1-commerce-02',
    route: '/api/a4c19e72/checkout',
    dashboardUid: 'lowes-cart-checkout',
    dashboardSlug: 'cart-checkout-overview',
    panelId: 12,
    forDuration: '2m',
    expr: 'sum(rate(http_requests_total{service="cart-checkout-api",route="/api/a4c19e72/checkout",fulfillment="pickup",status=~"5.."}[5m])) / sum(rate(http_requests_total{service="cart-checkout-api",route="/api/a4c19e72/checkout",fulfillment="pickup"}[5m])) > 0.05',
    values: { A: 0.412, B: 0.05, C: 1 },
    threshold: '> 5% for 2m',
    valueText: '41.2% of pickup checkouts returning HTTP 500 (threshold 5%)',
    summary: 'Pickup checkout is returning HTTP 500 for carts with a bulky item since the latest cart-checkout-api deploy',
    description: 'POST /api/a4c19e72/checkout fails with PICKUP_QUOTE_FAILED when fulfillment=pickup and the cart holds a bulky item (for example DEMO-FRIDGE). Delivery checkouts and parcel-only pickup are healthy. Elasticsearch shows TypeError: Cannot read properties of undefined (reading \'fee\') raised in quoteCart (app/services/verticals/a4c19e72.js).',
    logQuery: 'service.name:"cart-checkout-api" AND url.path:"/api/a4c19e72/checkout" AND http.response.status_code:500 AND error.type:"TypeError"',
    logSample: 'TypeError: Cannot read properties of undefined (reading \'fee\') at quoteCart (app/services/verticals/a4c19e72.js)',
    extraLabels: { fulfillment: 'pickup', error_code: 'PICKUP_QUOTE_FAILED' },
    codePath: 'app/services/verticals/a4c19e72.js',
  },
  'checkout-latency-p99': {
    alertname: 'LowesCheckoutLatencyP99High',
    severity: 'high',
    service: 'checkout-orchestrator',
    team: 'digital-cart-checkout',
    namespace: 'digital-commerce',
    cluster: 'gke-prod-use1-commerce-02',
    route: '/api/checkout/submit',
    dashboardUid: 'lowes-checkout-latency',
    dashboardSlug: 'checkout-latency',
    panelId: 4,
    forDuration: '5m',
    expr: 'histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{service="checkout-orchestrator",route="/api/checkout/submit"}[5m]))) > 2.5',
    values: { A: 6.84, B: 2.5, C: 1 },
    threshold: '> 2.5s for 5m',
    valueText: 'p99 6.84s (SLO 2.5s), p50 0.41s',
    summary: 'Checkout submit p99 latency is 6.84s against a 2.5s SLO',
    description: 'p99 latency on POST /api/checkout/submit has been above 2.5s for 5 minutes while p50 is normal. Slow requests spend their time in the tax-quote step; Elasticsearch shows sequential tax-service calls per cart line.',
    logQuery: 'service.name:"checkout-orchestrator" AND url.path:"/api/checkout/submit" AND event.duration:>2500000000',
    logSample: 'WARN slow_request route=/api/checkout/submit duration_ms=6841 step=tax_quote lines=14',
    extraLabels: { slo: 'checkout-submit-latency' },
  },
  'inventory-timeouts': {
    alertname: 'LowesInventoryServiceTimeouts',
    severity: 'high',
    service: 'store-inventory-service',
    team: 'supply-chain-inventory',
    namespace: 'store-systems',
    cluster: 'gke-prod-use1-stores-01',
    route: '/v2/inventory/availability',
    dashboardUid: 'lowes-store-inventory',
    dashboardSlug: 'store-inventory-availability',
    panelId: 7,
    forDuration: '3m',
    expr: 'sum(rate(grpc_client_handled_total{grpc_service="inventory.v2.Availability",grpc_code="DeadlineExceeded"}[5m])) / sum(rate(grpc_client_handled_total{grpc_service="inventory.v2.Availability"}[5m])) > 0.02',
    values: { A: 0.187, B: 0.02, C: 1 },
    threshold: '> 2% for 3m',
    valueText: '18.7% of availability lookups timing out (threshold 2%)',
    summary: 'Store inventory availability lookups are timing out for pickup eligibility checks',
    description: 'Availability calls to store-inventory-service exceed the 800 ms deadline. Product pages fall back to "Check store availability" and pickup eligibility is unavailable for stores in the Charlotte market. Elasticsearch shows connection pool exhaustion on the inventory read replica.',
    logQuery: 'service.name:"store-inventory-service" AND (error.message:"DEADLINE_EXCEEDED" OR error.message:"connection pool exhausted")',
    logSample: 'ERROR availability lookup failed store=0595 sku=1000379345 error=DEADLINE_EXCEEDED deadline_ms=800 pool_waiting=64',
    extraLabels: { market: 'charlotte', dependency: 'inventory-read-replica' },
  },
  'payment-gateway-errors': {
    alertname: 'LowesPaymentGatewayErrorRateHigh',
    severity: 'critical',
    service: 'payment-gateway-adapter',
    team: 'payments-platform',
    namespace: 'payments',
    cluster: 'gke-prod-use1-payments-01',
    route: '/v1/payments/authorize',
    dashboardUid: 'lowes-payments-auth',
    dashboardSlug: 'payment-authorizations',
    panelId: 3,
    forDuration: '2m',
    expr: 'sum(rate(payment_authorizations_total{service="payment-gateway-adapter",outcome="gateway_error"}[5m])) / sum(rate(payment_authorizations_total{service="payment-gateway-adapter"}[5m])) > 0.03',
    values: { A: 0.126, B: 0.03, C: 1 },
    threshold: '> 3% for 2m',
    valueText: '12.6% of card authorizations failing with gateway errors (threshold 3%)',
    summary: 'Card authorizations are failing with gateway errors at 12.6%',
    description: 'payment-gateway-adapter is receiving HTTP 502/504 from the acquirer endpoint for card authorizations. Declines are normal; failures are transport errors. Elasticsearch shows TLS handshake timeouts after the 02:00 certificate bundle rotation.',
    logQuery: 'service.name:"payment-gateway-adapter" AND event.outcome:"failure" AND error.type:"GatewayTransportError"',
    logSample: 'ERROR authorize failed outcome=gateway_error upstream_status=504 error="tls: handshake timeout" acquirer=primary',
    extraLabels: { dependency: 'acquirer-primary', pci_scope: 'true' },
  },
  'search-degraded': {
    alertname: 'LowesProductSearchDegraded',
    severity: 'warning',
    service: 'product-search-api',
    team: 'digital-search-discovery',
    namespace: 'digital-commerce',
    cluster: 'gke-prod-use1-commerce-02',
    route: '/api/search',
    dashboardUid: 'lowes-product-search',
    dashboardSlug: 'product-search-health',
    panelId: 9,
    forDuration: '10m',
    expr: 'sum(rate(search_requests_total{service="product-search-api",result="zero_results"}[10m])) / sum(rate(search_requests_total{service="product-search-api"}[10m])) > 0.15',
    values: { A: 0.342, B: 0.15, C: 1 },
    threshold: '> 15% for 10m',
    valueText: '34.2% of searches returning zero results (baseline 6%), p95 1.9s',
    summary: 'Product search is degraded: zero-result rate 34.2% and p95 latency 1.9s',
    description: 'product-search-api is serving partial results. Two of six Elasticsearch data nodes in the catalog cluster left the cluster and 14 shards are unassigned, so queries hit timeouts and return empty or partial result sets.',
    logQuery: 'service.name:"product-search-api" AND (message:"partial results" OR error.type:"search_phase_execution_exception")',
    logSample: 'WARN search partial results index=catalog-v42 failed_shards=14 total_shards=48 took_ms=1911',
    extraLabels: { dependency: 'elasticsearch-catalog', es_cluster_status: 'yellow' },
  },
};

function grafanaBase() {
  return (process.env.VANGUARD_GRAFANA_BASE_URL || 'https://grafana.lowes-demo.example').replace(/\/+$/, '');
}

function kibanaBase() {
  return (process.env.VANGUARD_KIBANA_BASE_URL || 'https://kibana.lowes-demo.example').replace(/\/+$/, '');
}

function getScenario(name) {
  if (!Object.prototype.hasOwnProperty.call(SCENARIOS, name)) {
    throw new Error(`Unknown scenario "${name}". Choose one of: ${Object.keys(SCENARIOS).join(', ')}`);
  }
  return SCENARIOS[name];
}

/** Grafana Alerting webhook contact-point body (Alertmanager-compatible, version "1"). */
function buildGrafanaAlert(scenarioName, { now = new Date(), env = 'prod', extraLabels = {}, extraAnnotations = {} } = {}) {
  const s = getScenario(scenarioName);
  const base = grafanaBase();
  const ruleUid = createHash('sha256').update(s.alertname).digest('hex').slice(0, 14);
  const labels = {
    alertname: s.alertname,
    grafana_folder: 'Lowes Digital / Production',
    severity: s.severity,
    service: s.service,
    env,
    team: s.team,
    namespace: s.namespace,
    cluster: s.cluster,
    route: s.route,
    scenario: scenarioName,
    ...s.extraLabels,
    ...extraLabels,
  };
  const dashboardURL = `${base}/d/${s.dashboardUid}/${s.dashboardSlug}?orgId=1&var-env=${encodeURIComponent(env)}&var-service=${encodeURIComponent(s.service)}`;
  const logsURL = `${kibanaBase()}/app/discover#/?_a=(query:(language:lucene,query:'${encodeURIComponent(s.logQuery)}'))`;
  const annotations = {
    summary: s.summary,
    description: s.description,
    runbook_url: `https://runbooks.lowes-demo.example/${s.service}/${s.alertname}`,
    expr: s.expr,
    threshold: s.threshold,
    value: s.valueText,
    elasticsearch_index: `logs-${s.service}-${env}-*`,
    elasticsearch_query: s.logQuery,
    elasticsearch_url: logsURL,
    log_sample: s.logSample,
    ...(s.codePath ? { repository: REPO, code_path: s.codePath } : {}),
    ...extraAnnotations,
  };
  const startsAt = new Date(now.getTime() - 3 * 60_000).toISOString();
  const valueString = Object.entries(s.values)
    .map(([ref, value]) => `[ var='${ref}' labels={service=${s.service}} value=${value} ]`).join(', ');
  const alert = {
    status: 'firing',
    labels,
    annotations,
    startsAt,
    endsAt: '0001-01-01T00:00:00Z',
    generatorURL: `${base}/alerting/grafana/${ruleUid}/view?orgId=1`,
    fingerprint: createHash('sha256').update(JSON.stringify(labels)).digest('hex').slice(0, 16),
    silenceURL: `${base}/alerting/silence/new?alertmanager=grafana&matcher=alertname%3D${s.alertname}&orgId=1`,
    dashboardURL,
    panelURL: `${dashboardURL}&viewPanel=${s.panelId}`,
    values: s.values,
    valueString,
  };
  const groupLabels = { alertname: s.alertname, grafana_folder: labels.grafana_folder };
  return {
    receiver: 'vanguard-event-orchestration',
    status: 'firing',
    orgId: 1,
    alerts: [alert],
    groupLabels,
    commonLabels: labels,
    commonAnnotations: annotations,
    externalURL: `${base}/`,
    version: '1',
    groupKey: `{}/{env="${env}"}:{alertname="${s.alertname}", grafana_folder="${labels.grafana_folder}"}`,
    truncatedAlerts: 0,
    title: `[FIRING:1] ${s.alertname} ${labels.grafana_folder} (${s.service} ${env} ${s.severity})`,
    state: 'alerting',
    message: `**Firing**\n\nValue: ${valueString}\nLabels:\n${Object.entries(labels).map(([k, v]) => ` - ${k} = ${v}`).join('\n')}\nAnnotations:\n - summary = ${s.summary}\nSource: ${alert.generatorURL}\nDashboard: ${dashboardURL}\n`,
  };
}

/** Vanguard routing step: wrap the Grafana alert in the orchestration envelope sent downstream. */
function buildVanguardEvent(grafanaAlert, { eventId = randomUUID(), now = new Date() } = {}) {
  const alert = grafanaAlert.alerts[0];
  const { labels, annotations } = alert;
  return {
    source: 'vanguard',
    version: '1.0',
    event_id: eventId,
    event_type: 'alert.firing',
    received_at: now.toISOString(),
    correlation_key: `${labels.alertname}:${labels.service}:${labels.env}`,
    origin: { system: 'grafana', receiver: grafanaAlert.receiver, external_url: grafanaAlert.externalURL },
    routing: {
      policy: `lowes-digital/${labels.team}`,
      matched_on: { team: labels.team, severity: labels.severity, env: labels.env },
      priority: SEVERITY_PRIORITY[labels.severity] || 'P3',
      destinations: ['goalert', 'teams', 'email', 'remedy', 'devin-oncall'],
    },
    summary: {
      title: grafanaAlert.title,
      alertname: labels.alertname,
      service: labels.service,
      env: labels.env,
      severity: labels.severity,
      status: alert.status,
      description: annotations.summary,
      value: annotations.value,
      started_at: alert.startsAt,
      dashboard_url: alert.dashboardURL,
      generator_url: alert.generatorURL,
      logs_url: annotations.elasticsearch_url,
    },
    grafana: grafanaAlert,
  };
}

function buildVanguardTeamsCard(event) {
  const alert = event.grafana.alerts[0];
  const { labels, annotations } = alert;
  const critical = labels.severity === 'critical';
  const facts = [
    ['Alert rule', labels.alertname], ['Service', labels.service], ['Environment', labels.env],
    ['Severity', `${labels.severity} (${event.routing.priority})`], ['Value', annotations.value],
    ['Threshold', annotations.threshold], ['Team', labels.team], ['Cluster', `${labels.cluster} / ${labels.namespace}`],
    ['Started', alert.startsAt], ['Routed by', `Vanguard · ${event.routing.policy}`],
  ].map(([title, value]) => ({ title, value: String(value) }));
  const heading = (text) => ({ type: 'TextBlock', text, weight: 'Bolder', spacing: 'Medium', wrap: true });
  const mono = (text) => ({ type: 'TextBlock', text, fontType: 'Monospace', wrap: true, spacing: 'Small' });
  return {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: '1.4',
    msteams: { width: 'Full' },
    body: [
      { type: 'TextBlock', text: `${critical ? '\u{1F534}' : '\u{1F7E0}'} ${event.grafana.title}`, weight: 'Bolder', size: 'Medium', color: critical ? 'Attention' : 'Warning', wrap: true },
      { type: 'TextBlock', text: annotations.summary, wrap: true, spacing: 'Small' },
      { type: 'FactSet', facts },
      heading('Description'),
      { type: 'TextBlock', text: annotations.description, wrap: true, spacing: 'Small' },
      heading('PromQL'),
      mono(annotations.expr),
      heading('Values'),
      mono(alert.valueString),
      heading('Labels'),
      mono(Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(', ')),
      heading(`Elasticsearch (${annotations.elasticsearch_index})`),
      mono(annotations.elasticsearch_query),
      mono(annotations.log_sample),
      { type: 'TextBlock', text: `Grafana Alerting → Vanguard · event ${event.event_id} · ${event.correlation_key}`, size: 'Small', isSubtle: true, wrap: true, spacing: 'Medium' },
    ],
    actions: [
      { type: 'Action.OpenUrl', title: 'Grafana dashboard', url: alert.dashboardURL },
      { type: 'Action.OpenUrl', title: 'View alert rule', url: alert.generatorURL },
      { type: 'Action.OpenUrl', title: 'Logs in Kibana', url: annotations.elasticsearch_url },
      { type: 'Action.OpenUrl', title: 'Runbook', url: annotations.runbook_url },
      { type: 'Action.OpenUrl', title: 'Silence', url: alert.silenceURL },
    ],
  };
}

function isDevinWebhookUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

function targetStatus(env = process.env, teamsWebhookUrl = env.VANGUARD_TEAMS_WEBHOOK_URL) {
  const status = {};
  if (!teamsWebhookUrl) status.teams = { enabled: false, reason: 'VANGUARD_TEAMS_WEBHOOK_URL not set' };
  else if (!isTeamsWebhookUrl(teamsWebhookUrl)) status.teams = { enabled: false, reason: 'VANGUARD_TEAMS_WEBHOOK_URL is not a Teams Workflows webhook URL' };
  else status.teams = { enabled: true };
  if (!env.VANGUARD_DEVIN_WEBHOOK_URL) status.webhook = { enabled: false, reason: 'VANGUARD_DEVIN_WEBHOOK_URL not set' };
  else if (!isDevinWebhookUrl(env.VANGUARD_DEVIN_WEBHOOK_URL)) status.webhook = { enabled: false, reason: 'VANGUARD_DEVIN_WEBHOOK_URL must be an https URL (http is allowed for loopback only)' };
  else if (!env.VANGUARD_DEVIN_WEBHOOK_SECRET) status.webhook = { enabled: false, reason: 'VANGUARD_DEVIN_WEBHOOK_SECRET not set' };
  else status.webhook = { enabled: true };
  return status;
}

function failure(error) {
  return { sent: false, error: error.response ? `HTTP ${error.response.status}` : (error.code || error.name || 'request failed') };
}

/**
 * Deliver one Vanguard event. Targets that are not requested or not configured
 * are skipped; one target failing never blocks the other.
 */
async function routeThroughVanguard(grafanaAlert, {
  targets = TARGETS, dryRun = false, eventId, teamsWebhookUrl = process.env.VANGUARD_TEAMS_WEBHOOK_URL,
} = {}) {
  const event = buildVanguardEvent(grafanaAlert, { eventId });
  const idempotencyKey = `vanguard-${event.event_id}`;
  const status = targetStatus(process.env, teamsWebhookUrl);
  const results = {};
  for (const target of TARGETS) {
    if (!targets.includes(target)) continue;
    if (!status[target].enabled) results[target] = { sent: false, skipped: true, reason: status[target].reason };
    else if (dryRun) results[target] = { sent: false, skipped: true, reason: 'dry-run' };
  }
  const sends = [];
  if (targets.includes('teams') && !results.teams) {
    sends.push(postTeamsCard(teamsWebhookUrl, buildVanguardTeamsCard(event))
      .then((httpStatus) => { results.teams = { sent: true, status: httpStatus }; })
      .catch((error) => { results.teams = failure(error); }));
  }
  if (targets.includes('webhook') && !results.webhook) {
    sends.push(axios.post(process.env.VANGUARD_DEVIN_WEBHOOK_URL, event, {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.VANGUARD_DEVIN_WEBHOOK_SECRET}`,
        'Idempotency-Key': idempotencyKey,
        'User-Agent': 'Vanguard-Webhook/1.0 (lowes-demo)',
      },
      timeout: 10000,
      maxRedirects: 0,
    })
      .then((response) => { results.webhook = { sent: true, status: response.status }; })
      .catch((error) => { results.webhook = failure(error); }));
  }
  await Promise.all(sends);
  return { eventId: event.event_id, idempotencyKey, scenario: grafanaAlert.commonLabels.scenario, results, event };
}

let nextCheckoutAlertAt = 0;
const CHECKOUT_COOLDOWN_MS = 60_000;

/**
 * Teams webhook for a checkout failure in Devin Oncall mode. Without a Vanguard
 * webhook the hosted app reuses the /oncall demo's Teams delivery, so the card
 * lands where the On-Call responder already listens. Local, test and CI runs
 * never borrow it.
 */
function checkoutTeamsWebhookUrl(env = process.env) {
  if (env.VANGUARD_TEAMS_WEBHOOK_URL) return env.VANGUARD_TEAMS_WEBHOOK_URL;
  return env.NODE_ENV === 'production' && !env.CI ? env.ONCALL_TEAMS_WEBHOOK_URL : undefined;
}

/**
 * Called when the real cart checkout fails in Devin Oncall mode: fires the cart
 * scenario with the observed error. Always returns the card and event it built,
 * so the presenter panel can preview them even when nothing is sent.
 */
async function reportCheckoutFailureToVanguard(error, input = {}) {
  const alert = buildGrafanaAlert('cart-500s-after-deploy', {
    extraLabels: { ...(typeof input.store === 'string' ? { store: input.store.slice(0, 64) } : {}) },
    extraAnnotations: { log_sample: `${error.name}: ${error.message} at quoteCart (app/services/verticals/a4c19e72.js)` },
  });
  const teamsWebhookUrl = checkoutTeamsWebhookUrl();
  const status = targetStatus(process.env, teamsWebhookUrl);
  const now = Date.now();
  let skip = null;
  if (!status.teams.enabled && !status.webhook.enabled) skip = { reason: 'no-vanguard-target-configured' };
  else if (process.env.LOWES_DEMO_DRY_RUN === 'true') skip = { reason: 'explicit-dry-run' };
  else if (now < nextCheckoutAlertAt) skip = { reason: 'cooldown', retryAfterMs: nextCheckoutAlertAt - now };
  if (skip) {
    const event = buildVanguardEvent(alert);
    return { sent: false, skipped: true, ...skip, card: buildVanguardTeamsCard(event), event };
  }
  nextCheckoutAlertAt = now + CHECKOUT_COOLDOWN_MS;
  const { eventId, idempotencyKey, results, event } = await routeThroughVanguard(alert, { teamsWebhookUrl });
  return { sent: Object.values(results).some((r) => r.sent), eventId, idempotencyKey, results, card: buildVanguardTeamsCard(event), event };
}

module.exports = {
  SCENARIOS, TARGETS, buildGrafanaAlert, buildVanguardEvent, buildVanguardTeamsCard,
  routeThroughVanguard, reportCheckoutFailureToVanguard, targetStatus, isDevinWebhookUrl, checkoutTeamsWebhookUrl,
};
