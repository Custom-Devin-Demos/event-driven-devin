const { test, expect } = require('@playwright/test');

test('Port Day Planner is discoverable but does not replace the dining flow', async ({ page }) => {
  await page.goto('/royal-caribbean');
  await page.getByRole('button', { name: 'My Trips', exact: true }).click();
  await page.getByRole('article').filter({ hasText: 'RC-482711' }).getByRole('button', { name: 'Plan My Cruise' }).click();
  const portDay = page.getByRole('button', { name: 'Port Day Planner' });
  await portDay.click();
  await expect(portDay).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Plan your day ashore' })).toBeVisible();
  await expect(page.getByText('COMING SOON', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Dining', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Unlimited Dining Package' })).toBeVisible();
});

test('native On-Call skin filters sailings and routes the Diamond Plus break to its checkout only', async ({ page }) => {
  const alertRequests = [];
  page.on('request', request => {
    if (/\/api\/oncall\/(?:trigger\/|alert$)/.test(request.url())) alertRequests.push(request.url());
  });
  await page.goto('/oncall/c/8ec31d7a');
  await expect(page.locator('body > :first-child')).toContainText('INTERNAL DEMO');
  await page.getByLabel('Cruising to').selectOption('Caribbean');
  await page.getByLabel('Leaving on').selectOption('2027-02');
  await page.getByRole('button', { name: 'Search cruises', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1 sailing found' })).toBeVisible();
  await page.getByRole('button', { name: 'View itinerary' }).click();
  await expect(page.getByText('Perfect Day at CocoCay → Philipsburg', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Plan My Cruise' }).click();
  await page.getByRole('button', { name: 'Dining', exact: true }).click();
  await page.getByRole('article').filter({ hasText: 'Unlimited Dining Package' }).getByRole('button', { name: 'Add to Cart' }).click();
  await page.getByLabel('Apply Crown & Anchor pricing').check();
  const endpoint = '/api/oncall/cruiseplanner/checkout';
  const [failure] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === endpoint),
    page.getByRole('button', { name: 'Confirm Add-On' }).click(),
  ]);
  expect(failure.status()).toBe(500);
  await expect(page.getByRole('status')).toContainText('RCL-PRC-500');
  await page.getByLabel('Apply Crown & Anchor pricing').uncheck();
  await page.getByRole('button', { name: 'Confirm Add-On' }).click();
  await expect(page.getByRole('status')).toContainText('$559.86 total');
  expect(alertRequests).toEqual([]);
  expect((await page.request.post('/api/oncall/trigger/cruiseplanner')).status()).toBe(404);
  const genericAlert = await page.request.post('/api/oncall/alert', { data: { scenario: 'cruiseplanner' } });
  expect(genericAlert.status()).toBe(400);
  expect(await genericAlert.json()).toMatchObject({ error: 'This scenario reports through its telemetry integration.' });
});
