const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');

jest.mock('../app/services/devin-session', () => ({ createSessionAndAlert: jest.fn().mockResolvedValue({ sessionId: 'devin-1' }) }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/telemetry/datadog', () => ({ incrementMetric: jest.fn(), recordTiming: jest.fn() }));

const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');
const service = require('../app/services/verticals/32aec7cc');
const router = require('../app/routes/verticals/32aec7cc');
const { listAliases } = require('../config/customers');

const bid = { auctionId: 'UKT-4Q34', nominalMn: 250, yieldPct: 4.412 };
let server; let base;

function call(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + url, { method, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.close(() => done()); });
beforeEach(() => {
  jest.clearAllMocks();
  service.FLAGS[service.FLAG] = true;
  service.resetBids();
  service.resetIncidentWindow();
});

describe('Bloomberg Auction System hosted copy of bloomberg-term (32aec7cc)', () => {
  test('page is the bloomberg-term UI pointed at /api/32aec7cc', () => {
    expect(listAliases()['bloomberg-term']).toBe('32aec7cc');
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/32aec7cc.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '../app/public/verticals/32aec7cc-assets/app.js'), 'utf8');
    expect(html).toContain('Submit bid');
    expect(html).toContain('/verticals/32aec7cc-assets/app.js');
    expect(js).toContain("var API = '/api/32aec7cc';");
  });

  test('calendar, config and support stay healthy', async () => {
    const auctions = await call('GET', '/api/32aec7cc/auctions');
    expect(auctions.status).toBe(200);
    expect(auctions.body.auctions.map((a) => a.status)).toEqual(['OPEN', 'ANNOUNCED', 'ANNOUNCED']);
    expect((await call('GET', '/api/32aec7cc/config')).body.disclaimer).toMatch(/not a Bloomberg product/);
    const ticket = await call('POST', '/api/32aec7cc/feedback', { category: 'Other', title: 'Question', description: 'How do I see allocations?' });
    expect(ticket.body).toMatchObject({ status: 'recorded', ticketId: expect.stringMatching(/^SUP-/) });
    expect((await call('POST', '/api/32aec7cc/bids', { ...bid, auctionId: 'UKT-4H30' })).body.code).toBe('AUCTION_NOT_OPEN');
  });

  // Demo regression: keep the planted bid-limits-v2 defect.
  test('Submit bid fails with 503 and raises one alert + Devin session aimed at COG-GTM/bloomberg-term', async () => {
    const res = await call('POST', '/api/32aec7cc/bids', { ...bid, devinUserId: 'user-1', devinOrgId: 'org-1', devinEmail: 'a@b.c' });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ success: false, code: 'BID_UNAVAILABLE', requestId: expect.stringMatching(/^AUC-/) });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert).toMatchObject({
      customer: '32aec7cc', errorType: 'TypeError', repos: ['COG-GTM/bloomberg-term'],
      devinUserId: 'user-1', devinOrgId: 'org-1', devinEmail: 'a@b.c', skipVulnerablePr: true,
    });
    expect(alert.errorValue).toMatch(/maxBidMn/);
    expect(alert.promptAppendix).toContain('src/auctions.js');
    await call('POST', '/api/32aec7cc/bids', bid);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect((await call('GET', '/api/32aec7cc/auctions')).body.bids).toEqual([]);
  });

  test('X-Demo-Alerts: off still fails the bid but raises nothing', async () => {
    const res = await call('POST', '/api/32aec7cc/bids', bid, { 'X-Demo-Alerts': 'off' });
    expect(res.status).toBe(503);
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('with the flag off the v1 limits accept the bid', async () => {
    service.FLAGS[service.FLAG] = false;
    const res = await call('POST', '/api/32aec7cc/bids', bid);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'ACCEPTED', bidId: expect.stringMatching(/^BID-/) });
  });
});
