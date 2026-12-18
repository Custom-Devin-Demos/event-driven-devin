/* global afterAll, beforeAll, beforeEach, describe, expect, fetch, jest, test */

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
}));
jest.mock('../app/services/devin-api', () => ({ createDevinSession: jest.fn() }));
jest.mock('../app/services/datadog-incidents', () => ({ declareDatadogIncident: jest.fn() }));
jest.mock('../app/services/datadog-incident-slack', () => ({ queueIncidentChannelInvites: jest.fn() }));

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const express = require('express');
const http = require('http');
const axios = require('axios');
const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { queueIncidentChannelInvites } = require('../app/services/datadog-incident-slack');
const oncallRoutes = require('../app/routes/oncall');
const { postOncallAlert, resetSkinAlertMemory } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

const SLUG = 'e3a9c4d7';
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
  resetSkinAlertMemory();
  jest.clearAllMocks();
  declareDatadogIncident.mockReset().mockResolvedValue({ id: 'incident-test', publicId: 731 });
});

function trigger(body = {}) {
  return fetch(`${baseUrl}/api/oncall/trigger/banking`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ skin: SLUG, alertDestination: 'slack', ...body }),
  });
}

describe('e3a9c4d7 Santander Pix incident skin (Slack twin of 80565c6b)', () => {
  test('reuses the Pix page and routes every alert to an incident', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin).toMatchObject({
      vertical: 'banking', alertDestination: 'incident', paths: ['/santander-pix-incident'],
      page: { file: '80565c6b.html' }, incidentInviteUserIds: ['U0C7B08GM53'],
    });
    expect(skin.incident.summary).toMatch(/real production regression, not a test or demo artifact/);
    expect(skin.incident.summary).toMatch(/\/api\/oncall\/config/);
    expect(skin.incident.summary).toMatch(/fix PR/);
    expect(getOncallSkin('80565c6b').alertDestination).toBe('teams');
  });

  test('page is served with the incident destination', async () => {
    const response = await fetch(`${baseUrl}/santander-pix-incident`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('var skinAlertDestination = "incident"');
    expect(html).toContain(`const skinSlug = "${SLUG}"`);
  });

  test('an alert declares one SEV-1 incident, invites the presenter, scopes the browser to the run and posts no card', async () => {
    const response = await trigger({ devinEmail: 'presenter@example.com' });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ ok: true, incident: { publicId: 731, channelPrefix: 'sev-1-incident' } });
    expect(data.incident.runRef).toBe(data.runRef);
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'SEV-1', service: 'banking-api', runRef: data.runRef, triggeredBy: 'presenter@example.com',
      title: 'Santander: Pix transfer submissions slow (p95 ~9 s)',
      repoUrl: 'https://github.com/COG-GTM/event-driven-devin',
    }));
    expect(queueIncidentChannelInvites).toHaveBeenCalledWith({ publicId: 731, userIds: ['U0C7B08GM53'] });
    expect(response.headers.get('set-cookie')).toContain(`oncall_run=${data.runRef}`);
    expect(postMessage).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
  });

  test('concurrent alerts share one declaration; unique off reuses the open incident, unique on opens a new one', async () => {
    const skin = getOncallSkin(SLUG);
    const results = await Promise.all([1, 2, 3].map(() => postOncallAlert('banking', { skin })));
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((r) => r.runRef)).size).toBe(1);
    expect(await (await trigger({ unique: false })).json()).toMatchObject({ reused: true, runRef: results[0].runRef });
    expect(declareDatadogIncident).toHaveBeenCalledTimes(1);
    await trigger();
    expect(declareDatadogIncident).toHaveBeenCalledTimes(2);
  });

  test('missing Datadog keys skip, a failed declaration reports failure, and a retry declares again', async () => {
    declareDatadogIncident.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Datadog 403'));
    expect(await (await trigger()).json()).toMatchObject({ ok: false, skipped: true });
    const failed = await trigger();
    expect(failed.status).toBe(400);
    expect(failed.headers.get('set-cookie')).toBeNull();
    expect(await (await trigger({ unique: false })).json()).toMatchObject({ ok: true, incident: { publicId: 731 } });
    expect(postMessage).not.toHaveBeenCalled();
  });
});
