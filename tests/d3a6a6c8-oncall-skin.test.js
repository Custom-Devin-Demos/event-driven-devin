jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const http = require('http');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { ALERT_SCENARIOS, skinRepo } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');
const { runProbe } = require('../app/services/oncall-verticals/upfsla');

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

const TITLE = 'Core Móvil 5G · User Plane · NOC';

describe('d3a6a6c8 izzi NOC user-plane on-call skin', () => {
  test('is a native Spanish upfsla skin whose Devin session targets izzi-network-as-code', () => {
    const skin = getOncallSkin('d3a6a6c8');
    expect(skin).toMatchObject({
      company: 'izzi', vertical: 'upfsla', oncallOnly: true, alertDestination: 'slack', locale: 'es',
      paths: ['/izzi-noc'], page: { file: 'd3a6a6c8.html', title: TITLE },
      devinSession: { auto: true, onCallIsTriggerer: true },
    });
    expect(skinRepo(skin)).toMatchObject({ name: 'COG-GTM/izzi-network-as-code' });
    expect(skin.disclaimer).toMatch(/^ESTE NO ES UN SISTEMA REAL DE IZZI/);
    expect(skin.alertCard).toMatchObject({ release: 'upf-datapath@ca0c0641', team: 'core-5g-noc-oncall', threshold: '> 10 ms durante 3 ventanas' });
    expect(skin.devinSession.promptAppendix).toMatch(/make bench/);
    expect(ALERT_SCENARIOS.upfsla).toMatchObject({
      page: 'd3a6a6c8.html', apiPath: '/api/d3a6a6c8/probes', oncallApiPath: '/api/oncall/upfsla/probes',
      triggerWhen: { profile: 'hora-pico' }, unlisted: true,
    });
    expect(JSON.stringify(ALERT_SCENARIOS.upfsla) + JSON.stringify(skin)).not.toMatch(/\.py|matcher|linear scan|_dl_pdrs/);
  });

  test('skin URL, direct slug and alias serve the same shimmed page', async () => {
    const pages = await Promise.all(['/oncall/c/d3a6a6c8', '/d3a6a6c8', '/izzi-noc'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("fetch('/api/d3a6a6c8/probes'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/upfsla/probes"');
    expect(html).toContain('const triggerWhen = {"profile":"hora-pico"}');
    expect(html).toContain('ESTE NO ES UN SISTEMA REAL DE IZZI');
    expect(html).toContain('<option value="hora-pico" selected>');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<iframe/);
  });

  test('busy-hour probe breaches the 10 ms SLA on every site and raises one alarm each', async () => {
    const res = await fetch(`${baseUrl}/api/oncall/upfsla/probes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: 'hora-pico' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, build: 'ca0c0641', sla: { thresholdMs: 10, breachWindows: 3 } });
    expect(body.sites.map((s) => [s.site, s.status])).toEqual([['CDMX-01', 'breach'], ['GDL-01', 'breach'], ['MTY-01', 'breach']]);
    expect(body.sites[0].p95Ms).toBeGreaterThan(60);
    expect(body.alarms.map((a) => a.site)).toEqual(['CDMX-01', 'GDL-01', 'MTY-01']);
    body.alarms.forEach((a) => expect(a).toMatchObject({ rule: 'upf-user-plane-latency', severity: 'major', threshold: 10 }));
  }, 10000);

  test('off-peak probe stays within SLA and bad profiles are rejected', async () => {
    const ok = await runProbe({ profile: 'valle' }, { replayMs: 0 });
    expect(ok.alarms).toEqual([]);
    ok.sites.forEach((s) => { expect(s.status).toBe('ok'); expect(s.p95Ms).toBeLessThan(10); });
    const res = await fetch(`${baseUrl}/api/oncall/upfsla/probes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile: 'constructor' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, field: 'profile' });
  });
});
