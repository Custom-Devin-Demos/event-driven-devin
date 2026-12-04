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

const PUBLIC = path.join(__dirname, '../app/public');
const TITLE = 'Log Interpretation Charts | SLB';
const METRIC = {
  well: 'Brage A-14', zone: 'Ness Fm', unitSystem: 'metric', surfaceTemp: '4', bottomHoleTemp: '110', totalDepth: '3100',
  formationDepth: '2650', rmf: '0.9', rmfTemp: '20', ssp: '-90', rt: '20', porosity: '22', a: '1', m: '2', n: '2',
};
const ENGLISH = { ...METRIC, unitSystem: 'english', surfaceTemp: '39.2', bottomHoleTemp: '230', totalDepth: '10171', formationDepth: '8694', rmfTemp: '68' };
const evaluate = (body) => fetch(`${baseUrl}/api/oncall/loginterp/evaluate`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('dbf60e89 SLB Log Interpretation Charts on-call skin', () => {
  test('is a native, unlisted loginterp skin alerting to Teams only on a failed evaluation', () => {
    const skin = getOncallSkin('dbf60e89');
    expect(skin).toMatchObject({
      company: 'SLB', vertical: 'loginterp', oncallOnly: true, teamsAlerts: true, alertDestination: 'teams',
      paths: ['/slb-log-charts', '/log-interpretation-charts'], page: { file: 'dbf60e89.html', title: TITLE },
    });
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY AN SLB SITE/);
    expect(skin.alertCard).toMatchObject({ title: '5xx rate \u2014 SLB Log Interpretation Charts: Evaluate zone', release: 'chartbook-web@2026.12.2', team: 'chartbook-oncall' });
    expect(skin.devinSession.promptAppendix).toContain('cc @Ingrid Solberg (chartbook-oncall)');
    const scenario = ALERT_SCENARIOS.loginterp;
    expect(scenario).toMatchObject({
      page: 'dbf60e89.html', apiPath: '/api/dbf60e89/evaluate', oncallApiPath: '/api/oncall/loginterp/evaluate', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(scenario) + JSON.stringify(skin)).not.toMatch(/\.js|TypeError|CHART_CONSTANTS|DEGC|arpsOffset/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page with self-hosted assets', async () => {
    const paths = ['/oncall/c/dbf60e89', '/dbf60e89', '/slb-log-charts', '/log-interpretation-charts'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    const html = pages[0];
    pages.slice(1).forEach((page) => expect(page).toEqual(html));
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("var API = '/api/dbf60e89/evaluate'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/loginterp/evaluate"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('NOT ACTUALLY AN SLB SITE');
    expect(html).toContain('Openhole zone evaluation');
    expect(html).toContain('<option value="metric" selected>');
    expect(html).toContain('value="Brage A-14"');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<iframe|cookiepro|coveo\.com|googletagmanager/);
    const css = ['slb-style.css', 'slb-overrides.css'].map((f) => fs.readFileSync(path.join(PUBLIC, 'verticals/dbf60e89/css', f), 'utf8')).join('\n');
    const assets = [...new Set((html + css).match(/\/verticals\/dbf60e89\/[^"')\s&]+/g))];
    expect(assets.length).toBeGreaterThan(10);
    expect(assets.filter((a) => !fs.existsSync(path.join(PUBLIC, a)))).toEqual([]);
  });

  test('a metric (degC, m) evaluation fails with a 500 TypeError', async () => {
    const res = await evaluate(METRIC);
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'ZONE_EVALUATION_FAILED', error: "We couldn't evaluate this zone. Please try again later.",
    });
  });

  test('the same zone in English units returns the chart chain and Archie Sw', async () => {
    const res = await evaluate(ENGLISH);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, well: 'Brage A-14', unitSystem: 'english', units: { temperature: '\u00b0F', depth: 'ft' }, interpretation: 'Hydrocarbon-bearing' });
    expect(data.evaluationId).toMatch(/^LIC-\d{6}$/);
    expect(data.formationTemperature).toBeCloseTo(202.3, 1);
    expect(data.rw).toBeGreaterThan(0.01);
    expect(data.rw).toBeLessThan(0.2);
    expect(data.sw).toBeGreaterThan(0.1);
    expect(data.sw).toBeLessThan(0.5);
    expect(data.hydrocarbonSaturation).toBeCloseTo(1 - data.sw, 3);
  });

  test.each([
    [{ well: '' }, 'well'],
    [{ unitSystem: 'imperial' }, 'unitSystem'],
    [{ porosity: '0' }, 'porosity'],
    [{ rt: '' }, 'rt'],
    [{ formationDepth: '20000' }, 'formationDepth'],
    [{ totalDepth: '60000', formationDepth: '42651' }, 'totalDepth'],
    [{ bottomHoleTemp: '30' }, 'bottomHoleTemp'],
    [{ rmf: '0.01' }, 'rmf'],
    [{ rmf: '0.04', ssp: '100' }, 'ssp'],
  ])('invalid request %j returns 400 for %s', async (overrides, field) => {
    const res = await evaluate({ ...ENGLISH, ...overrides });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST', field });
  });
});
