/* global afterAll, beforeAll, describe, expect, fetch, jest, test */

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const http = require('http');

const oncallRoutes = require('../app/routes/oncall');
const verticalRoutes = require('../app/routes/oncall-verticals');
const { getOncallSkin } = require('../config/oncall-skins');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

jest.setTimeout(30000);

const SLUG = 'b3d1cff8';

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(oncallRoutes);
  app.use(verticalRoutes);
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

describe('b3d1cff8 Ripple Create Payment on-call skin', () => {
  test('is a banking skin whose Create Payment hangs then fails', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin).toMatchObject({ company: 'Ripple', vertical: 'banking', failAfterHang: true });
    expect(skin.alertCard.title).toBe('5xx rate \u2014 Create Payment');
    expect(skin.alertCard.release).not.toMatch(/apex-bank/);
  });

  test('page sends the skin header and shows only the calm error text', async () => {
    const html = await (await fetch(`${baseUrl}/oncall/c/${SLUG}`)).text();
    expect(html).toContain('const failAfterHang = true');
    expect(html).not.toContain('data.errorClass');
  });

  test('Create Payment answers 504 HOLD_EXPIRED after the hang', async () => {
    const started = Date.now();
    const res = await fetch(`${baseUrl}/api/oncall/banking/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Oncall-Skin': SLUG },
      body: JSON.stringify({ fromAccount: 'ACCT-1001', toAccount: 'ACCT-1002', amount: 25000, accountTier: 'standard' }),
    });
    const body = await res.json();
    expect(res.status).toBe(504);
    expect(Date.now() - started).toBeGreaterThan(5000);
    expect(body).toMatchObject({ success: false, code: 'HOLD_EXPIRED' });
    expect(body.error).toMatch(/try again in a few minutes/);
  });
});
