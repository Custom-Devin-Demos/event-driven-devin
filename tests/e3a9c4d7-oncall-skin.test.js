/* global afterAll, beforeAll, beforeEach, describe, expect, fetch, jest, test */

jest.mock('axios');
jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() }, initSentry: jest.fn() }));
jest.mock('../app/telemetry/datadog', () => ({ tracer: { trace: jest.fn((_name, _options, fn) => fn()) }, incrementMetric: jest.fn(), recordTiming: jest.fn() }));
jest.mock('../app/services/slack', () => ({
  ownerRotation: jest.requireActual('../app/services/slack').ownerRotation,
  postMessage: jest.fn().mockResolvedValue('1700000000.000100'),
  postThreadReply: jest.fn().mockResolvedValue('1700000000.000200'),
  lookupSlackUserByEmail: jest.fn().mockResolvedValue(null),
}));
jest.mock('../app/services/devin-api', () => ({ createDevinSession: jest.fn() }));
jest.mock('../app/services/datadog-incidents', () => ({ declareDatadogIncident: jest.fn() }));
jest.mock('../app/services/datadog-incident-slack', () => ({ queueIncidentChannelInvites: jest.fn() }));

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const express = require('express');
const http = require('http');
const axios = require('axios');
const { Sentry } = require('../app/telemetry/sentry');
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { queueIncidentChannelInvites } = require('../app/services/datadog-incident-slack');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { VALUE_IDENTIFIERS, payBoleto } = require('../app/services/oncall-verticals/santander-boletos');
const { getOncallSkin } = require('../config/oncall-skins');

const SLUG = 'e3a9c4d7';
const PAY = '/api/oncall/santander/boletos/pay';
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
  server.close(done);
});

beforeEach(() => {
  resetSkinAlertMemory();
  jest.clearAllMocks();
  declareDatadogIncident.mockReset().mockResolvedValue({ id: 'incident-test', publicId: 731 });
});

function post(path, body) {
  return fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

describe('e3a9c4d7 Santander Pagar boleto incident skin', () => {
  test('is an incident skin on its own page; the Pix alert skin stays on Teams', () => {
    expect(getOncallSkin(SLUG)).toMatchObject({
      vertical: 'santanderboletos', alertDestination: 'incident', paths: ['/santander-boleto'],
      page: { file: 'e3a9c4d7.html' }, incidentInviteUserIds: ['U0C7B08GM53'],
    });
    expect(getOncallSkin(SLUG).incident.summary).toMatch(/real production incident.*fix PR with a regression test/);
    expect(getOncallSkin('80565c6b').alertDestination).toBe('teams');
  });

  test('page is served with the shim rerouting Pagar boleto and paging on 500', async () => {
    const response = await fetch(`${baseUrl}/santander-boleto`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('var skinAlertDestination = "incident"');
    expect(html).toContain('const apiPath = "/api/e3a9c4d7/boletos/pay"');
    expect(html).toContain('const alertOnStatus = [500]');
  });

  test('water bills and bank boletos pay; the light bill fails with HTTP 500 (planted, keep)', async () => {
    const water = await post(PAY, { boletoId: 'BOL-SABESP-1225', fromAccount: 'ACCT-1001' });
    expect(water.status).toBe(200);
    expect((await water.json()).receipt).toMatchObject({ amount: 96.12, payee: 'Sabesp' });
    expect((await (await post(PAY, { boletoId: 'BOL-CARTAO-1225', fromAccount: 'ACCT-1002' })).json()).receipt.amount).toBe(1549.9);
    const light = await post(PAY, { boletoId: 'BOL-ENEL-1225', fromAccount: 'ACCT-1001' });
    expect(light.status).toBe(500);
    expect(await light.json()).toMatchObject({ code: 'BOLETO_PAYMENT_FAILED', errorClass: 'TypeError' });
    expect(Sentry.captureException.mock.calls[0][0].message).toMatch(/reading 'modulus'/);
    expect((await post(PAY, { boletoId: 'constructor', fromAccount: 'ACCT-1001' })).status).toBe(400);
  });

  test('the light bill barcode is valid once value identifier 8 has its mod-11 rule', async () => {
    VALUE_IDENTIFIERS[8] = { modulus: 11, amountInReais: true };
    try {
      expect((await payBoleto({ boletoId: 'BOL-ENEL-1225', fromAccount: 'ACCT-1001' })).receipt.amount).toBe(287.43);
    } finally {
      delete VALUE_IDENTIFIERS[8];
    }
  });

  test('an alert declares one SEV-1 incident, invites the presenter and posts no card', async () => {
    const response = await post('/api/oncall/trigger/santanderboletos', { skin: SLUG, alertDestination: 'slack', devinEmail: 'presenter@example.com' });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ ok: true, incident: { publicId: 731, channelPrefix: 'sev-1-incident', runRef: data.runRef } });
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'SEV-1', service: 'boleto-payments-api', runRef: data.runRef, triggeredBy: 'presenter@example.com',
      title: 'Santander: Pagar boleto failing for light bills (HTTP 500)',
      repoUrl: 'https://github.com/COG-GTM/event-driven-devin',
    }));
    expect(queueIncidentChannelInvites).toHaveBeenCalledWith({ publicId: 731, userIds: ['U0C7B08GM53'] });
    expect(postMessage).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
  });

  test('concurrent and repeated failures share one incident for five minutes', async () => {
    const skin = getOncallSkin(SLUG);
    const results = await Promise.all([1, 2, 3].map(() => postOncallAlert('santanderboletos', { skin })));
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((r) => r.runRef)).size).toBe(1);
    expect(await postOncallAlert('santanderboletos', { skin })).toMatchObject({ reused: true, runRef: results[0].runRef });
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 5 * 60000 + 1);
    try { await postOncallAlert('santanderboletos', { skin }); } finally { clock.mockRestore(); }
    expect(declareDatadogIncident).toHaveBeenCalledTimes(2);
  });

  test('no incident from Datadog skips, a failed declaration reports failure, and a retry declares again', async () => {
    const skin = getOncallSkin(SLUG);
    declareDatadogIncident.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Datadog 403'));
    expect(await postOncallAlert('santanderboletos', { skin })).toMatchObject({ ok: false, skipped: true });
    expect(await postOncallAlert('santanderboletos', { skin })).toMatchObject({ ok: false });
    expect(await postOncallAlert('santanderboletos', { skin })).toMatchObject({ ok: true, incident: { publicId: 731 } });
    expect(postMessage).not.toHaveBeenCalled();
  });
});
