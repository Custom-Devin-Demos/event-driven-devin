/* global describe, expect, jest, test */

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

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
  createDevinSession: jest.fn().mockResolvedValue({ sessionId: 's', url: 'https://app.devin.ai/sessions/s' }),
}));

jest.mock('../app/services/sonar-pr-trigger', () => ({
  scheduleVulnerablePR: jest.fn(),
}));

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const { postMessage } = require('../app/services/slack');
const { createDevinSession } = require('../app/services/devin-api');
const { postOncallAlert } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

describe('4b8f79e4 seat provisioning On-Call skin', () => {
  test('keeps the investigation requirements off the Slack card and in the app-started session', async () => {
    const skin = getOncallSkin('4b8f79e4');
    expect(skin.devinSession.auto).toBe(true);

    await postOncallAlert(skin.vertical, { skin, runRef: 'run-test' });

    const [, blocks, text] = postMessage.mock.calls[postMessage.mock.calls.length - 1];
    const card = `${text}\n${JSON.stringify(blocks)}`;
    expect(card).toContain('/oncall/c/4b8f79e4');
    expect(card).not.toContain('Demo investigation requirements');

    expect(createDevinSession).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(createDevinSession.mock.calls[0])).toContain('Demo investigation requirements');
  });
});
