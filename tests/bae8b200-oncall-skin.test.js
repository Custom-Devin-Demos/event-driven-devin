jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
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

const PUBLIC = path.join(__dirname, '../app/public');
const TITLE = 'Harrison.Rad 2 \u2014 Draft report | Harrison.ai';
const draft = (body) => fetch(`${baseUrl}/api/oncall/reportdraft/drafts`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('bae8b200 Harrison.Rad 2 on-call skin', () => {
  test('is a native, unlisted reportdraft skin alerting to Slack only on a failed draft', () => {
    const skin = getOncallSkin('bae8b200');
    expect(skin).toMatchObject({
      company: 'Harrison.ai', vertical: 'reportdraft', oncallOnly: true, alertDestination: 'slack',
      paths: ['/harrison-rad', '/harrison-rad2'], page: { file: 'bae8b200.html', title: TITLE }, theme: { '--cta': '#0972F1' },
    });
    expect(skin.teamsAlerts).toBeUndefined();
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A HARRISON\.AI SITE/);
    expect(skin.alertCard).toMatchObject({ title: '5xx rate \u2014 Harrison.Rad 2: Draft report', release: 'rad2-web@2026.12.3', team: 'rad2-reporting-oncall' });
    expect(skin.devinSession.promptAppendix).toContain('cc @Priya Raman (rad2-reporting-oncall)');
    const scenario = ALERT_SCENARIOS.reportdraft;
    expect(scenario).toMatchObject({
      page: 'bae8b200.html', apiPath: '/api/bae8b200/drafts', oncallApiPath: '/api/oncall/reportdraft/drafts', alertOnStatus: [500], unlisted: true,
    });
    expect(JSON.stringify(scenario) + JSON.stringify(skin)).not.toMatch(/\.js|TypeError|REPORT_TEMPLATES|BodyPartExamined|HEAD/);
  });

  test('skin URL, direct slug and aliases serve the same shimmed page with self-hosted assets', async () => {
    const paths = ['/oncall/c/bae8b200', '/bae8b200', '/harrison-rad', '/harrison-rad2'];
    const pages = await Promise.all(paths.map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    const html = pages[0];
    pages.slice(1).forEach((page) => expect(page).toEqual(html));
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("var API = '/api/bae8b200/drafts'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/reportdraft/drafts"');
    expect(html).toContain('const alertOnStatus = [500]');
    expect(html).toContain('NOT ACTUALLY A HARRISON.AI SITE');
    expect(html).toContain('data-study="RAD2-CTB-0412" aria-pressed="true"');
    expect(html).toContain('data-study="RAD2-CXR-0388"');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:|<iframe|googletagmanager|chat\.harrison\.ai/);
    const assets = [...new Set(html.match(/\/verticals\/bae8b200\/[^"')\s&]+/g))];
    const slices = fs.readdirSync(path.join(PUBLIC, 'verticals/bae8b200/img/ct-brain'));
    expect(assets.length).toBeGreaterThanOrEqual(5);
    expect(assets.filter((a) => !fs.existsSync(path.join(PUBLIC, a)))).toEqual([]);
    expect(slices).toHaveLength(31);
  });

  test('drafting the CT Brain study fails with a 500 TypeError', async () => {
    const res = await draft({ studyId: 'RAD2-CTB-0412', indication: 'Sudden onset severe headache' });
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      success: false, errorClass: 'TypeError', code: 'REPORT_DRAFT_FAILED', error: "We couldn't draft a report for this study. Please try again.",
    });
  });

  test('the chest X-ray drafts a structured report with every finding linked to the image', async () => {
    const res = await draft({ studyId: 'rad2-cxr-0388' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ success: true, studyId: 'RAD2-CXR-0388', model: 'Harrison.Rad 2', modality: 'DX', title: 'Chest radiograph', linkedFindings: 4 });
    expect(data.draftId).toMatch(/^HR2-\d{6}$/);
    expect(data.sections.map((s) => s.title)).toEqual(['Lines and tubes', 'Lungs and pleura', 'Heart and mediastinum', 'Bones and soft tissues']);
    data.sections.flatMap((s) => s.findings).forEach((f) => {
      expect(f.id).toMatch(/^F\d$/);
      expect(f.image.slice).toBe(0);
      expect(f.image.box).toHaveLength(4);
    });
    expect(data.impression).toEqual(['No acute cardiopulmonary abnormality.']);
  });

  test.each([
    [{}, 'studyId'],
    [{ studyId: '   ' }, 'studyId'],
    [{ studyId: 'RAD2-CTB-9999' }, 'studyId'],
    [{ studyId: 'constructor' }, 'studyId'],
  ])('invalid request %j returns 400 for %s', async (body, field) => {
    const res = await draft(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'INVALID_REQUEST', field });
  });
});
