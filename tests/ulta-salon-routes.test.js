/* global afterAll, beforeAll, describe, expect, fetch, test */

const fs = require('fs');
const path = require('path');
const express = require('express');
const router = require('../app/routes/verticals/ulta-salon');

const ASSETS = path.join(__dirname, '..', 'app', 'public', 'verticals', 'ulta-salon-app', 'assets');

describe('Ulta salon static page routes', () => {
  let server;
  let base;

  beforeAll(async () => {
    const app = express();
    app.use(express.static(path.join(__dirname, '..', 'app', 'public'), { index: false }));
    app.use(router);
    await new Promise((resolve) => {
      server = app.listen(0, resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));

  test.each(['/ulta-salon', '/ulta-salon/'])('GET %s returns the page without a redirect', async (p) => {
    const res = await fetch(base + p, { redirect: 'manual' });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<title>Book a salon visit | Ulta Beauty (internal demo, not affiliated)</title>');
    expect(html).toMatch(/src="\/ulta-salon\/assets\/index-[\w-]+\.js"/);
  });

  test('bundle runs in static demo mode (no slot-alerts API calls)', () => {
    const js = fs.readdirSync(ASSETS).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(ASSETS, f), 'utf8')).join('');
    expect(js).toContain('A salon slot just opened');
    expect(js).not.toContain('/api/slot-alerts');
  });

  test('JS, CSS and font assets are served under /ulta-salon/assets', async () => {
    const files = fs.readdirSync(ASSETS).filter((f) => /\.(js|css|ttf)$/.test(f));
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) {
      const res = await fetch(`${base}/ulta-salon/assets/${f}`);
      expect(res.status).toBe(200);
    }
  });
});
