/* global afterEach, beforeEach, describe, expect, jest, test */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(),
}));
jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
}));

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

async function submit(data = fixture, options) {
  const pending = submitContactRequest(data, options);
  await jest.advanceTimersByTimeAsync(8000);
  return pending;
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
    const result = await submit();
    expect(result).toMatchObject({ success: true, queueCount: 14, budgetMs: 3000 });
    expect(result.durationMs).toBeGreaterThan(3000);
    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'LatencyBudgetExceeded' }),
      expect.objectContaining({ level: 'warning' }),
    );
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'c1836281',
      devinOrgId: 'demo-org',
      slackMemberId: '',
      extra: expect.objectContaining({ requestId: result.requestId }),
    }));
    await submit();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    await submit({ ...fixture, devinOrgId: 'other-demo-org' });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('a single-queue subject succeeds in under one second without alerting', async () => {
    const result = await submit({ ...fixture, subject: 'sign-in' });
    expect(result).toMatchObject({ success: true, queueCount: 1 });
    expect(result.durationMs).toBeLessThan(1000);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('report suppression preserves the slow success without dispatching', async () => {
    expect(await submit(fixture, { alerts: false })).toMatchObject({ success: true, queueCount: 14 });
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('releases the claim when the dispatcher rejects or starts no investigation', async () => {
    createSessionAndAlert.mockRejectedValueOnce(new Error('dispatch failed')).mockResolvedValueOnce({});
    await submit();
    await submit();
    await submit();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(3);
  });

  test('rejects unknown subjects before routing', async () => {
    await expect(submitContactRequest({ ...fixture, subject: 'constructor' })).rejects.toMatchObject({ statusCode: 400 });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});
