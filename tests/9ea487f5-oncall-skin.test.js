/* global afterAll, beforeAll, describe, expect, fetch, jest, test */

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn().mockResolvedValue({ sessionId: 's', url: 'https://app.devin.ai/sessions/s' }),
}));

const express = require('express');
const http = require('http');

const oncallRoutes = require('../app/routes/oncall');
const verticalRoutes = require('../app/routes/oncall-verticals');
const { getOncallSkin } = require('../config/oncall-skins');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

jest.setTimeout(30000);

let server;
let baseUrl;

beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use(oncallRoutes);
  app.use(verticalRoutes);
  server = http.createServer(app);
  server.listen(0, () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    done();
  });
});

afterAll((done) => { server.close(() => stopGateway().then(() => done())); });

const transfer = (accountTier) => fetch(`${baseUrl}/api/oncall/banking/transfer`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Oncall-Skin': '9ea487f5' },
  body: JSON.stringify({ fromAccount: 'ACCT-1002', toAccount: 'ACCT-1003', amount: 150, accountTier }),
});

describe('9ea487f5 online banking transfer On-Call skin', () => {
  test('is a Slack-routed banking skin whose slow cohort hangs, then fails', () => {
    const skin = getOncallSkin('9ea487f5');
    expect(skin).toMatchObject({
      vertical: 'banking',
      oncallOnly: true,
      alertDestination: 'slack',
      failAfterHang: true,
      triggerWhen: { accountTier: 'standard' },
      paths: ['/caixabank-demo'],
      page: { file: '9ea487f5.html' },
    });
    expect(skin.disclaimer).toBeUndefined();
  });

  test('responder notes orchestrate three QA children from a local BEFORE run', () => {
    const { devinSession } = getOncallSkin('9ea487f5');
    expect(devinSession.auto).toBeUndefined();
    const notes = devinSession.promptAppendix;
    expect(notes).toContain('BEFORE on a local run');
    expect(notes).toContain('Never open or submit the live page');
    expect(notes).toContain('THREE child Devin sessions');
    expect(notes).toContain('?cuenta=premier');
    expect(notes).toContain('Enviar transferencia');
  });

  test('serves the shimmed Spanish transfer page with the banking form', async () => {
    const res = await fetch(`${baseUrl}/oncall/c/9ea487f5`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<html lang="es-ES">');
    expect(html).toContain("fetch('/api/banking/transfer'");
    expect(html).toContain('/api/oncall/banking/transfer');
    ['transferForm', 'fromAccount', 'toAccount', 'amount', 'accountTier', 'submitBtn', 'resetBtn', 'result']
      .forEach((id) => expect(html).toContain(`id="${id}"`));
    expect(html).toContain('>Enviar transferencia</button>');
    expect(html).not.toMatch(/TypeError|stack trace|HOLD_EXPIRED/);
    expect((await fetch(`${baseUrl}/caixabank-demo`)).status).toBe(200);
  });

  test('a standard transfer hangs ~5 s and fails with 504; premium succeeds', async () => {
    const started = Date.now();
    const slow = await transfer('standard');
    expect(slow.status).toBe(504);
    expect(Date.now() - started).toBeGreaterThan(4500);
    const fast = await transfer('premium');
    expect(fast.status).toBe(200);
    expect(await fast.json()).toMatchObject({ success: true });
  });
});
