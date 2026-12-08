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

const express = require('express');
const http = require('http');
const axios = require('axios');
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');
const oncallRoutes = require('../app/routes/oncall');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const SKIN = getOncallSkin('1a743361');
const TEAMS_URL = 'https://prod-1.westus.logic.azure.com/workflows/x/triggers/manual/paths/invoke?sig=x';

function setEnv({ teams }) {
  ['SLACK_BOT_TOKEN', 'ONCALL_TEAMS_ALL_ALERTS', 'ONCALL_TEAMS_WEBHOOK_URL'].forEach((k) => delete process.env[k]);
  process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
  process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';
  if (teams) process.env.ONCALL_TEAMS_WEBHOOK_URL = TEAMS_URL;
}

function expectGenericService(text) {
  expect(text).toContain('subscription-service (Mercedes-Benz)');
  expect(text).toContain('subscription-service@2026.12.1');
  expect(text).not.toContain('telco-api');
  expect(text).not.toContain('waveconnect@1.0.3');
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

describe('On-Call skin 1a743361 (Teams-routed telco)', () => {
  test('page pins browser alerts to Teams; old Mercedes skins keep the picker', async () => {
    const [page, report, incident, old] = await Promise.all([
      fetch(`${baseUrl}/oncall/c/1a743361`),
      fetch(`${baseUrl}/oncall/c/1a743361/report`),
      fetch(`${baseUrl}/oncall/c/1a743361/incident`),
      fetch(`${baseUrl}/oncall/c/8fd05cc4`),
    ]);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('const skinSlug = "1a743361"');
    expect(html).toContain('var skinAlertDestination = "teams"');
    expect(html).toContain('NOT ACTUALLY A MERCEDES-BENZ SITE');
    expect(report.status).toBe(404);
    expect(incident.status).toBe(404);
    expect(await old.text()).toContain('var skinAlertDestination = null');
  });

  beforeEach(() => {
    resetSkinAlertMemory();
    jest.clearAllMocks();
    axios.post.mockResolvedValue({ status: 202 });
  });

  test('reuses the 8fd05cc4 page and pins alerts to Teams', () => {
    expect(SKIN).toMatchObject({
      vertical: 'telco', teamsAlerts: true, alertDestination: 'teams', page: { file: '8fd05cc4.html' },
    });
    expect(SKIN.bugPortal).toBeUndefined();
    expect(SKIN.incident).toBeUndefined();
    expect(getOncallSkin('8fd05cc4').alertDestination).toBeUndefined();
    expect(getOncallSkin('8fd05cc4').alertCard).toBeUndefined();
  });

  test('Teams Adaptive Card shows the generic service and release', async () => {
    setEnv({ teams: true });
    const result = await postOncallAlert('telco', { skin: SKIN, destination: 'teams', unique: true });
    expect(result).toMatchObject({ ok: true, teams: true });
    expect(postMessage).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
    const [url, payload] = axios.post.mock.calls[0];
    expect(url).toBe(TEAMS_URL);
    expectGenericService(JSON.stringify(payload.attachments[0].content));
  });

  test('Slack fallback card shows the generic service and release', async () => {
    setEnv({ teams: false });
    await postOncallAlert('telco', { skin: SKIN, destination: 'teams', unique: true });
    expect(axios.post).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalled();
    expectGenericService(JSON.stringify(postMessage.mock.calls[0]));
  });
});
