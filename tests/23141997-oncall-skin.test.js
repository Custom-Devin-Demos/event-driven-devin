jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const fs = require('fs');
const path = require('path');

const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/23141997.html'), 'utf8');

describe('23141997 plan change on-call skin', () => {
  test('is a native telco skin that fails after the hang and starts a session', () => {
    const skin = getOncallSkin('23141997');
    expect(skin).toMatchObject({
      vertical: 'telco',
      failAfterHang: true,
      oncallOnly: true,
      alertDestination: 'slack',
      devinSession: { auto: true, onCallIsTriggerer: true },
      page: { file: '23141997.html' },
    });
    expect(Object.keys(skin.theme)).toEqual(['--accent', '--ink', '--surface', '--chrome-bg', '--chrome-text']);
    expect(skin.alertCard.service).toBe('selfcare-orders-api');
    expect(PAGE).toContain(`<title>${skin.page.title}</title>`);
  });

  test('Confirm plan change posts the telco upgrade the on-call shim reroutes', () => {
    expect(ALERT_SCENARIOS.telco.apiPath).toBe('/api/telco/upgrade');
    expect(PAGE).toContain("fetch('/api/telco/upgrade'");
    for (const id of ['upgradeForm', 'currentPlan', 'newPlan', 'submitBtn', 'result']) {
      expect(PAGE).toContain(`id="${id}"`);
    }
    expect(PAGE).toContain('/session-cap-banner.js');
    expect(PAGE).not.toMatch(/All Demos|catalog|migration|HOLD_EXPIRED|https?:\/\//i);
  });
});
