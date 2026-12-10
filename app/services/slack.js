const axios = require('axios');
const logger = require('../telemetry/logger');

const SLACK_API_BASE = 'https://slack.com/api';

// Slack member IDs are alphanumeric; anything else would inject mrkdwn
// (e.g. <!channel>) into every alert card.
const MEMBER_ID_RE = /^[A-Z0-9]{1,32}$/i;

// On-Call owner rendered on alert cards when a vertical names nobody and no
// hub email resolves. Opt-in per deployment with DEMO_ONCALL_SLACK_MEMBER_ID;
// with nothing configured the field reads "Unassigned" and @-mentions nobody.
// Never an invented persona, which the audience reads as a teammate.
const { alertStrings } = require('./alert-locale');
const ONCALL_UNASSIGNED_TEXT = '_Unassigned_';
const DEMO_ONCALL_MEMBER_ID = () => {
  const configured = process.env.DEMO_ONCALL_SLACK_MEMBER_ID || '';
  return MEMBER_ID_RE.test(configured) ? configured : '';
};

// On-call cards show only the rotation, e.g. 'Jordan Patel (payments-oncall)'
// renders as 'payments-oncall', so responders have no person to look up.
function ownerRotation(owner) {
  const match = /\(([^)]+)\)\s*$/.exec(owner || '');
  return match ? match[1] : owner;
}

function onCallText(slackMemberId, unassignedText = ONCALL_UNASSIGNED_TEXT) {
  const memberId = MEMBER_ID_RE.test(slackMemberId || '') ? slackMemberId : DEMO_ONCALL_MEMBER_ID();
  return memberId ? `<@${memberId}>` : unassignedText;
}

/**
 * Post a message to a Slack channel.
 * Returns the message timestamp (ts) for threading replies.
 */
async function postMessage(token, channel, text, blocks, poster) {
  const body = { channel, text };
  if (blocks) {
    body.blocks = blocks;
  }
  if (poster) {
    if (poster.username) body.username = poster.username;
    if (poster.icon_url) body.icon_url = poster.icon_url;
    else if (poster.icon_emoji) body.icon_emoji = poster.icon_emoji;
  }

  const response = await axios.post(`${SLACK_API_BASE}/chat.postMessage`, body, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });

  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }

  return response.data.ts;
}

/**
 * Reply in a Slack thread.
 */
async function postThreadReply(token, channel, threadTs, text, blocks) {
  const body = { channel, text, thread_ts: threadTs };
  if (blocks) {
    body.blocks = blocks;
  }

  const response = await axios.post(`${SLACK_API_BASE}/chat.postMessage`, body, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });

  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }

  return response.data.ts;
}

/**
 * Look up a Slack user by their email address.
 * Returns the Slack member ID (e.g. "U12345") or null if not found.
 * Uses the Slack `users.lookupByEmail` API.
 */
async function lookupSlackUserByEmail(token, email) {
  if (!token || !email) return null;

  try {
    const response = await axios.get(`${SLACK_API_BASE}/users.lookupByEmail`, {
      headers: { Authorization: `Bearer ${token}` },
      params: { email },
      timeout: 10000,
    });

    if (!response.data.ok) {
      // users_not_found is expected when the email isn't in the workspace
      if (response.data.error !== 'users_not_found') {
        logger.warn('Slack lookupByEmail failed', { error: response.data.error, email });
      }
      return null;
    }

    return response.data.user?.id || null;
  } catch (error) {
    logger.warn('Slack lookupByEmail request failed', { error: error.message, email });
    return null;
  }
}

/**
 * Build Slack blocks for the initial Sentry alert message.
 *
 * @param {Object} alertData - Normalized alert data
 * @param {Object} [options]
 * @param {boolean} [options.includeDevinOnCall=true] - Whether to include the
 *   ":robot_face: Devin AI (auto-investigating)" on-call line. Set to false for
 *   the triage channel mirror, which is report-only (no Devin session).
 */
function buildAlertBlocks(alertData, options = {}) {
  const { includeDevinOnCall = true } = options;
  const t = alertStrings(alertData);
  const blocks = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `:rotating_light: ${t.header(alertData.verticalLabel || t.defaultLabel)}`,
        emoji: true,
      },
    },
    {
      type: 'section',
      fields: [
        {
          type: 'mrkdwn',
          text: `*${t.error}:*\n${alertData.issueTitle}`,
        },
        {
          type: 'mrkdwn',
          text: `*${t.severity}:*\n${alertData.level || 'error'}`,
        },
      ],
    },
  ];

  if (alertData.culprit || alertData.errorType) {
    blocks.push({
      type: 'section',
      fields: [
        {
          type: 'mrkdwn',
          text: `*${t.location}:*\n\`${alertData.culprit || t.unknown}\``,
        },
        {
          type: 'mrkdwn',
          text: `*${t.type}:*\n${alertData.errorType || t.unknown}`,
        },
      ],
    });
  }

  if (alertData.errorValue) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${t.message}:*\n\`\`\`${alertData.errorValue}\`\`\``,
      },
    });
  }

  blocks.push({
    type: 'section',
    fields: [
      {
        type: 'mrkdwn',
        text: `*${t.release}:*\n${alertData.release || process.env.SENTRY_RELEASE || 'acme-checkout@1.0.2'}`,
      },
      {
        type: 'mrkdwn',
        text: `*${t.environment}:*\n${alertData.environment || process.env.DD_ENV || 'prod'}`,
      },
    ],
  });

  // On-Call section: show Devin AI (v3 API mode — no @mention spoofing).
  // Omitted for the triage mirror, which is report-only (no Devin session).
  const onCallFields = [];
  if (includeDevinOnCall) {
    onCallFields.push({
      type: 'mrkdwn',
      text: `*${t.onCall}:*\n:robot_face: ${t.devinOnCall}`,
    });
  }

  onCallFields.push({
    type: 'mrkdwn',
    text: `*${t.onCall}:*\n${onCallText(alertData.slackMemberId, t.unassigned)}`,
  });

  if (onCallFields.length > 0) {
    blocks.push({
      type: 'section',
      fields: onCallFields,
    });
  }

  if (alertData.quantumMetric) {
    const qm = alertData.quantumMetric;
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:chart_with_downwards_trend: *Experience signal — Quantum Metric*\n${qm.event} · segment \`${qm.segment}\``,
      },
      fields: [
        { type: 'mrkdwn', text: `*Sessions affected:*\n${qm.affectedSessions} (${qm.window})` },
        { type: 'mrkdwn', text: `*Rage clicks:*\n${qm.rageClicks} on "${qm.rageClickTarget}"` },
        { type: 'mrkdwn', text: `*Conversion:*\n${qm.conversionDrop}` },
        { type: 'mrkdwn', text: `*Revenue at risk:*\n${qm.revenueAtRisk}` },
      ],
    });
  }

  if (alertData.newRelic) {
    const nr = alertData.newRelic;
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:rotating_light: *APM signal — New Relic*\n${nr.condition} · policy \`${nr.policy}\``,
      },
      fields: [
        { type: 'mrkdwn', text: `*App:*\n${nr.appName}` },
        { type: 'mrkdwn', text: `*Error rate:*\n${nr.errorRate} (${nr.throughput})` },
        { type: 'mrkdwn', text: `*Apdex:*\n${nr.apdex}` },
        { type: 'mrkdwn', text: `*Transactions affected:*\n${nr.affectedTransactions}` },
      ],
    });
  }

  // Action buttons
  const actions = [];
  if (alertData.qmAlert?.dashboardUrl) {
    actions.push({
      type: 'button',
      text: { type: 'plain_text', text: 'View friction dashboard' },
      url: alertData.qmAlert.dashboardUrl,
    });
  }
  if (alertData.issueUrl) {
    actions.push({
      type: 'button',
      text: { type: 'plain_text', text: `:mag: ${t.viewSentry}`, emoji: true },
      url: alertData.issueUrl,
    });
  }
  if (!alertData.omitDatadogLink) {
    actions.push({
      type: 'button',
      text: { type: 'plain_text', text: `:bar_chart: ${t.viewDatadog}`, emoji: true },
      url: alertData.datadogUrl || process.env.DD_DASHBOARD_URL || 'https://app.datadoghq.com',
    });
  }
  if (alertData.quantumMetric && alertData.quantumMetric.replayUrl) {
    actions.push({
      type: 'button',
      text: { type: 'plain_text', text: alertData.quantumMetric.linkLabel || ':movie_camera: View session replay in Quantum Metric', emoji: true },
      url: alertData.quantumMetric.replayUrl,
    });
  }
  if (alertData.newRelic && alertData.newRelic.incidentUrl) {
    actions.push({
      type: 'button',
      text: { type: 'plain_text', text: ':rotating_light: View incident in New Relic', emoji: true },
      url: alertData.newRelic.incidentUrl,
    });
  }
  if (actions.length > 0) {
    blocks.push({ type: 'actions', elements: actions });
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `${t.service}: \`${alertData.service || 'checkout-api'}\` | ${new Date().toISOString()}`,
      },
    ],
  });

  return blocks;
}

/**
 * Build a plain-text fallback for the alert message.
 */
function buildAlertText(alertData) {
  const t = alertStrings(alertData);
  let text = `:rotating_light: *${t.header(alertData.verticalLabel || t.defaultLabel)}${t.titleSeparator}${alertData.issueTitle}*\n`;
  text += `${t.type}: ${alertData.errorType || t.unknown} | ${t.level}: ${alertData.level || 'error'}\n`;
  if (alertData.errorValue) {
    text += `${t.message}: ${alertData.errorValue}\n`;
  }
  if (alertData.issueUrl) {
    text += `${t.sentryIssue}: ${alertData.issueUrl}`;
  }
  return text;
}

/**
 * Resolve the On-Call member for an alert onto alertData.slackMemberId:
 * explicit slackMemberId, else devinEmail looked up in the alerts workspace
 * (SLACK_BOT_TOKEN), else slackMemberIdFallback, else DEMO_ONCALL_SLACK_MEMBER_ID.
 * Idempotent and shared between the primary alert and the triage mirror so
 * both cards name the same owner.
 */
const pendingOnCallLookups = new WeakMap();

async function resolveOnCallMember(alertData, token = process.env.SLACK_BOT_TOKEN) {
  if (alertData.slackMemberId) return alertData.slackMemberId;

  if (alertData.devinEmail) {
    let lookup = pendingOnCallLookups.get(alertData);
    if (!lookup) {
      lookup = lookupSlackUserByEmail(token, alertData.devinEmail);
      pendingOnCallLookups.set(alertData, lookup);
    }
    const memberId = await lookup;
    if (!alertData.slackMemberId) {
      if (memberId) {
        alertData.slackMemberId = memberId;
        logger.info('Resolved demo user Slack ID from email', {
          email: alertData.devinEmail,
          slackMemberId: memberId,
        });
      }
    }
  }

  if (!alertData.slackMemberId && alertData.slackMemberIdFallback) {
    alertData.slackMemberId = alertData.slackMemberIdFallback;
  }
  if (!alertData.slackMemberId && DEMO_ONCALL_MEMBER_ID()) {
    alertData.slackMemberId = DEMO_ONCALL_MEMBER_ID();
  }
  return alertData.slackMemberId || '';
}

/**
 * Post the initial alert to Slack and return the thread timestamp.
 * If alertData.devinEmail is set, resolves the email to a Slack member ID
 * and @mentions the user in the alert so they get a notification.
 * An optional token overrides SLACK_BOT_TOKEN for the post and member lookup.
 */
async function postAlertToSlack(alertData, token = process.env.SLACK_BOT_TOKEN) {
  const channel = (alertData.customerConfig && alertData.customerConfig.slackChannelId)
    || process.env.SLACK_CHANNEL_ID;

  if (!token || !channel) {
    logger.warn('Slack not configured — skipping alert post (SLACK_BOT_TOKEN or SLACK_CHANNEL_ID missing)');
    return null;
  }

  try {
    await resolveOnCallMember(alertData, token);

    const text = buildAlertText(alertData);
    const blocks = buildAlertBlocks(alertData);
    const threadTs = await postMessage(token, channel, text, blocks, alertData.slackPoster);

    logger.info('Alert posted to Slack', { channel, threadTs });
    return threadTs;
  } catch (error) {
    logger.error('Failed to post alert to Slack', {
      error: error.message,
      status: error.response?.status,
      data: error.response?.data,
    });
    return null;
  }
}

/**
 * Mirror the bug report to the dedicated triage channel (#automated-devin-triage).
 *
 * This is a report-only copy: it posts the same Sentry alert card (minus the
 * "Devin AI (auto-investigating)" on-call line) and intentionally does NOT
 * trigger a Devin session or any thread follow-ups. Fire-and-forget — failures
 * are logged and never affect the primary alert/Devin flow.
 *
 * Channel/token are configurable via env:
 *   SLACK_TRIAGE_CHANNEL_ID   — target channel (default: #automated-devin-triage)
 *   SLACK_TRIAGE_BOT_TOKEN    — bot token override (default: SLACK_BOT_TOKEN)
 *
 * The bot must be a member of the triage channel (invite it with
 * `/invite @<bot>` in #automated-devin-triage).
 */
async function postBugReportToTriage(alertData) {
  const token = process.env.SLACK_TRIAGE_BOT_TOKEN || process.env.SLACK_BOT_TOKEN;
  // Defaults to the #automated-devin-triage channel in the Cog GTM [DEMO] workspace.
  const channel = process.env.SLACK_TRIAGE_CHANNEL_ID || 'C0B74QWEEVD';

  if (!token || !channel) {
    logger.warn('Triage channel not configured — skipping bug report mirror');
    return null;
  }

  try {
    await resolveOnCallMember(alertData);
    const text = buildAlertText(alertData);
    const blocks = buildAlertBlocks(alertData, { includeDevinOnCall: false });
    const ts = await postMessage(token, channel, text, blocks);

    logger.info('Bug report mirrored to triage channel', { channel, ts });
    return ts;
  } catch (error) {
    const slackError = error.message || '';
    if (slackError.includes('not_in_channel')) {
      logger.warn('Bug report mirror failed — bot is not in the triage channel', {
        channel,
        hint: 'Invite the bot with `/invite @<bot>` in #automated-devin-triage',
      });
    } else {
      logger.error('Failed to mirror bug report to triage channel', {
        error: error.message,
        channel,
      });
    }
    return null;
  }
}

/**
 * Reply in the alert thread with @Devin + prompt using the user token.
 * Because the message comes from a user token (not a bot), Slack treats it
 * as a human message and the Devin app responds to the @mention natively.
 *
 * Used in "slack" trigger mode (DEVIN_TRIGGER_MODE=slack, the default).
 */
async function postDevinReply(threadTs, prompt, options = {}) {
  const userToken = process.env.SLACK_USER_TOKEN;
  const channel = process.env.SLACK_CHANNEL_ID;
  const devinUserId = options.slackUserId || process.env.DEVIN_SLACK_USER_ID || '';

  if (!userToken || !channel) {
    logger.warn('SLACK_USER_TOKEN not configured — cannot trigger Devin via Slack');
    return null;
  }

  try {
    const text = `<@${devinUserId}> ${prompt}`;
    const replyTs = await postThreadReply(userToken, channel, threadTs, text);

    logger.info('Devin reply posted via user token', { channel, threadTs, replyTs });

    // Auto-delete the trigger message after a short delay so it looks like
    // Devin responded to the alert directly without a visible human prompt
    if (replyTs) {
      setTimeout(async () => {
        try {
          await deleteMessage(userToken, channel, replyTs);
          logger.info('Trigger message auto-deleted', { channel, replyTs });
        } catch (err) {
          logger.warn('Failed to auto-delete trigger message', { error: err.message });
        }
      }, 5000);
    }

    return replyTs;
  } catch (error) {
    logger.error('Failed to post Devin reply', {
      error: error.message,
      status: error.response?.status,
      data: error.response?.data,
    });
    return null;
  }
}

/**
 * Post a thread reply with a link to the Devin investigation session.
 * Uses the bot token — no user token needed.
 *
 * Used in "api" trigger mode (DEVIN_TRIGGER_MODE=api).
 */
async function postDevinSessionLink(threadTs, sessionUrl, channelOverride, locale) {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = channelOverride || process.env.SLACK_CHANNEL_ID;

  if (!token || !channel) {
    logger.warn('Slack not configured — skipping Devin session link post');
    return null;
  }

  const t = alertStrings(locale || 'en');
  try {
    const blocks = [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `:robot_face: *${t.devinInvestigating}*`,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: `:computer: ${t.viewInDevin}`, emoji: true },
            url: sessionUrl,
            style: 'primary',
          },
        ],
      },
    ];

    const text = `${t.devinInvestigatingShort}: ${sessionUrl}`;
    const replyTs = await postThreadReply(token, channel, threadTs, text, blocks);

    logger.info('Devin session link posted to Slack thread', { channel, threadTs, replyTs, sessionUrl });
    return replyTs;
  } catch (error) {
    logger.error('Failed to post Devin session link', {
      error: error.message,
      status: error.response?.status,
      data: error.response?.data,
    });
    return null;
  }
}

/**
 * Post a thread reply with a link to a ServiceNow incident.
 * Uses the bot token — no user token needed.
 */
async function postIncidentLink(threadTs, incident, assignmentGroup, channelOverride) {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = channelOverride || process.env.SLACK_CHANNEL_ID;

  if (!token || !channel) {
    logger.warn('Slack not configured — skipping ServiceNow incident link post');
    return null;
  }

  try {
    const incidentLink = `<${incident.url}|${incident.number}>`;
    const group = assignmentGroup || 'ServiceNow';
    const text = `:rotating_light: ServiceNow incident ${incidentLink} opened (P2, ${group}) `
      + '— Devin will be dispatched by the ServiceNow flow.';
    const blocks = [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text,
        },
      },
    ];
    const replyTs = await postThreadReply(token, channel, threadTs, text, blocks);

    logger.info('ServiceNow incident link posted to Slack thread', {
      channel,
      threadTs,
      replyTs,
      incidentNumber: incident.number,
    });
    return replyTs;
  } catch (error) {
    logger.error('Failed to post ServiceNow incident link', {
      error: error.message,
      status: error.response?.status,
      data: error.response?.data,
    });
    return null;
  }
}

/**
 * Post a thread reply with a link to a Linear issue.
 * Uses the bot token — no user token needed.
 */
async function postLinearIssueLink(threadTs, issue, channelOverride) {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = channelOverride || process.env.SLACK_CHANNEL_ID;

  if (!token || !channel) {
    logger.warn('Slack not configured — skipping Linear issue link post');
    return null;
  }

  try {
    const text = `:ticket: Linear ticket <${issue.url}|${issue.identifier}> opened and set to In Progress — Devin will link the PR here and move it to In Review.`;
    const blocks = [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text,
        },
      },
    ];
    const replyTs = await postThreadReply(token, channel, threadTs, text, blocks);

    logger.info('Linear issue link posted to Slack thread', {
      channel,
      threadTs,
      replyTs,
      identifier: issue.identifier,
    });
    return replyTs;
  } catch (error) {
    logger.error('Failed to post Linear issue link', {
      error: error.message,
      status: error.response?.status,
      data: error.response?.data,
    });
    return null;
  }
}

/**
 * Find a public channel whose name contains the given fragment.
 * Returns { id, name } or null. Requires the `channels:read` scope.
 */
async function findChannelByNameFragment(token, fragment) {
  let cursor;
  do {
    const response = await axios.get(`${SLACK_API_BASE}/conversations.list`, {
      headers: { Authorization: `Bearer ${token}` },
      params: {
        types: 'public_channel',
        exclude_archived: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      },
      timeout: 10000,
    });
    if (!response.data.ok) {
      throw new Error(`Slack API error: ${response.data.error}`);
    }
    const match = (response.data.channels || []).find((c) => c.name && c.name.includes(fragment));
    if (match) return { id: match.id, name: match.name };
    cursor = response.data.response_metadata && response.data.response_metadata.next_cursor;
  } while (cursor);
  return null;
}

/**
 * Find a public channel by its exact name (e.g. 'dell-com-feedback'), so a
 * similarly named channel listed first is never mistaken for it.
 */
async function findChannelByName(token, name) {
  let cursor;
  do {
    const response = await axios.get(`${SLACK_API_BASE}/conversations.list`, {
      headers: { Authorization: `Bearer ${token}` },
      params: {
        types: 'public_channel',
        exclude_archived: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      },
      timeout: 10000,
    });
    if (!response.data.ok) {
      throw new Error(`Slack API error: ${response.data.error}`);
    }
    const match = (response.data.channels || []).find((c) => c.name === name);
    if (match) return { id: match.id, name: match.name };
    cursor = response.data.response_metadata && response.data.response_metadata.next_cursor;
  } while (cursor);
  return null;
}

/**
 * Join a public channel. Requires the `channels:join` scope.
 */
async function joinChannel(token, channelId) {
  const response = await axios.post(`${SLACK_API_BASE}/conversations.join`, { channel: channelId }, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });
  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
}

/**
 * Invite users to a channel the bot is a member of. Best-effort: any
 * failure (user already in the channel, missing scope, unknown user) is
 * logged and swallowed so incident handling never depends on it.
 * Requires the `channels:write.invites` scope.
 */
async function inviteToChannel(token, channelId, userIds) {
  const users = (userIds || []).filter(Boolean);
  if (!token || !channelId || !users.length) return false;
  // One call per user so a failure for one participant (commonly
  // already_in_channel when Devin auto-joined on its own) is attributed to
  // that user and never obscures whether the others were invited.
  let anyInvited = false;
  for (const user of users) {
    try {
      const response = await axios.post(`${SLACK_API_BASE}/conversations.invite`, {
        channel: channelId,
        users: user,
      }, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      });
      if (response.data.ok || response.data.error === 'already_in_channel') {
        anyInvited = true;
      } else {
        logger.warn('Slack channel invite failed', { channel: channelId, user, error: response.data.error });
      }
    } catch (error) {
      logger.warn('Slack channel invite request failed', { channel: channelId, user, error: error.message });
    }
  }
  return anyInvited;
}

/**
 * Post a message under a persona display name/avatar instead of the bot's
 * own identity. Requires the `chat:write.customize` scope. `icon` is either
 * an emoji shortcode (`:wrench:`) or an image URL, which Slack fetches and
 * renders like a real profile picture.
 */
async function postPersonaMessage(token, channel, text, username, icon, threadTs) {
  const image = /^https?:\/\//.test(icon || '');
  const response = await axios.post(`${SLACK_API_BASE}/chat.postMessage`, {
    channel,
    text,
    username,
    ...(threadTs ? { thread_ts: threadTs } : {}),
    ...(image ? { icon_url: icon } : { icon_emoji: icon }),
    ...(threadTs ? { thread_ts: threadTs } : {}),
  }, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });
  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
  return response.data.ts;
}

/**
 * Post as a real Slack member with that member's user token (`xoxp-`, user
 * scope `chat:write`). The message carries the member's own name and photo.
 */
async function postUserMessage(token, channel, text, threadTs) {
  const response = await axios.post(`${SLACK_API_BASE}/chat.postMessage`, {
    channel,
    text,
    ...(threadTs ? { thread_ts: threadTs } : {}),
  }, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });
  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
  return response.data.ts;
}

/**
 * Create a public Slack channel.
 * Requires the `channels:manage` scope. `name_taken` is surfaced with a
 * machine-readable code so demo callers can retry with a suffix.
 */
async function createChannel(token, name) {
  const response = await axios.post(`${SLACK_API_BASE}/conversations.create`, {
    name,
    is_private: false,
  }, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });
  if (!response.data.ok) {
    const error = new Error(`Slack API error: ${response.data.error}`);
    error.code = response.data.error;
    throw error;
  }
  return {
    id: response.data.channel.id,
    name: response.data.channel.name,
  };
}

/**
 * Archive a Slack channel. Requires the `channels:manage` scope.
 */
async function archiveChannel(token, channelId) {
  const response = await axios.post(`${SLACK_API_BASE}/conversations.archive`, {
    channel: channelId,
  }, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });
  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
  return true;
}

/**
 * Read channel history. Requires the `channels:history` scope.
 */
async function getChannelHistory(token, channelId, options = {}) {
  const response = await axios.get(`${SLACK_API_BASE}/conversations.history`, {
    headers: { Authorization: `Bearer ${token}` },
    params: {
      channel: channelId,
      limit: options.limit || 100,
      ...(options.oldest ? { oldest: options.oldest } : {}),
    },
    timeout: 10000,
  });
  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
  return response.data.messages || [];
}

/**
 * Display name of a workspace member. Requires `users:read`.
 */
async function getUserDisplayName(token, userId) {
  const response = await axios.get(`${SLACK_API_BASE}/users.info`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { user: userId },
    timeout: 10000,
  });
  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
  const user = response.data.user || {};
  const profile = user.profile || {};
  return profile.real_name || profile.display_name || user.real_name || user.name || userId;
}

/**
 * Read a thread (parent first, then replies). Requires `channels:history`.
 */
async function getThreadReplies(token, channelId, threadTs, options = {}) {
  const response = await axios.get(`${SLACK_API_BASE}/conversations.replies`, {
    headers: { Authorization: `Bearer ${token}` },
    params: { channel: channelId, ts: threadTs, limit: options.limit || 200 },
    timeout: 10000,
  });
  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
  return response.data.messages || [];
}

/**
 * Delete a Slack message. Used to clean up the @Devin trigger message
 * after Devin has acknowledged it (slack trigger mode only).
 */
async function deleteMessage(token, channel, ts) {
  const response = await axios.post(`${SLACK_API_BASE}/chat.delete`, {
    channel,
    ts,
  }, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 10000,
  });

  if (!response.data.ok) {
    throw new Error(`Slack API error: ${response.data.error}`);
  }
}

module.exports = {
  ONCALL_UNASSIGNED_TEXT,
  ownerRotation,
  buildAlertBlocks,
  buildAlertText,
  onCallText,
  resolveOnCallMember,
  postMessage,
  findChannelByNameFragment,
  findChannelByName,
  joinChannel,
  postPersonaMessage,
  postUserMessage,
  postAlertToSlack,
  postBugReportToTriage,
  postDevinSessionLink,
  postIncidentLink,
  postLinearIssueLink,
  postThreadReply,
  lookupSlackUserByEmail,
  inviteToChannel,
  createChannel,
  archiveChannel,
  getChannelHistory,
  getUserDisplayName,
  getThreadReplies,
  deleteMessage,
};
