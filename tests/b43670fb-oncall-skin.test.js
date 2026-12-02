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
  createDevinSession: jest.fn(),
  sendDevinSessionMessage: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { postMessage, postThreadReply } = require('../app/services/slack');
const { createDevinSession, sendDevinSessionMessage } = require('../app/services/devin-api');
const oncallRoutes = require('../app/routes/oncall');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { getOncallSkin, ONCALL_SKINS } = require('../config/oncall-skins');
const { listAliases } = require('../config/customers');

const SLUG = 'b43670fb';
const CHANNEL = 'C0CNGF1LY91';
const BOT_ID = 'bot-ddc66577220e4439908a4b2cec7768b6';
const BOT_URL = 'https://devin-gtm.devinenterprise.com/org/devin-gtm/bots/ddc66577220e4439908a4b2cec7768b6';
const SESSION_URL = 'https://app.devin.ai/sessions/session-abc';
const ENV_KEYS = ['SLACK_ONCALL_BOT_TOKEN', 'SLACK_BOT_TOKEN', 'SLACK_ONCALL_ALERTS_CHANNEL_ID', 'DEVIN_ONCALL_SERVICE_KEY', 'ONCALL_TEAMS_WEBHOOK_URL', 'ONCALL_TEAMS_ALL_ALERTS', 'ONCALL_RESPONDER_BOT_MODE'];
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

beforeEach(() => {
  jest.clearAllMocks();
  resetSkinAlertMemory();
  ENV_KEYS.forEach((k) => { delete process.env[k]; });
  process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
  process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0SHAREDXX1';
  process.env.DEVIN_ONCALL_SERVICE_KEY = 'cog_test';
  createDevinSession.mockResolvedValue({ sessionId: 'session-abc', url: SESSION_URL });
  sendDevinSessionMessage.mockResolvedValue({ sessionId: BOT_ID, url: null });
});

afterEach(() => {
  ENV_KEYS.forEach((k) => {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  });
});

describe('b43670fb skin registry', () => {
  const skin = getOncallSkin(SLUG);

  test('is a pt-BR banking skin routed to #bradesco-feedback', () => {
    expect(skin).toMatchObject({
      vertical: 'banking',
      locale: 'pt',
      alertDestination: 'slack',
      slackChannelId: CHANNEL,
      slackChannelName: '#bradesco-feedback',
      paths: ['/bradesco', '/bradesco-plantao', '/bradesco-oncall'],
    });
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A BRADESCO SITE/);
    expect(skin.devinSession.auto).toBe(true);
    expect(skin.devinSession.responderBot).toBeUndefined();
  });

  test('/bradesco is the site replica; the presenter hub moved to /bradesco/apresentador', () => {
    const aliases = listAliases();
    expect(aliases.bradesco).toBeUndefined();
    expect(aliases['bradesco/apresentador']).toBe('d5c39e26');
    ['bradesco/bia', 'bradesco/celular', 'bradesco/5-iphones', 'bradesco/voz-do-cliente'].forEach((a) => expect(aliases[a]).toBeDefined());
  });

  test('aliases avoid every /bradesco/* path of other skins and customers', () => {
    const reserved = [...Object.keys(listAliases()).map((a) => `/${a}`), '/bradesco/cockpit', '/bradesco/ideias', '/bradesco/filme', '/bradesco/site'];
    const others = Object.values(ONCALL_SKINS).filter((s) => s.slug !== SLUG).flatMap((s) => s.paths || []);
    skin.paths.forEach((p) => {
      expect(reserved).not.toContain(p);
      expect(others).not.toContain(p);
    });
  });

  test('prompt appendix keeps the local-run guard and the 3 QA platforms', () => {
    const appendix = skin.devinSession.promptAppendix;
    expect(appendix).toMatch(/BEFORE on a local run/);
    expect(appendix).toMatch(/Never open or submit the live page/);
    expect(appendix).toMatch(/iOS Simulator/);
    expect(appendix).toMatch(/Android/);
    expect(appendix).toMatch(/1440 px e 390 px/);
    expect(appendix).not.toMatch(/oncall-alerts/);
  });
});

describe('b43670fb page', () => {
  test.each(['/oncall/c/b43670fb', '/bradesco', '/bradesco-plantao', '/bradesco-oncall'])('%s serves the Bradesco page with the banking contract', async (path) => {
    const res = await fetch(`${baseUrl}${path}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Pix e transferências | Bradesco Internet Banking</title>');
    expect(html).toContain('NOT ACTUALLY A BRADESCO SITE');
    ['id="transferForm"', 'id="fromAccount"', 'id="toAccount"', 'id="amount"', 'id="accountTier"', 'id="submitBtn"', 'id="result"', 'id="agencia"', 'id="conta"'].forEach((id) => {
      expect(html).toContain(id);
    });
    expect(html).toContain('<option value="standard">Clássico</option>');
    expect(html).toContain('<option value="premium">Prime</option>');
    expect(html).toContain('/api/oncall/banking/transfer');
    expect(html).not.toMatch(/<img\b/);
  });
});

describe('b43670fb alert trigger', () => {
  test('only the Clássico cohort pages on-call; Prime is rerouted without an alert', async () => {
    const html = await (await fetch(`${baseUrl}/bradesco-plantao`)).text();
    const shim = html.match(/const triggerWhen = [^\n]+\n[\s\S]*?function shouldTrigger\(opts\) \{[\s\S]*?\n {6}\}/);
    expect(shim).not.toBeNull();
    const shouldTrigger = new Function(`${shim[0].replace(/const alertOnStatus[^\n]+\n/, '')}; return shouldTrigger;`)();
    const body = (accountTier) => ({ body: JSON.stringify({ fromAccount: 'ACCT-1001', toAccount: 'ACCT-1005', amount: 250, accountTier }) });
    expect(shouldTrigger(body('standard'))).toBe(true);
    expect(shouldTrigger(body('premium'))).toBe(false);
  });

  test('the Pix receipt names the recipient the server settled, not the current selection', () => {
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/b43670fb.html'), 'utf8');
    expect(html).toContain('option.value === data.receipt.to');
  });
});

describe('default responder: the app starts the on-call session', () => {
  const skin = getOncallSkin(SLUG);

  test('posts the card to #bradesco-feedback and starts a plain session with the alert thread', async () => {
    const result = await postOncallAlert('banking', { skin, destination: skin.alertDestination });
    expect(result.ok).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][1]).toBe(CHANNEL);
    postThreadReply.mock.calls.forEach((call) => expect(call[1]).toBe(CHANNEL));
    expect(sendDevinSessionMessage).not.toHaveBeenCalled();
    expect(createDevinSession).toHaveBeenCalledTimes(1);
    const prompt = createDevinSession.mock.calls[0][0];
    expect(prompt).toContain(`*Slack Thread:* channel=${CHANNEL} thread_ts=1700000000.000100`);
    expect(prompt).toContain('BEFORE on a local run');
    expect(postThreadReply.mock.calls.some((call) => String(call[3]).includes(SESSION_URL))).toBe(true);
    expect(JSON.stringify(postMessage.mock.calls[0])).not.toContain('Requisitos da investigação');
  });
});

describe('responderBot paging (optional override)', () => {
  const base = getOncallSkin(SLUG);
  const skin = {
    ...base,
    devinSession: { promptAppendix: base.devinSession.promptAppendix, responderBot: { id: BOT_ID, url: BOT_URL, intro: 'Alerta Bradesco.' } },
  };

  test('posts the card to #bradesco-feedback only and pages the Bradesco Bot with the alert thread', async () => {
    const result = await postOncallAlert('banking', { skin, destination: skin.alertDestination });
    expect(result.ok).toBe(true);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][1]).toBe(CHANNEL);
    postThreadReply.mock.calls.forEach((call) => expect(call[1]).toBe(CHANNEL));

    expect(sendDevinSessionMessage).toHaveBeenCalledTimes(1);
    const [botId, message, opts] = sendDevinSessionMessage.mock.calls[0];
    expect(botId).toBe(BOT_ID);
    expect(message.startsWith(skin.devinSession.responderBot.intro)).toBe(true);
    expect(message).toContain(`*Slack Thread:* channel=${CHANNEL} thread_ts=1700000000.000100`);
    expect(message).toContain('BEFORE on a local run');
    expect(opts).toEqual({ apiKey: 'cog_test', orgId: undefined });
    expect(createDevinSession).not.toHaveBeenCalled();

    const reply = postThreadReply.mock.calls.find((call) => String(call[3]).includes(BOT_URL));
    expect(reply).toBeDefined();
    expect(reply[2]).toBe('1700000000.000100');
  });

  test('card is pt-BR and carries no responder notes when a Bot is paged', async () => {
    await postOncallAlert('banking', { skin, destination: skin.alertDestination });
    const card = JSON.stringify(postMessage.mock.calls[0]);
    expect(card).toContain('Disparado');
    expect(card).not.toContain('Requisitos da investigação');
  });

  test('falls back to a plain Devin session when the page fails', async () => {
    sendDevinSessionMessage.mockResolvedValue(null);
    const result = await postOncallAlert('banking', { skin, destination: skin.alertDestination });
    expect(result.ok).toBe(true);
    expect(sendDevinSessionMessage).toHaveBeenCalledTimes(1);
    expect(createDevinSession).toHaveBeenCalledTimes(1);
    expect(createDevinSession.mock.calls[0][0]).toContain(`*Slack Thread:* channel=${CHANNEL} thread_ts=1700000000.000100`);
    expect(postThreadReply.mock.calls.some((call) => String(call[3]).includes(SESSION_URL))).toBe(true);
  });

  test('falls back to a plain Devin session when the page throws', async () => {
    sendDevinSessionMessage.mockRejectedValue(new Error('boom'));
    await postOncallAlert('banking', { skin, destination: skin.alertDestination });
    expect(createDevinSession).toHaveBeenCalledTimes(1);
  });

  test('an invalid Bot id is ignored, so a non-auto skin stays card-only', async () => {
    const custom = { ...skin, slug: 'b43670fc', devinSession: { ...skin.devinSession, responderBot: { id: 'not-a-bot' } } };
    await postOncallAlert('banking', { skin: custom, destination: 'slack' });
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(sendDevinSessionMessage).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
    expect(JSON.stringify(postMessage.mock.calls[0])).toContain('Requisitos da investigação');
  });

  test('pages the Bot in its own org, not the caller-supplied one', async () => {
    await postOncallAlert('banking', { skin, destination: skin.alertDestination, devinOrgId: 'org-caller', devinUserId: 'user-caller' });
    expect(sendDevinSessionMessage.mock.calls[0][2].orgId).toBeUndefined();
  });

  test.each([
    ['skin config', { mode: 'channel' }, undefined],
    ['ONCALL_RESPONDER_BOT_MODE', {}, 'channel'],
  ])('channel mode via %s posts the card only: no page, no fallback session', async (_label, extra, envMode) => {
    const saved = process.env.ONCALL_RESPONDER_BOT_MODE;
    if (envMode) process.env.ONCALL_RESPONDER_BOT_MODE = envMode;
    try {
      const custom = { ...skin, devinSession: { ...skin.devinSession, responderBot: { ...skin.devinSession.responderBot, ...extra } } };
      const result = await postOncallAlert('banking', { skin: custom, destination: 'slack' });
      expect(result.ok).toBe(true);
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage.mock.calls[0][1]).toBe(CHANNEL);
      expect(sendDevinSessionMessage).not.toHaveBeenCalled();
      expect(createDevinSession).not.toHaveBeenCalled();
    } finally {
      if (saved === undefined) delete process.env.ONCALL_RESPONDER_BOT_MODE;
      else process.env.ONCALL_RESPONDER_BOT_MODE = saved;
    }
  });

  test('a Bot without a url is ignored, so repeats cannot page it again', async () => {
    const custom = { ...skin, slug: 'b43670fd', devinSession: { ...skin.devinSession, responderBot: { id: BOT_ID } } };
    await postOncallAlert('banking', { skin: custom, destination: 'slack' });
    expect(sendDevinSessionMessage).not.toHaveBeenCalled();
  });

  test('auto skins without a responderBot still start a plain session', async () => {
    const auto = getOncallSkin('12d591ae');
    await postOncallAlert('banking', { skin: auto, destination: 'slack' });
    expect(sendDevinSessionMessage).not.toHaveBeenCalled();
    expect(createDevinSession).toHaveBeenCalledTimes(1);
  });
});
