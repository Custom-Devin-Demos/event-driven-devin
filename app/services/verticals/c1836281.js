/* global setImmediate */

const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const {
  claimLatencyAlert,
  latencyAlertKey,
  releaseLatencyAlert,
  startedInvestigation,
} = require('../latency-alert-cooldown');

const ID = 'c1836281';
const ROUTE = `/api/${ID}/contact-requests`;
const SERVICE = `customer-${ID}-contact-support`;
const SLACK_MEMBER_ID = process.env.SUMERSPORTS_SLACK_MEMBER_ID || '';
const BUDGET_MS = 3000;
const DATA_QUEUES = [
  'site', 'accounts', 'subscriptions', 'stats', 'teams', 'players', 'live',
  'brain', 'charting', 'search', 'filters', 'mobile', 'data-quality', 'platform',
];
const QUEUES_BY_SUBJECT = {
  'incorrect-data': DATA_QUEUES,
  'create-account': ['accounts'],
  'sign-in': ['accounts'],
  'reset-password': ['accounts'],
  other: ['site'],
};

async function lookupRoutingQueue(queue) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  return queue;
}

async function resolveSupportQueues(queues) {
  const matchedQueues = [];
  for (const queue of queues) {
    matchedQueues.push(await lookupRoutingQueue(queue));
  }
  return matchedQueues;
}

async function reportLatencyBreach(data, extra) {
  const error = new Error(`POST ${ROUTE} took ${extra.durationMs}ms (budget ${extra.budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';
  const tags = { route: ROUTE, service: SERVICE, alert_path: 'latency', subject: data.subject };
  Sentry.captureException(error, { level: 'warning', tags, extra });

  const devinOrgId = typeof data.devinOrgId === 'string' ? data.devinOrgId : '';
  const devinUserId = typeof data.devinUserId === 'string' ? data.devinUserId : '';
  const devinEmail = typeof data.devinEmail === 'string' ? data.devinEmail : '';
  const key = latencyAlertKey(ID, devinOrgId);
  const claim = claimLatencyAlert(key);
  if (!claim) return;

  try {
    const result = await createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      errorType: error.name,
      errorValue: error.message,
      culprit: 'app/services/verticals/c1836281.js — resolveSupportQueues',
      customer: ID,
      service: SERVICE,
      verticalLabel: 'SumerSports Contact Support',
      devinOrgId,
      devinUserId,
      devinEmail,
      slackMemberId: devinEmail ? '' : SLACK_MEMBER_ID,
      slackMemberIdFallback: SLACK_MEMBER_ID,
      tags: Object.entries(tags).map(([tagKey, value]) => ({ key: tagKey, value })),
      extra,
      level: 'warning',
      platform: 'node',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
      environment: process.env.DD_ENV || 'prod',
      promptAppendix: [
        'Investigate the successful but slow submit on /sumersports/contact-us in COG-GTM/event-driven-devin.',
        'Start in app/services/verticals/c1836281.js at resolveSupportQueues.',
        'Bring the default subject under 3000ms without changing routing results, per-queue latency, or alerting.',
        'Run npx jest tests/c1836281-contact-request.test.js --runInBand and npm run lint. Open a PR against main.',
      ].join('\n'),
    });
    if (!startedInvestigation(result)) releaseLatencyAlert(key, claim);
  } catch (alertError) {
    releaseLatencyAlert(key, claim);
    logger.error('Failed to dispatch SumerSports contact request latency alert', {
      requestId: extra.requestId,
      error: alertError.message,
    });
  }
}

async function submitContactRequest(data, { alerts = true, budgetMs = BUDGET_MS } = {}) {
  const queuesForSubject = typeof data.subject === 'string'
    && Object.hasOwn(QUEUES_BY_SUBJECT, data.subject) && QUEUES_BY_SUBJECT[data.subject];
  const email = typeof data.email === 'string' ? data.email.trim() : '';
  if (!queuesForSubject || !['firstname', 'lastname', 'description'].every((key) => (
    typeof data[key] === 'string' && data[key].trim()
  )) || email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
    const error = new Error('Enter your name, a valid email, a subject, and a description.');
    error.statusCode = 400;
    throw error;
  }

  const start = Date.now();
  const queues = await resolveSupportQueues(queuesForSubject);
  const durationMs = Date.now() - start;
  const requestId = uuidv4();
  const metricTags = { route: ROUTE, subject: data.subject };
  incrementMetric('sumersports.contact.success', metricTags);
  recordTiming('sumersports.contact.latency', durationMs, metricTags);

  const result = { success: true, requestId, durationMs, budgetMs, queueCount: queues.length };
  if (durationMs > budgetMs) {
    incrementMetric('sumersports.contact.latency_budget_breach', metricTags);
    logger.warn('SumerSports contact request exceeded latency budget', { ...metricTags, ...result, alerts });
    if (alerts) setImmediate(() => reportLatencyBreach(data, result));
  }
  return result;
}

module.exports = { submitContactRequest };
