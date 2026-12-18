/* global afterAll, afterEach, beforeAll, beforeEach, describe, expect, fetch, jest, test */

jest.mock('axios');
jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));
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
jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn().mockResolvedValue({ sessionId: 's', url: 'https://app.devin.ai/sessions/s' }),
}));

const express = require('express');
const http = require('http');
const axios = require('axios');
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const oncallRoutes = require('../app/routes/oncall');
const { resetSkinAlertMemory } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

const SLUG = '80565c6b';
const PIX_TEAMS_URL = 'https://default8019.65.environment.api.powerplatform.com:443/powerautomate/automations/direct/workflows/pix/triggers/manual/paths/invoke?sig=x';
const SHARED_TEAMS_URL = 'https://prod-12.westus.logic.azure.com/workflows/shared/triggers/manual/paths/invoke?sig=x';
const ENV_KEYS = ['SLACK_ONCALL_BOT_TOKEN', 'SLACK_BOT_TOKEN', 'SLACK_ONCALL_ALERTS_CHANNEL_ID', 'ONCALL_TEAMS_WEBHOOK_URL', 'ONCALL_TEAMS_ALL_ALERTS', 'ONCALL_TEAMS_WEBHOOK_URL_SANTANDER_PIX'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(oncallRoutes);
  server = http.createServer(app);
  server.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => {
  server.closeAllConnections();
  server.close(done);
});

function triggerPix() {
  return fetch(`${baseUrl}/api/oncall/trigger/banking`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skin: SLUG, alertDestination: 'teams' }),
  });
}

describe('80565c6b Santander Pix On-Call skin', () => {
  beforeEach(() => {
    resetSkinAlertMemory();
    jest.clearAllMocks();
    ENV_KEYS.forEach((k) => delete process.env[k]);
    process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
    process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';
    axios.post.mockResolvedValue({ status: 202 });
  });

  afterEach(() => {
    ENV_KEYS.forEach((k) => {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    });
  });

  test('routes its alerts to the santander-pix-alerts Teams webhook', () => {
    expect(getOncallSkin(SLUG)).toMatchObject({
      company: 'Santander',
      vertical: 'banking',
      teamsAlerts: true,
      teamsWebhookEnv: 'ONCALL_TEAMS_WEBHOOK_URL_SANTANDER_PIX',
      alertDestination: 'teams',
    });
  });

  test('page pins the Teams destination', async () => {
    const res = await fetch(`${baseUrl}/oncall/c/${SLUG}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('var skinAlertDestination = "teams"');
  });

  test('latency alert posts the Pix card to its own Teams channel only', async () => {
    process.env.ONCALL_TEAMS_WEBHOOK_URL = SHARED_TEAMS_URL;
    process.env.ONCALL_TEAMS_WEBHOOK_URL_SANTANDER_PIX = PIX_TEAMS_URL;
    const res = await triggerPix();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, teams: true });
    expect(postMessage).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, payload] = axios.post.mock.calls[0];
    expect(url).toBe(PIX_TEAMS_URL);
    const card = JSON.stringify(payload.attachments[0].content);
    expect(card).toContain('p95 latency');
    expect(card).toContain('Pix transfer submissions');
    expect(card).toContain('internet-banking@1.0.3');
  });

  test('without any Teams webhook the alert falls back to Slack', async () => {
    const res = await triggerPix();
    expect(res.status).toBe(200);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(axios.post).not.toHaveBeenCalled();
  });
});
