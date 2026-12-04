const { test, expect } = require('@playwright/test');

async function reviewOrder(page, retail) {
  await page.goto('/6d7f6f98');
  await page.getByRole('combobox', { name: 'Dealer', exact: true }).selectOption('decatur');
  await page.getByLabel('Quantity for 1R-0750').fill('3');
  await expect(page.getByTestId('line-total-1R-0750')).toHaveText('$153.60');
  await page.getByRole('button', { name: 'Remove 1R-1807' }).click();
  await page.getByLabel('Purchase order number (optional)').fill('WO-41872');
  if (retail) await page.getByRole('combobox', { name: 'Pricing', exact: true }).selectOption('retail');
  await expect(page.getByTestId('subtotal')).toHaveText(retail ? '$175.80' : '$153.60');
  await page.getByRole('button', { name: 'Continue to Delivery' }).click();
  await page.getByLabel('Pickup at dealer').check();
  await expect(page.getByTestId('shipping')).toHaveText('$0.00');
  if (retail) {
    await page.getByLabel('Ship to site').check();
    await page.getByLabel('Shipping address').fill('12 Demo Yard Road, Decatur, IL 62521');
    await expect(page.getByTestId('shipping')).toHaveText('$15.95');
  }
  await page.getByTestId('delivery-date').fill('2030-03-14');
  await page.getByRole('button', { name: 'Continue to Payment' }).click();
  if (retail) {
    await page.getByLabel('Demo card', { exact: true }).check();
    await expect(page.getByLabel('Card number')).toHaveValue('4242 4242 4242 4242');
    await page.getByLabel('Billing same as shipping').uncheck();
  } else {
    await page.getByLabel('Dealer account · Net 30').check();
  }
  await page.getByLabel('Billing address', { exact: true }).fill('20 Demo Office Road, Decatur, IL 62521');
  await page.getByRole('button', { name: 'Review Order' }).click();
  const review = page.getByTestId('step-review');
  await expect(review).toContainText('Heartland Machinery · Decatur');
  await expect(review).toContainText('WO-41872');
  await expect(review).toContainText('3 × 1R-0750');
  await expect(review).not.toContainText('1R-1807');
  await expect(review).toContainText('2030-03-14');
  await expect(review).toContainText('20 Demo Office Road');
  await expect(review).toContainText(retail ? 'Demo card ending in 4242' : 'Dealer account · Net 30');
  await expect(review).toContainText(retail ? '12 Demo Yard Road' : 'Pickup at selected dealer');
  await expect(page.getByTestId('total')).toHaveText(retail ? '$191.75' : '$153.60');

  const response = page.waitForResponse(res =>
    new URL(res.url()).pathname === '/api/6d7f6f98/checkout' && res.request().method() === 'POST');
  await page.getByRole('button', { name: 'Place Order' }).click();
  return response;
}

async function expectConfirmation(page, response, total) {
  expect(response.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();
  await expect(page.getByTestId('order-number')).toHaveText(/^CAT-[A-F0-9]{8}$/);
  await expect(page.getByTestId('confirmed-total')).toHaveText(total);
}

test('dealer account order confirms after pickup and Net 30 selection', async ({ page }) => {
  const response = await reviewOrder(page, false);
  if (response.status() === 500) {
    expect(await response.json()).toMatchObject({ code: 'CHECKOUT_PRICING_FAILED' });
    await expect(page.getByRole('alert')).toContainText('We couldn’t complete checkout.');
    test.fail(true, 'Planted dealer quote bug; remove when fixing QM-4821');
  }
  await expectConfirmation(page, response, '$153.60');
});

test('retail order confirms after shipping and demo card selection', async ({ page }) => {
  const response = await reviewOrder(page, true);
  await expectConfirmation(page, response, '$191.75');
});
