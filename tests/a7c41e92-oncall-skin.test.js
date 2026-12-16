/* global describe, expect, test */

const fs = require('fs');
const path = require('path');

const { getOncallSkin } = require('../config/oncall-skins');

const PAGE = path.join(__dirname, '..', 'app', 'public', 'verticals', 'a7c41e92.html');

describe('a7c41e92 pickup checkout On-Call skin', () => {
  const skin = getOncallSkin('a7c41e92');

  test('is a native banking skin routed to Slack with the ribbon hidden', () => {
    expect(skin).toMatchObject({
      slug: 'a7c41e92',
      vertical: 'banking',
      oncallOnly: true,
      alertDestination: 'slack',
      triggerWhen: { accountTier: 'standard' },
      hideRibbon: true,
      page: { file: 'a7c41e92.html' },
      alertCard: { service: 'pickup-order-api', team: 'digital-ordering-oncall' },
    });
    expect(skin.devinSession).toBeUndefined();
  });

  test('keeps the alert card brand-free', () => {
    for (const value of Object.values(skin.alertCard)) {
      expect(value).not.toMatch(/little|caesar/i);
    }
  });

  test('page posts the standard-tier order to the shimmed banking endpoint', () => {
    const html = fs.readFileSync(PAGE, 'utf8');
    expect(html).toContain(`<title>${skin.page.title}</title>`);
    expect(html).toMatch(/<input type="hidden" id="accountTier" name="accountTier" value="standard">/);
    for (const id of ['transferForm', 'fromAccount', 'toAccount', 'amount', 'submitBtn', 'result']) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("fetch('/api/banking/transfer'");
    expect(html).toContain('Pizza Portal');
    expect(html).toContain('>Place Order</button>');
  });
});
