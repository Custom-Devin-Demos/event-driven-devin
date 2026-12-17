/* global describe, expect, test, jest, beforeAll, afterAll */
jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const http = require('http');

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');
const { ALERT_SCENARIOS, buildOncallSessionPrompt } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');
const { listAliases } = require('../config/customers');

const SLUG = '3f9a6c1e';
const TITLE = 'UST On-the-Run Quote Monitor | Ticker Plant';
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

describe('3f9a6c1e Bloomberg ticker plant on-call skin', () => {
  test('alerts the regular On-Call channel and scopes the session to demo-bloomberg', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin).toMatchObject({
      vertical: 'tickerplant', oncallOnly: true, alertDestination: 'slack', paths: ['/bloomberg-ticker-plant'],
      devinSession: { auto: true, repo: { name: 'COG-GTM/demo-bloomberg', branch: 'main' } },
      page: { file: `${SLUG}.html`, title: TITLE },
      alertCard: { title: '[ticker-plant] Stale Treasury quotes after open' },
    });
    // No channel override: the card goes to SLACK_ONCALL_ALERTS_CHANNEL_ID, not #bloomberg-oncall.
    expect(skin.slackChannelId).toBeUndefined();
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A BLOOMBERG SITE/);
    expect(ALERT_SCENARIOS.tickerplant).toMatchObject({
      apiPath: `/api/${SLUG}/replay`, oncallApiPath: '/api/oncall/tickerplant/replay', oncallOnly: true, unlisted: true, alertOnStatus: [200],
    });
    // The existing /bloomberg (BlazingMQ) alias is untouched.
    expect(listAliases().bloomberg).toBe('bd631c20');
  });

  test('session prompt carries the step 2 task and the demo-bloomberg repository, with no root cause', () => {
    const prompt = buildOncallSessionPrompt(ALERT_SCENARIOS.tickerplant, getOncallSkin(SLUG), 'INC-TEST');
    expect(prompt).toContain('https://github.com/COG-GTM/demo-bloomberg/tree/main');
    expect(prompt).toContain('make replay TAPE=data/open_tape.csv');
    expect(prompt).toContain('add a regression test that replays the recorded feed');
    expect(prompt).not.toContain('COG-GTM/event-driven-devin');
    expect(prompt).not.toMatch(/feed_handler|last_seq|session start resets|sequence numbers restart/i);
  });

  test('skin URL, direct slug and friendly path serve the same shimmed page', async () => {
    const pages = await Promise.all(['/oncall/c/3f9a6c1e', '/3f9a6c1e', '/bloomberg-ticker-plant'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    const html = pages[0];
    pages.slice(1).forEach((page) => expect(page).toEqual(html));
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain("fetch('/api/3f9a6c1e/replay'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/tickerplant/replay"');
    expect(html).toContain('const alertOnStatus = [200]');
    expect(html).toContain('NOT ACTUALLY A BLOOMBERG SITE');
    expect(html).not.toMatch(/<base |<script[^>]+src="https?:/);
  });

  test('replay returns the recorded open: nothing applied after session start, six stale quotes', async () => {
    const res = await fetch(`${baseUrl}/api/oncall/tickerplant/replay`, { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result).toMatchObject({ quotesApplied: 20, droppedDuplicate: 61, staleQuotes: 6 });
    expect(body.result.quotes.every((q) => q.stale)).toBe(true);
    const open = body.tape.findIndex((m) => m.type === 'S');
    expect(body.tape.slice(0, open).every((m) => m.applied)).toBe(true);
    expect(body.tape.slice(open).some((m) => m.applied)).toBe(false);
    expect(new Set(body.tape.filter((m) => m.cusip).map((m) => m.cusip)).size).toBe(6);
  });
});
