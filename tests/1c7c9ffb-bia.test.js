/* global describe, expect, test, jest, beforeEach */

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn(() => Promise.resolve({ sessionId: 'devin-bia1', url: 'https://app.devin.ai/sessions/bia1' })),
}));
jest.mock('axios');

const express = require('express');
const http = require('http');
const axios = require('axios');

const { createDevinSession } = require('../app/services/devin-api');
const routes = require('../app/routes/verticals/1c7c9ffb');
const bia = require('../app/services/verticals/1c7c9ffb');

function request(method, path, body) {
  const app = express();
  app.use(express.json());
  app.use(routes);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path,
        method,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => server.close(() => resolve({ status: res.statusCode, body: JSON.parse(raw) })));
      });
      req.on('error', (err) => server.close(() => reject(err)));
      req.end(payload);
    });
  });
}

const chat = async (message) => (await request('POST', '/api/1c7c9ffb/chat', { message })).body.reply;
const NOW = new Date('2026-12-02T15:00:00Z');

beforeEach(() => {
  jest.clearAllMocks();
  bia._skillRequests.clear();
  delete process.env.BIA_SKILL_REQUESTS_PER_DAY;
});

describe('fictional data', () => {
  test('about 3 months of deterministic transactions with everyday merchants', () => {
    const a = bia.buildTransactions('2026-12-02');
    expect(a).toEqual(bia.buildTransactions('2026-12-02'));
    expect(a[a.length - 1].date).toBe('2026-10-01');
    expect(a[0].date <= '2026-12-02').toBe(true);
    const merchants = new Set(a.map((t) => t.merchant));
    for (const m of ['Uber', 'iFood', 'Drogasil']) expect(merchants).toContain(m);
    expect(a.some((t) => t.category === 'Supermercado')).toBe(true);
    expect(a.every((t) => Number.isInteger(t.amountCents))).toBe(true);
  });

  test('balance and invoice are consistent with the transactions', () => {
    const txs = bia.buildTransactions('2026-12-02');
    expect(bia.balanceCents(txs)).toBeGreaterThan(0);
    const inv = bia.currentInvoice(txs, '2026-12-02');
    expect(inv.closingDate).toBe('2026-12-25');
    expect(inv.dueDate).toBe('2027-01-05');
    expect(inv.availableCents + inv.totalCents).toBe(inv.limitCents);
  });

  test('profile lists skills and the spend-by-merchant gap', async () => {
    const res = await request('GET', '/api/1c7c9ffb/profile');
    expect(res.status).toBe(200);
    expect(res.body.customer.firstName).toBe('Mariana');
    expect(res.body.skills.map((s) => s.id)).toEqual(['saldo', 'lancamentos', 'fatura', 'pix', 'tarifas']);
    expect(res.body.gaps.map((g) => g.id)).toEqual(['gastos']);
  });
});

describe('BIA chat skills', () => {
  test.each([
    ['Qual é o meu saldo?', 'saldo', 'balance'],
    ['Últimos lançamentos', 'lancamentos', 'transactions'],
    ['Quanto está a fatura do cartão?', 'fatura', 'invoice'],
    ['Quais tarifas eu pago?', 'tarifas', 'fees'],
    ['Fazer um Pix', 'pix', 'pix-contacts'],
  ])('%s → %s', async (message, skill, cardType) => {
    const reply = await chat(message);
    expect(reply).toMatchObject({ skill, supported: true });
    expect(reply.card.type).toBe(cardType);
    expect(reply.text).toMatch(/\S/);
  });

  test('saldo is formatted in reais', () => {
    expect(bia.answer('saldo', NOW).text).toMatch(/R\$ \d{1,3}(\.\d{3})*,\d{2}/);
  });

  test('Pix parses Brazilian amounts and saved contacts', () => {
    expect(bia.answer('Pix de R$ 50 para a Ana', NOW).card).toMatchObject({ type: 'pix-confirm', contactId: 'ana', amount: 50 });
    expect(bia.answer('transferir 1.200,50 para o Carlos', NOW).card).toMatchObject({ contactId: 'carlos', amount: 1200.5 });
    expect(bia.answer('pix de 10000 para ana', NOW).card).toBeUndefined();
  });

  test('negative Pix amounts are not turned positive', () => {
    expect(bia.answer('Pix de R$ -50 para a Ana', NOW).card.type).not.toBe('pix-confirm');
  });

  test('explicit skill keywords win over generic ones', () => {
    expect(bia.matchIntent('Qual a tarifa do Pix?')).toBe('tarifas');
    expect(bia.matchIntent('Últimas compras no cartão')).toBe('lancamentos');
  });

  test('a card bill payment keeps its amount when its cycle leaves the window', () => {
    const pay = (today) => bia.buildTransactions(today).find((t) => t.id === '20261105-fatura').amountCents;
    expect(pay('2027-01-02')).toBe(pay('2026-12-02'));
  });

  test('confirming a Pix returns a simulated receipt and validates input', async () => {
    const ok = await request('POST', '/api/1c7c9ffb/pix', { contactId: 'joana', amount: 25 });
    expect(ok.status).toBe(200);
    expect(ok.body.receipt).toMatchObject({ to: 'Joana Pereira', amount: 25, simulated: true });
    expect((await request('POST', '/api/1c7c9ffb/pix', { contactId: 'nobody', amount: 25 })).status).toBe(400);
    expect((await request('POST', '/api/1c7c9ffb/pix', { contactId: 'ana', amount: 9999 })).body.code).toBe('PIX_LIMIT');
  });

  test.each([
    'BIA, quanto gastei com Uber este mês?',
    'quanto gastei no ifood mês passado',
    'Gastos com farmácia',
  ])('spend by merchant/category is not supported yet: %s', async (message) => {
    const reply = await chat(message);
    expect(reply).toMatchObject({ skill: 'gastos', supported: false });
    expect(reply.text).toMatch(/^Ainda não sei/);
  });

  test('unknown questions get a polite fallback', async () => {
    const reply = await chat('qual a previsão do tempo?');
    expect(reply.skill).toBeNull();
    expect(reply.text).toMatch(/não entendi/);
  });
});

describe('Ensinar uma nova habilidade', () => {
  test('starts a Devin session scoped to the BIA files', async () => {
    const res = await request('POST', '/api/1c7c9ffb/skill-requests', { request: 'Responder quanto o cliente gastou com Uber este mês', name: 'Apresentador' });
    expect(res.status).toBe(200);
    expect(res.body.request).toMatchObject({ state: 'working', sessionUrl: 'https://app.devin.ai/sessions/bia1' });
    expect(res.body.request.name).toBeUndefined();
    const [prompt, opts] = createDevinSession.mock.calls[0];
    expect(prompt).toContain('> Responder quanto o cliente gastou com Uber este mês');
    expect(prompt).toContain('app/public/verticals/1c7c9ffb.html');
    expect(prompt).toContain('tests/1c7c9ffb-bia.test.js');
    expect(prompt).toContain('SKILL_GAPS');
    expect(opts.repos).toEqual(['COG-GTM/event-driven-devin']);
    expect(opts.title).toMatch(/^BIA skill:/);
    const list = await request('GET', '/api/1c7c9ffb/skill-requests');
    expect(list.body.usedToday).toBe(1);
    expect(list.body.requests).toHaveLength(1);
  });

  test('rejects too-short requests', async () => {
    const res = await request('POST', '/api/1c7c9ffb/skill-requests', { request: 'oi' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('SKILL_TOO_SHORT');
    expect(createDevinSession).not.toHaveBeenCalled();
  });

  test('enforces the daily cap', async () => {
    process.env.BIA_SKILL_REQUESTS_PER_DAY = '1';
    await request('POST', '/api/1c7c9ffb/skill-requests', { request: 'Somar gastos por categoria no mês' });
    const second = await request('POST', '/api/1c7c9ffb/skill-requests', { request: 'Somar gastos por categoria no mês' });
    expect(second.status).toBe(429);
    expect(second.body.code).toBe('SKILL_REQUEST_LIMIT');
    expect(createDevinSession).toHaveBeenCalledTimes(1);
  });

  test.each([
    [{}, 'not-configured'],
    [{ DEVIN_SERVICE_KEY_1C7C9FFB: 'test-key' }, 'failed'],
  ])('a session that does not start is reported as not-configured or failed (%j)', async (env, state) => {
    const keys = ['DEVIN_SERVICE_KEY_1C7C9FFB', 'DEVIN_SERVICE_KEY', 'DEVIN_API_KEY_1C7C9FFB', 'DEVIN_API_KEY'];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    keys.forEach((k) => delete process.env[k]);
    Object.assign(process.env, env);
    try {
      createDevinSession.mockResolvedValueOnce(null);
      const res = await request('POST', '/api/1c7c9ffb/skill-requests', { request: 'Somar gastos por categoria no mês' });
      expect(res.body.request.state).toBe(state);
    } finally {
      keys.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    }
  });

  test('polling picks up the pull request from the Devin session', async () => {
    process.env.DEVIN_SERVICE_KEY_1C7C9FFB = 'test-key';
    process.env.DEVIN_ORG_ID_1C7C9FFB = 'org-test';
    try {
      const created = await request('POST', '/api/1c7c9ffb/skill-requests', { request: 'Somar gastos por categoria no mês' });
      axios.get.mockResolvedValueOnce({ data: { status: 'running', status_detail: 'working', pull_requests: [{ pr_url: 'https://github.com/COG-GTM/event-driven-devin/pull/1' }] } });
      const res = await request('GET', `/api/1c7c9ffb/skill-requests/${created.body.request.id}`);
      expect(res.body.request).toMatchObject({ state: 'pr-opened', prUrl: 'https://github.com/COG-GTM/event-driven-devin/pull/1' });
      expect(axios.get.mock.calls[0][0]).toContain('/organizations/org-test/sessions/devin-bia1');
      expect((await request('GET', '/api/1c7c9ffb/skill-requests/nope')).status).toBe(404);
      const other = await request('POST', '/api/1c7c9ffb/skill-requests', { request: 'Somar gastos por categoria no mês' });
      axios.get.mockResolvedValueOnce({ data: { status: 'error' } });
      expect((await request('GET', `/api/1c7c9ffb/skill-requests/${other.body.request.id}`)).body.request.state).toBe('failed');
    } finally {
      delete process.env.DEVIN_SERVICE_KEY_1C7C9FFB;
      delete process.env.DEVIN_ORG_ID_1C7C9FFB;
    }
  });
});
