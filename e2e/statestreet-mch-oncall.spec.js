const { test, expect } = require('@playwright/test');

const SKIN = '/oncall/c/c80a3b7f';
const API = '/api/oncall/statestreet-mch';
const TRIGGER = '/api/oncall/trigger/statestreet-mch';

function postResponse(page, path) {
  return page.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === 'POST');
}

async function attachWorkspace(page, testInfo, name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await testInfo.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}

test('shows the strike and transfer-agent release failures without sending alerts', async ({ page, request }, testInfo) => {
  expect((await request.post(API + '/sod-reset')).ok()).toBe(true);
  const alerts = [];
  await page.route((url) => url.pathname === TRIGGER, async (route) => {
    alerts.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: false, skipped: true } });
  });
  await page.route((url) => url.pathname === API + '/nav/release', (route) =>
    route.continue({ headers: { ...route.request().headers(), 'X-Demo-Alerts': 'off' } }));
  await page.goto(SKIN);
  await expect(page).toHaveTitle('State Street | eHorizon NAV Oversight');
  await expect(page.locator('body > :first-child')).toContainText('NOT ACTUALLY A STATE STREET SITE');
  await expect(page.locator('#detail-panel')).toContainText('SSGA-EM-0219');
  const strike = page.getByRole('button', { name: 'Strike NAV' });
  await expect(strike).toBeEnabled();
  await expect(strike).toHaveCSS('background-color', 'rgb(43, 63, 140)');
  await expect(page.getByText('Devin On-Call demo', { exact: true })).toBeHidden();
  await expect(page.getByTestId('oncall-panel')).toHaveCount(0);

  const failure = postResponse(page, API + '/nav/strike');
  const alert = postResponse(page, TRIGGER);
  await strike.click();
  expect((await failure).status()).toBe(500);
  expect(await (await alert).json()).toMatchObject({ skipped: true });
  const result = page.getByTestId('strike-result');
  await expect(result).toContainText('NAV strike failed — SSGA-EM-0219');
  await expect(result).toContainText('NAV_STRIKE_FAILED · Request');
  await expect(result).not.toContainText(/on-call|Slack|Devin|PagerDuty/i);
  const release = page.getByRole('button', { name: 'Release to TA' });
  await expect(release).toBeDisabled();
  await attachWorkspace(page, testInfo, 'NAV strike failure');

  await page.getByRole('row', { name: /SSGA-EQ-0042/ }).click();
  const healthy = postResponse(page, API + '/nav/strike');
  await strike.click();
  expect((await healthy).status()).toBe(200);
  await expect(result).toContainText('Ready for release to the transfer agent.');
  const released = postResponse(page, API + '/nav/release');
  await release.click();
  expect((await released).status()).toBe(503);
  await expect(result).toContainText('NAV release failed — SSGA-EQ-0042');
  await expect(result).toContainText('The NAV remains struck and was not published.');
  await expect(result).not.toContainText(/on-call|Slack|Devin|PagerDuty|SEV-1/i);
  await expect(page.getByRole('row', { name: /SSGA-EQ-0042/ })).toContainText('Struck', { ignoreCase: true });
  await expect(release).toBeEnabled();
  expect(alerts).toEqual([expect.objectContaining({ skin: 'c80a3b7f', alertDestination: 'slack' })]);
  await attachWorkspace(page, testInfo, 'Transfer-agent release failure');
});

test('fits the workspace at mobile width', async ({ page, request }, testInfo) => {
  expect((await request.post(API + '/sod-reset')).ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/statestreet-mch-oncall');
  const strike = page.getByRole('button', { name: 'Strike NAV' });
  await expect(strike).toBeEnabled();
  expect((await strike.boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await attachWorkspace(page, testInfo, 'Mobile NAV workspace');
});

test('striking from the static workspace changes only the On-Call cycle', async ({ page, request }) => {
  const legacyCyclePath = '/api/statestreet-mch/cycle';
  const oncallCyclePath = API + '/cycle';
  expect((await request.post(API + '/sod-reset')).ok()).toBe(true);
  const fundStatus = async (path) => {
    const cycle = await (await request.get(path)).json();
    return cycle.funds.find((fund) => fund.fundId === cycle.defaultFund).status;
  };
  const legacyStatus = await fundStatus(legacyCyclePath);
  await page.goto('/verticals/c80a3b7f.html');
  const strike = postResponse(page, API + '/nav/strike');
  await page.getByRole('button', { name: 'Strike NAV' }).click();
  expect((await strike).status()).toBe(500);
  expect(await fundStatus(oncallCyclePath)).toBe('FAILED');
  expect(await fundStatus(legacyCyclePath)).toBe(legacyStatus);
});
