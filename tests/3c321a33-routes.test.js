/* global afterAll, beforeAll, describe, expect, fetch, test */

const path = require('path');
const express = require('express');
const router = require('../app/routes/verticals/3c321a33');

describe('Bradesco site público routes', () => {
  let server;
  let base;

  beforeAll(async () => {
    const app = express();
    // Same order as app/server.js: static public files are mounted before vertical routers.
    app.use(express.static(path.join(__dirname, '..', 'app', 'public'), { index: false }));
    app.use(router);
    await new Promise((resolve) => {
      server = app.listen(0, resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  test.each(['/3c321a33', '/bradesco/site'])('GET %s returns 200 without a directory redirect', async (p) => {
    const res = await fetch(base + p, { redirect: 'manual' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
  });

  test('assets are served under /bradesco/site/static', async () => {
    const res = await fetch(`${base}/bradesco/site/static/css/site.css`, { redirect: 'manual' });
    expect(res.status).toBe(200);
  });
});
