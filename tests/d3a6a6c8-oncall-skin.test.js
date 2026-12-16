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
const { readWindows, receiveAlarmEvent } = require('../app/services/oncall-verticals/upfsla');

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
const p95s = (data, i = -1) => data.sites.map((s) => s.windows.at(i).p95Ms);

describe('d3a6a6c8 izzi NOC user-plane on-call skin', () => {
  test('is a native Spanish upfsla skin whose Devin session targets izzi-network-as-code and must record', () => {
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
    expect(skin.devinSession.promptAppendix).toMatch(/grabación es obligatoria/);
    expect(skin.devinSession.promptAppendix).toMatch(/\?reports=off/);
    expect(skin.devinSession.promptAppendix).not.toMatch(/no vuelvas a usar/);
    expect(ALERT_SCENARIOS.upfsla).toMatchObject({
      page: 'd3a6a6c8.html', apiPath: '/api/d3a6a6c8/alarms', oncallApiPath: '/api/oncall/upfsla/alarms',
      triggerWhen: { event: 'alarm.raise' }, unlisted: true,
    });
    expect(JSON.stringify(ALERT_SCENARIOS.upfsla) + JSON.stringify(skin)).not.toMatch(/\.py|matcher|linear scan|_dl_pdrs/);
  });

  test('skin URL, direct slug and alias serve the same shimmed live monitor', async () => {
    const pages = await Promise.all(['/oncall/c/d3a6a6c8', '/d3a6a6c8', '/izzi-noc'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("fetch('/api/d3a6a6c8/alarms'");
    expect(html).toContain("fetch('/api/oncall/upfsla/windows'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/upfsla/alarms"');
    expect(html).toContain('const triggerWhen = {"event":"alarm.raise"}');
    expect(html).toContain('ESTE NO ES UN SISTEMA REAL DE IZZI');
    expect(html).toContain('id="apply"');
    expect(html).not.toContain('Ejecutar sondeo');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<iframe/);
  });

  test('live windows stay within SLA before CHG-20431 and breach on every site from the first window after it', async () => {
    const res = await fetch(`${baseUrl}/api/oncall/upfsla/windows?count=30`);
    expect(res.status).toBe(200);
    const baseline = await res.json();
    expect(baseline).toMatchObject({ build: 'dbb6caa', windowSeconds: 2, sla: { thresholdMs: 10, breachWindows: 3, clearWindows: 5 } });
    expect(baseline.sites.map((s) => s.site)).toEqual(['CDMX-01', 'GDL-01', 'MTY-01']);
    baseline.sites.forEach((s) => {
      expect(s.windows).toHaveLength(30);
      s.windows.forEach((w) => expect(w.p95Ms).toBeLessThan(10));
    });
    for (let i = 0; i < 20; i += 1) {
      const first = readWindows({ build: 'ca0c0641', n: 0 });
      p95s(first).forEach((v) => expect(v).toBeGreaterThan(10));
      expect(p95s(first)[0]).toBeLessThan(p95s(readWindows({ build: 'ca0c0641', n: 5 }))[0]);
    }
    const steady = readWindows({ build: 'ca0c0641', n: 9 });
    expect(steady.sites[0].windows[0].p95Ms).toBeGreaterThan(60);
    const straddle = readWindows({ build: 'ca0c0641', n: 1, count: 4 });
    straddle.sites.forEach((s) => {
      expect(s.windows[0].p95Ms).toBeLessThan(10);
      expect(s.windows[1].p95Ms).toBeLessThan(10);
      expect(s.windows[3].p95Ms).toBeGreaterThan(10);
    });
    const bad = await fetch(`${baseUrl}/api/oncall/upfsla/windows?build=deadbeef`);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ success: false, field: 'build' });
    expect(() => readWindows({ count: 31 })).toThrow(/count/);
  });

  test('alarm events use the notifier shape and reject anything else', async () => {
    const alarms = [{ site: 'CDMX-01', rule: 'upf-user-plane-latency', value: 71.2 }, { site: 'MTY-01', rule: 'upf-user-plane-latency', value: 19.9 }];
    const res = await fetch(`${baseUrl}/api/oncall/upfsla/alarms`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'alarm.raise', build: 'ca0c0641', alarms }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, event: 'alarm.raise', alarms: [{ site: 'CDMX-01', threshold: 10 }, { site: 'MTY-01' }] });
    expect(receiveAlarmEvent({ event: 'alarm.clear', build: 'dbb6caa', alarms }).event).toBe('alarm.clear');
    const invalid = [
      [{ event: 'alarm.ack', build: 'ca0c0641', alarms }, 'event'],
      [{ event: 'alarm.raise', build: 'x', alarms }, 'build'],
      [{ event: 'alarm.raise', build: 'ca0c0641', alarms: [] }, 'alarms'],
      [{ event: 'alarm.raise', build: 'ca0c0641', alarms: [{ site: 'QRO-01', rule: 'upf-user-plane-latency', value: 1 }] }, 'alarms'],
    ];
    for (const [body, field] of invalid) {
      const r = await fetch(`${baseUrl}/api/oncall/upfsla/alarms`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ success: false, field });
    }
  });
});
