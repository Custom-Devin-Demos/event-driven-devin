/* global afterAll, beforeAll, describe, expect, fetch, jest, test */

jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() }, initSentry: jest.fn() }));

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');
const { getOncallSkin } = require('../config/oncall-skins');

const SLUG = '9109f1c7';
let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(require('../app/routes/oncall'));
  app.use(require('../app/routes/oncall-verticals'));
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

describe('Contact us enquiry on-call skin (9109f1c7)', () => {
  test('is a banking slow-success skin that alerts in Teams', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin).toMatchObject({
      slug: SLUG, vertical: 'banking', teamsAlerts: true, alertDestination: 'teams',
      teamsWebhookEnv: 'ONCALL_TEAMS_WEBHOOK_URL_COGNITION_AI', page: { file: `${SLUG}.html`, title: 'Contact us | Endava' },
    });
    expect(skin.failAfterHang).toBeUndefined();
    expect(Object.keys(skin.theme)).toEqual(['--accent', '--ink', '--surface', '--chrome-bg', '--chrome-text']);
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY AN ENDAVA SITE/);
    expect(skin.alertCard.title).toMatch(/^p95 latency/);
  });

  test('page keeps the banking form contract and legacy POST path', () => {
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals', `${SLUG}.html`), 'utf8');
    ['transferForm', 'fromAccount', 'toAccount', 'amount', 'accountTier', 'submitBtn', 'result'].forEach((id) => {
      expect(html).toContain(`id="${id}"`);
    });
    expect(html).toContain("fetch('/api/banking/transfer'");
    expect(html).toContain('/session-cap-banner.js');
    expect(html).not.toMatch(/All Demos|back-link/);
  });

  test('is served with the shim and without report or incident surfaces', async () => {
    const response = await fetch(`${baseUrl}/oncall/c/${SLUG}`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('const oncallApiPath = "/api/oncall/banking/transfer"');
    expect(html).toContain('const failAfterHang = false');
    expect(html).toContain('var skinAlertDestination = "teams"');
    expect((await fetch(`${baseUrl}/oncall/c/${SLUG}/report`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/oncall/c/${SLUG}/incident`)).status).toBe(404);
  });
});
