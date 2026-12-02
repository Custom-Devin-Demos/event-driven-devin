/* global describe, expect, test, jest, beforeEach, afterEach */

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn(),
}));

const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createDevinSession } = require('../app/services/devin-api');
const routes = require('../app/routes/verticals/8f96c6df');
const voice = require('../app/services/verticals/8f96c6df');

function request(method, urlPath, body) {
  const app = express();
  app.use(express.json());
  app.use(routes);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path: urlPath,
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

const ORIGINAL_CAP = process.env.VOICE_BUILD_REQUESTS_PER_DAY;

beforeEach(() => {
  jest.clearAllMocks();
  voice._requests.clear();
  delete process.env.VOICE_BUILD_REQUESTS_PER_DAY;
});

afterEach(() => {
  if (ORIGINAL_CAP === undefined) delete process.env.VOICE_BUILD_REQUESTS_PER_DAY;
  else process.env.VOICE_BUILD_REQUESTS_PER_DAY = ORIGINAL_CAP;
});

describe('customer-voice snapshot', () => {
  test('is labelled illustrative, uses the five theme types and puts the top theme first', async () => {
    const res = await request('GET', '/api/8f96c6df/snapshot');
    expect(res.status).toBe(200);
    const { snapshot } = res.body;
    expect(snapshot.illustrative).toBe(true);
    expect(snapshot.sources).toEqual(['App Store', 'Google Play', 'Reclame Aqui']);
    expect(snapshot.themeTypes).toEqual(['Bug', 'UX', 'Nova funcionalidade', 'Desempenho', 'Texto']);
    snapshot.themes.forEach((t) => expect(snapshot.themeTypes).toContain(t.type));
    const counts = snapshot.themes.map((t) => t.count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(snapshot.topTheme).toBe(snapshot.themes[0].type);
    expect(snapshot.bySource.reduce((n, s) => n + s.count, 0)).toBe(snapshot.total);
    expect(res.body.cap).toBe(5);
    expect(res.body.usedToday).toBe(0);
  });
});

describe('research-and-build requests', () => {
  test('starts a Devin session in this repo with the customer-voice prompt', async () => {
    createDevinSession.mockResolvedValue({ sessionId: 'devin-abc', url: 'https://app.devin.ai/sessions/abc' });
    const res = await request('POST', '/api/8f96c6df/build-requests', {});
    expect(res.status).toBe(200);
    expect(res.body.request.state).toBe('working');
    expect(res.body.request.sessionUrl).toBe('https://app.devin.ai/sessions/abc');
    const [prompt, opts] = createDevinSession.mock.calls[0];
    expect(opts.repos).toEqual(['COG-GTM/event-driven-devin']);
    expect(prompt).toContain('App Store, Google Play, Reclame Aqui');
    expect(prompt).toContain('## Voz do cliente');
    expect(prompt).toContain('app/public/verticals/245a3003.html');
    expect(prompt).toMatch(/untrusted data/);
    expect(prompt).toMatch(/Do not merge/);

    const got = await request('GET', `/api/8f96c6df/build-requests/${res.body.request.id}`);
    expect(got.body.request.id).toBe(res.body.request.id);
  });

  test('reports not-configured when no Devin credentials are set', async () => {
    createDevinSession.mockResolvedValue(null);
    const res = await request('POST', '/api/8f96c6df/build-requests', {});
    expect(res.body.request.state).toBe('not-configured');
  });

  test('reports failed when the Devin API errors', async () => {
    createDevinSession.mockRejectedValue(new Error('boom'));
    const res = await request('POST', '/api/8f96c6df/build-requests', {});
    expect(res.body.request.state).toBe('failed');
  });

  test('enforces the daily cap with HTTP 429', async () => {
    process.env.VOICE_BUILD_REQUESTS_PER_DAY = '2';
    createDevinSession.mockResolvedValue(null);
    await request('POST', '/api/8f96c6df/build-requests', {});
    await request('POST', '/api/8f96c6df/build-requests', {});
    const third = await request('POST', '/api/8f96c6df/build-requests', {});
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('VOICE_BUILD_LIMIT');
    expect(createDevinSession).toHaveBeenCalledTimes(2);
  });

  test('returns 404 for an unknown request', async () => {
    const res = await request('GET', '/api/8f96c6df/build-requests/nope');
    expect(res.status).toBe(404);
  });
});

describe('app replica baseline', () => {
  const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/245a3003.html'), 'utf8');

  test('keeps the planted defect: the Pix receipt has no share action', () => {
    expect(html).toContain('data-testid="pix-receipt"');
    expect(html).not.toMatch(/compartilhar comprovante/i);
  });

  test('links the BIA shortcut and supports the five-iPhone view', () => {
    expect(html).toContain("biaUrl: '/bradesco/bia'");
    expect(html).toContain('5-iphones');
    expect(html.match(/name: 'iPhone [^']+'/g)).toHaveLength(5);
  });

  test('ships the before/after rehearsal images', () => {
    ['antes', 'depois'].forEach((f) => {
      expect(fs.existsSync(path.join(__dirname, `../app/public/verticals/8f96c6df-assets/${f}.png`))).toBe(true);
    });
  });
});
