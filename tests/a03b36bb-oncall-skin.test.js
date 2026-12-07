jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const fs = require('fs');
const path = require('path');

const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/a03b36bb.html'), 'utf8');

describe('a03b36bb checkout on-call skin', () => {
  test('is a native banking skin routed to Slack', () => {
    const skin = getOncallSkin('a03b36bb');
    expect(skin).toMatchObject({
      vertical: 'banking',
      failAfterHang: true,
      oncallOnly: true,
      alertDestination: 'slack',
      page: { file: 'a03b36bb.html', title: 'Mon panier | Decathlon' },
    });
    expect(Object.keys(skin.theme)).toEqual(['--accent', '--ink', '--surface', '--chrome-bg', '--chrome-text']);
    expect(skin.alertCard.service).toBe('checkout-api');
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A DECATHLON SITE/);
  });

  test('Valider et payer posts the banking transfer the on-call shim reroutes', () => {
    expect(ALERT_SCENARIOS.banking.apiPath).toBe('/api/banking/transfer');
    expect(PAGE).toContain("fetch('/api/banking/transfer'");
    expect(PAGE).toContain('<title>Mon panier | Decathlon</title>');
    for (const id of ['transferForm', 'fromAccount', 'toAccount', 'amount', 'accountTier', 'submitBtn', 'result']) {
      expect(PAGE).toContain(`id="${id}"`);
    }
    expect(PAGE).toContain('/session-cap-banner.js');
    expect(PAGE).not.toMatch(/All Demos|compliance|screening|HOLD_EXPIRED/i);
  });
});
