const { test, expect } = require('@playwright/test');

const next = page => page.getByRole('button', { name: 'Next Step' }).click();

async function reviewPlans(page, dateOfBirth) {
  await page.goto('/e3b71c5a#/application/shop-plans/coverage-needs');
  await next(page);
  await page.getByLabel('Date of birth').fill(dateOfBirth);
  await next(page);
  await expect(page).toHaveURL(/#\/application\/shop-plans\/review-options$/);
}

async function enroll(page) {
  await expect(page.getByRole('radio')).toHaveCount(3);
  await page.getByRole('radio', { name: /Premium Care Elite/ }).check();
  await next(page);
  await next(page);
  await expect(page.getByTestId('enrollment-confirmation')).toContainText('Premium Care Elite');
}

async function refillTo(page, zip) {
  await page.goto('/e3b71c5a#/application/pharmacy-refill/select-prescription');
  await expect(page.getByRole('checkbox', { name: /Atorvastatin/ })).toBeChecked();
  await next(page);
  await next(page);
  await expect(page).toHaveURL(/#\/application\/pharmacy-refill\/delivery-options$/);
  await page.getByLabel('ZIP code').fill(zip);
  await next(page);
}

test.describe('Shop Plans', () => {
  test('an applicant under 65 reviews plans and enrolls', async ({ page }) => {
    await reviewPlans(page, '1990-06-01');
    await enroll(page);
  });

  test('an applicant 65 or older reviews plans and enrolls', async ({ page }) => {
    // Planted demo defect: POST /api/e3b71c5a/v1/review-options returns HTTP 500 for applicants 65+.
    // Remove this annotation in the fix PR.
    test.fail();
    await reviewPlans(page, '1959-03-14');
    await enroll(page);
  });
});

test.describe('Prescription refill', () => {
  test('a refill to a Phoenix ZIP is confirmed', async ({ page }) => {
    await refillTo(page, '85004');
    await expect(page.getByTestId('refill-confirmation')).toContainText('RX-');
  });

  test('a refill to a Boston ZIP with a leading zero is confirmed', async ({ page }) => {
    // Planted demo defect: valid ZIP codes that start with 0 show "ZIP code must be 5 digits".
    // Remove this annotation in the fix PR.
    test.fail();
    await refillTo(page, '02118');
    await expect(page.getByTestId('refill-confirmation')).toContainText('RX-', { timeout: 3000 });
  });

  test('a ZIP that is too short shows the validation message', async ({ page }) => {
    await refillTo(page, '8500');
    await expect(page.getByText('ZIP code must be 5 digits')).toBeVisible();
  });
});
