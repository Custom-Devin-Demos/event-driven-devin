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
const TITLE = 'Rayman Legends Retold Support | Official Ubisoft Help';
const openCase = (body) => fetch(`${baseUrl}/api/oncall/supportcase/cases`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const request = (overrides = {}) => ({
  gameId: 'rayman-legends-retold',
  category: 'purchases',
  subcategory: 'missing-content',
  platform: 'ps5',
  subject: 'Retro Pack bonus levels missing after Deluxe Edition upgrade',
  description: 'The payment went through but the Retro Pack bonus levels never appeared in my game.',
  ...overrides,
});

describe('f1a8d846 Ubisoft Help on-call skin', () => {
  test('is a native, unlisted supportcase skin alerting to Slack and triaged by the channel responder', () => {
    const skin = getOncallSkin('f1a8d846');
    expect(skin).toMatchObject({
      company: 'Ubisoft', vertical: 'supportcase', oncallOnly: true, alertDestination: 'slack',
      paths: ['/ubisoft-help', '/rayman-help'], page: { file: 'f1a8d846.html', title: TITLE }, theme: { '--cta': '#006EF5' },
    });
    expect(skin.teamsAlerts).toBeUndefined();
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.devinSession.promptAppendix).toContain('cc @Camille Roux (player-support-oncall)');
    expect(skin.devinSession.promptAppendix).toMatch(/1440x900.*390x844.*412x915/);
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A UBISOFT SITE/);
    expect(skin.alertCard).toMatchObject({ title: '5xx rate \u2014 Ubisoft Help: Submit request', release: 'help-contact@2026.12.4', team: 'player-support-oncall' });
    const scenario = ALERT_SCENARIOS.supportcase;
    expect(scenario).toMatchObject({
      page: 'f1a8d846.html', apiPath: '/api/f1a8d846/cases', oncallApiPath: '/api/oncall/supportcase/cases', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(scenario) + JSON.stringify(skin)).not.toMatch(/\.js|TypeError|CASE_ROUTING|slaHours|'purchase'/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page with self-hosted assets', async () => {
    const paths = ['/oncall/c/f1a8d846', '/f1a8d846', '/ubisoft-help', '/rayman-help'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    const html = pages[0];
    pages.slice(1).forEach((page) => expect(page).toEqual(html));
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("var API = '/api/f1a8d846/cases'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/supportcase/cases"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain("get('reports') === 'off'");
    expect(html).toContain('NOT ACTUALLY A UBISOFT SITE');
    expect(html).toContain('data-cat="purchases"');
    expect(html).toContain('data-game="rayman-legends-retold" aria-pressed="true"');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<iframe|googletagmanager|ubisoft\.com|staticctf/);
    const assets = [...new Set(html.match(/\/verticals\/f1a8d846\/[^"')\s&]+/g))];
    expect(assets.length).toBeGreaterThanOrEqual(7);
    expect(assets.filter((a) => !fs.existsSync(path.join(PUBLIC, a)))).toEqual([]);
  });

  test('opening a Rayman Legends Retold purchases case fails with a 500 TypeError', async () => {
    const res = await openCase(request());
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'CASE_CREATE_FAILED', error: "We couldn't open your case right now. Please try again later.",
    });
  });

  test.each([
    ['rayman-legends-retold', 'troubleshooting', 'crash-performance', 'ps5', 'RLR-TECH', 48],
    ['rayman-legends-retold', 'account', 'account-recovery', 'switch-2', 'ACCT-GLOBAL', 24],
    ['rainbow-six-siege', 'purchases', 'missing-content', 'pc', 'R6-COMMERCE', 24],
  ])('%s %s case opens with a case number', async (gameId, category, subcategory, platform, queue, hours) => {
    const res = await openCase(request({ gameId, category, subcategory, platform }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, status: 'Open', queue, firstReplyHours: hours });
    expect(data.caseNumber).toMatch(/^\d{8}$/);
    expect(Date.parse(data.firstReplyBy)).toBeGreaterThan(Date.now());
  });

  test.each([
    [{ gameId: 'unknown' }, 'gameId'],
    [{ gameId: 'constructor' }, 'gameId'],
    [{ category: 'billing' }, 'category'],
    [{ subcategory: 'ban-appeal' }, 'subcategory'],
    [{ platform: 'switch-2', gameId: 'for-honor', category: 'troubleshooting', subcategory: 'connectivity' }, 'platform'],
    [{ subject: 'Hi' }, 'subject'],
    [{ description: 'Too short' }, 'description'],
  ])('invalid request %j returns 400 for %s', async (overrides, field) => {
    const res = await openCase(request(overrides));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST', field });
  });
});
