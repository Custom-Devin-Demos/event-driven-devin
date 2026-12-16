/* global afterAll, beforeAll, describe, expect, fetch, test */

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

describe('813bc81b Wonder checkout On-Call skin', () => {
  test('is a Slack-routed banking skin that pages only for the standard checkout', () => {
    expect(getOncallSkin('813bc81b')).toMatchObject({
      company: 'Wonder',
      vertical: 'banking',
      alertDestination: 'slack',
      triggerWhen: { accountTier: 'standard' },
      page: { file: '813bc81b.html', title: 'Checkout | Wonder' },
    });
  });

  test('responder notes orchestrate three QA children from a local BEFORE run', () => {
    const { devinSession } = getOncallSkin('813bc81b');
    expect(devinSession.auto).toBeUndefined();
    const notes = devinSession.promptAppendix;
    expect(notes).toContain('BEFORE on a local run');
    expect(notes).toContain('Never open or submit the live page');
    expect(notes).toContain('THREE child Devin sessions');
    expect(notes).toContain('?tier=premium');
    expect(notes).toContain('Place order');
  });

  test('serves the shimmed checkout with the banking form and the tier switch', async () => {
    const res = await fetch(`${baseUrl}/oncall/c/813bc81b`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Checkout | Wonder</title>');
    expect(html).toContain('NOT ACTUALLY A WONDER SITE');
    expect(html).toContain("fetch('/api/banking/transfer'");
    expect(html).toContain('/api/oncall/banking/transfer');
    ['transferForm', 'fromAccount', 'toAccount', 'amount', 'accountTier', 'submitBtn', 'result']
      .forEach((id) => expect(html).toContain(`id="${id}"`));
    expect(html).toContain('>Place order</button>');
    expect(html).toContain("get('tier') === 'premium' ? 'premium' : 'standard'");
    expect(html).toContain('accountTier: TIER,');
  });
});
