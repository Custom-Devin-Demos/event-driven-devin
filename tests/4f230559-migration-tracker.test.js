const express = require('express');
const { SNAPSHOTS, getSnapshot, renderPage } = require('../app/services/verticals/4f230559');
const router = require('../app/routes/verticals/4f230559');

async function withServer(run) {
  const app = express();
  app.use(router);
  const server = app.listen(0);
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { server.close(); }
}

describe('4f230559 iDempiere migration tracker', () => {
  test('snapshot covers the five journeys and executive data', () => {
    const s = getSnapshot('nouf');
    expect(s.journeys.map((j) => j.name)).toEqual(['Order-to-Cash', 'Procure-to-Pay', 'Record-to-Report', 'Inventory & movement', 'Manufacturing']);
    expect(['green', 'amber', 'red']).toContain(s.status);
    expect(s.kpis).toHaveLength(6);
    expect(s.oracleSql.baseline).toBe(s.oracleSql.breakdown.NVL + s.oracleSql.breakdown.outerJoinPlus + s.oracleSql.breakdown.SYSDATE);
    s.journeys.forEach((j) => {
      expect(j.stage).toBeGreaterThanOrEqual(0);
      expect(j.stage).toBeLessThanOrEqual(4);
      expect(['green', 'amber', 'red']).toContain(j.rag);
    });
    s.timeline.forEach((r) => expect(new Date(r.end) >= new Date(r.start)).toBe(true));
    expect(s.oracleSql.actual.length).toBeGreaterThan(0);
    expect(s.timeline.length).toBeGreaterThan(0);
    expect(s.volumeShare.length).toBeGreaterThan(1);
    ['decisions', 'risks'].forEach((key) => expect(Array.isArray(s[key])).toBe(true));
    ['monolith', 'services', 'qa'].forEach((key) => expect(s[key].length).toBeGreaterThan(0));
    ['changed', 'slipped', 'decisions'].forEach((key) => expect(Array.isArray(s.digest[key])).toBe(true));
  });

  test('tenant lookup is case-insensitive and rejects unknown tenants', () => {
    expect(getSnapshot('NOUF')).toBe(getSnapshot('nouf'));
    ['someone-else', 'constructor', 'toString', '__proto__'].forEach((tenant) => {
      expect(() => getSnapshot(tenant)).toThrow(expect.objectContaining({ status: 404 }));
    });
  });

  test('page is served with the tenant snapshot injected', async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/4f230559/nouf`);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-robots-tag')).toBe('noindex');
      const html = await res.text();
      expect(html).not.toContain('/*__SNAPSHOT__*/');
      expect(html).toContain('"repo":"COG-GTM/idempiere"');
      expect(html).toBe(renderPage('nouf'));
    });
  });

  test('injected JSON cannot close the script tag', () => {
    SNAPSHOTS.probe = { note: '</script><img src=x>', cost: '$$ and $&' };
    try {
      const html = renderPage('probe');
      expect(html).toContain('\\u003c/script>');
      expect(html.match(/<\/script>/g)).toHaveLength(1);
      expect(html).toContain('"cost":"$$ and $&"');
    } finally { delete SNAPSHOTS.probe; }
  });

  test('snapshot API returns JSON for the bot and 404 for unknown tenants', async () => {
    await withServer(async (base) => {
      const ok = await fetch(`${base}/api/4f230559/nouf/snapshot`);
      expect(ok.status).toBe(200);
      expect((await ok.json()).journeys).toHaveLength(5);
      expect((await fetch(`${base}/api/4f230559/other/snapshot`)).status).toBe(404);
      expect((await fetch(`${base}/4f230559/other`)).status).toBe(404);
    });
  });
});
