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

const TITLE = 'Line Ops \u2014 LEAP final assembly | GE Aerospace';
const pulse = (body) => fetch(`${baseUrl}/api/oncall/linepulse/pulse`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('a454f53d Line Ops on-call skin', () => {
  test('is a native, unlisted linepulse skin alerting to Teams with responder notes on the card', () => {
    const skin = getOncallSkin('a454f53d');
    expect(skin).toMatchObject({
      company: 'GE Aerospace', vertical: 'linepulse', oncallOnly: true, teamsAlerts: true, alertDestination: 'teams',
      paths: ['/line-ops', '/line-ops/andon'], page: { file: 'a454f53d.html', title: TITLE }, theme: { '--cta': '#005EB8' },
    });
    expect(skin.devinSession.auto).toBeUndefined();
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A GE AEROSPACE SYSTEM/);
    expect(skin.alertCard).toMatchObject({ title: '5xx rate \u2014 GE Aerospace Line Ops: Pulse line', release: 'lineops-web@2026.12.4', team: 'assembly-mes-oncall' });
    expect(skin.devinSession.promptAppendix).toContain('cc @Marcus Delgado (assembly-mes-oncall)');
    expect(ALERT_SCENARIOS.linepulse).toMatchObject({
      page: 'a454f53d.html', apiPath: '/api/a454f53d/pulse', oncallApiPath: '/api/oncall/linepulse/pulse', alertOnStatus: [500], defaultAlertDestination: 'teams', unlisted: true,
    });
    expect(JSON.stringify(ALERT_SCENARIOS.linepulse) + JSON.stringify(skin)).not.toMatch(/\.js|TypeError|TORQUE_PROGRAMS|programId|1B28/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page', async () => {
    const paths = ['/oncall/c/a454f53d', '/a454f53d', '/line-ops', '/line-ops/andon'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    const html = pages[0];
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("var API = '/api/a454f53d/pulse'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/linepulse/pulse"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('NOT ACTUALLY A GE AEROSPACE SYSTEM');
    expect(html).toContain('data-line="L2" aria-pressed="true"');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<link[^>]+href="https?:|<iframe/);
    expect(html).toContain('src="/verticals/a454f53d/ge-aerospace-logo-white.svg"');
  });

  test('the board lists both lines at pulse 0', async () => {
    const res = await fetch(`${baseUrl}/api/oncall/linepulse/lines`);
    const data = await res.json();
    expect(data.lines.map((l) => [l.lineId, l.model, l.pulseNumber])).toEqual([['L2', 'LEAP-1B', 1482], ['L1', 'LEAP-1A', 2117]]);
    expect(data.lines[0].stations.map((s) => s.esn)).toEqual(['602-317', '602-316', '602-315', '602-314', '602-313', '602-312', '602-311']);
  });

  test('pulsing Line 2 (LEAP-1B) fails with a 500 TypeError', async () => {
    const res = await pulse({ lineId: 'L2', pulse: 0 });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'LINE_PULSE_FAILED', error: "We couldn't pulse the line. The line is held at its current position.",
    });
  });

  test('pulsing Line 1 (LEAP-1A) moves every engine one station and loads its programs', async () => {
    const res = await pulse({ lineId: 'l1', pulse: 0 });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, lineId: 'L1', model: 'LEAP-1A', pulse: 1, pulseNumber: 2118, shipped: '598-231', loaded: '598-238', nextInQueue: '598-239' });
    expect(data.pulseId).toMatch(/^PLS-\d{6}$/);
    expect(data.stations.map((s) => [s.id, s.torqueProgram && s.torqueProgram.id])).toEqual([
      ['ST10', null], ['ST20', 'TQ20-1A-14'], ['ST30', 'TQ30-1A-09'], ['ST40', 'TQ40-1A-05'], ['ST50', 'TQ50-1A-21'], ['ST60', null], ['ST70', null],
    ]);
    expect(data.stations[0].workInstruction).toBe('WI-FAN-1A rev C');
  });

  test.each([
    [{}, 'lineId'],
    [{ lineId: '  ' }, 'lineId'],
    [{ lineId: 'L9' }, 'lineId'],
    [{ lineId: 'constructor' }, 'lineId'],
    [{ lineId: 'L1', pulse: -1 }, 'pulse'],
    [{ lineId: 'L1', pulse: 1.5 }, 'pulse'],
    [{ lineId: 'L1', pulse: 17 }, 'pulse'],
  ])('invalid request %j returns 400 for %s', async (body, field) => {
    const res = await pulse(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST', field });
  });
});
