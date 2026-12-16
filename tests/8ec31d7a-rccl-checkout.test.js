const express = require('express');
const { Sentry } = require('../app/telemetry/sentry');
const { incrementMetric, recordTiming } = require('../app/telemetry/datadog');
const router = require('../app/routes/verticals/8ec31d7a');
const { listAliases } = require('../config/customers');

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: {
    captureException: jest.fn(),
    NodeClient: jest.fn(() => ({ init: jest.fn() })),
    Scope: jest.fn(() => ({ setClient: jest.fn(), captureException: mockCaptureException })),
  },
}));
jest.mock('../app/telemetry/datadog', () => ({ incrementMetric: jest.fn(), recordTiming: jest.fn() }));

const mockCaptureException = jest.fn();
const rcclDsn = 'http://public@127.0.0.1:9999/4512567785226240';
const sharedDsn = 'http://public@127.0.0.1:9999/1';

let server;
let baseUrl;
const originalDsn = process.env.SENTRY_DSN;
const originalRcclDsn = process.env.SENTRY_DSN_RCCL_WEB;

beforeAll(async () => {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.requestId = 'a1b2c3d4-demo';
    next();
  }, router);
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  jest.clearAllMocks();
  process.env.SENTRY_DSN = sharedDsn;
  process.env.SENTRY_DSN_RCCL_WEB = rcclDsn;
});

afterAll(async () => {
  if (originalDsn === undefined) delete process.env.SENTRY_DSN;
  else process.env.SENTRY_DSN = originalDsn;
  if (originalRcclDsn === undefined) delete process.env.SENTRY_DSN_RCCL_WEB;
  else process.env.SENTRY_DSN_RCCL_WEB = originalRcclDsn;
  await new Promise(resolve => server.close(resolve));
});

function checkout(overrides = {}, path = '/api/8ec31d7a/checkout') {
  return fetch(baseUrl + path, {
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
  const response = await fetch(`${baseUrl}/api/8ec31d7a/catalog`);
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
  expect(mockCaptureException).not.toHaveBeenCalled();
});

test('returns a guest-safe error and captures the per-night Diamond Plus exception', async () => {
  const response = await checkout();
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    code: 'RCL-PRC-500',
    error: 'We couldn’t confirm your add-on. Your selection is still in your cart. No payment was taken.',
    requestId: 'a1b2c3d4-demo',
  });
  expect(mockCaptureException).toHaveBeenCalledTimes(1);
  expect(Sentry.captureException).not.toHaveBeenCalled();
  expect(Sentry.NodeClient).toHaveBeenCalledWith(expect.objectContaining({ dsn: rcclDsn }));
  expect(mockCaptureException).toHaveBeenCalledWith(expect.any(TypeError), {
    captureContext: expect.objectContaining({
      tags: expect.objectContaining({
        booking_id: 'RC-482711', ship: 'Icon of the Seas', loyalty_tier: 'DIAMOND_PLUS',
        add_on: 'unlimited-dining', pricing_basis: 'PER_GUEST_PER_NIGHT',
      }),
      contexts: { checkout: { request_id: 'a1b2c3d4-demo', guest_count: 2, sailing_nights: 7 } },
    }),
  });
});

test('keeps the planted failure without sending telemetry if both DSNs are unset', async () => {
  delete process.env.SENTRY_DSN;
  delete process.env.SENTRY_DSN_RCCL_WEB;
  const response = await checkout();
  expect(response.status).toBe(500);
  expect(mockCaptureException).not.toHaveBeenCalled();
});

test('does not send the checkout error to a different shared Sentry project', async () => {
  delete process.env.SENTRY_DSN_RCCL_WEB;
  const response = await checkout();
  expect(response.status).toBe(500);
  expect(mockCaptureException).not.toHaveBeenCalled();
  expect(Sentry.captureException).not.toHaveBeenCalled();
});

test('records failure and control success metrics on the rerouted checkout', async () => {
  const route = '/api/oncall/cruiseplanner/checkout';
  expect((await checkout({}, route)).status).toBe(500);
  expect(incrementMetric).toHaveBeenCalledWith('cruiseplanner.checkout.failure', { route, errorClass: 'TypeError' });
  expect(recordTiming).toHaveBeenCalledWith('cruiseplanner.checkout.latency', expect.any(Number), { route, errorClass: 'TypeError' });
  expect((await checkout({ useMemberPricing: false }, route)).status).toBe(200);
  expect(incrementMetric).toHaveBeenCalledWith('cruiseplanner.checkout.success', { route });
  expect(recordTiming).toHaveBeenCalledWith('cruiseplanner.checkout.latency', expect.any(Number), { route });
});

test('rejects invalid checkout inputs without sending telemetry', async () => {
  const response = await checkout({ useMemberPricing: 'true' });
  expect(response.status).toBe(400);
  expect(mockCaptureException).not.toHaveBeenCalled();
});
