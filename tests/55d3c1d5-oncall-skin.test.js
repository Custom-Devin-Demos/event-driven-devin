jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const http = require('http');

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');
const { Sentry } = require('../app/telemetry/sentry');
const { WATCHLISTS, SECURITIES, LATENCY_BUDGET_MS } = require('../app/services/oncall-verticals/equityquotes');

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

beforeEach(() => Sentry.captureException.mockClear());

function post(path, body) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const TITLE = 'Watch Lists | S&amp;P Capital IQ Pro';
const API = '/api/oncall/equityquotes/watchlist';

describe('55d3c1d5 S&P Capital IQ Pro watch list latency on-call skin', () => {
  test('is a native equityquotes skin with a metric-shaped alert', () => {
    const skin = getOncallSkin('55d3c1d5');
    expect(skin).toMatchObject({
      company: 'S&P Global', vertical: 'equityquotes', oncallOnly: true, page: { file: '55d3c1d5.html', title: 'Watch Lists | S&P Capital IQ Pro' },
    });
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY AN S&P GLOBAL SITE/);
    expect(skin.bugPortal).toBeUndefined();
    expect(skin.incident).toBeUndefined();
    const scenario = ALERT_SCENARIOS.equityquotes;
    expect(scenario).toMatchObject({
      apiPath: '/api/55d3c1d5/watchlist/quotes', oncallApiPath: API, triggerWhen: { list: 'core-holdings' }, retryWindow: true, unlisted: true,
    });
    expect(JSON.stringify(scenario)).not.toMatch(/\.js|TypeError|loadSnapshots|readQuoteSnapshot|sequential|batch/i);
  });

  test('skin URL and direct slug serve the same shimmed page; report and incident 404', async () => {
    const pages = await Promise.all(['/oncall/c/55d3c1d5', '/55d3c1d5'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    expect(pages[1]).toEqual(pages[0]);
    expect(pages[0]).toContain(`<title>${TITLE}</title>`);
    expect(pages[0]).toContain('NOT ACTUALLY AN S&P GLOBAL SITE');
    expect(pages[0]).toContain(`const oncallApiPath = ${JSON.stringify(API)}`);
    for (const p of ['/oncall/c/55d3c1d5/report', '/oncall/c/55d3c1d5/incident']) {
      expect((await fetch(`${baseUrl}${p}`)).status).toBe(404);
    }
  });

  test('Core Holdings refresh returns correct quotes but breaches the latency budget', async () => {
    const started = Date.now();
    const res = await post(API, { list: 'core-holdings' });
    const elapsed = Date.now() - started;
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, list: 'Core Holdings' });
    expect(body.quotes.map((q) => q.ticker)).toEqual(WATCHLISTS['core-holdings'].tickers);
    const aapl = body.quotes[0];
    expect(aapl).toMatchObject({ ticker: 'AAPL', name: SECURITIES.AAPL.name, prevClose: SECURITIES.AAPL.prevClose });
    expect(aapl.change).toBeCloseTo(aapl.last - aapl.prevClose, 2);
    expect(aapl.low).toBeLessThanOrEqual(aapl.last);
    expect(aapl.high).toBeGreaterThanOrEqual(aapl.last);
    expect(elapsed).toBeGreaterThan(LATENCY_BUDGET_MS);
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'QuoteLatencyBudgetExceeded' }),
      expect.objectContaining({ tags: expect.objectContaining({ route: API, list: 'core-holdings' }) }),
    );
  }, 15000);

  test('short watch lists stay within budget', async () => {
    const started = Date.now();
    const res = await post(API, { list: 'payments' });
    expect(res.status).toBe(200);
    expect((await res.json()).quotes).toHaveLength(3);
    expect(Date.now() - started).toBeLessThan(LATENCY_BUDGET_MS);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('unknown watch list is rejected with 400', async () => {
    const res = await post(API, { list: 'crypto' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_WATCHLIST' });
  });
});
