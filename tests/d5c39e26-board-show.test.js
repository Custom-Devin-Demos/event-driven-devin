/* global describe, expect, test, jest, beforeEach, afterAll */

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn(() => Promise.resolve({ sessionId: 'devin-ideia1', url: 'https://app.devin.ai/sessions/ideia1' })),
}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const http = require('http');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'd5c39e26-'));
process.env.D5C39E26_DATA_DIR = DATA_DIR;

const { createDevinSession } = require('../app/services/devin-api');
const routes = require('../app/routes/verticals/d5c39e26');
const svc = require('../app/services/verticals/d5c39e26');

const PUBLIC = path.join(__dirname, '..', 'app', 'public', 'verticals');

function request(method, urlPath, { body, headers = {}, raw = false } = {}) {
  const app = express();
  app.use(express.json());
  app.use(routes);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
      const req = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path: urlPath,
        method,
        headers: { 'Content-Type': 'application/json', ...headers, 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => server.close(() => resolve({
          status: res.statusCode, headers: res.headers, text: data, body: raw ? null : JSON.parse(data || 'null'),
        })));
      });
      req.on('error', (err) => server.close(() => reject(err)));
      req.end(payload);
    });
  });
}

const tokenFrom = (prompt) => /Bearer ([a-f0-9]{48})/.exec(prompt)[1];
const APP_HTML = '<!doctype html><html lang="pt-BR"><body><h1>App ao vivo</h1></body></html>';

beforeEach(() => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  svc._resetForTests();
  createDevinSession.mockClear();
  delete process.env.D5C39E26_PRESENTER_KEY;
  delete process.env.D5C39E26_BUILDS_PER_DAY;
});

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

describe('static assets', () => {
  test('hub links every segment in show order', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'd5c39e26.html'), 'utf8');
    const order = ['/bradesco/ideias', '/bradesco/cockpit#', '/bradesco/cockpit\'', '/bradesco/voz-do-cliente', '/bradesco/celular', '/bradesco/bia', '/bradesco/filme'];
    const idx = order.map((p) => html.indexOf(p));
    idx.forEach((i) => expect(i).toBeGreaterThan(-1));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  test('ships one self-contained rehearsal app per leader', () => {
    expect(svc.LEADERS).toHaveLength(10);
    for (const leader of svc.LEADERS) {
      const html = fs.readFileSync(path.join(PUBLIC, 'd5c39e26', 'apps', `${leader.slug}.html`), 'utf8');
      expect(html).toContain('lang="pt-BR"');
      expect(html).toContain(leader.name);
      expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=|https?:\/\//);
    }
  });

  test('cockpit config has the five Bots with every executive field', () => {
    const show = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app', 'services', 'verticals', 'd5c39e26-show.json'), 'utf8'));
    expect(show.cockpit.bots).toHaveLength(5);
    for (const bot of show.cockpit.bots) {
      for (const key of ['nome', 'objetivo', 'status', 'progresso', 'ultimaEntrega', 'precisaDeVoce', 'horasEconomizadas', 'custoEvitado']) {
        expect(bot).toHaveProperty(key);
      }
    }
  });
});

describe('pages and mini-apps', () => {
  test('the presenter hub lives at /bradesco/apresentador and every back link points there', () => {
    expect(require('../config/customers/d5c39e26').aliases).toEqual(['bradesco/apresentador']);
    const dir = path.join(__dirname, '../app/public/verticals');
    for (const file of ['d5c39e26.html', 'd5c39e26/cockpit.html', 'd5c39e26/ideias.html', 'd5c39e26/filme.html']) {
      const html = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(html).not.toContain('href="/bradesco"');
      expect(html).toContain('href="/bradesco/apresentador"');
    }
  });

  test.each(['/bradesco/cockpit', '/bradesco/ideias', '/bradesco/filme', '/d5c39e26/ideias'])('%s serves HTML', async (p) => {
    const res = await request('GET', p, { raw: true });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
  });

  test('leader app falls back to rehearsal, sandboxed', async () => {
    const res = await request('GET', '/bradesco/ideias/flavio-bitter', { raw: true });
    expect(res.status).toBe(200);
    expect(res.headers['x-app-source']).toBe('rehearsal');
    expect(res.headers['content-security-policy']).toMatch(/sandbox allow-scripts/);
    expect(res.headers['content-security-policy']).toMatch(/connect-src 'none'/);
    expect(res.text).toContain('check-up');
  });

  test('unknown leader is 404 and path traversal is rejected', async () => {
    expect((await request('GET', '/bradesco/ideias/nobody', { raw: true })).status).toBe(404);
    expect((await request('GET', '/bradesco/ideias/..%2F..%2Fserver', { raw: true })).status).toBe(404);
  });
});

describe('build → publish flow', () => {
  test('build starts a Devin session, publish stores and serves the live app', async () => {
    const build = await request('POST', '/api/d5c39e26/ideias/ney-dias/build', { body: { idea: 'Seguro para bicicletas em 2 toques' } });
    expect(build.status).toBe(200);
    expect(build.body.leader.state).toBe('construindo');
    expect(build.body.leader.sessionUrl).toBe('https://app.devin.ai/sessions/ideia1');
    const [prompt, opts] = createDevinSession.mock.calls[0];
    expect(prompt).toContain('Ney Dias');
    expect(prompt).toContain('Seguro para bicicletas em 2 toques');
    expect(prompt).toContain('/api/d5c39e26/ideias/ney-dias/publish');
    expect(opts.title).toContain('Ney Dias');

    const again = await request('POST', '/api/d5c39e26/ideias/ney-dias/build', { body: { idea: 'Outra ideia qualquer' } });
    expect(again.status).toBe(409);

    const bad = await request('POST', '/api/d5c39e26/ideias/ney-dias/publish', { body: APP_HTML, headers: { 'Content-Type': 'text/html', Authorization: 'Bearer deadbeef' } });
    expect(bad.status).toBe(401);

    const token = tokenFrom(prompt);
    const ok = await request('POST', '/api/d5c39e26/ideias/ney-dias/publish', { body: APP_HTML, headers: { 'Content-Type': 'text/html; charset=utf-8', Authorization: `Bearer ${token}` } });
    expect(ok.status).toBe(200);
    expect(ok.body.url).toMatch(/\/bradesco\/ideias\/ney-dias$/);

    const list = await request('GET', '/api/d5c39e26/ideias');
    const ney = list.body.leaders.find((l) => l.slug === 'ney-dias');
    expect(ney).toMatchObject({ state: 'pronto', live: true, idea: 'Seguro para bicicletas em 2 toques' });
    expect(list.body.usedToday).toBe(1);

    const served = await request('GET', '/bradesco/ideias/ney-dias', { raw: true });
    expect(served.headers['x-app-source']).toBe('live');
    expect(served.text).toContain('App ao vivo');

    // Survives a restart: state and HTML are on disk.
    svc._resetForTests();
    const afterRestart = await request('GET', '/bradesco/ideias/ney-dias', { raw: true });
    expect(afterRestart.text).toContain('App ao vivo');
    expect(JSON.stringify(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'ideias.json'), 'utf8')))).not.toContain(token);

    const reset = await request('POST', '/api/d5c39e26/ideias/ney-dias/reset');
    expect(reset.body.leader.state).toBe('ensaio');
    const replay = await request('POST', '/api/d5c39e26/ideias/ney-dias/publish', { body: APP_HTML, headers: { 'Content-Type': 'text/html', Authorization: `Bearer ${token}` } });
    expect(replay.status).toBe(401);
    expect((await request('GET', '/bradesco/ideias/ney-dias', { raw: true })).headers['x-app-source']).toBe('rehearsal');
  });

  test('publish rejects non-HTML bodies', async () => {
    await request('POST', '/api/d5c39e26/ideias/paulo-cunha/build', { body: { idea: 'Pauta com votos registrados' } });
    const token = tokenFrom(createDevinSession.mock.calls[0][0]);
    const res = await request('POST', '/api/d5c39e26/ideias/paulo-cunha/publish', { body: 'hello', headers: { 'Content-Type': 'text/html', Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('NOT_HTML');
  });

  test('daily cap and idea validation', async () => {
    process.env.D5C39E26_BUILDS_PER_DAY = '1';
    expect((await request('POST', '/api/d5c39e26/ideias/regina-nunes/build', { body: { idea: 'ok' } })).status).toBe(400);
    expect((await request('POST', '/api/d5c39e26/ideias/regina-nunes/build', { body: { idea: 'Metas de poupança' } })).status).toBe(200);
    const capped = await request('POST', '/api/d5c39e26/ideias/vinicius-cruz/build', { body: { idea: 'Painel de sinistralidade' } });
    expect(capped.status).toBe(429);
    expect(capped.body.code).toBe('DAILY_LIMIT');
    expect(createDevinSession).toHaveBeenCalledTimes(1);
  });

  test('presenter key gates build and reset when configured', async () => {
    process.env.D5C39E26_PRESENTER_KEY = 'ensaio-local';
    expect((await request('POST', '/api/d5c39e26/ideias/ney-dias/build', { body: { idea: 'Seguro viagem' } })).status).toBe(401);
    expect((await request('POST', '/api/d5c39e26/ideias/ney-dias/reset')).status).toBe(401);
    const ok = await request('POST', '/api/d5c39e26/ideias/ney-dias/build', { body: { idea: 'Seguro viagem' }, headers: { 'X-Presenter-Key': 'ensaio-local' } });
    expect(ok.status).toBe(200);
    expect((await request('GET', '/api/d5c39e26/ideias')).body.presenterKeyRequired).toBe(true);
  });

  test.each([
    ['', 'nao-configurado', 0],
    ['test-service-key', 'falhou', 1],
  ])('null session with key "%s" → %s, rehearsal app stays', async (key, expected, used) => {
    const KEYS = ['DEVIN_SERVICE_KEY_D5C39E26', 'DEVIN_SERVICE_KEY', 'DEVIN_API_KEY_D5C39E26', 'DEVIN_API_KEY', 'DEVIN_ORG_ID_D5C39E26', 'DEVIN_ORG_ID'];
    const saved = KEYS.map((k) => process.env[k]);
    KEYS.forEach((k) => delete process.env[k]);
    if (key) { process.env.DEVIN_SERVICE_KEY_D5C39E26 = key; process.env.DEVIN_ORG_ID_D5C39E26 = 'org-test'; }
    try {
      createDevinSession.mockResolvedValueOnce(null);
      const res = await request('POST', '/api/d5c39e26/ideias/juliano-marcilio/build', { body: { idea: 'Semáforo dos canais' } });
      expect(res.body.leader.state).toBe(expected);
      expect((await svc.listIdeas()).usedToday).toBe(used);
      expect((await request('GET', '/bradesco/ideias/juliano-marcilio', { raw: true })).headers['x-app-source']).toBe('rehearsal');
    } finally {
      KEYS.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
    }
  });

  test('abandoned builds time out and publish tokens expire', async () => {
    const t0 = Date.now() - 61 * 60 * 1000;
    await svc.startBuild('rogerio-camara', { idea: 'Checklist do comitê' }, t0);
    const token = tokenFrom(createDevinSession.mock.calls[0][0]);
    expect(() => svc.publish('rogerio-camara', `Bearer ${token}`, APP_HTML)).toThrow(expect.objectContaining({ code: 'PUBLISH_TOKEN_EXPIRED' }));
    const list = await request('GET', '/api/d5c39e26/ideias');
    expect(list.body.leaders.find((l) => l.slug === 'rogerio-camara').state).toBe('falhou');
    expect((await request('POST', '/api/d5c39e26/ideias/rogerio-camara/build', { body: { idea: 'Checklist do comitê' } })).status).toBe(200);
  });
});

describe('cockpit and filme APIs', () => {
  test('cockpit returns bots without internal session ids', async () => {
    const res = await request('GET', '/api/d5c39e26/cockpit');
    expect(res.body.success).toBe(true);
    expect(res.body.bots).toHaveLength(5);
    res.body.bots.forEach((b) => expect(b).not.toHaveProperty('devinSessionId'));
  });

  test('data/show.json overrides the shipped config', async () => {
    fs.writeFileSync(path.join(DATA_DIR, 'show.json'), JSON.stringify({ cockpit: { titulo: 'Override', bots: [] }, filme: { titulo: 'Filme X' } }));
    expect((await request('GET', '/api/d5c39e26/cockpit')).body.titulo).toBe('Override');
    expect((await request('GET', '/api/d5c39e26/filme')).body.filme.titulo).toBe('Filme X');
  });
});
