const express = require('express');
const Sentry = require('@sentry/node');
const router = require('../app/routes/verticals/8ec31d7a');
const { listAliases } = require('../config/customers');

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }));

let server;
let baseUrl;
const originalDsn = process.env.SENTRY_DSN;

beforeAll(async () => {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.requestId = 'a1b2c3d4-demo';
    next();
  }, router);
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/8ec31d7a`;
});

beforeEach(() => {
  Sentry.captureException.mockClear();
  process.env.SENTRY_DSN = 'http://public@127.0.0.1:9999/1';
});

afterAll(async () => {
  if (originalDsn === undefined) delete process.env.SENTRY_DSN;
  else process.env.SENTRY_DSN = originalDsn;
  await new Promise(resolve => server.close(resolve));
});

function checkout(overrides = {}) {
  return fetch(`${baseUrl}/checkout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bookingId: 'RC-482711',
      addOnId: 'unlimited-dining',
      useMemberPricing: true,
      ...overrides,
    }),
  });
}

test('publishes the synthetic catalog through the registered RCCL vertical', async () => {
  expect(listAliases()).toMatchObject({ 'royal-caribbean': '8ec31d7a', rccl: '8ec31d7a' });
  const response = await fetch(`${baseUrl}/catalog`);
  expect(response.status).toBe(200);
  const catalog = await response.json();
  expect(catalog.sailings[0]).toMatchObject({ tier: 'DIAMOND_PLUS', guests: 2, nights: 7 });
  expect(catalog.addOns).toContainEqual(expect.objectContaining({ id: 'unlimited-dining', basis: 'PER_GUEST_PER_NIGHT' }));
});

test.each([
  [{ useMemberPricing: false }, 55986, 0],
  [{ bookingId: 'RC-482726' }, 23994, 1200],
  [{ addOnId: 'beach-club' }, 25998, 2600],
])('confirms an unaffected checkout (%j)', async (overrides, subtotalCents, discountCents) => {
  const response = await checkout(overrides);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    subtotalCents, discountCents, totalCents: subtotalCents - discountCents, confirmation: 'CP-A1B2C3D4',
  });
  expect(Sentry.captureException).not.toHaveBeenCalled();
});

test('returns a guest-safe error and captures the per-night Diamond Plus exception', async () => {
  const response = await checkout();
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    code: 'RCL-PRC-500',
    error: 'We couldn’t confirm your add-on. Your selection is still in your cart. No payment was taken.',
    requestId: 'a1b2c3d4-demo',
  });
  expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({
    tags: expect.objectContaining({
      booking_id: 'RC-482711', ship: 'Icon of the Seas', loyalty_tier: 'DIAMOND_PLUS',
      add_on: 'unlimited-dining', pricing_basis: 'PER_GUEST_PER_NIGHT',
    }),
  }));
});

test('keeps the planted failure without sending telemetry if SENTRY_DSN is unset', async () => {
  delete process.env.SENTRY_DSN;
  const response = await checkout();
  expect(response.status).toBe(500);
  expect(Sentry.captureException).not.toHaveBeenCalled();
});

test('rejects invalid checkout inputs without sending telemetry', async () => {
  const response = await checkout({ useMemberPricing: 'true' });
  expect(response.status).toBe(400);
  expect(Sentry.captureException).not.toHaveBeenCalled();
});
