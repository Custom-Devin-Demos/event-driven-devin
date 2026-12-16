jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const express = require('express');
const http = require('http');

const oncallRoutes = require('../app/routes/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

const SLUG = 'cc54f435';
const TITLE = 'Complete Your Reservation | Avis Car Rental';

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
  server.closeAllConnections();
  server.close(done);
});

describe('cc54f435 Avis Budget Group reservation on-call skin', () => {
  test('is a native, unlisted banking-backed skin that hangs then fails for Pay Now', () => {
    const skin = getOncallSkin(SLUG);
    expect(skin).toMatchObject({
      company: 'Avis Budget Group',
      vertical: 'banking',
      oncallOnly: true,
      failAfterHang: true,
      alertDestination: 'slack',
      triggerWhen: { accountTier: 'standard' },
      page: { file: `${SLUG}.html`, title: TITLE },
    });
    expect(skin.paths).toBeUndefined();
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY AN AVIS BUDGET GROUP SITE/);
    expect(skin.alertCard.title).toBe('5xx rate \u2014 Reservation checkout: Complete reservation (Pay Now)');
  });

  test('skin URL and direct slug serve the shimmed Avis reservation page', async () => {
    const pages = await Promise.all([`/oncall/c/${SLUG}`, `/${SLUG}`].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    const html = pages[0];
    expect(pages[1]).toEqual(html);
    expect(html).toContain(`<title>${TITLE}</title>`);
    expect(html).toContain('Complete Reservation');
    expect(html).toContain("fetch('/api/banking/transfer'");
    expect(html).toContain('const oncallApiPath = "/api/oncall/banking/transfer"');
    expect(html).toContain('NOT ACTUALLY AN AVIS BUDGET GROUP SITE');
    expect(html).not.toContain('All Demos');
    ['reservationForm', 'accountTier', 'submitBtn', 'result'].forEach((id) => expect(html).toContain(`id="${id}"`));
    expect(html).toContain('value="pay-now" checked');
    expect(html).toContain('value="pay-later"');
  });

  test('is absent from the generic on-call hub', async () => {
    const res = await fetch(`${baseUrl}/oncall`);
    const html = await res.text();
    expect(html).not.toContain(SLUG);
    expect(html).not.toMatch(/avis/i);
  });
});
