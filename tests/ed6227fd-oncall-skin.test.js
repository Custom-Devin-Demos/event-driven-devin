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
const { INVENTORY } = require('../app/services/oncall-verticals/vehiclereserve');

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

const PUBLIC = path.join(__dirname, '../app/public');
const TITLE = 'Search Inventory | Chevrolet';
const RESERVATION = {
  stockNumber: '27SE48213', zip: '94103', firstName: 'Jordan', lastName: 'Lee',
  email: 'jordan.lee@example.com', phone: '(415) 555-0142', paymentMethod: 'credit', acceptTerms: true,
};
const reserve = (body) => fetch(`${baseUrl}/api/oncall/vehiclereserve/reservations`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('Search Inventory reserve on-call skin (ed6227fd)', () => {
  test('skin and scenario route a Slack alert and a normal Devin session', () => {
    const skin = getOncallSkin('ed6227fd');
    expect(skin).toMatchObject({
      slug: 'ed6227fd', company: 'General Motors', vertical: 'vehiclereserve', oncallOnly: true, alertDestination: 'slack',
      paths: ['/reserve-online', '/inventory-reserve'], page: { file: 'ed6227fd.html', title: TITLE },
      devinSession: { auto: true },
    });
    expect(skin.teamsAlerts).toBeUndefined();
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A CHEVROLET SITE/);
    expect(skin.alertCard).toMatchObject({ title: '5xx rate \u2014 Search Inventory: Reserve this vehicle', release: 'shop-web@2026.12.9', team: 'digital-retail-oncall' });
    expect(skin.devinSession.promptAppendix).toContain('cc @Marcus Bell (digital-retail-oncall)');
    skin.paths.forEach((p) => expect(p).not.toMatch(/gm|general|motors|chevy|chevrolet/i));
    expect(ALERT_SCENARIOS.vehiclereserve).toMatchObject({
      page: 'ed6227fd.html', apiPath: '/api/ed6227fd/reservations', oncallApiPath: '/api/oncall/vehiclereserve/reservations', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(ALERT_SCENARIOS.vehiclereserve) + JSON.stringify(skin)).not.toMatch(/\.js|TypeError|maxMsrp|msrpCap|CA-CLEAN-TRUCK/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page with self-hosted assets', async () => {
    const paths = ['/oncall/c/ed6227fd', '/ed6227fd', '/reserve-online', '/inventory-reserve'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    const html = pages[0];
    pages.slice(1).forEach((page) => expect(page).toEqual(html));
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("var API = '/api/ed6227fd/reservations'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/vehiclereserve/reservations"');
    expect(html).toContain('NOT ACTUALLY A CHEVROLET SITE');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<iframe|googletagmanager|chevrolet\.com|gm-cdn/);
    const page = [...html.matchAll(/stock: '(\w+)', year: (\d+), name: '([^']+)', trim: '([^']+)', color: '([^']+)'.*?msrp: (\d+), discount: (\d+)/g)]
      .map((m) => [m[1], Number(m[2]), m[3], m[4], m[5], Number(m[6]), Number(m[7])]);
    expect(page).toEqual(Object.entries(INVENTORY).map(([stock, v]) => [stock, v.modelYear, v.name, v.trim, v.color, v.msrp, v.dealerDiscount]));
    const assets = [...new Set([...html.matchAll(/\/verticals\/ed6227fd\/[^"')\s&]+/g)].map((m) => m[0]))];
    const images = [...html.matchAll(/img: '([^']+)'/g)].map((m) => `/verticals/ed6227fd/img/${m[1]}`);
    expect(assets.length + images.length).toBeGreaterThanOrEqual(10);
    expect([...assets, ...images].filter((a) => !fs.existsSync(path.join(PUBLIC, a)))).toEqual([]);
  });

  test.each(['27SE48213', '27SE48877'])('Reserve this vehicle for Silverado EV %s from a California ZIP fails with a 500 TypeError', async (stockNumber) => {
    const res = await reserve({ ...RESERVATION, stockNumber });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'RESERVATION_FAILED',
      error: "We couldn't reserve this vehicle. Your deposit was not charged. Please try again.",
    });
  });

  test('the same Silverado EV reserves from a Michigan ZIP with state incentives', async () => {
    const res = await reserve({ ...RESERVATION, zip: '48226', lastName: 'O’Connor' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({
      success: true, status: 'reserved',
      vehicle: { stockNumber: '27SE48213', modelYear: 2027, name: 'Silverado EV' },
      dealer: { name: 'Woodward Avenue Chevrolet', city: 'Detroit, MI' },
      pricing: {
        msrp: 83395, dealerDiscount: 1250, incentivesTotal: 1750, estimatedPrice: 80395, deposit: 500, dueAtDealer: 79895,
        incentives: [{ id: 'GM-EV-BONUS-Q4', amount: 1000 }, { id: 'MI-EV-CHARGE-2027', amount: 750 }],
      },
    });
    expect(data.reservationNumber).toMatch(/^RSV-[0-9A-F]{8}$/);
    expect(Date.parse(data.holdExpiresAt) - Date.now()).toBeGreaterThan(47 * 3600 * 1000);
  });

  test.each([
    ['27EQ31544', 'Equinox EV', 41795],
    ['26SH70921', 'Silverado 2500 HD', 70120],
    ['27EQ40418', 'Equinox', 35745],
  ])('%s (%s) reserves normally from a California ZIP', async (stockNumber, name, estimatedPrice) => {
    const res = await reserve({ ...RESERVATION, stockNumber });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, vehicle: { name }, dealer: { name: 'Mission Bay Chevrolet' }, pricing: { estimatedPrice } });
  });

  test.each([
    [{}, 'stockNumber'],
    [{ ...RESERVATION, stockNumber: 'constructor' }, 'stockNumber'],
    [{ ...RESERVATION, zip: '9410' }, 'zip'],
    [{ ...RESERVATION, zip: '33101' }, 'zip'],
    [{ ...RESERVATION, firstName: '' }, 'firstName'],
    [{ ...RESERVATION, email: 'jordan' }, 'email'],
    [{ ...RESERVATION, phone: '555' }, 'phone'],
    [{ ...RESERVATION, paymentMethod: 'cash' }, 'paymentMethod'],
    [{ ...RESERVATION, acceptTerms: false }, 'acceptTerms'],
  ])('invalid request %j returns 400 for %s', async (body, field) => {
    const res = await reserve(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST', field });
  });
});
