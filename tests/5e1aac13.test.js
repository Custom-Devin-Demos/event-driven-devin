jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));
jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({
    destination: jest.requireActual('../app/services/alert-destination').currentAlertDestination(),
  })),
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const verticalRoutes = require('../app/routes/verticals');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(verticalRoutes);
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

beforeEach(() => jest.clearAllMocks());

const run = (body) => fetch(`${baseUrl}/api/5e1aac13/runs`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('5e1aac13 Release Center (automations demo)', () => {
  test('is a hub-style vertical, not an On-Call skin, and is not on the hub', async () => {
    expect(getOncallSkin('5e1aac13')).toBeFalsy();
    expect(ALERT_SCENARIOS.pipelinerun).toBeUndefined();
    expect(verticalRoutes.routeIds).toContain('5e1aac13');
    expect(verticalRoutes.aliases).toMatchObject({ 'release-center': '5e1aac13' });
    expect(verticalRoutes.VERTICALS.map((v) => v.path)).not.toContain('/release-center');
  });

  test('direct slug and alias serve the same unbranded page without the On-Call shim', async () => {
    const pages = await Promise.all(['/5e1aac13', '/release-center'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    expect(pages[1]).toBe(pages[0]);
    const html = pages[0];
    expect(html).toContain('<title>Pipelines \u2014 connect-ota-api | Release Center</title>');
    expect(html).toContain('Internal demo only');
    expect(html).toContain("var API = '/api/5e1aac13/runs'");
    expect(html).toContain("var PIPELINES_API = '/api/5e1aac13/pipelines'");
    expect(html).toContain("h['x-session-secret'] = secret");
    expect(html).not.toMatch(/oncall-shim|\/api\/oncall\//);
    expect(html).not.toMatch(/paccar/i);
    expect(fs.existsSync(path.join(__dirname, '../app/public/verticals/5e1aac13/paccar-logo-white.svg'))).toBe(false);
    const pipelines = await (await fetch(`${baseUrl}/api/5e1aac13/pipelines`)).text();
    expect(pipelines).not.toMatch(/paccar|kenworth|peterbilt|\bdaf\b|\bMX-\d+/i);
  });

  test('lists both pipelines with their AKS deploy stages', async () => {
    const data = await (await fetch(`${baseUrl}/api/5e1aac13/pipelines`)).json();
    expect(data).toMatchObject({ release: '2026.12.3', previousRelease: '2026.12.2' });
    expect(data.pipelines.map((p) => p.id)).toEqual(['connect-ota-api', 'connect-remote-diagnostics']);
    expect(data.pipelines[0].stages.map((s) => s.id)).toEqual(['build', 'test', 'push', 'deploy-stg-wus2', 'deploy-prod-wus2', 'deploy-prod-weu']);
    expect(data.pipelines[0].stages[5]).toMatchObject({ cluster: 'aks-connect-prod-weu', region: 'West Europe', fleet: 'EU fleet' });
  });

  test('connect-ota-api fails at Production \u00b7 Europe with a 500 and sends one Teams alert to the Devin automation', async () => {
    const res = await run({ pipelineId: 'connect-ota-api', devinEmail: 'presenter@example.com' });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'PIPELINE_RUN_FAILED',
      failedStage: { id: 'deploy-prod-weu', cluster: 'aks-connect-prod-weu', fleet: 'EU fleet' },
    });
    expect(body.runNumber).toMatch(/^2026\.12\.3\.\d$/);
    expect(body.completedStages.map((s) => s.id)).toEqual(['build', 'test', 'push', 'deploy-stg-wus2', 'deploy-prod-wus2']);

    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert).toMatchObject({
      errorType: 'TypeError', service: '5e1aac13-api', verticalLabel: 'Release Center', devinEmail: 'presenter@example.com',
      extra: expect.objectContaining({ pipelineId: 'connect-ota-api', environment: 'prod-weu', cluster: 'aks-connect-prod-weu' }),
    });
    expect(alert).not.toHaveProperty('customer');
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.errorValue).toContain(`Pipeline connect-ota-api run ${body.runNumber} failed at Deploy Production \u00b7 Europe (aks-connect-prod-weu).`);
    expect(alert.promptAppendix).toContain('Do not deploy or merge');
    expect(alert.promptAppendix).toMatch(/curl -s -X POST localhost:3000\/api\/5e1aac13\/runs[\s\S]*npm test[\s\S]*\/release-center in the browser/);
    expect(alert.promptAppendix).toMatch(/screen recording that shows the terminal[\s\S]*terminal window on the desktop[\s\S]*npm test[\s\S]*\/release-center in the browser/);
    expect(alert.promptAppendix).not.toMatch(/VaultName=|SecretName=|parseKeyVaultReference|paccar/i);
    await expect(createSessionAndAlert.mock.results[0].value).resolves.toEqual({ destination: 'teams' });
  });

  test('connect-remote-diagnostics deploys to all three environments without alerting', async () => {
    const res = await run({ pipelineId: 'connect-remote-diagnostics' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, result: 'succeeded', pipelineId: 'connect-remote-diagnostics' });
    expect(data.stages.filter((s) => s.kind === 'deploy').map((s) => s.cluster)).toEqual(['aks-connect-stg-wus2', 'aks-connect-prod-wus2', 'aks-connect-prod-weu']);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each([
    [{}],
    [{ pipelineId: '  ' }],
    [{ pipelineId: 'connect-billing' }],
    [{ pipelineId: 'constructor' }],
    [{ pipelineId: 42 }],
  ])('invalid request %j returns 400 without alerting', async (body) => {
    const res = await run(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST', field: 'pipelineId' });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('runs require the session secret when one is configured', async () => {
    process.env.SESSION_SECRET = 'test-secret';
    try {
      expect((await run({ pipelineId: 'connect-ota-api' })).status).toBe(401);
      expect(createSessionAndAlert).not.toHaveBeenCalled();
    } finally {
      delete process.env.SESSION_SECRET;
    }
  });
});

test('Sentry webhook treats tagless Release Center issues as already alerted', () => {
  const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
  expect(isInstantPathEvent({ issueTitle: 'TypeError: x', culprit: 'runPipeline(app/services/verticals/5e1aac13)', tags: [] })).toBe(true);
});
