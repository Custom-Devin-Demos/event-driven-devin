jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');
const { Sentry } = require('../app/telemetry/sentry');

const SLUG = 'c87772b3';
const TITLE = 'PepsiCo Partners | PepsiCo Partners';
const BUNDLE_CART = [{ sku: '5866', cases: 6 }, { sku: '85520', cases: 5 }, { sku: '198143', cases: 2 }, { sku: '83776', cases: 3 }];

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

function order(body) {
  return fetch(`${baseUrl}/api/oncall/b2bordering/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('c87772b3 PepsiCo Partners B2B ordering on-call skin', () => {
  test('is a native, unlisted b2bordering skin routed to Slack with no auto session', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin).toMatchObject({
      company: 'PepsiCo Partners', vertical: 'b2bordering', oncallOnly: true, alertDestination: 'slack', page: { file: `${SLUG}.html`, title: TITLE },
    });
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.devinSession.promptAppendix).toContain('Triage notes (PepsiCo Partners checkout)');
    expect(ALERT_SCENARIOS.b2bordering).toMatchObject({
      apiPath: '/api/c87772b3/orders', oncallApiPath: '/api/oncall/b2bordering/orders', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(ALERT_SCENARIOS.b2bordering)).not.toMatch(/\.js|TypeError|BUNDLE_FUNDING|shareBps/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page; unknown slugs 404', async () => {
    const paths = [`/oncall/c/${SLUG}`, `/${SLUG}`, '/oncall/c/pepsicopartners', '/pepsicopartners-oncall'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain('NOT ACTUALLY A PEPSICO PARTNERS SITE');
    expect(html).toContain('const oncallApiPath = "/api/oncall/b2bordering/orders"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('var skinAlertDestination = "slack"');
    expect(html).not.toContain('All Demos');
    expect((await fetch(`${baseUrl}/oncall/c/00000000`)).status).toBe(404);
  });

  test('catalog lists real SKUs, the bundle promotion and last week\'s invoice', async () => {
    const res = await fetch(`${baseUrl}/api/oncall/b2bordering/catalog`);
    expect(res.status).toBe(200);
    const catalog = await res.json();
    expect(catalog.products.find((p) => p.sku === '5866')).toMatchObject({ name: 'Pepsi', packSize: '20oz bottle', caseQty: 24 });
    expect(catalog.promotions.map((p) => p.code)).toEqual(['WINTERMIX', 'GATORADE5']);
    expect(catalog.lastInvoice.lines.length).toBeGreaterThan(0);
    catalog.products.forEach((p) => {
      expect(fs.existsSync(path.join(__dirname, '../app/public', p.image))).toBe(true);
    });
  });

  test('Place Order with the WINTERMIX multi-brand bundle fails with a 500', async () => {
    const res = await order({ items: BUNDLE_CART, promoCode: 'WINTERMIX' });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, code: 'ORDER_SUBMIT_FAILED' });
    expect(body.orderId).toMatch(/^ORD-/);
    expect(JSON.stringify(body)).not.toMatch(/stack|\.js:|shareBps|TypeError/);
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.anything());
  });

  test.each([['', 0], ['GATORADE5', 7.8]])('orders with promo "%s" are placed', async (promoCode, savings) => {
    const res = await order({ items: BUNDLE_CART, promoCode });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, savings });
    expect(body.total).toBeCloseTo(body.subtotal - savings, 2);
  });

  test('invalid carts and codes return 400', async () => {
    expect((await order({ items: [] })).status).toBe(400);
    expect((await order({ items: [{ sku: '99999', cases: 1 }] })).status).toBe(400);
    expect((await order({ items: BUNDLE_CART, promoCode: 'NOPE' })).status).toBe(400);
    expect((await order({ items: [{ sku: '5866', cases: 12 }], promoCode: 'WINTERMIX' })).status).toBe(400);
  });

  test('native page posts to the legacy path, uses only local images and guards double submit', () => {
    const page = fs.readFileSync(path.join(__dirname, '../app/public/verticals', `${SLUG}.html`), 'utf8');
    expect(page).toContain("fetch('/api/c87772b3/orders'");
    expect(page).toContain('if (state.inFlight || !state.cart.length) return;');
    expect(page).not.toMatch(/src="https?:|pepsicopartners\.com/i);
  });
});
