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

describe('918a80b0 Mercadona grocery checkout On-Call skin', () => {
  test('is a Slack-routed banking skin without a disclaimer bar', () => {
    const skin = getOncallSkin('918a80b0');
    expect(skin).toMatchObject({
      company: 'Mercadona',
      vertical: 'banking',
      oncallOnly: true,
      alertDestination: 'slack',
      triggerWhen: { accountTier: 'standard' },
      paths: ['/mercadona'],
      page: { file: '918a80b0.html', title: 'Confirmar pedido | Mercadona' },
    });
    expect(skin.disclaimer).toBeUndefined();
  });

  test('responder notes orchestrate three QA children from a local BEFORE run', () => {
    const { devinSession } = getOncallSkin('918a80b0');
    expect(devinSession.auto).toBeUndefined();
    const notes = devinSession.promptAppendix;
    expect(notes).toContain('BEFORE on a local run');
    expect(notes).toContain('Never open or submit the live page');
    expect(notes).toContain('THREE child Devin sessions');
    expect(notes).toContain('?tier=premium');
    expect(notes).toContain('Hacer pedido');
  });

  test('serves the shimmed Spanish checkout with the banking form', async () => {
    const res = await fetch(`${baseUrl}/oncall/c/918a80b0`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<html lang="es-ES">');
    expect(html).toContain('<title>Confirmar pedido | Mercadona</title>');
    expect(html).toContain("fetch('/api/banking/transfer'");
    expect(html).toContain('/api/oncall/banking/transfer');
    expect(html).not.toContain('NOT ACTUALLY A MERCADONA SITE');
    ['transferForm', 'fromAccount', 'toAccount', 'amount', 'accountTier', 'submitBtn', 'resetBtn', 'result']
      .forEach((id) => expect(html).toContain(`id="${id}"`));
    expect(html).toContain('>Hacer pedido</button>');
  });

  test('uses the tienda header: horizontal logo, search, cart button and slot picker', async () => {
    const html = await (await fetch(`${baseUrl}/oncall/c/918a80b0`)).text();
    expect(html).toContain('<a class="logo" href="#" aria-label="Mercadona, inicio"><svg viewBox="0 0 208 30"');
    expect(html).toContain('placeholder="Buscar productos"');
    expect(html).toContain('id="cartButton" aria-label="Mostrar carro"');
    expect([...html.matchAll(/<input type="radio" name="slot" value="([^"]+)"/g)].map((m) => m[1]))
      .toEqual(['ACCT-1002', 'ACCT-1003', 'ACCT-EXT-001']);
  });

  test('default cart clears the 60 € minimum order', async () => {
    const html = await (await fetch(`${baseUrl}/oncall/c/918a80b0`)).text();
    const lines = [...html.matchAll(/p: (\d+), q: (\d+),/g)].map(([, p, q]) => Number(p) * Number(q));
    expect(lines).toHaveLength(11);
    const items = lines.reduce((a, b) => a + b, 0);
    expect(items).toBe(6110);
    expect(items).toBeGreaterThanOrEqual(6000);
  });
});
