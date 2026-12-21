jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const fs = require('fs');
const path = require('path');

const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/f75ddfc0.html'), 'utf8');

describe('f75ddfc0 payment confirmation on-call skin', () => {
  test('is a native banking skin that fails after the hang', () => {
    const skin = getOncallSkin('f75ddfc0');
    expect(skin).toMatchObject({
      vertical: 'banking',
      failAfterHang: true,
      oncallOnly: true,
      alertDestination: 'slack',
      page: { file: 'f75ddfc0.html' },
    });
    expect(Object.keys(skin.theme)).toEqual(['--accent', '--ink', '--surface', '--chrome-bg', '--chrome-text']);
    expect(skin.alertCard.service).toBe('storefront-checkout-api');
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A /);
    expect(skin.bugPortal).toBeUndefined();
    expect(skin.incident).toBeUndefined();
  });

  test('Confirm Payment posts the banking transfer the on-call shim reroutes', () => {
    expect(ALERT_SCENARIOS.banking.apiPath).toBe('/api/banking/transfer');
    expect(PAGE).toContain("fetch('/api/banking/transfer'");
    for (const id of ['transferForm', 'fromAccount', 'toAccount', 'amount', 'accountTier', 'submitBtn', 'result']) {
      expect(PAGE).toContain(`id="${id}"`);
    }
    expect(PAGE).toContain('/session-cap-banner.js');
    expect(PAGE).not.toContain('type="email"');
    expect(PAGE).not.toMatch(/All Demos|compliance|screening|HOLD_EXPIRED/i);
  });
});
