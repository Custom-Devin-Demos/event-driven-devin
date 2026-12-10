const express = require('express');
const { randomUUID } = require('crypto');

jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../app/telemetry/datadog', () => ({ incrementMetric: jest.fn(), recordTiming: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/services/devin-session', () => ({ createSessionAndAlert: jest.fn(async () => ({})) }));

const router = require('../app/routes/verticals/e3b71c5a');
const { resetAlert } = require('../app/services/verticals/e3b71c5a');
const { quotePlans, ageOn } = require('../app/services/verticals/e3b71c5a-plans');
const { validateDeliveryAddress } = require('../app/services/verticals/e3b71c5a-address');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');
const logger = require('../app/telemetry/logger');

const BASE = '/api/e3b71c5a/v1';
const oldSecret = process.env.SESSION_SECRET;
let server;
let base;

beforeAll(async () => {
  const app = express();
  app.use((req, res, next) => {
    req.requestId = req.get('x-request-id') || randomUUID();
    next();
  });
  app.use(express.json(), router);
  await new Promise(resolve => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (oldSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = oldSecret;
  await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
  delete process.env.SESSION_SECRET;
  jest.clearAllMocks();
  resetAlert();
});

async function post(path, body, headers = {}) {
  const response = await fetch(base + BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

const refill = (zip, extra = {}) => post('/refill', {
  rxIds: ['rx-7741203'],
  optionId: 'standard',
  address: { street: '48 Harbor Street', city: 'Boston', state: 'MA', zip },
  ...extra,
});

describe('Shop Plans review-options', () => {
  test('quotes all three plans for an applicant under 65', async () => {
    const { status, body } = await post('/review-options', { applicant: { dateOfBirth: '1990-06-01', coverage: 'individual' } });
    expect(status).toBe(200);
    expect(body.plans.map(plan => plan.id)).toEqual(['essential-care-plus', 'family-first', 'premium-care-elite']);
    expect(body.plans.every(plan => Number.isInteger(plan.monthlyCents) && plan.monthlyCents > 0)).toBe(true);
  });

  test('applies the tobacco surcharge', () => {
    const today = new Date('2026-12-10T00:00:00Z');
    const [base] = quotePlans({ dateOfBirth: '1990-06-01', tobacco: false }, today);
    const [surcharged] = quotePlans({ dateOfBirth: '1990-06-01', tobacco: true }, today);
    expect(surcharged.monthlyCents).toBe(Math.round(base.monthlyCents * 1.2));
  });

  test('computes age from the birthday, not just the year', () => {
    const today = new Date('2026-12-10T00:00:00Z');
    expect(ageOn('1961-12-10', today)).toBe(65);
    expect(ageOn('1961-12-11', today)).toBe(64);
  });

  test('rejects a missing or future date of birth', async () => {
    expect((await post('/review-options', { applicant: {} })).status).toBe(400);
    expect((await post('/review-options', { applicant: { dateOfBirth: '2999-01-01' } })).status).toBe(400);
  });

  // Planted demo defect: the age-band table stops at 64, so applicants 65 and older get an HTTP 500.
  // The fix PR should replace this test with one that expects a 200 and three priced plans.
  test('planted defect: applicants 65 and older get an HTTP 500', async () => {
    const { status, body } = await post('/review-options', { applicant: { dateOfBirth: '1959-03-14' } }, { 'x-request-id': 'req-65' });
    expect(status).toBe(500);
    expect(body).toMatchObject({ requestId: 'req-65', code: 'REVIEW_OPTIONS_FAILED' });
    expect(logger.error).toHaveBeenCalledWith('Review options quote failed', expect.objectContaining({ requestId: 'req-65' }));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('reports=on raises one alert carrying the Quantum Metric signal, and reset re-arms it', async () => {
    const applicant = { dateOfBirth: '1959-03-14' };
    await post('/review-options', { applicant, reports: 'on', devinUserId: 'user-1' });
    await post('/review-options', { applicant, reports: 'on' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert).toMatchObject({ customer: 'e3b71c5a', service: 'e3b71c5a-api', devinUserId: 'user-1' });
    expect(alert.quantumMetric.event).toContain('/api/v1/review-options');
    expect(alert.quantumMetric.linkLabel).toBe('Open in QM Triage Center');
    expect(alert.promptAppendix).toContain('quantum-metric-health-triage');
    expect(alert.promptAppendix).toContain('not fired by Quantum Metric');
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);

    expect((await post('/reset', {})).body.alertArmed).toBe(true);
    await post('/review-options', { applicant, reports: 'on' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('synthetic probes never alert', async () => {
    await post('/review-options', { applicant: { dateOfBirth: '1959-03-14' }, reports: 'on' }, { 'x-synthetic': '1' });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('reports=on requires the session secret when one is configured', async () => {
    process.env.SESSION_SECRET = 'test-session-secret';
    const applicant = { dateOfBirth: '1959-03-14' };
    expect((await post('/review-options', { applicant, reports: 'on' })).status).toBe(401);
    expect((await post('/review-options', { applicant, reports: 'on' }, { 'x-session-secret': 'test-session-secret' })).status).toBe(500);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('enrolls in a selected plan', async () => {
    const { status, body } = await post('/payment-details', { planId: 'premium-care-elite' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ planName: 'Premium Care Elite', confirmation: expect.stringMatching(/^H100-[0-9A-F]{8}$/) });
    expect((await post('/payment-details', { planId: 'nope' })).status).toBe(400);
  });
});

describe('Prescription refill delivery', () => {
  test('confirms a refill to a valid address and totals copay plus delivery fee', async () => {
    const { status, body } = await refill('85004', { rxIds: ['rx-7741203', 'rx-7741388'], optionId: 'two-day' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ totalCents: 2099, confirmation: expect.stringMatching(/^RX-[0-9A-F]{8}$/) });
    expect(body.address.zip).toBe('85004');
  });

  test('rejects a ZIP that is not 5 digits', async () => {
    for (const zip of ['8500', '850045', 'abcde', '']) {
      const { status, body } = await refill(zip);
      expect(status).toBe(422);
      expect(body).toMatchObject({ code: 'FORM_VALIDATION_ERROR', errors: { zip: 'ZIP code must be 5 digits' } });
    }
  });

  test('reports every invalid address field', () => {
    expect(validateDeliveryAddress({ zip: '85004' }).errors).toEqual({
      street: 'Street address is required', city: 'City is required', state: 'Select a state',
    });
  });

  test('rejects prescriptions with no refills left and unknown delivery options', async () => {
    expect((await refill('85004', { rxIds: ['rx-7745512'] })).status).toBe(400);
    expect((await refill('85004', { rxIds: [] })).status).toBe(400);
    expect((await refill('85004', { optionId: 'drone' })).status).toBe(400);
  });

  test('pharmacy pickup does not need a delivery address', async () => {
    const { status, body } = await refill('02118', { optionId: 'pickup' });
    expect(status).toBe(200);
    expect(body.address).toBeUndefined();
  });

  test('a missing address is a validation error, not an exception', async () => {
    const { status, body } = await refill('85004', { address: null });
    expect(status).toBe(422);
    expect(body.errors.zip).toBe('ZIP code must be 5 digits');
  });

  // Planted demo defect: the ZIP is normalised through Number(), which drops leading zeros, so valid
  // New England and New Jersey ZIP codes are rejected. No 5xx, no Sentry event, no alert: only the
  // experience layer sees it. The fix PR should replace this test with one that expects a 200.
  test('planted defect: valid ZIP codes with a leading zero are rejected without any alert', async () => {
    const { status, body } = await refill('02118');
    expect(status).toBe(422);
    expect(body.errors).toEqual({ zip: 'ZIP code must be 5 digits' });
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});

test('catalog lists states, prescriptions and delivery options', async () => {
  const body = await fetch(base + BASE + '/catalog').then(response => response.json());
  expect(body.states).toContain('MA');
  expect(body.prescriptions).toHaveLength(3);
  expect(body.deliveryOptions.map(option => option.id)).toEqual(['standard', 'two-day', 'pickup']);
});

describe('Quantum Metric link label on the alert card', () => {
  const { buildAlertBlocks } = jest.requireActual('../app/services/slack');
  const qm = { event: 'e', segment: 's', affectedSessions: '1', window: 'w', rageClicks: '1', rageClickTarget: 't', conversionDrop: 'c', revenueAtRisk: 'r', sessionId: 'id', replayUrl: 'https://health.quantummetric.com/#/dashboard/x' };
  const qmButton = quantumMetric => JSON.stringify(buildAlertBlocks({ issueTitle: 't', customer: 'e3b71c5a', quantumMetric }));

  test('a dashboard link is not labelled as a session replay', () => {
    const blocks = qmButton({ ...qm, linkLabel: 'Open in QM Triage Center' });
    expect(blocks).toContain('Open in QM Triage Center');
    expect(blocks).not.toContain('View session replay');
  });

  test('other verticals keep the session replay label', () => {
    expect(qmButton(qm)).toContain('View session replay in Quantum Metric');
  });
});

