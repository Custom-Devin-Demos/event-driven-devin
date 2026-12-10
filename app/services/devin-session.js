const logger = require('../telemetry/logger');
const {
  postAlertToSlack,
  postBugReportToTriage,
  postDevinSessionLink,
  postIncidentLink,
} = require('./slack');
const { createDevinSession, sendDevinSessionMessage } = require('./devin-api');
const servicenow = require('./servicenow');
const { scheduleVulnerablePR } = require('./sonar-pr-trigger');
const { getCustomerConfig } = require('../../config/customers');
const { canCreateSession, reserveSession } = require('./session-rate-limiter');
const { legacyAlertsSuppressed } = require('./oncall-suppression');
const { currentAlertDestination } = require('./alert-destination');
const {
  buildTeamsAlertCard, buildTeamsFieldCard, buildTeamsCloudWatchAlarmCard, buildTeamsQuantumMetricCard, postTeamsCard, isTeamsWebhookUrl,
} = require('./teams');
const { alertStrings, alertLocale } = require('./alert-locale');

const BOT_ID = /^bot-[0-9a-f]{32}$/;

let servicenowConfigWarningLogged = false;

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// The Teams automation's page lists its runs, so the new session is at the top.
const DEFAULT_TEAMS_AUTOMATION_URL = 'https://app.devin.ai/automations/5604e34de0df4e4da8e8f3ccc5659899';

/**
 * Where this request's alert goes, from the presenter's hub choice
 * (alert_destination cookie). Teams needs AUTOMATIONS_TEAMS_WEBHOOK_URL; without
 * it the alert stays on Slack so the demo never goes silent.
 * Customer-scoped Teams targets are exclusive: missing/invalid targets send nowhere.
 */
function resolveAlertRouting(customerConfig = {}) {
  const destination = currentAlertDestination();
  if (destination === 'slack') return { slack: true, teamsUrl: null };
  if (customerConfig.teamsWebhookEnv) {
    const teamsUrl = process.env[customerConfig.teamsWebhookEnv];
    return { slack: false, teamsUrl: isTeamsWebhookUrl(teamsUrl) ? teamsUrl : null };
  }
  const teamsUrl = process.env.AUTOMATIONS_TEAMS_WEBHOOK_URL;
  if (!teamsUrl) {
    logger.warn('Teams alert destination requested but AUTOMATIONS_TEAMS_WEBHOOK_URL is not set — posting to Slack');
    return { slack: true, teamsUrl: null };
  }
  return { slack: false, teamsUrl };
}

const TEAMS_THREAD_NOTE = 'This alert was posted only to Microsoft Teams; there is no Slack alert thread. '
  + 'Wherever these instructions say to post in the Slack alert thread, reply to this Teams message instead.';

/**
 * Verticals monitored by Amazon CloudWatch pass `alertData.cloudwatch` (the
 * service-owned alarm definition); their Teams card is the CloudWatch alarm
 * notification rather than the Sentry-style field card.
 */
function buildTeamsCloudWatchCardForAlert(alertData) {
  const t = alertStrings(alertData);
  const service = alertData.service || 'checkout-api';
  const cw = {
    ...alertData.cloudwatch,
    dimensions: alertData.cloudwatch.dimensions || { ServiceName: service, Environment: alertData.environment || process.env.DD_ENV || 'prod' },
  };
  const logEvent = [
    `[${t.error}] ${alertData.issueTitle}`,
    alertData.culprit ? `${t.location}: ${alertData.culprit}` : null,
    alertData.release ? `${t.release}: ${alertData.release}` : null,
  ].filter(Boolean).join('\n');
  return buildTeamsCloudWatchAlarmCard({
    cw,
    logEvent,
    instructions: alertData.promptAppendix ? `${TEAMS_THREAD_NOTE}\n\n${alertData.promptAppendix}` : null,
    instructionsLabel: t.responderInstructions || 'Responder instructions',
    actions: [
      { title: t.watchDevin, url: process.env.AUTOMATIONS_TEAMS_AUTOMATION_URL || DEFAULT_TEAMS_AUTOMATION_URL },
      { title: t.viewSentry, url: alertData.issueUrl },
      { title: 'View logs in CloudWatch Logs', url: alertData.cloudwatch.logsUrl },
    ],
    footer: [
      `${t.service}: ${service}`,
      alertData.culprit ? `${t.location}: ${alertData.culprit}` : null,
      alertData.errorType ? `${t.type}: ${alertData.errorType}` : null,
      new Date().toISOString(),
    ].filter(Boolean).join(' | '),
  });
}

/**
 * Verticals instrumented with Quantum Metric pass `alertData.quantumMetric`
 * (the hardcoded experience signal the storefront service attaches to the
 * alert); it is rendered as an extra fact block on the Teams card, a section
 * on the Slack card and an "Experience signal" line in the Devin prompt.
 */
function quantumMetricFields(qm) {
  return [
    ['Experience signal', `Quantum Metric — ${qm.event}`],
    ['Sessions affected', `${qm.affectedSessions} (${qm.window})`],
    ['Rage clicks', `${qm.rageClicks} on "${qm.rageClickTarget}"`],
    ['Conversion', qm.conversionDrop],
    ['Revenue at risk', qm.revenueAtRisk],
    [qm.linkLabel ? 'Source' : 'Session replay', qm.sessionId, { mono: true }],
  ];
}

/** Teams responders only read top-level TextBlocks, so the signal is repeated in the footer. */
function quantumMetricFooter(qm) {
  return `Quantum Metric: ${qm.event}; ${qm.affectedSessions} sessions (${qm.window}), ${qm.rageClicks} rage clicks on "${qm.rageClickTarget}", conversion ${qm.conversionDrop}, ${qm.revenueAtRisk} at risk; ${qm.linkLabel || 'replay'} ${qm.sessionId} ${qm.replayUrl}`;
}

/**
 * Verticals monitored by New Relic APM pass `alertData.newRelic` (the hardcoded
 * incident signal the service attaches to the alert); it is rendered as an extra
 * fact block on the Teams card, a section on the Slack card and an "APM signal"
 * line in the Devin prompt. "New Relic" is named verbatim in the Teams message.
 */
function newRelicFields(nr) {
  return [
    ['APM signal', `New Relic — ${nr.condition}`],
    ['New Relic policy', nr.policy],
    ['New Relic app', nr.appName],
    ['Error rate / throughput', `${nr.errorRate} · ${nr.throughput} · Apdex ${nr.apdex}`],
    ['Transactions affected', nr.affectedTransactions],
    ['New Relic trace', nr.traceId, { mono: true }],
  ];
}

/** Teams responders only read top-level TextBlocks, so the New Relic signal is repeated in the footer. */
function newRelicFooter(nr) {
  return `New Relic: incident ${nr.incidentId} on ${nr.appName}; ${nr.condition}; error rate ${nr.errorRate}, ${nr.throughput}, Apdex ${nr.apdex}, ${nr.affectedTransactions} transactions affected; trace ${nr.traceId} ${nr.traceUrl}; incident ${nr.incidentUrl}`;
}

function buildTeamsAlertCardForAlert(alertData) {
  if (alertData.cloudwatch) return buildTeamsCloudWatchCardForAlert(alertData);
  if (alertData.qmAlert) return buildTeamsQuantumMetricCard(alertData.qmAlert);
  const config = alertData.customerConfig || getCustomerConfig(alertData.customer);
  const owner = typeof alertData.devinEmail === 'string' && EMAIL_RE.test(alertData.devinEmail)
    ? alertData.devinEmail
    : null;
  const service = alertData.service || 'checkout-api';
  const t = alertStrings(alertData);
  return buildTeamsFieldCard({
    title: `\u{1F6A8} ${t.header(alertData.verticalLabel || t.defaultLabel)}`,
    sections: [
      {
        fields: [
          [t.error, alertData.issueTitle],
          [t.severity, alertData.level || 'error'],
          [t.location, alertData.culprit, { mono: true }],
          [t.type, alertData.errorType],
        ],
      },
      { code: { label: t.message, text: alertData.errorValue } },
      alertData.quantumMetric ? { fields: quantumMetricFields(alertData.quantumMetric) } : null,
      alertData.newRelic ? { fields: newRelicFields(alertData.newRelic) } : null,
      // Teams-only alerts start no app-created session, so the responder reads the
      // service-owned remediation directive from the card instead of a prompt.
      // Directives written for Slack mention an alert thread that does not exist here.
      alertData.promptAppendix
        ? {
          note: {
            label: t.responderInstructions || 'Responder instructions',
            text: `${TEAMS_THREAD_NOTE}\n\n${alertData.promptAppendix}`,
          },
        }
        : null,
      {
        fields: [
          [t.release, alertData.release || process.env.SENTRY_RELEASE || 'acme-checkout@1.0.2'],
          [t.environment, alertData.environment || process.env.DD_ENV || 'prod'],
          [t.onCall, t.devinOnCall],
          [t.triggeredBy, owner],
        ],
      },
    ],
    actions: [
      { title: t.watchDevin, url: config.teamsAutomationUrl || process.env.AUTOMATIONS_TEAMS_AUTOMATION_URL || DEFAULT_TEAMS_AUTOMATION_URL },
      { title: t.viewSentry, url: alertData.issueUrl },
      alertData.omitDatadogLink ? null : { title: t.viewDatadog, url: alertData.datadogUrl || process.env.DD_DASHBOARD_URL || 'https://app.datadoghq.com' },
      alertData.quantumMetric ? { title: alertData.quantumMetric.linkLabel || 'View session replay in Quantum Metric', url: alertData.quantumMetric.replayUrl } : null,
      alertData.newRelic ? { title: 'View incident in New Relic', url: alertData.newRelic.incidentUrl } : null,
      alertData.runEvidence?.url ? { title: 'View pipeline run', url: alertData.runEvidence.url } : null,
    ].filter(Boolean),
    // Teams hands responders only top-level TextBlocks, not ColumnSet contents,
    // so the facts the investigation needs are repeated in the footer.
    footer: [
      `${t.service}: ${service}`,
      alertData.culprit ? `${t.location}: ${alertData.culprit}` : null,
      alertData.errorType ? `${t.type}: ${alertData.errorType}` : null,
      alertData.quantumMetric ? quantumMetricFooter(alertData.quantumMetric) : null,
      alertData.newRelic ? newRelicFooter(alertData.newRelic) : null,
      alertData.runEvidence?.url ? `Run: ${alertData.runEvidence.url}` : null,
      alertData.runEvidence?.requestId ? `Request ID: ${alertData.runEvidence.requestId}` : null,
      new Date().toISOString(),
    ].filter(Boolean).join(' | '),
  });
}

async function postAlertTeamsCard(teamsUrl, card, what) {
  try {
    await postTeamsCard(teamsUrl, card);
    logger.info(`${what} posted to Teams`);
    return true;
  } catch (error) {
    logger.error(`Failed to post ${what.toLowerCase()} to Teams`, {
      error: error.message,
      status: error.response?.status,
    });
    return false;
  }
}

function postTeamsFollowUp(teamsUrl, alertData, { title, facts, actionTitle, url }) {
  return postAlertTeamsCard(teamsUrl, buildTeamsAlertCard({
    title,
    color: 'Accent',
    facts: [['Alert', alertData.issueTitle], ...facts],
    actions: [{ title: actionTitle, url }],
  }), title.replace(/^\W+/, ''));
}

/**
 * Build the investigation prompt from alert data.
 * Uses the !sentry_investigation playbook macro so Devin follows
 * the standardized investigation & remediation workflow automatically.
 * Only the essential alert context is included — the playbook handles
 * the investigation steps, Sentry/Datadog queries, and fix process.
 * Set `omitPlaybookMacro` for incidents with no Sentry/Datadog telemetry
 * (and `omitDatadogLink` to drop the card's Datadog button).
 */
function buildPrompt(alertData) {
  const {
    issueTitle, issueUrl, culprit, errorType, errorValue,
    tags, level, firstSeen, lastSeen,
    count, shortId, project, release, environment, triggeredRule,
  } = alertData;
  const t = alertStrings(alertData);

  // Build a compact, scannable prompt.
  // Use null as skip sentinel so intentional blank-line separators ('') are preserved.
  const lines = [
    alertData.omitPlaybookMacro ? null : '!sentry_investigation',
    alertData.omitPlaybookMacro ? null : '',
    `*${t.error}:* ${issueTitle}`,
    culprit ? `*${t.location}:* \`${culprit}\`` : null,
    errorType ? `*${t.type}:* ${errorType}` : null,
    errorValue ? `*${t.message}:* ${errorValue}` : null,
    alertData.service ? `*${t.service}:* ${alertData.service}` : null,
  ];
  if (alertData.cloudwatch) {
    const cw = alertData.cloudwatch;
    lines.push(
      `*Alarm source:* Amazon CloudWatch — alarm \`${cw.alarmName}\` (${cw.namespace} / ${cw.metricName}) in ${cw.region} entered ALARM`,
      cw.logGroup ? `*Log group:* \`${cw.logGroup}\`` : null,
    );
  }
  if (alertData.qmAlert?.dashboardUrl) {
    lines.push(`*Friction dashboard:* ${alertData.qmAlert.dashboardUrl}`);
  }
  if (alertData.quantumMetric) {
    const qm = alertData.quantumMetric;
    lines.push(
      `*Experience signal:* Quantum Metric — ${qm.event}; ${qm.affectedSessions} sessions affected in the ${qm.window}, ${qm.rageClicks} rage clicks on "${qm.rageClickTarget}", conversion ${qm.conversionDrop}, ${qm.revenueAtRisk} revenue at risk`,
      qm.segment ? `*Quantum Metric segment:* ${qm.segment}` : null,
      qm.replayUrl ? `*${qm.linkLabel || 'Quantum Metric session replay'}:* ${qm.replayUrl} (${qm.linkLabel ? '' : 'session '}${qm.sessionId})` : null,
    );
  }
  if (alertData.newRelic) {
    const nr = alertData.newRelic;
    lines.push(
      `*APM signal:* New Relic — incident ${nr.incidentId} on ${nr.appName}; policy "${nr.policy}", condition "${nr.condition}"; error rate ${nr.errorRate}, throughput ${nr.throughput}, Apdex ${nr.apdex}, ${nr.affectedTransactions} transactions affected`,
      nr.incidentUrl ? `*New Relic incident:* ${nr.incidentUrl}` : null,
      nr.traceUrl ? `*New Relic distributed trace:* ${nr.traceUrl} (trace ${nr.traceId})` : null,
    );
  }

  // Compact metadata line — combine small fields with pipe separators
  const metaParts = [
    `${t.level}: ${level || 'error'}`,
    project ? `${t.project}: ${project}` : null,
    environment ? `${t.env}: ${environment}` : null,
    release ? `${t.release}: ${release}` : null,
  ].filter(Boolean);
  if (metaParts.length > 0) {
    lines.push('', metaParts.join(' | '));
  }

  // Event history line
  const historyParts = [
    count ? `${t.events}: ${count}` : null,
    firstSeen ? `${t.first}: ${firstSeen}` : null,
    lastSeen ? `${t.last}: ${lastSeen}` : null,
  ].filter(Boolean);
  if (historyParts.length > 0) {
    lines.push(historyParts.join(' | '));
  }

  // Extra identifiers
  if (shortId) lines.push(`Short ID: ${shortId}`);
  if (triggeredRule) lines.push(`${t.rule}: ${triggeredRule}`);

  // Sentry / CloudWatch alarm link
  if (issueUrl) lines.push('', issueUrl);

  // Tags — inline comma-separated for compactness
  if (tags && tags.length > 0) {
    const tagPairs = tags
      .map((t) => {
        const key = t.key || t[0] || '';
        const value = t.value || t[1] || '';
        return key ? `${key}: ${value}` : null;
      })
      .filter(Boolean);
    if (tagPairs.length > 0) {
      lines.push('', `*${t.tags}:* ${tagPairs.join(', ')}`);
    }
  }

  if (alertData.runEvidence?.url) {
    lines.push('', `Pipeline run: ${alertData.runEvidence.url}`);
  }

  // Scenario-specific investigation directives. Callers must pass service-owned
  // instructions here — never request-derived text, which would reach the prompt verbatim.
  if (alertData.promptAppendix) {
    lines.push('', alertData.promptAppendix);
  }

  if (t.promptLanguage) {
    lines.push('', t.promptLanguage);
  }

  return lines
    .filter((l) => l !== null)
    .join('\n');
}

/**
 * Post an alert to Slack and trigger Devin investigation via the v3 API.
 *
 * Flow:
 *   1. Post the rich alert message to Slack using the bot token
 *   2. Create a Devin session via POST /v3/organizations/{org_id}/sessions
 *      — Uses create_as_user_id so the session appears in the selected user's account
 *   3. Post a "View in Devin" button in the Slack thread
 *
 * Per-customer config is resolved from alertData.customer (see config/customers.js).
 * If no customer is specified, the default global env vars are used.
 *
 * @param {Object} alertData - Normalized alert data (issueTitle, errorType, etc.)
 * @param {string} [alertData.customer] - Customer slug for per-customer config
 * @param {string} [alertData.devinUserId] - Devin user ID for per-user session creation
 * @param {string} [alertData.devinOrgId] - Devin org ID for per-org session creation
 * @returns {Object|null} - { triggered: true, threadTs } or null if skipped/failed
 */
async function createSessionAndAlert(alertData) {
  if (legacyAlertsSuppressed()) {
    logger.info('Legacy alert pipeline suppressed (on-call mode request)', {
      issueTitle: alertData.issueTitle,
    });
    return null;
  }
  try {
    // Resolve per-customer Devin configuration
    let config = getCustomerConfig(alertData.customer);
    if (alertData.slackChannelId) config = { ...config, slackChannelId: alertData.slackChannelId };

    // Attach config to alertData so downstream functions (e.g. buildAlertBlocks)
    // can use it without additional parameters
    alertData.customerConfig = config;

    let prompt = buildPrompt(alertData);
    const locale = alertLocale(alertData);
    const isLocalized = locale !== 'en';

    // Resolve user/org IDs: prefer alertData overrides, fall back to customer config
    const resolvedUserId = alertData.devinUserId || config.devinUserId || '';
    const resolvedOrgId = alertData.devinOrgId || config.devinOrgId || '';

    logger.info('Posting alert and triggering Devin', {
      issueTitle: alertData.issueTitle,
      errorType: alertData.errorType,
      errorValue: alertData.errorValue,
      customer: config.customer,
      devinUserId: resolvedUserId || 'none',
      devinOrgId: resolvedOrgId || 'default',
    });

    const routing = resolveAlertRouting(config);

    // Mirror the bug report to the dedicated triage channel (#automated-devin-triage).
    // Report-only: this copy never triggers a Devin session. Fire-and-forget so it
    // can't block or break the primary alert + Devin flow.
    if (routing.slack) {
      postBugReportToTriage(alertData).catch((err) => {
        logger.warn('Triage bug report mirror failed', { error: err.message });
      });
    }

    // Step 1: Post the rich alert message (Slack bot token and/or Teams card)
    const teamsDelivery = routing.teamsUrl
      ? postAlertTeamsCard(routing.teamsUrl, buildTeamsAlertCardForAlert(alertData), 'Alert')
      : Promise.resolve(false);
    const threadTs = routing.slack ? await postAlertToSlack(alertData) : null;
    const teamsPosted = await teamsDelivery;
    const teamsUrl = teamsPosted ? routing.teamsUrl : null;

    if (!threadTs && !teamsPosted) {
      logger.warn('Alert was not delivered to Slack or Teams — cannot trigger Devin reply');
      return null;
    }

    // Append Slack thread context to the prompt so Devin can post investigation
    // findings back to the alert thread using curl + SLACK_BOT_TOKEN.
    const slackChannel = config.slackChannelId || process.env.SLACK_CHANNEL_ID || '';
    if (slackChannel && threadTs) {
      prompt += `\n\n*Slack Thread:* channel=${slackChannel} thread_ts=${threadTs}`;
    }

    if (config.itsm === 'servicenow' && servicenow.isConfigured()) {
      const incident = await servicenow.createIncident({
        shortDescription: alertData.title || alertData.issueTitle,
        description: prompt,
        assignmentGroup: config.itsmAssignmentGroup,
        correlationId: alertData.sentryIssueId || alertData.issueId || threadTs,
        cmdbCi: alertData.service,
      });

      if (incident) {
        if (threadTs) {
          await postIncidentLink(
            threadTs,
            incident,
            config.itsmAssignmentGroup,
            ...(config.slackChannelId ? [config.slackChannelId] : []),
          );
        }
        if (teamsUrl) {
          await postTeamsFollowUp(teamsUrl, alertData, {
            title: `\u{1F3AB} ServiceNow incident ${incident.number} created`,
            facts: [['Assignment group', config.itsmAssignmentGroup]],
            actionTitle: 'Open incident',
            url: incident.url,
          });
        }
        logger.info('ServiceNow incident created and linked', {
          issueTitle: alertData.issueTitle,
          incidentNumber: incident.number,
          customer: config.customer,
          threadTs,
        });
        if (!alertData.skipVulnerablePr) {
          scheduleVulnerablePR(
            alertData.vulnerablePrDelayMs ?? 0,
            config.customer,
            resolvedUserId,
            resolvedOrgId,
          );
        }
        return {
          triggered: true,
          throttled: false,
          threadTs,
          ...(teamsUrl ? { teams: true } : {}),
          session: null,
          incident,
        };
      }

      logger.warn('ServiceNow incident was not created — falling back to Devin session creation', {
        issueTitle: alertData.issueTitle,
        customer: config.customer,
      });
    }

    if (
      config.itsm === 'servicenow'
      && !servicenow.isConfigured()
      && !servicenowConfigWarningLogged
    ) {
      servicenowConfigWarningLogged = true;
      logger.warn('ServiceNow is not configured — falling back to Devin session creation', {
        customer: config.customer,
      });
    }

    // Teams-only alerts are picked up by the Devin Teams responder on the
    // channel, which investigates and replies in the alert's thread. Creating
    // a session here as well would start a second investigation.
    if (!threadTs && teamsUrl) {
      logger.info('Alert posted to Teams; leaving the investigation to the Teams responder', {
        issueTitle: alertData.issueTitle,
        customer: config.customer,
      });
      if (!alertData.skipVulnerablePr) {
        scheduleVulnerablePR(
          alertData.vulnerablePrDelayMs ?? 0,
          config.customer,
          resolvedUserId,
          resolvedOrgId,
        );
      }
      return {
        triggered: true, throttled: false, threadTs: null, teams: true, session: null,
      };
    }

    // Step 2: Check global session cap before creating a Devin session
    const capCheck = canCreateSession();
    let session = null;
    let throttled = false;

    if (!capCheck.allowed) {
      throttled = true;
      logger.warn('Devin session skipped — global cap reached', {
        issueTitle: alertData.issueTitle,
        customer: config.customer,
        current: capCheck.current,
        max: capCheck.max,
        retryAfterSeconds: capCheck.retryAfterSeconds,
      });
    } else {
      // Optimistically reserve a slot to prevent TOCTOU races during
      // the async createDevinSession() call.  Release on failure.
      const releaseSlot = reserveSession();

      // A caller can name a Bot to page instead (alertData.responderBot = { id, url, intro }).
      // The page is a message to the Bot's conversation; a failed page falls back to a session.
      const bot = alertData.responderBot;
      if (bot && BOT_ID.test(bot.id || '')) {
        const paged = await sendDevinSessionMessage(
          bot.id,
          `${bot.intro ? `${bot.intro}\n\n` : ''}${prompt}`,
          { apiKey: config.apiKey, orgId: resolvedOrgId },
        );
        if (paged) {
          session = { sessionId: bot.id, url: paged.url || bot.url || null, bot: true };
        } else {
          logger.warn('Bot page failed — starting a Devin session instead', { customer: config.customer, botId: bot.id });
        }
      }

      // Create Devin session via v3 API
      if (!session) {
        session = await createDevinSession(prompt, {
          apiKey: config.apiKey,
          orgId: resolvedOrgId,
          userId: resolvedUserId,
          title: alertData.title,
          platform: alertData.sessionPlatform,
          repos: alertData.repos,
        });
      }

      if (session) {
        if (threadTs && session.url) {
          await postDevinSessionLink(
            threadTs,
            session.url,
            ...(config.slackChannelId || isLocalized ? [config.slackChannelId || undefined] : []),
            ...(isLocalized ? [locale] : []),
          );
        }
        logger.info('Devin session created and linked', {
          issueTitle: alertData.issueTitle,
          sessionId: session.sessionId,
          customer: config.customer,
          devinUserId: resolvedUserId || 'service-user',
          devinOrgId: resolvedOrgId || 'default',
          threadTs,
        });
      } else {
        // API failed — release the optimistic reservation so the slot
        // doesn't consume cap budget for a session that never existed.
        releaseSlot();
        logger.warn('Devin session was not created — API call failed or not configured', {
          customer: config.customer,
        });
      }
    }

    // Fire a vulnerable PR in the target repo immediately (only if not throttled).
    // This triggers SonarCloud -> quality gate failure -> Devin auto-remediation
    // in the background, demonstrating the full remediation pipeline.
    // Pass the same resolved user/org IDs so the CI session matches the Slack session.
    if (!throttled) {
      if (!alertData.skipVulnerablePr) {
        scheduleVulnerablePR(
          alertData.vulnerablePrDelayMs ?? 0,
          config.customer,
          resolvedUserId,
          resolvedOrgId,
        );
      }
    }

    return {
      triggered: !throttled,
      throttled,
      threadTs,
      session,
    };
  } catch (error) {
    logger.error('Failed to post alert or trigger Devin', {
      error: error.message,
      status: error.response?.status,
      data: error.response?.data,
    });

    return null;
  }
}

module.exports = {
  buildPrompt,
  buildTeamsAlertCardForAlert,
  createSessionAndAlert,
};
