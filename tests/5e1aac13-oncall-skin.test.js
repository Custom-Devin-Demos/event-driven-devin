jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const http = require('http');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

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

const TITLE = 'Pipelines \u2014 connect-ota-api | Release Center';
const run = (body) => fetch(`${baseUrl}/api/oncall/pipelinerun/runs`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('5e1aac13 Release Center on-call skin', () => {
  test('is a native, unlisted pipelinerun skin alerting to Teams with responder notes on the card', () => {
    const skin = getOncallSkin('5e1aac13');
    expect(skin).toMatchObject({
      company: 'Release Center', vertical: 'pipelinerun', oncallOnly: true, teamsAlerts: true, alertDestination: 'teams',
      paths: ['/release-center', '/release-center/pipelines'], page: { file: '5e1aac13.html', title: TITLE }, theme: { '--cta': '#0078D4' },
    });
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.disclaimer).toMatch(/^Internal demo only/);
    expect(skin.alertCard).toMatchObject({ title: '5xx rate \u2014 Release Center: Run pipeline', release: 'release-center@2026.12.8', team: 'connect-platform-oncall' });
    expect(skin.devinSession.promptAppendix).toContain('cc @Priya Raman (connect-platform-oncall)');
    expect(ALERT_SCENARIOS.pipelinerun).toMatchObject({
      page: '5e1aac13.html', apiPath: '/api/5e1aac13/runs', oncallApiPath: '/api/oncall/pipelinerun/runs', alertOnStatus: [500], defaultAlertDestination: 'teams', unlisted: true,
    });
    expect(JSON.stringify(ALERT_SCENARIOS.pipelinerun) + JSON.stringify(skin)).not.toMatch(/\.js|TypeError|parseKeyVaultReference|VaultName=|SecretName=/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page', async () => {
    const paths = ['/oncall/c/5e1aac13', '/5e1aac13', '/release-center', '/release-center/pipelines'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("var API = '/api/5e1aac13/runs'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/pipelinerun/runs"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('Internal demo only');
    expect(html).toContain('id="runBtn"');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<link[^>]+href="https?:|<iframe/);
    expect(html).not.toMatch(/paccar/i);
    const pipelines = await (await fetch(`${baseUrl}/api/oncall/pipelinerun/pipelines`)).text();
    expect(pipelines).not.toMatch(/paccar|kenworth|peterbilt|\bdaf\b|\bMX-\d+/i);
  });

  test('lists both pipelines with their AKS deploy stages', async () => {
    const res = await fetch(`${baseUrl}/api/oncall/pipelinerun/pipelines`);
    const data = await res.json();
    expect(data).toMatchObject({ release: '2026.12.3', previousRelease: '2026.12.2' });
    expect(data.pipelines.map((p) => p.id)).toEqual(['connect-ota-api', 'connect-remote-diagnostics']);
    expect(data.pipelines[0].stages.map((s) => s.id)).toEqual(['build', 'test', 'push', 'deploy-stg-wus2', 'deploy-prod-wus2', 'deploy-prod-weu']);
    expect(data.pipelines[0].stages[5]).toMatchObject({ cluster: 'aks-connect-prod-weu', region: 'West Europe', fleet: 'EU fleet' });
  });

  test('running connect-ota-api fails at Production · Europe with a 500 TypeError after North America deploys', async () => {
    const res = await run({ pipelineId: 'connect-ota-api' });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'PIPELINE_RUN_FAILED',
      error: "Release Center couldn't start this deployment. The environment stays on its current release.",
      failedStage: { id: 'deploy-prod-weu', cluster: 'aks-connect-prod-weu', fleet: 'EU fleet' },
    });
    expect(body.runNumber).toMatch(/^2026\.12\.3\.\d$/);
    expect(body.completedStages.map((s) => s.id)).toEqual(['build', 'test', 'push', 'deploy-stg-wus2', 'deploy-prod-wus2']);
  });

  test('running connect-remote-diagnostics deploys to all three environments', async () => {
    const res = await run({ pipelineId: 'connect-remote-diagnostics' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, result: 'succeeded', pipelineId: 'connect-remote-diagnostics' });
    expect(data.runId).toMatch(/^RUN-\d{6}$/);
    expect(data.stages.filter((s) => s.kind === 'deploy').map((s) => [s.cluster, s.secrets.map((x) => x.vault)])).toEqual([
      ['aks-connect-stg-wus2', ['kv-connect-stg-wus2']],
      ['aks-connect-prod-wus2', ['kv-connect-prod-wus2']],
      ['aks-connect-prod-weu', ['kv-connect-prod-weu']],
    ]);
    expect(data.stages[5].secrets[0].version).toBe('2f9c41d07a4e4b5c9e2a7d1b0c3f6e8a');
  });

  test.each([
    [{}],
    [{ pipelineId: '  ' }],
    [{ pipelineId: 'connect-billing' }],
    [{ pipelineId: 'constructor' }],
    [{ pipelineId: 42 }],
  ])('invalid request %j returns 400', async (body) => {
    const res = await run(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST', field: 'pipelineId' });
  });
});
