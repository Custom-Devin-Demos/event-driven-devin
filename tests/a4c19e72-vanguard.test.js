jest.mock('axios');
const axios = require('axios');
const express = require('express');
jest.mock('../app/services/slack', () => ({ postAlertToSlack: jest.fn(), postBugReportToTriage: jest.fn(), postDevinSessionLink: jest.fn() }));
jest.mock('../app/services/devin-api', () => ({ createDevinSession: jest.fn() }));
jest.mock('../app/services/sonar-pr-trigger', () => ({ scheduleVulnerablePR: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn(), isEnabled: jest.fn(() => false) } }));
const vanguard = require('../app/services/verticals/a4c19e72-vanguard');
const { main } = require('../scripts/fire-lowes-vanguard-alert');
const router = require('../app/routes/verticals/a4c19e72');
const { alertDestinationFromCookie, runWithAlertDestination } = require('../app/services/alert-destination');

const TEAMS_URL = 'https://prod-00.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=test';
const DEVIN_URL = 'https://oncall.example.test/webhooks/vanguard';
const SECRET = 'test-secret-value';
const keys = ['NODE_ENV', 'CI', 'LOWES_DEMO_DRY_RUN', 'LOWES_TEAMS_WEBHOOK_URL', 'VANGUARD_TEAMS_WEBHOOK_URL', 'VANGUARD_DEVIN_WEBHOOK_URL', 'VANGUARD_DEVIN_WEBHOOK_SECRET', 'VANGUARD_GRAFANA_BASE_URL', 'VANGUARD_KIBANA_BASE_URL', 'ONCALL_TEAMS_WEBHOOK_URL'];
const original = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
let testTime = Date.now();
beforeEach(() => {
  jest.clearAllMocks();
  keys.forEach((k) => delete process.env[k]);
  axios.post.mockResolvedValue({ status: 202 });
  testTime += 60_001;
  jest.spyOn(Date, 'now').mockReturnValue(testTime);
});
afterAll(() => {
  jest.restoreAllMocks();
  keys.forEach((k) => { if (original[k] === undefined) delete process.env[k]; else process.env[k] = original[k]; });
});

const out = () => ({ log: jest.fn(), error: jest.fn() });
const pickupCart = { items: [{ sku: 'DEMO-FRIDGE', qty: 1 }, { sku: 'DEMO-BATTERY', qty: 1 }], fulfillment: 'pickup', store: 'Central Charlotte' };

async function withServer(run) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => runWithAlertDestination(alertDestinationFromCookie(req.headers.cookie), next));
  app.use(router);
  const server = app.listen(0);
  try { return await run(`http://127.0.0.1:${server.address().port}`); } finally { await new Promise((resolve) => server.close(resolve)); }
}
const checkout = (base, body, cookie) => fetch(`${base}/api/a4c19e72/checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });

test('offers five distinct named scenarios', () => {
  const names = Object.keys(vanguard.SCENARIOS);
  expect(names).toEqual(['cart-500s-after-deploy', 'checkout-latency-p99', 'inventory-timeouts', 'payment-gateway-errors', 'search-degraded']);
  expect(new Set(names.map((n) => vanguard.SCENARIOS[n].alertname)).size).toBe(5);
  expect(new Set(names.map((n) => vanguard.SCENARIOS[n].service)).size).toBe(5);
  expect(() => vanguard.buildGrafanaAlert('nope')).toThrow('Unknown scenario');
  expect(() => vanguard.buildGrafanaAlert('constructor')).toThrow('Unknown scenario');
});

test.each(Object.keys(vanguard.SCENARIOS))('%s is a Grafana/Prometheus-shaped alert with Elasticsearch references', (name) => {
  const payload = vanguard.buildGrafanaAlert(name);
  expect(payload).toMatchObject({ receiver: 'vanguard-event-orchestration', status: 'firing', version: '1', state: 'alerting', truncatedAlerts: 0 });
  expect(payload.alerts).toHaveLength(1);
  const [alert] = payload.alerts;
  expect(alert.labels).toMatchObject({ alertname: vanguard.SCENARIOS[name].alertname, env: 'prod', scenario: name });
  for (const label of ['severity', 'service', 'team', 'namespace', 'cluster']) expect(alert.labels[label]).toBeTruthy();
  for (const key of ['summary', 'description', 'runbook_url', 'expr', 'elasticsearch_index', 'elasticsearch_query', 'elasticsearch_url', 'log_sample']) expect(alert.annotations[key]).toBeTruthy();
  expect(alert.annotations.expr).toMatch(/rate\(/);
  expect(alert.generatorURL).toMatch(/^https:\/\/grafana\.lowes-demo\.example\/alerting\//);
  expect(alert.dashboardURL).toMatch(/^https:\/\/grafana\.lowes-demo\.example\/d\//);
  expect(alert.panelURL).toContain('viewPanel=');
  expect(alert.values.A).toBeGreaterThan(alert.values.B);
  expect(alert.valueString).toContain("var='A'");
  expect(alert.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  expect(payload.commonLabels).toEqual(alert.labels);
  expect(JSON.stringify(payload)).not.toMatch(/datadog|sentry/i);
});

test('the cart scenario points at the seeded quoteCart defect', () => {
  const { annotations, labels } = vanguard.buildGrafanaAlert('cart-500s-after-deploy').alerts[0];
  expect(labels).toMatchObject({ route: '/api/a4c19e72/checkout', fulfillment: 'pickup', error_code: 'PICKUP_QUOTE_FAILED', severity: 'critical' });
  expect(annotations).toMatchObject({ repository: 'COG-GTM/event-driven-devin', code_path: 'app/services/verticals/a4c19e72.js' });
  expect(annotations.log_sample).toContain("reading 'fee'");
});

test('no target configured: nothing is sent', async () => {
  const result = await vanguard.routeThroughVanguard(vanguard.buildGrafanaAlert('search-degraded'));
  expect(axios.post).not.toHaveBeenCalled();
  expect(result.results).toEqual({
    teams: { sent: false, skipped: true, reason: 'VANGUARD_TEAMS_WEBHOOK_URL not set' },
    webhook: { sent: false, skipped: true, reason: 'VANGUARD_DEVIN_WEBHOOK_URL not set' },
  });
});

test('webhook target posts the Vanguard event with bearer auth and a unique idempotency key', async () => {
  process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
  process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
  const alert = vanguard.buildGrafanaAlert('payment-gateway-errors');
  const first = await vanguard.routeThroughVanguard(alert);
  const second = await vanguard.routeThroughVanguard(alert);
  expect(axios.post).toHaveBeenCalledTimes(2);
  const [url, body, options] = axios.post.mock.calls[0];
  expect(url).toBe(DEVIN_URL);
  expect(options.headers).toMatchObject({ 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}`, 'Idempotency-Key': first.idempotencyKey });
  expect(options.maxRedirects).toBe(0);
  expect(first.idempotencyKey).toMatch(/^vanguard-[0-9a-f-]{36}$/);
  expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  expect(body).toMatchObject({ source: 'vanguard', event_type: 'alert.firing', event_id: first.eventId, routing: { priority: 'P1' }, grafana: alert });
  expect(JSON.stringify(body)).not.toContain(SECRET);
  expect(first.results).toEqual({ teams: expect.objectContaining({ skipped: true }), webhook: { sent: true, status: 202 } });
});

test('webhook target is skipped without a secret or with a non-https URL', async () => {
  process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
  expect(vanguard.targetStatus().webhook).toEqual({ enabled: false, reason: 'VANGUARD_DEVIN_WEBHOOK_SECRET not set' });
  process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
  process.env.VANGUARD_DEVIN_WEBHOOK_URL = 'http://oncall.example.test/hook';
  expect(vanguard.targetStatus().webhook.enabled).toBe(false);
  await vanguard.routeThroughVanguard(vanguard.buildGrafanaAlert('search-degraded'));
  expect(axios.post).not.toHaveBeenCalled();
});

test('teams target posts an Adaptive Card that reads like a Grafana alert', async () => {
  process.env.VANGUARD_TEAMS_WEBHOOK_URL = TEAMS_URL;
  const result = await vanguard.routeThroughVanguard(vanguard.buildGrafanaAlert('checkout-latency-p99'));
  expect(axios.post).toHaveBeenCalledTimes(1);
  const [url, body, options] = axios.post.mock.calls[0];
  expect(url).toBe(TEAMS_URL);
  expect(options.headers.Authorization).toBeUndefined();
  expect(body.type).toBe('message');
  const card = body.attachments[0].content;
  expect(body.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
  expect(card.body[0].text).toContain('[FIRING:1] LowesCheckoutLatencyP99High');
  const facts = Object.fromEntries(card.body.find((b) => b.type === 'FactSet').facts.map((f) => [f.title, f.value]));
  expect(facts).toMatchObject({ 'Alert rule': 'LowesCheckoutLatencyP99High', Service: 'checkout-orchestrator', Environment: 'prod', Severity: 'high (P2)', Value: 'p99 6.84s (SLO 2.5s), p50 0.41s' });
  const text = JSON.stringify(card);
  expect(text).toContain('histogram_quantile(0.99');
  expect(text).toContain('alertname=LowesCheckoutLatencyP99High');
  expect(text).toContain('service.name:');
  expect(card.actions.map((a) => a.title)).toEqual(['Grafana dashboard', 'View alert rule', 'Logs in Kibana', 'Runbook', 'Silence']);
  expect(card.actions[0].url).toContain('/d/lowes-checkout-latency/');
  expect(body.text).toContain('LowesCheckoutLatencyP99High');
  expect(result.results.teams).toEqual({ sent: true, status: 202 });
});

test('a rejected Teams URL is never posted to, and one failing target does not block the other', async () => {
  process.env.VANGUARD_TEAMS_WEBHOOK_URL = 'https://example.com/not-teams';
  expect(vanguard.targetStatus().teams.enabled).toBe(false);
  process.env.VANGUARD_TEAMS_WEBHOOK_URL = TEAMS_URL;
  process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
  process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
  axios.post.mockImplementation((url) => (url === TEAMS_URL ? Promise.reject(Object.assign(new Error(`boom ${TEAMS_URL}`), { response: { status: 500 } })) : Promise.resolve({ status: 200 })));
  const { results } = await vanguard.routeThroughVanguard(vanguard.buildGrafanaAlert('inventory-timeouts'));
  expect(results).toEqual({ teams: { sent: false, error: 'HTTP 500' }, webhook: { sent: true, status: 200 } });
});

test('real pickup checkout failure routes the cart alert through Vanguard by default, without the responder card', async () => {
  process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
  process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
  await withServer(async (base) => {
    const response = await checkout(base, pickupCart);
    expect(response.status).toBe(500);
    const data = await response.json();
    expect(data.code).toBe('PICKUP_QUOTE_FAILED');
    expect(data.mode).toBe('oncall');
    expect(data.alert).toBeUndefined();
    expect(data.vanguard).toMatchObject({ sent: true, results: { webhook: { sent: true, status: 202 } } });
    expect(JSON.stringify(data)).not.toContain(SECRET);
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, body, options] = axios.post.mock.calls[0];
    expect(url).toBe(DEVIN_URL);
    expect(options.headers['Idempotency-Key']).toBe(data.vanguard.idempotencyKey);
    expect(body.grafana.alerts[0].labels).toMatchObject({ alertname: 'LowesCheckoutPickup5xxRateHigh', store: 'Central Charlotte' });
    expect(body.grafana.alerts[0].annotations.log_sample).toContain("TypeError: Cannot read properties of undefined (reading 'fee')");

    const again = await (await checkout(base, pickupCart)).json();
    expect(again.vanguard).toMatchObject({ sent: false, skipped: true, reason: 'cooldown' });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });
});

test('checkout sends nothing to Vanguard when unconfigured, in dry-run, on success or on invalid carts', async () => {
  await withServer(async (base) => {
    expect((await (await checkout(base, pickupCart)).json()).vanguard).toMatchObject({ sent: false, skipped: true, reason: 'no-vanguard-target-configured', card: { type: 'AdaptiveCard' }, event: { source: 'vanguard' } });
    process.env.VANGUARD_TEAMS_WEBHOOK_URL = TEAMS_URL;
    process.env.LOWES_DEMO_DRY_RUN = 'true';
    expect((await (await checkout(base, pickupCart)).json()).vanguard).toMatchObject({ sent: false, skipped: true, reason: 'explicit-dry-run' });
    delete process.env.LOWES_DEMO_DRY_RUN;
    expect((await (await checkout(base, { ...pickupCart, fulfillment: 'delivery' })).json()).vanguard).toBeUndefined();
    expect((await (await checkout(base, { items: [] })).json()).vanguard).toBeUndefined();
    expect(axios.post).not.toHaveBeenCalled();
  });
});

describe('demo mode selection', () => {
  const mode = require('../app/services/verticals/a4c19e72-mode');
  const ONCALL_TEAMS_URL = 'https://oncall.webhook.office.com/workflows/oncall';
  const LOWES_TEAMS_URL = 'https://demo.webhook.office.com/workflows/lowes';
  const live = () => {
    process.env.NODE_ENV = 'production';
    process.env.LOWES_TEAMS_WEBHOOK_URL = LOWES_TEAMS_URL;
    process.env.ONCALL_TEAMS_WEBHOOK_URL = ONCALL_TEAMS_URL;
    process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
    process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
  };

  test('defaults to Devin Oncall and only accepts the two known modes', () => {
    expect(mode.DEFAULT_DEMO_MODE).toBe('oncall');
    expect(mode.demoModeFromCookie('alert_destination=teams; lowes_demo_mode=responder')).toBe('responder');
    expect(mode.demoModeFromCookie('lowes_demo_mode=oncall')).toBe('oncall');
    expect(mode.demoModeFromCookie('lowes_demo_mode=both')).toBeNull();
    expect(mode.demoModeFromCookie('xlowes_demo_mode=responder')).toBeNull();
    expect(mode.demoModeForRequest({ headers: {} })).toBe('oncall');
    expect(mode.demoModeForRequest({ headers: { cookie: 'lowes_demo_mode=nope' } })).toBe('oncall');
  });

  test('Devin Oncall mode (default) reuses the /oncall Teams webhook plus the Devin webhook, never the responder webhook', async () => {
    live();
    await withServer(async (base) => {
      const data = await (await checkout(base, pickupCart, 'alert_destination=teams')).json();
      expect(data.mode).toBe('oncall');
      expect(data.alert).toBeUndefined();
      expect(data.vanguard.results).toMatchObject({ teams: { sent: true }, webhook: { sent: true } });
      expect(axios.post.mock.calls.map(([url]) => url).sort()).toEqual([DEVIN_URL, ONCALL_TEAMS_URL].sort());
      expect(JSON.stringify(data)).not.toContain(ONCALL_TEAMS_URL);
    });
  });

  test('Automated responder mode sends only the original Lowe’s Teams card', async () => {
    live();
    await withServer(async (base) => {
      const data = await (await checkout(base, pickupCart, 'alert_destination=teams; lowes_demo_mode=responder')).json();
      expect(data.mode).toBe('responder');
      expect(data.vanguard).toBeUndefined();
      expect(data.alert).toMatchObject({ sent: true, responderManaged: true });
      expect(axios.post.mock.calls.map(([url]) => url)).toEqual([LOWES_TEAMS_URL]);
    });
  });

  test('the mode switch lives only in the presenter toolbar that is hidden without ?ops=1', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, '../app/public/verticals/a4c19e72.html'), 'utf8');
    const toolbar = html.split('\n').find((line) => line.startsWith('<div id="demoToolbar" class="demo-toolbar hidden">'));
    expect(toolbar.match(/data-mode="(oncall|responder)"/g)).toHaveLength(2);
    expect(html.replace(toolbar, '')).not.toMatch(/<[^>]*data-mode=/);
    expect(html).toContain("classList.toggle('hidden', new URLSearchParams(location.search).get('ops') !== '1')");
  });

  test('the deploy syncs the Vanguard secrets into the host .env and skips unset ones', () => {
    const read = (file) => require('fs').readFileSync(require('path').join(__dirname, '..', file), 'utf8');
    const workflow = read('.github/workflows/deploy.yml');
    const script = read('scripts/deploy-ec2.sh');
    const allowlist = script.slice(script.indexOf('ENV_SYNC_KEYS=('), script.indexOf('env_sync_value_ok()'));
    for (const key of ['VANGUARD_TEAMS_WEBHOOK_URL', 'VANGUARD_DEVIN_WEBHOOK_URL', 'VANGUARD_DEVIN_WEBHOOK_SECRET']) {
      expect(workflow).toContain(`${key}: \${{ secrets.${key} }}`);
      expect(allowlist).toContain(key);
    }
    expect(workflow).toContain('for key in VANGUARD_TEAMS_WEBHOOK_URL VANGUARD_DEVIN_WEBHOOK_URL VANGUARD_DEVIN_WEBHOOK_SECRET; do\n            if [ -n "${!key}" ]');
  });

  test('a Vanguard Teams webhook overrides the /oncall one, and local runs never borrow the /oncall webhook', async () => {
    live();
    process.env.VANGUARD_TEAMS_WEBHOOK_URL = TEAMS_URL;
    expect(vanguard.checkoutTeamsWebhookUrl()).toBe(TEAMS_URL);
    delete process.env.VANGUARD_TEAMS_WEBHOOK_URL;
    expect(vanguard.checkoutTeamsWebhookUrl()).toBe(ONCALL_TEAMS_URL);
    process.env.CI = 'true';
    expect(vanguard.checkoutTeamsWebhookUrl()).toBeUndefined();
    delete process.env.CI;
    process.env.NODE_ENV = 'test';
    expect(vanguard.checkoutTeamsWebhookUrl()).toBeUndefined();
    expect(vanguard.targetStatus().teams.enabled).toBe(false);
  });
});

describe('fire-lowes-vanguard-alert script', () => {
  test('--target selects teams, webhook or both', async () => {
    process.env.VANGUARD_TEAMS_WEBHOOK_URL = TEAMS_URL;
    process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
    process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
    expect(await main(['--scenario', 'search-degraded', '--target', 'teams'], out())).toBe(0);
    expect(axios.post.mock.calls.map((c) => c[0])).toEqual([TEAMS_URL]);
    axios.post.mockClear();
    expect(await main(['--scenario=search-degraded', '--target=webhook'], out())).toBe(0);
    expect(axios.post.mock.calls.map((c) => c[0])).toEqual([DEVIN_URL]);
    axios.post.mockClear();
    const o = out();
    expect(await main(['-s', 'inventory-timeouts', '-t', 'both'], o)).toBe(0);
    expect(axios.post.mock.calls.map((c) => c[0]).sort()).toEqual([TEAMS_URL, DEVIN_URL].sort());
    expect(o.log.mock.calls.flat().join('\n')).not.toContain(SECRET);
  });

  test('--all fires every scenario with distinct idempotency keys', async () => {
    process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
    process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
    expect(await main(['--all', '--target', 'webhook'], out())).toBe(0);
    expect(axios.post).toHaveBeenCalledTimes(5);
    expect(new Set(axios.post.mock.calls.map((c) => c[2].headers['Idempotency-Key'])).size).toBe(5);
    expect(axios.post.mock.calls.map((c) => c[1].grafana.commonLabels.scenario)).toEqual(Object.keys(vanguard.SCENARIOS));
  });

  test('fails when a requested target is not configured, and --dry-run only prints', async () => {
    const o = out();
    expect(await main(['--target', 'both'], o)).toBe(1);
    expect(o.error).toHaveBeenCalledWith(expect.stringContaining('VANGUARD_DEVIN_WEBHOOK_URL not set'));
    process.env.VANGUARD_DEVIN_WEBHOOK_URL = DEVIN_URL;
    process.env.VANGUARD_DEVIN_WEBHOOK_SECRET = SECRET;
    const dry = out();
    expect(await main(['--scenario', 'checkout-latency-p99', '--dry-run'], dry)).toBe(0);
    expect(JSON.parse(dry.log.mock.calls[0][0]).grafana.alerts[0].labels.alertname).toBe('LowesCheckoutLatencyP99High');
    process.env.LOWES_DEMO_DRY_RUN = 'true';
    expect(await main(['--all', '--target', 'webhook'], out())).toBe(0);
    delete process.env.LOWES_DEMO_DRY_RUN;
    expect(await main(['--scenario', 'nope'], out())).toBe(2);
    expect(await main(['--target', 'slack'], out())).toBe(2);
    expect(await main(['--env', '--dry-run'], out())).toBe(2);
    expect(await main(['--all', '--scenario'], out())).toBe(2);
    expect(axios.post).not.toHaveBeenCalled();
  });
});
