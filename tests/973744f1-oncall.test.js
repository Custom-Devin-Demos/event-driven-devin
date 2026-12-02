jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');
const { CATALOG } = require('../app/services/verticals/f813dd7a');

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(oncallRoutes);
  app.use(oncallVerticalRoutes);
  server = http.createServer(app);
  server.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => {
  server.closeAllConnections();
  server.close(() => stopGateway().then(() => done()));
});

function post(urlPath, body) {
  return fetch(`${baseUrl}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const TITLE = 'Walmart.com | Cart';
const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/973744f1.html'), 'utf8');
const LINES = [...PAGE.matchAll(/data-api-sku="([^"]+)"[^>]*data-max="(\d+)"/g)].map((m) => ({ sku: m[1], max: Number(m[2]) }));

describe('973744f1 Walmart cart on-call skin', () => {
  test('is a Slack-routed storepickup skin with Pickup as the trigger', () => {
    const skin = getOncallSkin('973744f1');
    expect(skin).toMatchObject({
      company: 'Walmart',
      vertical: 'storepickup',
      oncallOnly: true,
      alertDestination: 'slack',
      paths: ['/walmart-oncall'],
      page: { file: '973744f1.html', title: TITLE },
    });
    expect(skin.devinSession).toBeUndefined();
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A WALMART SITE/);
    expect(skin.disclaimer).toContain('Walmart Inc.');
    expect(Object.keys(skin.theme)).toEqual(['--accent', '--ink', '--surface', '--chrome-bg', '--chrome-text']);
    expect(ALERT_SCENARIOS.storepickup).toMatchObject({
      apiPath: '/api/f813dd7a/checkout',
      oncallApiPath: '/api/oncall/storepickup/checkout',
      triggerWhen: { fulfillment: 'pickup' },
    });
    expect(JSON.stringify(skin.alertCard)).not.toMatch(/walmart|\.js|TypeError|NEARBY_STORES/i);
  });

  test('friendly path serves the shimmed cart with Pickup preselected', async () => {
    for (const urlPath of ['/walmart-oncall', '/oncall/c/973744f1']) {
      const res = await fetch(`${baseUrl}${urlPath}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain(`<title>${TITLE}</title>`);
      expect(html).toContain("fetch('/api/f813dd7a/checkout'");
      expect(html).toContain('const oncallApiPath = "/api/oncall/storepickup/checkout"');
      expect(html).toMatch(/value="pickup" checked/);
      expect(html).toContain('Continue to checkout');
    }
    expect((await fetch(`${baseUrl}/oncall/c/973744f1/report`)).status).toBe(404);
  });

  test('page lines map to backend catalog SKUs within the quantity cap', () => {
    expect(LINES).toHaveLength(3);
    for (const line of LINES) {
      expect(CATALOG.map((p) => p.sku)).toContain(line.sku);
      expect(line.max).toBeGreaterThanOrEqual(1);
      expect(line.max).toBeLessThanOrEqual(10);
    }
    expect(PAGE).toContain("fulfillment: mode === 'pickup' ? 'pickup' : 'ship'");
  });

  test('Shipping/Delivery (healthy path) places the page cart quickly', async () => {
    const res = await post('/api/oncall/storepickup/checkout', {
      items: LINES.map((l) => ({ sku: l.sku, qty: l.max })),
      fulfillment: 'ship',
      zipCode: '72712',
      channel: 'web',
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, fulfillment: 'ship' });
    expect(data.orderId).toMatch(/^ORD/);
  });

  test('invalid carts are rejected with 400', async () => {
    expect((await post('/api/oncall/storepickup/checkout', { items: [], fulfillment: 'ship' })).status).toBe(400);
    expect((await post('/api/oncall/storepickup/checkout', { items: [{ sku: 'WMT-SNOWPROJ-01', qty: 1 }], fulfillment: 'ship' })).status).toBe(400);
    expect((await post('/api/oncall/storepickup/checkout', { items: [{ sku: LINES[0].sku, qty: 11 }], fulfillment: 'ship' })).status).toBe(400);
  });
});
