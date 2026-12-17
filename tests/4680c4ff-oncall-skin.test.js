/* global afterAll, beforeAll, beforeEach, describe, expect, jest, test, fetch */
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
jest.mock('../app/services/sonar-pr-trigger', () => ({ scheduleVulnerablePR: jest.fn() }));
jest.mock('../app/services/datadog-incidents', () => ({ declareDatadogIncident: jest.fn() }));
jest.mock('../app/services/datadog-incident-slack', () => ({ queueIncidentChannelInvites: jest.fn() }));

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { queueIncidentChannelInvites } = require('../app/services/datadog-incident-slack');
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { incrementMetric } = require('../app/telemetry/datadog');
const { Sentry } = require('../app/telemetry/sentry');
const { getOncallSkin } = require('../config/oncall-skins');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const SLUG = '4680c4ff';
const ACTIVATIONS = '/api/oncall/rogersesim/activations';
const ACTIVATION = { accountId: 'RG-ACCT-55120847', lineId: 'line-4167', eid: '89049032007008882600112847510147', termsAccepted: true };
const PAGE = path.join(__dirname, '../app/public/verticals/4680c4ff.html');
let server;
let baseUrl;

const post = (url, body, headers = {}) => fetch(baseUrl + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(require('../app/routes/oncall'));
  app.use(require('../app/routes/oncall-verticals'));
  server = http.createServer(app).listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await stopGateway();
});

beforeEach(() => {
  jest.clearAllMocks();
  declareDatadogIncident.mockReset().mockResolvedValue({ id: 'incident-test', publicId: 612 });
});

function freshEsimService() {
  let service;
  jest.isolateModules(() => { service = require('../app/services/oncall-verticals/rogers-esim'); });
  return service;
}

describe('Rogers MyRogers eSIM SEV-1 skin', () => {
  test('serves the shimmed page on the skin, anonymous and friendly URLs', async () => {
    for (const url of [`/oncall/c/${SLUG}`, `/${SLUG}`, '/myrogers', '/rogers-sev1']) {
      const response = await fetch(baseUrl + url);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('<title>Activate eSIM | MyRogers</title>');
      expect(html).toContain('NOT ACTUALLY A ROGERS SITE');
      expect(html).toContain('Switch to eSIM');
      expect(html).not.toContain('\u2190 All Demos');
      for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        expect(() => new vm.Script(script[1])).not.toThrow();
      }
    }
  });

  test('leaves the existing Rogers demos and their URLs alone', () => {
    expect(getOncallSkin('42a72d14')).toMatchObject({ vertical: 'telco' });
    expect(getOncallSkin('42a72d14').paths).toBeUndefined();
    expect(getOncallSkin(SLUG).paths).not.toContain('/rogers');
  });

  test('page is free of mockup furniture and the outage only appears after a failed activation', () => {
    const html = fs.readFileSync(PAGE, 'utf8');
    expect(html).toContain("var ACTIVATE_ENDPOINT = '/api/oncall/rogersesim/activations'");
    expect(html).not.toMatch(/<svg|<img|Cognition|demo replica|planted|cognition\.ai/i);
    expect(html).toMatch(/<div class="outage" id="outage-banner" hidden/);
    expect(html).toContain("renderLines('ready');");
    expect(html).toMatch(/ESIM_ACTIVATION_UNAVAILABLE[\s\S]*outage-banner'\)\.hidden = false[\s\S]*renderLines\('blocked'\)/);
  });

  test('skin is SEV-1 only: no alert card, no auto session, the presenter is invited', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin.devinSession).toBeUndefined();
    expect(skin.incidentInviteUserIds).toEqual(['U0ASAF179B3']);
    expect(ALERT_SCENARIOS[skin.vertical].alertOnStatus).toEqual([]);
  });

  test.each([
    {}, { ...ACTIVATION, lineId: 'constructor' }, { ...ACTIVATION, lineId: 'line-0000' },
    { ...ACTIVATION, eid: '89049032007008882600112847519999' }, { ...ACTIVATION, termsAccepted: 'yes' },
  ])('invalid activation %j is rejected with a 400 without incidents or failure telemetry', async (body) => {
    const response = await post(ACTIVATIONS, body);
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('INVALID_ACTIVATION');
    expect(declareDatadogIncident).not.toHaveBeenCalled();
    expect(incrementMetric).not.toHaveBeenCalled();
  });

  test('activation returns a real 503, records outage telemetry and declares only a SEV-1 incident', async () => {
    const response = await post(ACTIVATIONS, { ...ACTIVATION, devinEmail: 'operator@example.com' });
    expect(response.status).toBe(503);
    const data = await response.json();
    expect(data).toMatchObject({ success: false, code: 'ESIM_ACTIVATION_UNAVAILABLE', lineId: 'line-4167' });
    expect(data.incident).toMatchObject({ status: 'declared', publicId: 612, channelPrefix: 'sev-1-incident' });
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'SEV-1', service: 'esim-activation-api', triggeredBy: 'operator@example.com',
      title: 'Rogers: MyRogers eSIM activation outage', repoUrl: 'https://github.com/COG-GTM/event-driven-devin',
    }));
    expect(declareDatadogIncident.mock.calls[0][0].severity).not.toBe('SEV-2');
    expect(incrementMetric).toHaveBeenCalledWith('esim.activation.failure', expect.objectContaining({ service: 'esim-activation-api' }));
    expect(Sentry.captureException.mock.calls[0][0].message).toMatch(/reading 'reserve'/);
    expect(postMessage).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
    expect(queueIncidentChannelInvites).toHaveBeenCalledWith({ publicId: 612, userIds: ['U0ASAF179B3'] });
  });

  test.each([
    { line: 'line-6475', eid: '89033023426200000000017764190175' },
    { line: 'line-9055', eid: '89049032007108882600118462090122' },
  ])('activation on $line also fails with a 503 and reuses the open incident', async ({ line, eid }) => {
    const response = await post(ACTIVATIONS, { ...ACTIVATION, lineId: line, eid });
    expect(response.status).toBe(503);
    expect((await response.json()).incident).toMatchObject({ publicId: 612, reused: true });
    expect(declareDatadogIncident).not.toHaveBeenCalled();
  });

  test('valid activations have their own hourly limit, invalid ones consume none', async () => {
    const headers = { 'X-Forwarded-For': '192.0.2.47' };
    for (let count = 0; count < 55; count++) expect((await post(ACTIVATIONS, { accountId: 'nope' }, headers)).status).toBe(400);
    for (let count = 0; count < 50; count++) expect((await post(ACTIVATIONS, ACTIVATION, headers)).status).toBe(503);
    const capped = await post(ACTIVATIONS, ACTIVATION, headers);
    expect(capped.status).toBe(429);
    expect(Number(capped.headers.get('Retry-After'))).toBeGreaterThan(0);
  });
});

describe('Rogers eSIM activation incident lifecycle', () => {
  test('deduplicates concurrent and repeated activations for five minutes', async () => {
    const { activateEsim } = freshEsimService();
    const submit = () => activateEsim(ACTIVATION);
    const results = await Promise.all([submit(), submit(), submit()]);
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((r) => r.body.incident.runRef)).size).toBe(1);
    expect((await submit()).body.incident.reused).toBe(true);
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 5 * 60000 + 1);
    try { await submit(); } finally { clock.mockRestore(); }
    expect(declareDatadogIncident).toHaveBeenCalledTimes(2);
  });

  test('keeps the outage visible when declaration is unavailable or fails, and allows a retry', async () => {
    const { activateEsim } = freshEsimService();
    declareDatadogIncident.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Datadog 403'));
    expect((await activateEsim(ACTIVATION)).body.incident.status).toBe('unavailable');
    const failed = await activateEsim({ ...ACTIVATION, devinEmail: { unsafe: true } });
    expect(failed.statusCode).toBe(503);
    expect(failed.body.incident.status).toBe('failed');
    expect(declareDatadogIncident).toHaveBeenLastCalledWith(expect.objectContaining({ triggeredBy: 'oncall/c/4680c4ff' }));
    expect((await activateEsim(ACTIVATION)).body.incident.status).toBe('declared');
  });
});
