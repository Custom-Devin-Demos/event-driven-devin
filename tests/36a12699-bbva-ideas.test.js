/* global describe, expect, test, jest, beforeEach, afterAll */

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn(() => Promise.resolve({ sessionId: 'devin-idea1', url: 'https://app.devin.ai/sessions/idea1' })),
}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const http = require('http');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), '36a12699-'));
process.env.BBVA_IDEAS_DATA_DIR = DATA_DIR;

const { createDevinSession } = require('../app/services/devin-api');
const routes = require('../app/routes/verticals/36a12699');
const svc = require('../app/services/verticals/36a12699');

const PUBLIC = path.join(__dirname, '..', 'app', 'public', 'verticals');
const ENV_KEYS = ['BBVA_IDEAS_PRESENTER_KEY', 'BBVA_IDEAS_BUILDS_PER_DAY', 'BBVA_IDEAS_SIMULATE_BUILDS'];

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
const APP_HTML = '<!doctype html><html lang="es-ES"><body><h1>Prototipo en directo</h1></body></html>';

beforeEach(() => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  svc._resetForTests();
  createDevinSession.mockClear();
  ENV_KEYS.forEach((k) => delete process.env[k]);
});

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

describe('backlog tiles and rehearsal apps', () => {
  test('six role-based tiles, one of them the open-banking personal agent', () => {
    expect(svc.TILES).toHaveLength(6);
    const agent = svc.TILES.find((t) => t.slug === 'agente-personal');
    expect(agent.idea).toMatch(/PSD2/);
    expect(agent.role).toMatch(/Open Banking/);
    for (const t of svc.TILES) {
      expect(t).not.toHaveProperty('name');
      expect(t.suggestions[0]).toBe(t.idea);
    }
  });

  test('ships one self-contained, Spanish, disclaimed rehearsal app per tile', () => {
    for (const t of svc.TILES) {
      const html = fs.readFileSync(path.join(PUBLIC, '36a12699', 'apps', `${t.slug}.html`), 'utf8');
      expect(html).toContain('lang="es-ES"');
      expect(html).toContain(t.role);
      expect(html).toContain(t.idea);
      expect(html).toContain(svc.DISCLAIMER);
      expect(html).toContain('Construido por Devin durante la reunión · datos ficticios');
      expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=|https?:\/\/|localStorage|sessionStorage/);
    }
  });

  test('board page is Spanish, disclaimed and BBVA-styled', () => {
    const html = fs.readFileSync(path.join(PUBLIC, '36a12699.html'), 'utf8');
    expect(html).toContain('lang="es-ES"');
    expect(html).toContain(svc.DISCLAIMER);
    for (const color of ['#070E46', '#001391', '#0C6DFF', '#F7F8F8']) expect(html).toContain(color);
    expect(html).toContain('/api/36a12699/ideas');
  });

  test('nginx lets only the board preview each prototype (SAMEORIGIN)', () => {
    const conf = fs.readFileSync(path.join(__dirname, '..', 'nginx', 'nginx.conf'), 'utf8');
    for (const t of svc.TILES) expect(conf).toContain(`/bbva/ideas/${t.slug} SAMEORIGIN;`);
  });
});

describe('pages', () => {
  test.each(['/bbva/ideas', '/36a12699/ideas'])('%s serves the board', async (p) => {
    const res = await request('GET', p, { raw: true });
    expect(res.status).toBe(200);
    expect(res.text).toContain('Del backlog al prototipo');
  });

  test('tile URL falls back to the rehearsal app under the sandbox CSP', async () => {
    const res = await request('GET', '/bbva/ideas/tesoreria-pymes', { raw: true });
    expect(res.status).toBe(200);
    expect(res.headers['x-app-source']).toBe('rehearsal');
    expect(res.headers['content-security-policy']).toMatch(/sandbox allow-scripts allow-modals/);
    expect(res.headers['content-security-policy']).toMatch(/connect-src 'none'/);
    expect(res.headers['content-security-policy']).toMatch(/frame-ancestors 'self'/);
    expect(res.text).toContain('13 semanas');
  });

  test('unknown tile is 404 and path traversal is rejected', async () => {
    expect((await request('GET', '/bbva/ideas/nadie', { raw: true })).status).toBe(404);
    expect((await request('GET', '/bbva/ideas/..%2F..%2Fserver', { raw: true })).status).toBe(404);
  });
});

describe('build → publish flow', () => {
  test('build starts a Devin session with a Spanish BBVA-styled prompt; publish serves the live app', async () => {
    const idea = 'Agente que negocia y cambia tus suministros por ti';
    const build = await request('POST', '/api/36a12699/ideas/agente-personal/build', { body: { idea } });
    expect(build.status).toBe(200);
    expect(build.body.tile).toMatchObject({ state: 'construyendo', sessionUrl: 'https://app.devin.ai/sessions/idea1' });
    const [prompt, opts] = createDevinSession.mock.calls[0];
    expect(prompt).toContain(idea);
    expect(prompt).toContain('Spanish (Spain)');
    expect(prompt).toContain('#0C6DFF');
    expect(prompt).toContain(svc.DISCLAIMER);
    expect(prompt).toContain('/api/36a12699/ideas/agente-personal/publish');
    expect(opts.title).toContain('Innovación en Clientes');

    expect((await request('POST', '/api/36a12699/ideas/agente-personal/build', { body: { idea: 'Otra idea' } })).status).toBe(409);
    const bad = await request('POST', '/api/36a12699/ideas/agente-personal/publish', { body: APP_HTML, headers: { 'Content-Type': 'text/html', Authorization: 'Bearer deadbeef' } });
    expect(bad.status).toBe(401);

    const token = tokenFrom(prompt);
    const ok = await request('POST', '/api/36a12699/ideas/agente-personal/publish', { body: APP_HTML, headers: { 'Content-Type': 'text/html; charset=utf-8', Authorization: `Bearer ${token}` } });
    expect(ok.status).toBe(200);
    expect(ok.body.url).toMatch(/\/bbva\/ideas\/agente-personal$/);

    const list = await request('GET', '/api/36a12699/ideas');
    expect(list.body.tiles.find((t) => t.slug === 'agente-personal')).toMatchObject({ state: 'listo', live: true, idea });
    expect(list.body.usedToday).toBe(1);

    const served = await request('GET', '/bbva/ideas/agente-personal', { raw: true });
    expect(served.headers['x-app-source']).toBe('live');
    expect(served.text).toContain('Prototipo en directo');

    svc._resetForTests();
    expect((await request('GET', '/bbva/ideas/agente-personal', { raw: true })).text).toContain('Prototipo en directo');
    expect(fs.readFileSync(path.join(DATA_DIR, 'ideas.json'), 'utf8')).not.toContain(token);

    expect((await request('POST', '/api/36a12699/ideas/agente-personal/reset')).body.tile.state).toBe('ensayo');
    const replay = await request('POST', '/api/36a12699/ideas/agente-personal/publish', { body: APP_HTML, headers: { 'Content-Type': 'text/html', Authorization: `Bearer ${token}` } });
    expect(replay.status).toBe(401);
    expect((await request('GET', '/bbva/ideas/agente-personal', { raw: true })).headers['x-app-source']).toBe('rehearsal');
  });

  test('publish rejects non-HTML bodies and expired tokens', async () => {
    const t0 = Date.now();
    await svc.startBuild('voz-cliente', { idea: 'Resumen de reseñas de la app' }, t0);
    const token = tokenFrom(createDevinSession.mock.calls[0][0]);
    expect(() => svc.publish('voz-cliente', `Bearer ${token}`, 'hola', t0)).toThrow(expect.objectContaining({ code: 'NOT_HTML' }));
    expect(() => svc.publish('voz-cliente', `Bearer ${token}`, APP_HTML, t0 + 61 * 60 * 1000)).toThrow(expect.objectContaining({ code: 'PUBLISH_TOKEN_EXPIRED' }));
  });

  test('daily cap and idea validation', async () => {
    process.env.BBVA_IDEAS_BUILDS_PER_DAY = '1';
    expect((await request('POST', '/api/36a12699/ideas/fraude-claro/build', { body: { idea: 'ok' } })).status).toBe(400);
    expect((await request('POST', '/api/36a12699/ideas/fraude-claro/build', { body: { idea: 'Alertas de fraude claras' } })).status).toBe(200);
    const capped = await request('POST', '/api/36a12699/ideas/riesgo-explicado/build', { body: { idea: 'Explicador de crédito' } });
    expect(capped.status).toBe(429);
    expect(capped.body.code).toBe('DAILY_LIMIT');
    expect(createDevinSession).toHaveBeenCalledTimes(1);
  });

  test('presenter key gates build and reset when configured', async () => {
    process.env.BBVA_IDEAS_PRESENTER_KEY = 'ensayo-local';
    expect((await request('POST', '/api/36a12699/ideas/tesoreria-pymes/build', { body: { idea: 'Previsión de caja' } })).status).toBe(401);
    expect((await request('POST', '/api/36a12699/ideas/tesoreria-pymes/reset')).status).toBe(401);
    const ok = await request('POST', '/api/36a12699/ideas/tesoreria-pymes/build', { body: { idea: 'Previsión de caja' }, headers: { 'X-Presenter-Key': 'ensayo-local' } });
    expect(ok.status).toBe(200);
    expect((await request('GET', '/api/36a12699/ideas')).body.presenterKeyRequired).toBe(true);
  });

  test('unconfigured Devin keeps the rehearsal app and refunds the daily cap', async () => {
    const KEYS = ['DEVIN_SERVICE_KEY_36A12699', 'DEVIN_SERVICE_KEY', 'DEVIN_API_KEY_36A12699', 'DEVIN_API_KEY', 'DEVIN_ORG_ID_36A12699', 'DEVIN_ORG_ID'];
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    KEYS.forEach((k) => delete process.env[k]);
    createDevinSession.mockResolvedValueOnce(null);
    try {
      const res = await request('POST', '/api/36a12699/ideas/asistente-desarrollo/build', { body: { idea: 'Del ticket al PR' } });
      expect(res.body.tile.state).toBe('no-configurado');
      expect((await request('GET', '/api/36a12699/ideas')).body.usedToday).toBe(0);
      expect((await request('GET', '/bbva/ideas/asistente-desarrollo', { raw: true })).headers['x-app-source']).toBe('rehearsal');
    } finally {
      KEYS.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    }
  });

  test('simulation mode publishes the rehearsal app without starting Devin', async () => {
    jest.useFakeTimers();
    process.env.BBVA_IDEAS_SIMULATE_BUILDS = '1';
    try {
      const entry = await svc.startBuild('riesgo-explicado', { idea: 'Explicador de crédito' });
      expect(entry.state).toBe('construyendo');
      expect(createDevinSession).not.toHaveBeenCalled();
      jest.advanceTimersByTime(9000);
      expect(svc.resolveAppFile('riesgo-explicado').live).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});
