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
