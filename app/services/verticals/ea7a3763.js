const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { getCustomerConfig } = require('../../../config/customers');
const { createSessionAndAlert } = require('../devin-session');
const { declareDatadogIncident } = require('../datadog-incidents');
const jira = require('../jira');
const { postThreadReply } = require('../slack');
const {
  claimLatencyAlert,
  latencyAlertKey,
  releaseLatencyAlert,
  startedInvestigation,
} = require('../latency-alert-cooldown');

const CUSTOMER = 'ea7a3763';
const SERVICE = `customer-${CUSTOMER}-refresh-planner`;
const ROUTE = `/api/${CUSTOMER}/refresh-plan`;
const CULPRIT = `app/services/verticals/${CUSTOMER}.js — planInstrument`;
// Agilent demo board (VS on cog-gtm.atlassian.net). Never add the `devin` label
// here: it starts the board's own Jira automation and a second session.
const JIRA_PROJECT_KEY = process.env.JIRA_PROJECT_KEY_EA7A3763 || 'VS';
const JIRA_ASSIGNEE_ACCOUNT_ID = process.env.JIRA_ASSIGNEE_ACCOUNT_ID_EA7A3763
  || '712020:1c031cda-60ab-4b9c-be78-20b1f5bb497b';

const ORGANIZATION = { name: 'Northbridge Biopharma', site: 'Cambridge R&D and QC campus', user: 'r.alvarez' };

// Refresh plans are built for the next budget year.
const PLAN_YEAR = 2027;
const LOW_USE_PCT = 20;
const HIGH_USE_PCT = 60;
const REPAIRS_BEFORE_REPLACEMENT = 3;

const LABS = [
  { id: 'qc-release', name: 'QC Release Lab' },
  { id: 'method-development', name: 'Method Development' },
  { id: 'stability', name: 'Stability Testing' },
  { id: 'bioanalytical', name: 'Bioanalytical' },
];

/**
 * Lifecycle catalog for every instrument model the planner prices.
 * endOfSupport: last calendar year of guaranteed parts and service.
 * replacementPriceUsd: list price of the recommended replacement system.
 */
const INSTRUMENT_LIFECYCLE = {
  '1100 Series LC': { family: 'LC', endOfSupport: 2024, successor: '1260 Infinity III LC', replacementPriceUsd: 66000 },
  '1260 Infinity II LC': { family: 'LC', endOfSupport: 2031, successor: '1260 Infinity III LC', replacementPriceUsd: 66000 },
  '1260 Infinity III LC': { family: 'LC', endOfSupport: 2034, successor: null, replacementPriceUsd: 66000 },
  '1290 Infinity II LC': { family: 'LC', endOfSupport: 2030, successor: '1290 Infinity III LC', replacementPriceUsd: 104000 },
  '7890B GC': { family: 'GC', endOfSupport: 2027, successor: '8890 GC', replacementPriceUsd: 58000 },
  '8890 GC': { family: 'GC', endOfSupport: 2033, successor: null, replacementPriceUsd: 58000 },
  '5977B GC/MSD': { family: 'GC/MS', endOfSupport: 2030, successor: '5977C GC/MSD', replacementPriceUsd: 92000 },
  '6470 LC/TQ': { family: 'LC/MS', endOfSupport: 2031, successor: '6475 LC/TQ', replacementPriceUsd: 265000 },
  'Cary 60 UV-Vis': { family: 'Spectroscopy', endOfSupport: 2026, successor: 'Cary 3500 UV-Vis', replacementPriceUsd: 24000 },
};

const unit = (serial, model, lab, installed, utilization, repairs12m, monitored = true) => ({
  serial, model, lab, installed, utilization, repairs12m, monitored,
});

// Synthetic fleet. utilization: % of available hours in use over the last 12 months.
const INSTRUMENTS = [
  unit('DEAE402117', '1260 Infinity II LC', 'qc-release', 2019, 82, 1),
  unit('DEAE318804', '1260 Infinity II LC', 'qc-release', 2018, 76, 4),
  unit('DEAE520391', '1260 Infinity II LC', 'qc-release', 2020, 68, 0),
  unit('DE90914226', '1100 Series LC', 'qc-release', 2009, 41, 5, false),
  unit('US16123508', '7890B GC', 'qc-release', 2016, 55, 2),
  unit('MY15290013', 'Cary 60 UV-Vis', 'qc-release', 2015, 12, 0, false),
  unit('DEAJ500218', '1290 Infinity III LC', 'method-development', 2025, 64, 0),
  unit('DEAJ500224', '1290 Infinity III LC', 'method-development', 2025, 58, 0),
  unit('DEAF180457', '1290 Infinity II LC', 'method-development', 2018, 71, 2),
  unit('DEAF170962', '1290 Infinity II LC', 'method-development', 2017, 18, 0),
  unit('SG21340087', '6470 LC/TQ', 'method-development', 2021, 47, 1),
  unit('DEAE170733', '1260 Infinity II LC', 'stability', 2017, 88, 3),
  unit('DEAE190455', '1260 Infinity II LC', 'stability', 2019, 91, 2),
  unit('DEAH240119', '1260 Infinity III LC', 'stability', 2024, 74, 0),
  unit('US14098821', '7890B GC', 'stability', 2014, 9, 1),
  unit('US22410036', '8890 GC', 'stability', 2022, 61, 0),
  unit('SG20117745', '6470 LC/TQ', 'bioanalytical', 2020, 79, 2),
  unit('SG21208830', '6470 LC/TQ', 'bioanalytical', 2021, 35, 1),
  unit('US18330412', '5977B GC/MSD', 'bioanalytical', 2018, 22, 1),
  unit('DEAF160218', '1290 Infinity II LC', 'bioanalytical', 2016, 84, 3),
  unit('MY13072290', 'Cary 60 UV-Vis', 'bioanalytical', 2013, 6, 0, false),
];

const REMEDIATION_DIRECTIVE = [
  'Investigate and fix COG-GTM/event-driven-devin. Open a pull request against main; do not merge or deploy.',
  '',
  `CrossLab Connect lab operations dashboard (/agilent or /${CUSTOMER}): **Generate refresh plan** fails with HTTP 500 for the Method Development lab and for All labs. Lab managers cannot build next year's technology refresh plan. Other labs return a plan.`,
  '',
  `- Service: \`app/services/verticals/${CUSTOMER}.js\``,
  `- Route: \`app/routes/verticals/${CUSTOMER}.js\``,
  `- Page: \`app/public/verticals/${CUSTOMER}.html\` (+ \`app/public/verticals/${CUSTOMER}-assets/\`)`,
  `- Reproduce: \`POST ${ROUTE}\` with \`{"labId":"method-development"}\`, or open the page, pick Method Development and click Generate refresh plan.`,
  '',
  'Before changing code, pull the runtime evidence through your MCP integrations:',
  `- Sentry MCP: find the latest \`TypeError\` issue for service \`${SERVICE}\` and read its stack trace and tags (\`lab\`, \`route\`).`,
  '- Datadog MCP: query `demo.crosslab_refresh_plan.failure` by `lab` and the SEV-2 incident "CrossLab Connect refresh plan generation failing".',
  '',
  'Fix the root cause in the lifecycle data, not just the crash site. An instrument model the catalog does not know yet must not fail the whole plan: show it in the plan as needing lifecycle data instead.',
  `Add regression coverage in \`tests/${CUSTOMER}-refresh-plan.test.js\` and update its planted-failure expectations after the fix. Resolve the Datadog incident in the PR description.`,
  'Do not disable Sentry or alerts, swallow errors, remove instruments from the fleet or fake a successful response in the browser.',
].join('\n');

function buildRemediationDirective(issue) {
  if (!issue) return REMEDIATION_DIRECTIVE;
  return [
    REMEDIATION_DIRECTIVE,
    '',
    `*Jira ticket:* ${issue.key} — ${issue.url}`,
    'The app creates the ticket In Progress, comments your session link on it and posts the ticket link in the Slack alert thread. If either is missing, do only that update yourself first (Jira REST API with `JIRA_EMAIL`/`JIRA_API_TOKEN`, or the Atlassian MCP).',
    `- Start the PR title with \`${issue.key}\` and link the ticket in the PR description.`,
    '- As soon as your PR is open, comment the PR link, root cause and fix summary on the ticket. Leave it In Progress; the reviewer moves it to Done after merging.',
    '- Do not add labels to the ticket.',
  ].join('\n');
}

async function fileJiraTicket({ error, requestId, lab }) {
  if (!jira.isConfigured()) {
    logger.warn('Jira not configured — skipping CrossLab refresh plan ticket', { requestId });
    return null;
  }
  const issue = await jira.createIssue({
    projectKey: JIRA_PROJECT_KEY,
    issueType: 'Bug',
    summary: `CrossLab Connect: refresh plan fails for ${lab.name} (${error.name})`,
    description: [
      `Lab managers click Generate refresh plan on the CrossLab Connect dashboard and get an error for ${lab.name}. The ${PLAN_YEAR} technology refresh plan cannot be built.`,
      [
        `Service: ${SERVICE}`,
        `Route: POST ${ROUTE}`,
        `Lab: ${lab.name} (${lab.id})`,
        `Request: ${requestId}`,
        `Error: ${error.name}: ${error.message}`,
      ].join('\n'),
      `Repository: https://github.com/COG-GTM/event-driven-devin (app/services/verticals/${CUSTOMER}.js).`,
      'Sentry has the stack trace for this service. Datadog has a SEV-2 incident "CrossLab Connect refresh plan generation failing".',
    ].join('\n\n'),
    priority: 'High',
    assigneeAccountId: JIRA_ASSIGNEE_ACCOUNT_ID,
  });
  await jira.transitionTo(issue.key, 'In Progress')
    .catch((err) => logger.warn('Failed to move CrossLab Jira ticket to In Progress', { key: issue.key, error: err.message }));
  logger.info('CrossLab refresh plan Jira ticket created', { key: issue.key, requestId });
  return issue;
}

async function postJiraLink(threadTs, issue) {
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = getCustomerConfig(CUSTOMER).slackChannelId || process.env.SLACK_CHANNEL_ID;
  if (!token || !channel) return null;
  const text = `:ticket: Jira ticket <${issue.url}|${issue.key}> opened and set to In Progress. Devin will post the PR link on it.`;
  return postThreadReply(token, channel, threadTs, text, [{ type: 'section', text: { type: 'mrkdwn', text } }]);
}

function findLab(labId) {
  if (labId === 'all') return { id: 'all', name: 'All labs' };
  return LABS.find((lab) => lab.id === labId) || null;
}

const instrumentsIn = (labId) => INSTRUMENTS.filter((item) => labId === 'all' || item.lab === labId);

function getDashboard() {
  const usage = (item) => {
    if (item.utilization < LOW_USE_PCT) return 'low';
    return item.utilization >= HIGH_USE_PCT ? 'high' : 'normal';
  };
  return {
    organization: ORGANIZATION,
    planYear: PLAN_YEAR,
    thresholds: { lowUsePct: LOW_USE_PCT, highUsePct: HIGH_USE_PCT },
    labs: LABS,
    instruments: INSTRUMENTS.map((item) => ({ ...item, usage: usage(item) })),
  };
}

function supportStatus(endOfSupport) {
  if (endOfSupport < PLAN_YEAR) return 'Ended';
  return endOfSupport <= PLAN_YEAR + 1 ? 'Ending soon' : 'Supported';
}

function planInstrument(item) {
  const lifecycle = INSTRUMENT_LIFECYCLE[item.model];
  const support = supportStatus(lifecycle.endOfSupport);
  const worn = item.repairs12m >= REPAIRS_BEFORE_REPLACEMENT && item.utilization >= HIGH_USE_PCT;
  let action = 'Keep';
  if (support === 'Ended' && item.utilization < LOW_USE_PCT) action = 'Retire';
  else if (support !== 'Supported' || worn) action = 'Replace';
  else if (item.utilization < LOW_USE_PCT) action = 'Redeploy';
  return {
    ...item,
    endOfSupport: lifecycle.endOfSupport,
    support,
    action,
    replaceWith: action === 'Replace' ? lifecycle.successor || item.model : null,
    costUsd: action === 'Replace' ? lifecycle.replacementPriceUsd : 0,
  };
}

function buildRefreshPlan(labId) {
  const lab = findLab(labId);
  if (!lab) {
    throw Object.assign(new Error(`Unknown lab: ${labId || '(none)'}`), { name: 'ValidationError', statusCode: 400, code: 'UNKNOWN_LAB' });
  }
  const instruments = instrumentsIn(lab.id).map(planInstrument);
  const count = (action) => instruments.filter((item) => item.action === action).length;
  return {
    lab,
    planYear: PLAN_YEAR,
    instruments,
    summary: {
      replace: count('Replace'),
      redeploy: count('Redeploy'),
      retire: count('Retire'),
      keep: count('Keep'),
      budgetUsd: instruments.reduce((sum, item) => sum + item.costUsd, 0),
    },
  };
}

function reportFailure({ error, requestId, lab, data }) {
  const alertKey = latencyAlertKey(CUSTOMER, data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('CrossLab refresh plan alert suppressed by cooldown', { requestId, lab: lab.id, service: SERVICE });
    return null;
  }

  declareDatadogIncident({
    title: 'CrossLab Connect refresh plan generation failing',
    summary: `${error.name}: ${error.message}. Lab managers cannot generate the ${PLAN_YEAR} technology refresh plan for ${lab.name}.`,
    runRef: requestId,
    service: SERVICE,
    triggeredBy: data.devinEmail || 'crosslab-refresh-plan',
    repoUrl: 'https://github.com/COG-GTM/event-driven-devin',
    severity: 'SEV-2',
  }).catch((err) => logger.warn('Failed to declare Datadog incident for CrossLab refresh plan', { error: err.message, requestId }));

  const tags = { route: ROUTE, service: SERVICE, lab: lab.id, alert_path: 'instant' };
  return (async () => {
    const issue = await fileJiraTicket({ error, requestId, lab })
      .catch((err) => {
        logger.warn('Failed to create Jira ticket for CrossLab refresh plan', { error: err.message, requestId });
        return null;
      });

    let outcome = null;
    try {
      outcome = await createSessionAndAlert({
        issueTitle: `${error.name}: ${error.message}`,
        issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
        culprit: CULPRIT,
        errorType: error.name,
        errorValue: error.message,
        devinUserId: data.devinUserId,
        devinEmail: data.devinEmail,
        devinOrgId: data.devinOrgId,
        service: SERVICE,
        verticalLabel: 'Agilent CrossLab Connect — technology refresh plan',
        promptAppendix: buildRemediationDirective(issue),
        customer: CUSTOMER,
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
        extra: { requestId, lab: lab.id },
        level: 'error',
        platform: 'node',
        firstSeen: '',
        lastSeen: new Date().toISOString(),
        count: '',
        shortId: '',
        project: 'event-driven-devin',
        release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
        environment: process.env.DD_ENV || 'prod',
        triggeredRule: '',
        skipVulnerablePr: true,
      });
    } catch (err) {
      logger.error('Failed to alert and start Devin for CrossLab refresh plan', { error: err.message, requestId });
    }
    if (!startedInvestigation(outcome)) releaseLatencyAlert(alertKey, claim);

    if (issue && outcome && outcome.threadTs) {
      await postJiraLink(outcome.threadTs, issue)
        .catch((err) => logger.warn('Failed to post Jira link to Slack alert thread', { error: err.message, requestId }));
    }
    if (issue && outcome && outcome.session) {
      await jira.addComment(issue.key, `Devin picked this up: ${outcome.session.url}\n\nThe PR link will be posted here once the fix is ready.`)
        .catch((err) => logger.warn('Failed to comment Devin session on Jira ticket', { error: err.message, requestId }));
    }
    return { issue, outcome };
  })().catch((err) => {
    releaseLatencyAlert(alertKey, claim);
    logger.warn('CrossLab refresh plan incident follow-up failed', { error: err.message, requestId });
    return null;
  });
}

/**
 * Builds the technology refresh plan for one lab (or all labs): support status
 * and a keep / redeploy / replace / retire recommendation for every instrument,
 * with the replacement budget.
 */
async function generateRefreshPlan(data = {}) {
  const started = Date.now();
  const requestId = `CLC-${uuidv4().slice(0, 8).toUpperCase()}`;
  const labId = typeof data.labId === 'string' ? data.labId : '';
  const lab = findLab(labId);
  const metricTags = { route: ROUTE, lab: labId || 'none' };
  try {
    const plan = buildRefreshPlan(labId);
    incrementMetric('crosslab_refresh_plan.success', metricTags);
    recordTiming('crosslab_refresh_plan.latency', Date.now() - started, { ...metricTags, error: 'false' });
    logger.info('CrossLab refresh plan generated', { requestId, lab: labId, service: SERVICE, ...plan.summary });
    return { success: true, requestId, generatedAt: new Date().toISOString(), ...plan };
  } catch (error) {
    if (error.name === 'ValidationError') throw error;
    incrementMetric('crosslab_refresh_plan.failure', { ...metricTags, errorClass: error.name });
    recordTiming('crosslab_refresh_plan.latency', Date.now() - started, { ...metricTags, error: 'true' });
    logger.error('CrossLab refresh plan failed', {
      requestId, lab: labId, service: SERVICE, error: error.message, errorClass: error.name, stack: error.stack,
    });
    Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, lab: labId, alert_path: 'instant' },
      extra: { requestId, lab: labId },
    });
    reportFailure({ error, requestId, lab, data });
    throw Object.assign(error, { statusCode: 500, code: 'REFRESH_PLAN_FAILED', requestId });
  }
}

module.exports = {
  CUSTOMER,
  SERVICE,
  ROUTE,
  LABS,
  INSTRUMENTS,
  INSTRUMENT_LIFECYCLE,
  PLAN_YEAR,
  JIRA_PROJECT_KEY,
  REMEDIATION_DIRECTIVE,
  buildRemediationDirective,
  getDashboard,
  buildRefreshPlan,
  generateRefreshPlan,
  reportFailure,
};
