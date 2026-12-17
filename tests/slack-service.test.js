/* global describe, expect, test, beforeEach, afterEach, jest */

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));

const axios = require('axios');
const slack = require('../app/services/slack');

const ENV_KEYS = [
  'SLACK_BOT_TOKEN', 'SLACK_CHANNEL_ID', 'SLACK_TRIAGE_BOT_TOKEN', 'SLACK_TRIAGE_CHANNEL_ID',
  'DEMO_ONCALL_SLACK_MEMBER_ID', 'DD_DASHBOARD_URL',
];
const savedEnv = {};

beforeEach(() => {
  ENV_KEYS.forEach((key) => {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  });
  axios.get.mockReset();
  axios.post.mockReset();
});

afterEach(() => {
  ENV_KEYS.forEach((key) => {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  });
});

const ok = (data = {}) => Promise.resolve({ data: { ok: true, ...data } });
const fail = (error) => Promise.resolve({ data: { ok: false, error } });

const alert = (overrides = {}) => ({
  issueTitle: 'TypeError: Cannot read properties of undefined',
  issueUrl: 'https://sentry.example.test/issues/1',
  culprit: 'app/services/example.js',
  errorType: 'TypeError',
  errorValue: 'Cannot read properties of undefined',
  verticalLabel: 'Synthetic Vertical',
  service: 'synthetic-api',
  release: 'synthetic@1.0.0',
  environment: 'test',
  ...overrides,
});

describe('slack helpers', () => {
  test('ownerRotation extracts the rotation from "Name (rotation)"', () => {
    expect(slack.ownerRotation('Jordan Patel (payments-oncall)')).toBe('payments-oncall');
    expect(slack.ownerRotation('payments-oncall')).toBe('payments-oncall');
    expect(slack.ownerRotation(undefined)).toBeUndefined();
  });

  test('onCallText mentions valid member ids only and falls back to the configured demo member', () => {
    expect(slack.onCallText('U12345')).toBe('<@U12345>');
    expect(slack.onCallText('<!channel>')).toBe(slack.ONCALL_UNASSIGNED_TEXT);
    expect(slack.onCallText('', 'nobody')).toBe('nobody');
    process.env.DEMO_ONCALL_SLACK_MEMBER_ID = 'U0DEMO';
    expect(slack.onCallText('')).toBe('<@U0DEMO>');
    process.env.DEMO_ONCALL_SLACK_MEMBER_ID = 'not valid!';
    expect(slack.onCallText('')).toBe(slack.ONCALL_UNASSIGNED_TEXT);
  });
});

describe('buildAlertBlocks / buildAlertText', () => {
  test('renders header, error details, on-call and action buttons', () => {
    const blocks = slack.buildAlertBlocks(alert({ slackMemberId: 'U777' }));
    expect(blocks[0].type).toBe('header');
    expect(blocks[0].text.text).toContain('Synthetic Vertical');
    const json = JSON.stringify(blocks);
    expect(json).toContain('TypeError: Cannot read properties of undefined');
    expect(json).toContain('app/services/example.js');
    expect(json).toContain('synthetic@1.0.0');
    expect(json).toContain('<@U777>');
    expect(json).toContain(':robot_face:');
    const actions = blocks.find((b) => b.type === 'actions').elements.map((e) => e.url);
    expect(actions).toEqual(['https://sentry.example.test/issues/1', 'https://app.datadoghq.com']);
    expect(blocks[blocks.length - 1].elements[0].text).toContain('`synthetic-api`');
  });

  test('triage mirror omits the Devin on-call line and optional signals add sections and buttons', () => {
    const blocks = slack.buildAlertBlocks(alert({
      omitDatadogLink: true,
      issueUrl: undefined,
      culprit: undefined,
      errorType: undefined,
      errorValue: undefined,
      qmAlert: { dashboardUrl: 'https://qm.example.test/dash' },
      quantumMetric: {
        event: 'Checkout friction', segment: 'web', affectedSessions: 12, window: '15m', rageClicks: 4,
        rageClickTarget: 'Pay', conversionDrop: '-3%', revenueAtRisk: '$1k', replayUrl: 'https://qm.example.test/replay',
      },
      newRelic: {
        condition: 'Error rate', policy: 'checkout', appName: 'synthetic', errorRate: '5%', throughput: '10 rpm',
        apdex: 0.8, affectedTransactions: 3, incidentUrl: 'https://nr.example.test/incident',
      },
    }), { includeDevinOnCall: false });
    const json = JSON.stringify(blocks);
    expect(json).not.toContain(':robot_face:');
    expect(json).toContain('Quantum Metric');
    expect(json).toContain('New Relic');
    const actions = blocks.find((b) => b.type === 'actions').elements.map((e) => e.url);
    expect(actions).toEqual([
      'https://qm.example.test/dash',
      'https://qm.example.test/replay',
      'https://nr.example.test/incident',
    ]);
  });

  test('buildAlertText includes the title, type, message and issue link', () => {
    const text = slack.buildAlertText(alert());
    expect(text).toContain('TypeError: Cannot read properties of undefined');
    expect(text).toContain('https://sentry.example.test/issues/1');
    expect(text.split('\n').length).toBeGreaterThanOrEqual(3);
  });
});

describe('Slack Web API wrappers', () => {
  test('postMessage sends blocks and persona fields with the bearer token', async () => {
    axios.post.mockReturnValueOnce(ok({ ts: '111.222' }));
    const ts = await slack.postMessage('xoxb-test', 'C1', 'hi', [{ type: 'section' }], { username: 'Bot', icon_emoji: ':wave:' });
    expect(ts).toBe('111.222');
    const [url, body, config] = axios.post.mock.calls[0];
    expect(url).toBe('https://slack.com/api/chat.postMessage');
    expect(body).toEqual({ channel: 'C1', text: 'hi', blocks: [{ type: 'section' }], username: 'Bot', icon_emoji: ':wave:' });
    expect(config.headers.Authorization).toBe('Bearer xoxb-test');
  });

  test('wrappers throw on Slack errors', async () => {
    axios.post.mockReturnValue(fail('channel_not_found'));
    await expect(slack.postMessage('t', 'C1', 'x')).rejects.toThrow('Slack API error: channel_not_found');
    await expect(slack.postThreadReply('t', 'C1', '1.0', 'x')).rejects.toThrow('channel_not_found');
    await expect(slack.joinChannel('t', 'C1')).rejects.toThrow('channel_not_found');
    await expect(slack.archiveChannel('t', 'C1')).rejects.toThrow('channel_not_found');
    await expect(slack.deleteMessage('t', 'C1', '1.0')).rejects.toThrow('channel_not_found');
    await expect(slack.postUserMessage('t', 'C1', 'x')).rejects.toThrow('channel_not_found');
    await expect(slack.postPersonaMessage('t', 'C1', 'x', 'u', ':x:')).rejects.toThrow('channel_not_found');
    axios.post.mockReturnValue(fail('name_taken'));
    await expect(slack.createChannel('t', 'incident')).rejects.toMatchObject({ code: 'name_taken' });
  });

  test('postPersonaMessage uses icon_url for image icons and threads replies', async () => {
    axios.post.mockReturnValueOnce(ok({ ts: '1' }));
    await slack.postPersonaMessage('t', 'C1', 'x', 'Alex', 'https://img.example.test/a.png', '9.9');
    expect(axios.post.mock.calls[0][1]).toMatchObject({ username: 'Alex', icon_url: 'https://img.example.test/a.png', thread_ts: '9.9' });
    expect(axios.post.mock.calls[0][1].icon_emoji).toBeUndefined();
  });

  test('createChannel returns id and name; getters unwrap Slack payloads', async () => {
    axios.post.mockReturnValueOnce(ok({ channel: { id: 'C9', name: 'inc-1' } }));
    await expect(slack.createChannel('t', 'inc-1')).resolves.toEqual({ id: 'C9', name: 'inc-1' });

    axios.get.mockReturnValueOnce(ok({ messages: [{ ts: '1' }] }));
    await expect(slack.getChannelHistory('t', 'C1', { oldest: '0' })).resolves.toEqual([{ ts: '1' }]);
    expect(axios.get.mock.calls[0][1].params).toEqual({ channel: 'C1', limit: 100, oldest: '0' });

    axios.get.mockReturnValueOnce(ok({ messages: [{ ts: '1' }, { ts: '2' }] }));
    await expect(slack.getThreadReplies('t', 'C1', '1')).resolves.toHaveLength(2);

    axios.get.mockReturnValueOnce(ok({ user: { name: 'jdoe', profile: { display_name: 'J' } } }));
    await expect(slack.getUserDisplayName('t', 'U1')).resolves.toBe('J');
    axios.get.mockReturnValueOnce(ok({}));
    await expect(slack.getUserDisplayName('t', 'U2')).resolves.toBe('U2');
  });

  test('findChannelByName pages until an exact match; fragment search matches substrings', async () => {
    axios.get
      .mockReturnValueOnce(ok({ channels: [{ id: 'C1', name: 'alerts-old' }], response_metadata: { next_cursor: 'p2' } }))
      .mockReturnValueOnce(ok({ channels: [{ id: 'C2', name: 'alerts' }] }));
    await expect(slack.findChannelByName('t', 'alerts')).resolves.toEqual({ id: 'C2', name: 'alerts' });
    expect(axios.get.mock.calls[1][1].params.cursor).toBe('p2');

    axios.get.mockReturnValueOnce(ok({ channels: [{ id: 'C1', name: 'alerts-old' }] }));
    await expect(slack.findChannelByNameFragment('t', 'old')).resolves.toEqual({ id: 'C1', name: 'alerts-old' });
    axios.get.mockReturnValueOnce(ok({ channels: [] }));
    await expect(slack.findChannelByName('t', 'missing')).resolves.toBeNull();
  });

  test('inviteToChannel invites one user at a time and tolerates already_in_channel', async () => {
    axios.post
      .mockReturnValueOnce(fail('already_in_channel'))
      .mockReturnValueOnce(fail('user_not_found'))
      .mockReturnValueOnce(Promise.reject(new Error('network')));
    await expect(slack.inviteToChannel('t', 'C1', ['U1', null, 'U2', 'U3'])).resolves.toBe(true);
    expect(axios.post).toHaveBeenCalledTimes(3);
    await expect(slack.inviteToChannel('t', 'C1', [])).resolves.toBe(false);
  });

  test('lookupSlackUserByEmail returns the id, or null on miss/error', async () => {
    await expect(slack.lookupSlackUserByEmail('', 'a@example.test')).resolves.toBeNull();
    axios.get.mockReturnValueOnce(ok({ user: { id: 'U5' } }));
    await expect(slack.lookupSlackUserByEmail('t', 'a@example.test')).resolves.toBe('U5');
    axios.get.mockReturnValueOnce(fail('users_not_found'));
    await expect(slack.lookupSlackUserByEmail('t', 'b@example.test')).resolves.toBeNull();
    axios.get.mockReturnValueOnce(Promise.reject(new Error('timeout')));
    await expect(slack.lookupSlackUserByEmail('t', 'c@example.test')).resolves.toBeNull();
  });
});

describe('alert posting flows', () => {
  test('resolveOnCallMember prefers explicit id, then email lookup, then fallback', async () => {
    await expect(slack.resolveOnCallMember({ slackMemberId: 'U1' }, 't')).resolves.toBe('U1');

    axios.get.mockReturnValueOnce(ok({ user: { id: 'U2' } }));
    const byEmail = { devinEmail: 'a@example.test', slackMemberIdFallback: 'U3' };
    await expect(slack.resolveOnCallMember(byEmail, 't')).resolves.toBe('U2');

    axios.get.mockReturnValueOnce(fail('users_not_found'));
    await expect(slack.resolveOnCallMember({ devinEmail: 'z@example.test', slackMemberIdFallback: 'U3' }, 't')).resolves.toBe('U3');
    await expect(slack.resolveOnCallMember({}, 't')).resolves.toBe('');
  });

  test('postAlertToSlack skips when unconfigured and posts to the customer channel when set', async () => {
    await expect(slack.postAlertToSlack(alert())).resolves.toBeNull();
    expect(axios.post).not.toHaveBeenCalled();

    axios.post.mockReturnValueOnce(ok({ ts: '42.0' }));
    const ts = await slack.postAlertToSlack(alert({ slackMemberId: 'U1', customerConfig: { slackChannelId: 'CCUST' } }), 'xoxb-test');
    expect(ts).toBe('42.0');
    expect(axios.post.mock.calls[0][1].channel).toBe('CCUST');

    axios.post.mockReturnValueOnce(fail('invalid_auth'));
    await expect(slack.postAlertToSlack(alert({ slackMemberId: 'U1', customerConfig: { slackChannelId: 'CCUST' } }), 'xoxb-test')).resolves.toBeNull();
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  test('postBugReportToTriage mirrors without the Devin line and swallows errors', async () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-test';
    axios.post.mockReturnValueOnce(ok({ ts: '7.0' }));
    await expect(slack.postBugReportToTriage(alert({ slackMemberId: 'U1' }))).resolves.toBe('7.0');
    expect(axios.post.mock.calls[0][1].channel).toBe('C0B74QWEEVD');
    expect(JSON.stringify(axios.post.mock.calls[0][1].blocks)).not.toContain(':robot_face:');

    axios.post.mockReturnValueOnce(fail('not_in_channel'));
    await expect(slack.postBugReportToTriage(alert({ slackMemberId: 'U1' }))).resolves.toBeNull();
  });

  test('thread link helpers post to the alert thread or return null when unconfigured', async () => {
    await expect(slack.postDevinSessionLink('1.0', 'https://devin.example.test/s/1')).resolves.toBeNull();
    process.env.SLACK_BOT_TOKEN = 'xoxb-test';
    process.env.SLACK_CHANNEL_ID = 'CALERT';
    axios.post.mockReturnValue(ok({ ts: '2.0' }));

    await expect(slack.postDevinSessionLink('1.0', 'https://devin.example.test/s/1')).resolves.toBe('2.0');
    expect(axios.post.mock.calls[0][1]).toMatchObject({ channel: 'CALERT', thread_ts: '1.0' });
    expect(axios.post.mock.calls[0][1].text).toContain('https://devin.example.test/s/1');

    await slack.postIncidentLink('1.0', { url: 'https://snow.example.test/INC1', number: 'INC0001' }, null, 'COTHER');
    expect(axios.post.mock.calls[1][1].channel).toBe('COTHER');
    expect(axios.post.mock.calls[1][1].text).toContain('<https://snow.example.test/INC1|INC0001>');
    expect(axios.post.mock.calls[1][1].text).toContain('ServiceNow)');

    await slack.postLinearIssueLink('1.0', { url: 'https://linear.example.test/ABC-1', identifier: 'ABC-1' });
    expect(axios.post.mock.calls[2][1].text).toContain('<https://linear.example.test/ABC-1|ABC-1>');

    axios.post.mockReturnValue(fail('ratelimited'));
    await expect(slack.postLinearIssueLink('1.0', { url: 'u', identifier: 'X' })).resolves.toBeNull();
    await expect(slack.postIncidentLink('1.0', { url: 'u', number: 'N' })).resolves.toBeNull();
    await expect(slack.postDevinSessionLink('1.0', 'u')).resolves.toBeNull();
  });
});
