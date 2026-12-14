/* global afterAll, beforeAll, describe, expect, fetch, jest, test */

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

jest.mock('../app/services/slack', () => ({
  ownerRotation: jest.requireActual('../app/services/slack').ownerRotation,
  postMessage: jest.fn().mockResolvedValue('1700000000.000100'),
  postThreadReply: jest.fn().mockResolvedValue('1700000000.000200'),
  lookupSlackUserByEmail: jest.fn().mockResolvedValue(null),
  findChannelByNameFragment: jest.fn().mockResolvedValue(null),
  joinChannel: jest.fn().mockResolvedValue(undefined),
  postPersonaMessage: jest.fn().mockResolvedValue(undefined),
  inviteToChannel: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn().mockResolvedValue({ sessionId: 's', url: 'https://app.devin.ai/sessions/s' }),
}));

jest.mock('../app/services/sonar-pr-trigger', () => ({
  scheduleVulnerablePR: jest.fn(),
}));

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const express = require('express');
const http = require('http');

const oncallRoutes = require('../app/routes/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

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
  server.close(done);
});

describe('d3209390 BBVA España On-Call skin', () => {
  test('is a native banking skin styled after bbva.es with the demo disclaimer', () => {
    const skin = getOncallSkin('d3209390');
    expect(skin).toMatchObject({
      slug: 'd3209390',
      company: 'BBVA',
      vertical: 'banking',
      hideRibbon: true,
      alertDestination: 'slack',
      page: { file: 'd3209390.html', title: 'Transferencias | BBVA España' },
      theme: { '--accent': '#0C6DFF' },
    });
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A BBVA SITE/);
  });

  test('serves the shimmed transfer page with the banking form contract and mobile tab bar', async () => {
    const res = await fetch(`${baseUrl}/oncall/c/d3209390`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Transferencias | BBVA España</title>');
    expect(html).toContain('NOT ACTUALLY A BBVA SITE');
    expect(html).toContain('const oncallApiPath = "/api/oncall/banking/transfer"');
    ['transferForm', 'fromAccount', 'toAccount', 'amount', 'transferType', 'concept', 'accountTier', 'submitBtn', 'result']
      .forEach((id) => expect(html).toContain(`id="${id}"`));
    expect(html).toContain('<nav class="tabbar"');
    expect(html).toContain('--bb-cta: #0c6dff');
    expect(html).not.toMatch(/Toledo|Almenara|All Demos/);
  });
});
