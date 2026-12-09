/* global afterAll, beforeAll, beforeEach, describe, expect, fetch, jest, test */

jest.mock('axios');
jest.mock('../app/services/slack', () => ({
  ownerRotation: jest.requireActual('../app/services/slack').ownerRotation,
  postMessage: jest.fn().mockResolvedValue('1700000000.000100'),
  postThreadReply: jest.fn().mockResolvedValue('1700000000.000200'),
  lookupSlackUserByEmail: jest.fn().mockResolvedValue(null),
  findChannelByNameFragment: jest.fn().mockResolvedValue(null),
  joinChannel: jest.fn().mockResolvedValue(undefined),
  postPersonaMessage: jest.fn().mockResolvedValue(undefined),
  inviteToChannel: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../app/services/devin-api', () => ({ createDevinSession: jest.fn() }));
jest.mock('../app/services/sonar-pr-trigger', () => ({ scheduleVulnerablePR: jest.fn() }));

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const axios = require('axios');
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');
const oncallRoutes = require('../app/routes/oncall');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const SKIN = getOncallSkin('885b7fca');
const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/885b7fca.html'), 'utf8');
const TEAMS_URL = 'https://prod-1.westus.logic.azure.com/workflows/x/triggers/manual/paths/invoke?sig=x';

function setEnv({ teams }) {
  ['SLACK_BOT_TOKEN', 'ONCALL_TEAMS_ALL_ALERTS', 'ONCALL_TEAMS_WEBHOOK_URL'].forEach((k) => delete process.env[k]);
  process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
  process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';
  if (teams) process.env.ONCALL_TEAMS_WEBHOOK_URL = TEAMS_URL;
}

function expectGenericService(text) {
  expect(text).toContain('license-provisioning (SAP)');
  expect(text).toContain('license-provisioning@2026.12.1');
  expect(text).toContain('/api/oncall/licenses/provision');
  expect(text).not.toContain('licensing-api');
  expect(text).not.toContain('novasoft');
}

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(oncallRoutes);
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

describe('On-Call skin 885b7fca (Teams-routed hightech)', () => {
  beforeEach(() => {
    resetSkinAlertMemory();
    jest.clearAllMocks();
    axios.post.mockResolvedValue({ status: 202 });
  });

  test('skin uses its native page, pins alerts to Teams and has no portal or incident', () => {
    expect(SKIN).toMatchObject({
      company: 'SAP',
      vertical: 'hightech',
      teamsAlerts: true,
      alertDestination: 'teams',
      page: { file: '885b7fca.html', title: 'SAP Build Plans and Pricing' },
    });
    expect(SKIN.disclaimer).toMatch(/^NOT ACTUALLY AN SAP SITE — internal demo only/);
    expect(SKIN.bugPortal).toBeUndefined();
    expect(SKIN.incident).toBeUndefined();
  });

  test('page keeps the hightech form contract and matching title', () => {
    expect(PAGE).toContain('<title>SAP Build Plans and Pricing</title>');
    ['provisionForm', 'product', 'seats', 'planTier', 'region', 'submitBtn', 'result'].forEach((id) => {
      expect(PAGE).toContain(`id="${id}"`);
    });
    expect(PAGE).toContain("fetch('/api/licenses/provision'");
    ['enterprise', 'business', 'starter'].forEach((v) => expect(PAGE).toContain(`<option value="${v}"`));
    expect(PAGE).toContain('/session-cap-banner.js');
    expect(PAGE).not.toMatch(/NovaSoft|back-link/);
  });

  test('page is served with the Teams destination; report and incident 404', async () => {
    const [page, report, incident] = await Promise.all([
      fetch(`${baseUrl}/oncall/c/885b7fca`),
      fetch(`${baseUrl}/oncall/c/885b7fca/report`),
      fetch(`${baseUrl}/oncall/c/885b7fca/incident`),
    ]);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('const skinSlug = "885b7fca"');
    expect(html).toContain('var skinAlertDestination = "teams"');
    expect(html).toContain('NOT ACTUALLY AN SAP SITE');
    expect(report.status).toBe(404);
    expect(incident.status).toBe(404);
  });

  test('Teams Adaptive Card shows the generic service and release', async () => {
    setEnv({ teams: true });
    const result = await postOncallAlert('hightech', { skin: SKIN, destination: 'teams', unique: true });
    expect(result).toMatchObject({ ok: true, teams: true });
    expect(postMessage).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
    const [url, payload] = axios.post.mock.calls[0];
    expect(url).toBe(TEAMS_URL);
    expectGenericService(JSON.stringify(payload.attachments[0].content));
  });

  test('Slack fallback card shows the generic service and release', async () => {
    setEnv({ teams: false });
    await postOncallAlert('hightech', { skin: SKIN, destination: 'teams', unique: true });
    expect(axios.post).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalled();
    expectGenericService(JSON.stringify(postMessage.mock.calls[0]));
  });
});
