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

const TITLE = 'Pantalla Smart TV LG 50 pulgadas 4K UHD AI 50UA7500PSA | Office Depot Mexico';
const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/3508ed8d.html'), 'utf8');
const order = (installments, extra = {}) => ({
  order: {
    items: [{ sku: '100278405', quantity: 1 }],
    fulfillment: { method: 'tienda', storeId: 'santa-fe' },
    payment: { cardId: 'banamex-credito-4821', installments },
    ...extra,
  },
});
const checkout = (body) => fetch(`${baseUrl}/api/oncall/msicheckout/checkout`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('3508ed8d Office Depot México MSI checkout on-call skin', () => {
  test('is a native, unlisted msicheckout skin alerting to Slack and triaged by the channel responder', () => {
    const skin = getOncallSkin('3508ed8d');
    expect(skin).toMatchObject({
      company: 'Office Depot México', vertical: 'msicheckout', oncallOnly: true, alertDestination: 'slack', locale: 'es',
      paths: ['/officedepot', '/officedepot-oncall'], page: { file: '3508ed8d.html', title: TITLE },
    });
    expect(skin.teamsAlerts).toBeUndefined();
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.devinSession.promptAppendix).toContain('THREE child Devin sessions');
    for (const phase of ['PHASE 1 BASELINE', 'PHASE 2 FIX', 'PHASE 3 FIX ON SEVERAL DEVICES AT ONCE', '*-annotations.json']) {
      expect(skin.devinSession.promptAppendix).toContain(phase);
    }
    expect(skin.devinSession.promptAppendix).toContain('cc @Mariana Ochoa (ecommerce-pagos-oncall)');
    expect(ALERT_SCENARIOS.msicheckout).toMatchObject({
      page: '3508ed8d.html', apiPath: '/api/6566fc71/checkout', oncallApiPath: '/api/oncall/msicheckout/checkout', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(skin.alertCard)).not.toMatch(/\.js|TypeError|sobretasa|MSI_ACQUIRER_FEES/i);
    expect(JSON.stringify(ALERT_SCENARIOS.msicheckout)).not.toMatch(/\.js|TypeError|sobretasa|MSI_ACQUIRER_FEES/i);
  });

  test('friendly path, skin URL and direct slug serve the same shimmed page with no in-app banner', async () => {
    const pages = await Promise.all(['/officedepot', '/officedepot-oncall', '/oncall/c/3508ed8d', '/3508ed8d'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain('const apiPath = "/api/6566fc71/checkout"');
    expect(html).toContain('const oncallApiPath = "/api/oncall/msicheckout/checkout"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('var disclaimer = ""');
  });

  test('page links back to itself, never to the legacy /officedepot demo', () => {
    expect(PAGE).not.toContain('href="/officedepot"');
    expect(PAGE).toContain('href="/officedepot-oncall"');
  });

  test.each([1, 3, 6, 9, 12])('%i-payment plan confirms an order', async (installments) => {
    const res = await checkout(order(installments));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, currency: 'MXN', totalCents: 669900, installments, monthlyPaymentCents: Math.round(669900 / installments) });
    expect(data.orderId).toMatch(/^OD\d{9}$/);
  });

  test('18 meses sin intereses never confirms with a wrong plan', async () => {
    const res = await checkout(order(18));
    expect([200, 500]).toContain(res.status);
    const data = await res.json();
    if (res.status === 200) expect(data).toMatchObject({ success: true, installments: 18, monthlyPaymentCents: 37217 });
    else expect(data).toMatchObject({ success: false, code: 'CHECKOUT_FAILED', error: expect.stringMatching(/^No pudimos procesar tu pago/) });
    expect(JSON.stringify(data)).not.toMatch(/TypeError|sobretasa/);
  });

  test.each([
    [{}],
    [order(18, { payment: { cardId: 'santander-debito-1094', installments: 18 } })],
    [order(24)],
    [order(1, { items: [] })],
  ])('invalid request %j returns 400', async (body) => {
    const res = await checkout(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_CHECKOUT' });
  });
});
