jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const fs = require('fs');
const path = require('path');

const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/85729b03.html'), 'utf8');

describe('85729b03 ad buy confirmation on-call skin', () => {
  test('is a native banking skin that fails after the hang and starts a session', () => {
    const skin = getOncallSkin('85729b03');
    expect(skin).toMatchObject({
      vertical: 'banking',
      failAfterHang: true,
      oncallOnly: true,
      alertDestination: 'slack',
      devinSession: { auto: true, onCallIsTriggerer: true },
      page: { file: '85729b03.html' },
    });
    expect(Object.keys(skin.theme)).toEqual(['--accent', '--ink', '--surface', '--chrome-bg', '--chrome-text']);
    expect(skin.alertCard.service).toBe('buying-desk-booking-api');
    expect(skin.disclaimer).toMatch(/^NOT ACTUALLY A /);
    expect(PAGE).toContain(`<title>${skin.page.title}</title>`);
  });

  test('the final confirm step posts the banking transfer the on-call shim reroutes', () => {
    expect(ALERT_SCENARIOS.banking.apiPath).toBe('/api/banking/transfer');
    expect(PAGE.match(/fetch\('\/api\/banking\/transfer'/g)).toHaveLength(1);
    for (const id of ['transferForm', 'fromAccount', 'toAccount', 'amount', 'accountTier', 'submitBtn', 'result']) {
      expect(PAGE).toContain(`id="${id}"`);
    }
    expect(PAGE).toMatch(/if \(step !== LAST\) \{[^}]*return; \}/);
    expect(PAGE).toContain('/session-cap-banner.js');
    expect(PAGE).not.toContain('type="email"');
    expect(PAGE).not.toMatch(/All Demos|compliance|screening|HOLD_EXPIRED/i);
  });
});
