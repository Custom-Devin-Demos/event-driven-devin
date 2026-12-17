jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../app/telemetry/datadog', () => ({ incrementMetric: jest.fn(), recordTiming: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/services/devin-session', () => ({ createSessionAndAlert: jest.fn(async () => {}) }));

const express = require('express');
const router = require('../app/routes/verticals/282b829f');
const { resetPricing } = require('../app/services/verticals/282b829f');
const { requestBulkPricing } = require('../app/services/verticals/282b829f-pricing-aggregator');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');
const { incrementMetric, recordTiming } = require('../app/telemetry/datadog');

let server;
let base;
const oldSecret = process.env.SESSION_SECRET;

beforeAll(done => {
  process.env.SESSION_SECRET = 'test-secret';
  const app = express();
  app.use(express.json(), router);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${server.address().port}/api/282b829f`;
    done();
  });
});
afterAll(done => {
  if (oldSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = oldSecret;
  server.close(done);
});
beforeEach(() => {
  resetPricing();
  jest.clearAllMocks();
});

async function post(path, body, headers = {}) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Session-Secret': 'test-secret', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, payload: await res.json() };
}

async function catalog() {
  return (await fetch(base + '/catalog')).json();
}

test('one case catalog and live smoke check return the same $48 quote without an incident', async () => {
  const opening = await catalog();
  expect(opening.failure).toBeNull();
  expect(opening.openingQuote).toEqual({
    quantity: 1, casePriceCents: 4800, unitsPerCase: 20, totalCents: 4800, currency: 'USD',
  });
  expect(await post('/pricing', { quantity: 1 })).toEqual({ status: 200, payload: opening.openingQuote });
  expect(await post('/pricing', { quantity: 9 })).toMatchObject({ status: 200, payload: { totalCents: 43200 } });
  expect(createSessionAndAlert).not.toHaveBeenCalled();
  expect(Sentry.captureException).not.toHaveBeenCalled();
  expect(incrementMetric).toHaveBeenCalledWith('282b829f.pricing.success', { service: '282b829f-api', tier: 'standard' });
});

test('aggregator accepts the legacy request shape but the current feed request gets a 500', async () => {
  expect(requestBulkPricing({ sku: 'RP-820', packCode: 'CS-20', unitsPerCase: 20, quantity: 50 })).toEqual({
    status: 200, quote: { casePriceCents: 4100, unitsPerCase: 20, quantity: 50 },
  });
  expect(await post('/v2/pricing/bulk', { quantity: 50 })).toEqual({
    status: 500, payload: { error: 'No distributor rate for RP-820, pack "Case of 20"' },
  });
  expect(createSessionAndAlert).not.toHaveBeenCalled();
});

test('bulk begins at 10; the 50-case failure reports once, persists and can be reset and replayed', async () => {
  const initial = await catalog();
  const expected = {
    status: 502, payload: { error: 'Unable to calculate bulk distributor pricing' },
  };
  expect(await post('/pricing', { quantity: 10 }, { 'X-Demo-Alerts': 'off' })).toEqual(expected);
  expect(createSessionAndAlert).not.toHaveBeenCalled();
  expect(Sentry.captureException).not.toHaveBeenCalled();
  expect(await post('/pricing', { quantity: 50, devinEmail: 'buyer@example.com' })).toEqual(expected);
  expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  expect(Sentry.captureException.mock.calls[0][0].cause).toBeInstanceOf(TypeError);
  expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  const alert = createSessionAndAlert.mock.calls[0][0];
  expect(alert).toMatchObject({
    service: '282b829f-api', devinEmail: 'buyer@example.com', slackMemberId: 'U0BDHHQUM24',
    extra: { quantity: 50, upstreamService: 'pricing-aggregator', upstreamPath: '/api/v2/pricing/bulk', upstreamStatus: 500, feedService: 'catalog-feed' },
  });
  expect(alert).not.toHaveProperty('customer');
  expect(alert.errorValue).toContain('Case of 20');
  expect(incrementMetric).toHaveBeenCalledWith('282b829f.pricing.failure', { service: '282b829f-api', tier: 'bulk' });
  expect(recordTiming).toHaveBeenCalledWith('282b829f.pricing.latency', expect.any(Number), { service: '282b829f-api', tier: 'bulk' });
  expect(await catalog()).toMatchObject({ failure: { quantity: 50, statusCode: 502, error: expected.payload.error } });
  expect(await post('/pricing/reset')).toEqual({ status: 200, payload: { success: true, ...initial } });
  expect(await catalog()).toEqual(initial);
  expect(await post('/pricing', { quantity: 50 })).toEqual(expected);
  expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
});

test('invalid quantities and unauthorized attempts cannot dispatch an alert', async () => {
  for (const quantity of [0, 101, 2.5, '50', null]) {
    expect(await post('/pricing', { quantity })).toMatchObject({ status: 400 });
  }
  expect(await post('/pricing', { quantity: 50 }, { 'X-Session-Secret': '' })).toMatchObject({ status: 401 });
  expect(createSessionAndAlert).not.toHaveBeenCalled();
  expect(await catalog()).toMatchObject({ failure: null });
});
