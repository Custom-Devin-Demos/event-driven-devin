/* global afterEach, beforeEach, describe, expect, jest, test */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(),
}));
jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
}));

const fs = require('fs');
const vm = require('vm');
const { submitContactRequest } = require('../app/services/verticals/c1836281');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const { Sentry } = require('../app/telemetry/sentry');

const fixture = {
  firstname: 'Demo',
  lastname: 'Fan',
  email: 'demo-fan@example.com',
  description: 'Some plays are missing from the stats table.',
  subject: 'incorrect-data',
  devinOrgId: 'demo-org',
};
const breachBudgetMs = 1;

async function submit(data = fixture, options) {
  const pending = submitContactRequest(data, options);
  await jest.advanceTimersByTimeAsync(8000);
  return pending;
}

function submitBreach(data = fixture, options) {
  return submit(data, { budgetMs: breachBudgetMs, ...options });
}

beforeEach(() => {
  jest.useFakeTimers();
  resetLatencyAlertCooldowns();
  createSessionAndAlert.mockReset().mockResolvedValue({ session: {} });
  Sentry.captureException.mockClear();
});

afterEach(() => jest.useRealTimers());

describe('SumerSports contact support', () => {
  test('returns success for the over-budget data inquiry and launches only one investigation per org', async () => {
    const result = await submitBreach();
    expect(result).toMatchObject({ success: true, queueCount: 14, budgetMs: breachBudgetMs });
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'LatencyBudgetExceeded', message: expect.stringContaining('(budget 1ms)') }),
      expect.objectContaining({ level: 'warning' }),
    );
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'c1836281',
      devinOrgId: 'demo-org',
      slackMemberId: '',
      extra: expect.objectContaining({ requestId: result.requestId }),
    }));
    await submitBreach();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    await submitBreach({ ...fixture, devinOrgId: 'other-demo-org' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('a single-queue subject succeeds in under one second without alerting', async () => {
    const result = await submit({ ...fixture, subject: 'sign-in' });
    expect(result).toMatchObject({ success: true, queueCount: 1, budgetMs: 3000 });
    expect(result.durationMs).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('report suppression preserves an over-budget success without dispatching', async () => {
    const result = await submitBreach(fixture, { alerts: false });
    expect(result).toMatchObject({ success: true, queueCount: 14 });
    expect(result.durationMs).toBeGreaterThan(result.budgetMs);
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('releases the claim when the dispatcher rejects or starts no investigation', async () => {
    createSessionAndAlert.mockRejectedValueOnce(new Error('dispatch failed')).mockResolvedValueOnce({});
    await submitBreach();
    await submitBreach();
    await submitBreach();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(3);
  });

  test('rejects unknown subjects before routing', async () => {
    await expect(submitContactRequest({ ...fixture, subject: 'constructor' })).rejects.toMatchObject({ statusCode: 400 });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('accepts a 254-character email and rejects 255 characters', async () => {
    const domain = `${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.example`;
    const email = `${'a'.repeat(60)}@${domain}`;
    const data = { ...fixture, subject: 'sign-in' };
    expect(await submit({ ...data, email: ` ${email} ` })).toMatchObject({ success: true });
    await expect(submitContactRequest({ ...data, email: `a${email}` })).rejects.toMatchObject({ statusCode: 400 });
  });

  test('rejects empty labels in the email domain', async () => {
    await expect(submitContactRequest({
      ...fixture,
      email: 'demo-fan@mail..example.com',
    })).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('SumerSports contact form errors', () => {
  const source = fs.readFileSync(require.resolve('../app/public/verticals/c1836281/site.js'), 'utf8');
  const genericError = 'Could not submit your support request. Please try again.';
  const validationError = 'Enter your name, a valid email, a subject, and a description.';

  test.each([
    [400, { error: validationError }, validationError],
    [400, {}, genericError],
    [500, { error: 'Internal failure' }, genericError],
  ])('displays the appropriate inline error on HTTP %s', async (statusCode, body, expected) => {
    const button = { disabled: false, textContent: 'Submit' };
    const status = { textContent: '' };
    const form = {
      action: '/api/c1836281/contact-requests',
      addEventListener: jest.fn(),
      querySelector: selector => (selector === 'button' ? button : status),
    };
    vm.runInNewContext(source, {
      URLSearchParams,
      window: { location: { search: '' } },
      document: { getElementById: () => form },
      FormData: jest.fn(() => []),
      localStorage: { getItem: () => null },
      fetch: async () => ({ status: statusCode, ok: false, json: async () => body }),
    });
    const [, submitForm] = form.addEventListener.mock.calls[0];
    await submitForm({ preventDefault() {} });
    expect(status.textContent).toBe(expected);
    expect(button).toEqual({ disabled: false, textContent: 'Submit' });
  });
});
