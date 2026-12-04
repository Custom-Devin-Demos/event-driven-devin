/* global describe, expect, test, beforeAll, afterAll, fetch */
const express = require('express');

const router = require('../app/routes/verticals/dfa-pos-migration');

let server;
let base;
const get = (p) => fetch(`${base}${p}`, { redirect: 'manual' });

beforeAll(async () => {
  const app = express();
  app.use(router);
  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise((resolve) => { server.close(resolve); }));

describe('DFA POS migration reports', () => {
  test('/dfa and /duty-free-americas(/) redirect to the report index', async () => {
    for (const entry of ['/dfa', '/duty-free-americas', '/duty-free-americas/']) {
      const res = await get(entry);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/dfa/');
    }
  });

  test('index links the three published reports', async () => {
    const res = await get('/dfa/');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('DUTY FREE AMERICAS');
    for (const id of ['mia-airport', 'mia-airport-fixed', 'texas-border']) {
      expect(html).toContain(`href="${id}/report.html"`);
      expect((await get(`/dfa/${id}/report.html`)).status).toBe(200);
    }
  });

  test('report CSV links resolve and paths outside the reports are not served', async () => {
    expect((await get('/dfa/mia-airport/exceptions.csv')).status).toBe(200);
    expect((await get('/dfa/..%2f..%2fserver.js')).status).toBe(404);
  });
});
