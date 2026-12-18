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
const { LATENCY_BUDGET_MS } = require('../app/services/oncall-verticals/commodityprices');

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
const API = '/api/oncall/commodityprices/assessments';

describe('55d3c1d5 S&P Capital IQ Pro watch list latency on-call skin', () => {
  test('is a native, Teams-routed commodityprices skin with watch list alert copy', () => {
    const skin = getOncallSkin('55d3c1d5');
    expect(skin).toMatchObject({
      company: 'S&P Global', vertical: 'commodityprices', oncallOnly: true, teamsAlerts: true, alertDestination: 'teams',
      page: { file: '55d3c1d5.html', title: 'Watch Lists | S&P Capital IQ Pro' },
    });
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY AN S&P GLOBAL SITE/);
    expect(skin.bugPortal).toBeUndefined();
    expect(skin.incident).toBeUndefined();
    expect(skin.alertCard.title).toMatch(/watch list/);
    expect(skin.alertCard.metricValue).toMatch(/Core Holdings/);
    expect(JSON.stringify(skin.alertCard)).not.toMatch(/\.js|TypeError|loadHistories|readAssessmentHistory|PRICE_STORE/i);
    expect(ALERT_SCENARIOS.commodityprices).toMatchObject({ apiPath: '/api/6747b2b6/assessments', oncallApiPath: API, triggerWhen: { sector: 'crude-oil' } });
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

  test('Core Holdings refresh request breaches the latency budget', async () => {
    const page = await (await fetch(`${baseUrl}/oncall/c/55d3c1d5`)).text();
    expect(page).toContain("fetch('/api/6747b2b6/assessments'");
    expect(page).toContain("'core-holdings': 'crude-oil'");
    const started = Date.now();
    const res = await post(API, { sector: 'crude-oil' });
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(Date.now() - started).toBeGreaterThan(LATENCY_BUDGET_MS);
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'CommodityLatencyBudgetExceeded' }),
      expect.objectContaining({ tags: expect.objectContaining({ route: API, sector: 'crude-oil' }) }),
    );
  }, 15000);

  test('shorter watch lists stay within budget', async () => {
    const started = Date.now();
    const res = await post(API, { sector: 'lng' });
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(LATENCY_BUDGET_MS);
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
