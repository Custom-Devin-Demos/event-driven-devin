jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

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

const TITLE = 'Best Gift Ideas | Marshalls';
const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/ed35f4c2.html'), 'utf8');
const GIFT_SET = '4000391547';
const COOKIE_JAR = '4000414178';
const PINBALL = '4000289982';
const checkout = (body) => fetch(`${baseUrl}/api/oncall/giftcheckout/checkout`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('ed35f4c2 Marshalls gift checkout on-call skin', () => {
  test('is a native, unlisted giftcheckout skin alerting to Slack and triaged by the channel responder', () => {
    const skin = getOncallSkin('ed35f4c2');
    expect(skin).toMatchObject({
      company: 'Marshalls', vertical: 'giftcheckout', oncallOnly: true, alertDestination: 'slack',
      paths: ['/marshalls-oncall'], page: { file: 'ed35f4c2.html', title: TITLE },
    });
    expect(skin.teamsAlerts).toBeUndefined();
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.devinSession.promptAppendix).toContain('cc @Dana Whitfield (ecomm-checkout-oncall)');
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A MARSHALLS SITE/);
    expect(skin.disclaimer).toContain('The TJX Companies, Inc.');
    expect(ALERT_SCENARIOS.giftcheckout).toMatchObject({
      page: 'ed35f4c2.html', apiPath: '/api/ed35f4c2/checkout', oncallApiPath: '/api/oncall/giftcheckout/checkout', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(skin.alertCard)).not.toMatch(/marshalls|\.js|TypeError|handlingFee|FULFILLMENT_RULES/i);
    expect(JSON.stringify(ALERT_SCENARIOS.giftcheckout)).not.toMatch(/\.js|TypeError|handlingFee|FULFILLMENT_RULES/);
  });

  test('friendly path, skin URL and direct slug serve the same shimmed gift page', async () => {
    const pages = await Promise.all(['/marshalls-oncall', '/oncall/c/ed35f4c2', '/ed35f4c2'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("fetch('/api/ed35f4c2/checkout'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/giftcheckout/checkout"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('NOT ACTUALLY A MARSHALLS SITE');
  });

  test('page keeps its own bag, never posts the legacy /marshalls checkout and links back to itself', () => {
    expect(PAGE).not.toContain("fetch('/api/ea2d0dbc/checkout'");
    expect(PAGE).not.toContain('href="/marshalls"');
    expect(PAGE).toContain("'marshalls-oncall-bag'");
    expect(PAGE).toContain("fetch('/api/ea2d0dbc/catalog')");
    expect(PAGE).not.toMatch(/data\.errorClass/);
  });

  test.each([
    [[{ sku: COOKIE_JAR, qty: 1 }], 'SHIP89', { subtotal: 29.99, shipping: 9.99, tax: 1.87, total: 41.85 }],
    [[{ sku: COOKIE_JAR, qty: 3 }], 'SHIP89', { subtotal: 89.97, shipping: 0, tax: 5.62, total: 95.59 }],
    [[{ sku: PINBALL, qty: 1 }], '', { subtotal: 129.99, shipping: 24.98, tax: 8.12, total: 163.09 }],
  ])('single-item bag %j confirms an order', async (items, promoCode, totals) => {
    const res = await checkout({ items, promoCode });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, status: 'confirmed', currency: 'USD', ...totals });
    expect(data.orderNumber).toMatch(/^M-[0-9A-F]{8}$/);
    expect(JSON.stringify(data)).not.toContain('shippingClass');
  });

  test('a bag with the gift set never confirms with a wrong price', async () => {
    const res = await checkout({ items: [{ sku: GIFT_SET, qty: 1 }], promoCode: 'SHIP89' });
    expect([200, 500]).toContain(res.status);
    const data = await res.json();
    if (res.status === 200) expect(data).toMatchObject({ success: true, subtotal: 24.99 });
    else expect(data).toMatchObject({ success: false, code: 'CHECKOUT_FAILED', error: expect.stringMatching(/^Sorry, we couldn't place your order/) });
  });

  test.each([
    [{ items: [] }],
    [{ items: [{ sku: 'GAP-441020', qty: 1 }] }],
    [{ items: [{ sku: COOKIE_JAR, qty: 11 }] }],
    [{ items: [{ sku: COOKIE_JAR, qty: 1 }, { sku: COOKIE_JAR, qty: 1 }] }],
    [{ items: [{ sku: COOKIE_JAR, qty: 1 }], promoCode: 'FREE' }],
    [{ items: [{ sku: COOKIE_JAR, qty: 1 }], promoCode: 42 }],
  ])('invalid request %j returns 400', async (body) => {
    const res = await checkout(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST' });
  });
});
