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

const SLUG = '36b38419';
const TITLE = 'Ridgeback State 14-4H | Digital Well Program';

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

function publish(body) {
  return fetch(`${baseUrl}/api/oncall/wellprogram/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('36b38419 Halliburton Digital Well Program on-call skin', () => {
  test('is a native, unlisted wellprogram skin routed to Teams with no auto session', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin).toMatchObject({
      company: 'Halliburton Landmark', vertical: 'wellprogram', oncallOnly: true, teamsAlerts: true, alertDestination: 'teams', page: { file: `${SLUG}.html`, title: TITLE },
    });
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.devinSession.promptAppendix).toContain('Triage notes (Digital Well Program publish)');
    expect(ALERT_SCENARIOS.wellprogram).toMatchObject({
      apiPath: '/api/36b38419/well-program/publish', oncallApiPath: '/api/oncall/wellprogram/publish', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(ALERT_SCENARIOS.wellprogram)).not.toMatch(/\.js|TypeError|TUBULAR_CATALOG|P-110ICY/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page; unknown slugs 404', async () => {
    const paths = [`/oncall/c/${SLUG}`, `/${SLUG}`, '/oncall/c/halliburton-dwp', '/halliburton-dwp', '/dwp-oncall'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain('NOT ACTUALLY A HALLIBURTON SITE');
    expect(html).toContain('const oncallApiPath = "/api/oncall/wellprogram/publish"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('var skinAlertDestination = "teams"');
    expect((await fetch(`${baseUrl}/oncall/c/00000000`)).status).toBe(404);
  });

  test('well plan lists the four casing strings', async () => {
    const res = await fetch(`${baseUrl}/api/oncall/wellprogram/wells/RS-14-4H`);
    expect(res.status).toBe(200);
    const well = await res.json();
    expect(well).toMatchObject({ name: 'Ridgeback State 14-4H', revision: 'Rev 3' });
    expect(well.casing.map((s) => s.string)).toEqual(['Conductor', 'Surface', 'Intermediate', 'Production']);
    expect((await fetch(`${baseUrl}/api/oncall/wellprogram/wells/NOPE`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/oncall/wellprogram/wells/constructor`)).status).toBe(404);
  });

  test('Publish well program fails with a sanitized 500', async () => {
    const res = await publish({ wellId: 'RS-14-4H', comments: 'Rev 3' });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, code: 'PROGRAM_PUBLISH_FAILED' });
    expect(body.publishId).toMatch(/^WP-/);
    expect(JSON.stringify(body)).not.toMatch(/stack|\.js:|TypeError|burstPsi/);
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({ extra: expect.objectContaining({ publishId: body.publishId }) }));
  });

  test('unknown wells return 400', async () => {
    expect((await publish({ wellId: 'NOPE' })).status).toBe(400);
    expect((await publish({})).status).toBe(400);
    expect((await publish({ wellId: 'constructor' })).status).toBe(400);
  });

  test('native page posts to the legacy path, uses only local assets and guards double submit', () => {
    const page = fs.readFileSync(path.join(__dirname, '../app/public/verticals', `${SLUG}.html`), 'utf8');
    expect(page).toContain("fetch('/api/36b38419/well-program/publish'");
    expect(page).toContain('if (state.inFlight) return;');
    expect(page).not.toMatch(/src="https?:|url\(https?:/i);
  });
});
