const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { getCustomerConfig } = require('../../../config/customers');

const SLUG = '291b5b4e';
const SERVICE = 'customer-291b5b4e-plan-quote';
const ROUTE = '/api/291b5b4e/quote';
const REPO = 'COG-GTM/event-driven-devin';

const JIRA_SITE = 'cog-gtm.atlassian.net';
const JIRA_PROJECT_KEY = process.env.JIRA_PROJECT_KEY_291B5B4E || 'DV';
const JIRA_ISSUE_TYPE = process.env.JIRA_ISSUE_TYPE_291B5B4E || 'Task';
const JIRA_ASSIGNEE_ACCOUNT_ID = process.env.JIRA_ASSIGNEE_ACCOUNT_ID_291B5B4E || '';
const JIRA_BOARD_URL = `https://${JIRA_SITE}/issues/?jql=${encodeURIComponent(`project = ${JIRA_PROJECT_KEY} ORDER BY created DESC`)}`;
// Sessions are created in the Devin GTM org as the demo owner, whatever identity the browser forwards.
const OWNER = Object.freeze({
  email: process.env.DEVIN_EMAIL_291B5B4E || 'devanshi.gupta@cognition.ai',
  devinUserId: process.env.DEVIN_USER_ID_291B5B4E || 'google-oauth2|108095284777258271606',
  devinOrgId: process.env.DEVIN_ORG_ID_291B5B4E || 'org_69IXJFLrljx8zSAw',
});
const DEDUPE_WINDOW_MS = 10 * 60 * 1000;

const PROPERTY_TYPES = [
  { id: 'single-family', label: 'Single-Family Home' },
  { id: 'condo', label: 'Condo / Townhome' },
  { id: 'mobile', label: 'Mobile / Manufactured Home' },
  { id: 'multi-unit', label: 'Duplex / Triplex / Fourplex' },
];

const PROPERTY_RATE_FACTORS = {
  'single-family': { factor: 1.0 },
  condominium: { factor: 0.85 },
  mobile: { factor: 0.9 },
  'multi-unit': { factor: 1.65 },
};

const HOME_SIZES = [
  { id: 'under-5000', label: 'Under 5,000 sq ft', factor: 1.0 },
  { id: '5000-plus', label: '5,000 sq ft or more', factor: 1.25 },
];

const PLANS = [
  {
    id: 'standard',
    name: 'Standard',
    annual: 552,
    tagline: 'Essential systems and kitchen appliances.',
    covers: ['Plumbing & water heater', 'Electrical system', 'Heating system', 'Dishwasher, range & oven', 'Garbage disposal'],
  },
  {
    id: 'enhanced',
    name: 'Enhanced',
    annual: 708,
    tagline: 'Adds cooling and laundry for most households.',
    popular: true,
    covers: ['Everything in Standard', 'Air conditioning', 'Refrigerator', 'Clothes washer & dryer', 'Ceiling fans'],
  },
  {
    id: 'complete',
    name: 'Complete',
    annual: 876,
    tagline: 'Our broadest coverage with higher repair limits.',
    covers: ['Everything in Enhanced', 'Roof leak repair', 'Code & permit upgrades', 'Refrigerant recapture', 'Plumbing fixtures'],
  },
];

const OPTIONAL_COVERAGE = [
  { id: 'pool-spa', label: 'Pool / Spa equipment', annual: 180 },
  { id: 'well-pump', label: 'Well pump', annual: 96 },
  { id: 'second-fridge', label: 'Second refrigerator', annual: 60 },
];

const SERVICE_AREAS = [
  { state: 'CA', name: 'California', from: 900, to: 961, factor: 1.0 },
  { state: 'NV', name: 'Nevada', from: 889, to: 898, factor: 0.95 },
  { state: 'AZ', name: 'Arizona', from: 850, to: 865, factor: 0.97 },
  { state: 'OR', name: 'Oregon', from: 970, to: 979, factor: 0.93 },
  { state: 'WA', name: 'Washington', from: 980, to: 994, factor: 0.96 },
  { state: 'TX', name: 'Texas', from: 750, to: 799, factor: 0.98 },
  { state: 'CO', name: 'Colorado', from: 800, to: 816, factor: 0.94 },
];

const recentFailures = new Map();

function validationError(message, code) {
  const error = new Error(message);
  error.name = 'ValidationError';
  error.code = code;
  error.statusCode = 400;
  return error;
}

function serviceAreaForZip(zip) {
  const prefix = Number(String(zip).slice(0, 3));
  return SERVICE_AREAS.find((a) => prefix >= a.from && prefix <= a.to) || null;
}

function getOptions() {
  return {
    propertyTypes: PROPERTY_TYPES,
    homeSizes: HOME_SIZES.map(({ id, label }) => ({ id, label })),
    optionalCoverage: OPTIONAL_COVERAGE,
    plans: PLANS.map(({ id, name, tagline, popular, covers }) => ({ id, name, tagline, popular: Boolean(popular), covers })),
  };
}

function validateRequest(data) {
  const zip = String(data.zip || '').trim();
  if (!/^\d{5}$/.test(zip)) throw validationError('Enter a valid 5-digit ZIP code.', 'ZIP_INVALID');
  const area = serviceAreaForZip(zip);
  if (!area) throw validationError(`Home warranty plans are not yet available for ZIP ${zip}.`, 'ZIP_NOT_SERVED');
  const propertyType = PROPERTY_TYPES.find((p) => p.id === data.propertyType);
  if (!propertyType) throw validationError('Select a property type.', 'PROPERTY_TYPE_REQUIRED');
  const homeSize = HOME_SIZES.find((s) => s.id === (data.homeSize || 'under-5000'));
  if (!homeSize) throw validationError('Select a home size.', 'HOME_SIZE_INVALID');
  const requested = Array.isArray(data.optionalCoverage) ? data.optionalCoverage : [];
  const options = OPTIONAL_COVERAGE.filter((o) => requested.includes(o.id));
  return { zip, area, propertyType, homeSize, options };
}

function priceQuote({ area, propertyType, homeSize, options }) {
  const rate = PROPERTY_RATE_FACTORS[propertyType.id];
  const multiplier = rate.factor * homeSize.factor * area.factor;
  const optionsAnnual = options.reduce((sum, o) => sum + o.annual, 0);
  return PLANS.map((plan) => {
    const annual = Math.round(plan.annual * multiplier) + optionsAnnual;
    return {
      planId: plan.id,
      name: plan.name,
      annual,
      monthly: Math.round((annual / 12) * 100) / 100,
      serviceCallFee: 100,
    };
  });
}

/* ------------------------------------------------------------------ */
/*  Remediation                                                        */
/* ------------------------------------------------------------------ */

function sentryIssueUrl(eventId) {
  const org = process.env.SENTRY_ORG_SLUG || 'sentry-org';
  const project = process.env.SENTRY_PROJECT_ID || '';
  return `https://${org}.sentry.io/issues/?project=${project}&query=${eventId || 'is%3Aunresolved'}`;
}

function trimStack(stack) {
  const root = `${process.cwd()}/`;
  return String(stack || '').split('\n').slice(0, 8).map((line) => line.split(root).join('')).join('\n');
}

function jiraSummary({ propertyType, quoteId }) {
  return `[Home Warranty] Plan quote fails with TypeError for ${propertyType.label} (${quoteId})`;
}

function buildJiraFilingSteps(context) {
  const {
    error, quoteId, request, sentryEventId, sentryUrl,
  } = context;
  return [
    `*Step 0 — file the Jira ticket yourself before anything else.* Use the Atlassian MCP (cloudId \`${JIRA_SITE}\`) for every Jira action in this session; never use \`JIRA_EMAIL\`/\`JIRA_API_TOKEN\` or any personal Jira login.`,
    `Create a *${JIRA_ISSUE_TYPE}* in project \`${JIRA_PROJECT_KEY}\`, priority High,${JIRA_ASSIGNEE_ACCOUNT_ID ? ` assignee account \`${JIRA_ASSIGNEE_ACCOUNT_ID}\`,` : ''} labels \`devin-triage\` and \`${SLUG}\`, summary exactly:`,
    `\`${jiraSummary({ propertyType: request.propertyType, quoteId })}\``,
    'Description sections (describe the symptom and evidence only, never the root cause):',
    `- *Error:* \`${error.name}: ${error.message}\`; culprit \`app/services/verticals/${SLUG}.js - priceQuote\`; route \`${ROUTE}\`; service \`${SERVICE}\`; Sentry event ${sentryEventId ? `${sentryEventId} ${sentryUrl}` : 'n/a'}; quote ID \`${quoteId}\`.`,
    `- *Stack trace:* (code block)\n\`\`\`\n${trimStack(error.stack)}\n\`\`\``,
    `- *Business impact:* homeowners with a ${request.propertyType.label} cannot see plan pricing or buy a home warranty online on the Shop Plans page; the quote step is the entry point of the direct-to-consumer purchase funnel, and real estate agents ordering coverage for condo buyers before closing are blocked too.`,
    `- *Context:* ZIP ${request.zip} (${request.area.name}), property type ${request.propertyType.label}, home size ${request.homeSize.label}. Healthy comparison: the same ZIP with Single-Family Home returns three plans.`,
    `- *Steps to reproduce:* open \`/${SLUG}\`, enter ZIP ${request.zip}, choose ${request.propertyType.label}, click *See Plans*.`,
    '- *Expected vs actual:* expected three plan prices (Standard, Enhanced, Complete); actual HTTP 500 and an error overlay, no plans shown.',
    `- *Acceptance criteria:* ${request.propertyType.label} quotes return plan prices; every property type offered on the page prices without a TypeError; an unknown property type returns a 400 validation error; a regression test covers it; Single-Family pricing is unchanged.`,
    `- *Repository:* https://github.com/${REPO}`,
    'Then comment this session\'s URL on the ticket as `Devin is investigating this issue: <session url>` and move it to *In Progress*. Use the new ticket key for every step below.',
  ];
}

const REMEDIATION_DIRECTIVE = [
  `*Repository:* \`${REPO}\``,
  '',
  'The failing code path is the home warranty Shop Plans quote:',
  `- Service: \`app/services/verticals/${SLUG}.js\` (\`priceQuote\`, \`validateRequest\`)`,
  `- Route: \`app/routes/verticals/${SLUG}.js\``,
  `- Page: \`app/public/verticals/${SLUG}.html\` (served at \`/${SLUG}\`)`,
  `- Tests: \`tests/${SLUG}-plan-quote.test.js\``,
  '',
  '*Steps:*',
  `1. *Reproduce before changing code.* Start the app with integrations disabled so the repro files no ticket or session: \`env -i PATH="$PATH" HOME="$HOME" PORT=3100 node app/server.js\`. Then \`curl -s -w "\\nHTTP %{http_code}\\n" -X POST localhost:3100${ROUTE} -H "Content-Type: application/json" -d '{"zip":"94583","propertyType":"condo","homeSize":"under-5000"}'\` must return HTTP 500 with a \`TypeError\`, and the same call with \`"propertyType":"single-family"\` must return HTTP 200 with three plans. Run \`npx jest tests/${SLUG}-plan-quote.test.js\` for the baseline. Post the commands and both responses on the Jira ticket.`,
  '2. Find and fix the root cause, not the symptom. A property type that cannot be priced must fail with an explicit 400 `ValidationError`, never a `TypeError`.',
  '3. Add a regression test that fails before the fix and passes after; every property type offered on the page must price.',
  `4. \`npm test\` and \`npm run lint\` pass. Verify \`/${SLUG}\` in the browser (Condo / Townhome and Single-Family Home) and attach a screenshot to the PR.`,
  '5. Open a PR against `main` whose title starts with the Jira key, with the before and after curl output in the body; the body must end with the line `Devin-Org: engineering`. Wait for CI and Devin Review and address comments. Do not merge.',
  `6. Comment the PR link and a short fix summary on the Jira ticket with the Atlassian MCP (cloudId \`${JIRA_SITE}\`). The \`${JIRA_PROJECT_KEY}\` workflow has no In Review status: say in the comment that the PR is in review and leave the ticket *In Progress*.`,
].join('\n');

function buildPromptAppendix(context) {
  const lines = buildJiraFilingSteps(context);
  if (context.sentryEventId) lines.push(`*Sentry event ID:* \`${context.sentryEventId}\``);
  return [...lines, '', REMEDIATION_DIRECTIVE].join('\n');
}

function startRemediation(context) {
  const { error, quoteId, request } = context;
  return createSessionAndAlert({
    title: `Home warranty plan quote failure (${quoteId})`,
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: context.sentryUrl,
    culprit: `app/services/verticals/${SLUG}.js — priceQuote`,
    errorType: error.name || 'Error',
    errorValue: error.message,
    devinUserId: OWNER.devinUserId,
    devinEmail: OWNER.email,
    devinOrgId: OWNER.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Home warranty plan quote',
    promptAppendix: buildPromptAppendix(context),
    customer: SLUG,
    skipVulnerablePr: true,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'property_type', value: request.propertyType.id },
    ],
    extra: { quoteId, zip: request.zip, jiraProject: JIRA_PROJECT_KEY },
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
  }).then((result) => {
    if (!result) recentFailures.delete(context.signature);
  }).catch((alertError) => {
    recentFailures.delete(context.signature);
    logger.error('Failed to start Devin remediation for 291b5b4e', { error: alertError.message, quoteId });
  });
}

/* ------------------------------------------------------------------ */
/*  Quote                                                              */
/* ------------------------------------------------------------------ */

function getQuote(data) {
  const startTime = Date.now();
  const request = validateRequest(data || {});
  const quoteId = `Q-${uuidv4().slice(0, 8).toUpperCase()}`;
  logger.info('Pricing home warranty plans', {
    quoteId, zip: request.zip, propertyType: request.propertyType.id, service: SERVICE, route: ROUTE,
  });

  try {
    const plans = priceQuote(request);
    incrementMetric('plan_quote.success', { route: ROUTE, propertyType: request.propertyType.id });
    recordTiming('plan_quote.latency', Date.now() - startTime, { route: ROUTE });
    return {
      success: true,
      quoteId,
      zip: request.zip,
      state: request.area.state,
      propertyType: request.propertyType,
      homeSize: { id: request.homeSize.id, label: request.homeSize.label },
      optionalCoverage: request.options,
      plans,
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    incrementMetric('plan_quote.failure', { route: ROUTE, propertyType: request.propertyType.id, errorClass: error.name });
    recordTiming('plan_quote.latency', duration, { route: ROUTE, error: 'true' });
    logger.error('Home warranty plan quote failed', {
      quoteId, error: error.message, errorClass: error.name, durationMs: duration, propertyType: request.propertyType.id, service: SERVICE,
    });

    const devinAssigned = Boolean(getCustomerConfig(SLUG).apiKey);
    const signature = `${request.propertyType.id}|${error.name}|${error.message}`;
    const recent = recentFailures.get(signature);
    if (recent && Date.now() - recent.at < DEDUPE_WINDOW_MS) {
      Object.assign(error, { quoteId: recent.quoteId, sentryEventId: recent.sentryEventId, devinAssigned });
      throw error;
    }

    const sentryEventId = Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, property_type: request.propertyType.id, alert_path: 'instant' },
      extra: { quoteId, zip: request.zip },
    });
    recentFailures.set(signature, { at: Date.now(), quoteId, sentryEventId });
    startRemediation({
      error, quoteId, request, signature, sentryEventId, sentryUrl: sentryIssueUrl(sentryEventId),
    });

    Object.assign(error, { quoteId, sentryEventId, devinAssigned });
    throw error;
  }
}

module.exports = {
  getQuote,
  getOptions,
  priceQuote,
  validateRequest,
  buildPromptAppendix,
  serviceAreaForZip,
  PROPERTY_TYPES,
  PROPERTY_RATE_FACTORS,
  PLANS,
  JIRA_PROJECT_KEY,
  JIRA_BOARD_URL,
  OWNER,
  _recentFailures: recentFailures,
};
