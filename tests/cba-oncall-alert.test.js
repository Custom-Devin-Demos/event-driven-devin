/* global beforeEach, describe, expect, jest, test */

jest.mock('../app/services/slack', () => ({
  ownerRotation: jest.requireActual('../app/services/slack').ownerRotation,
  postMessage: jest.fn().mockResolvedValue('1700000000.000100'),
  postThreadReply: jest.fn().mockResolvedValue('1700000000.000200'),
  lookupSlackUserByEmail: jest.fn().mockResolvedValue(null),
  findChannelByNameFragment: jest.fn().mockResolvedValue(null),
  joinChannel: jest.fn().mockResolvedValue(undefined),
  postPersonaMessage: jest.fn().mockResolvedValue(undefined),
  inviteToChannel: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn(),
}));

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(),
}));

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { submitPayment, resetAlertCooldown } = require('../app/services/verticals/cba');

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const ABN_PAYMENT = {
  fromAccount: '062-000 10345678',
  paymentMethod: 'payid',
  payeeName: 'Sunrise Plumbing Pty Ltd',
  payId: '54 692 411 003',
  payIdType: 'abn',
  amount: 1480,
  description: 'Invoice 80114',
};

describe('CommBank NetBank Pay anyone failure as a Devin On-Call alert (cba)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetAlertCooldown();
  });

  test('scenario is unlisted and keeps code details out of the customer-facing lines', () => {
    const scenario = ALERT_SCENARIOS.cba;
    expect(scenario).toMatchObject({ unlisted: true, demoPage: '/cba', service: 'customer-cba-payment' });
    expect(`${scenario.symptom} ${scenario.impact}`).not.toMatch(/\.js|TypeError|directoryService|NPP_ADDRESSING/);
  });

  test('an ABN PayID payment failure reports to Sentry and posts one card to the on-call alerts channel', async () => {
    await expect(submitPayment(ABN_PAYMENT)).rejects.toThrow("reading 'directoryService'");
    await expect(submitPayment(ABN_PAYMENT)).rejects.toThrow();
    await flush();

    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({
      tags: expect.objectContaining({ customer: 'cba', alert_path: 'instant' }),
    }));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(createDevinSession).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledTimes(1);
    const [, channel, text] = postMessage.mock.calls[0];
    expect(channel).toBe('C0TEST');
    expect(text).toContain('5xx rate — Pay anyone');
    expect(text).toContain('*Affected page:* https://devindemos.com/cba');
  });

  test('email PayID payments succeed without alerting', async () => {
    const result = await submitPayment({ ...ABN_PAYMENT, payId: 'accounts@sunriseplumbing.com.au', payIdType: 'email' });
    await flush();
    expect(result.success).toBe(true);
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });
});
