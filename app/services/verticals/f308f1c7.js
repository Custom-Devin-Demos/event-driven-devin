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

const SLACK_MEMBER_ID = process.env.PINECONE_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-f308f1c7-contact-requests';
const ROUTE = '/api/f308f1c7/contact-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const REGION_PROBE_POLICY = { latencyMs: [450, 550] };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const INQUIRY_TYPES = [
  { id: 'sales', label: 'Sales' },
  { id: 'product-information', label: 'Product Information' },
  { id: 'security-information', label: 'Security Information' },
  { id: 'marketing', label: 'Marketing' },
  { id: 'careers', label: 'Careers' },
  { id: 'pricing-billing', label: 'Pricing and Billing' },
  { id: 'enterprise-trial', label: 'Enterprise Trial' },
  { id: 'standard-trial', label: 'Standard Trial' },
  { id: 'nexus', label: 'Nexus' },
];

const VECTOR_COUNTS = [
  { id: 'lt-1m', label: '< 1 Million' },
  { id: '1-10m', label: '1 - 10 Million' },
  { id: '10-50m', label: '10 - 50 Million' },
  { id: '50-100m', label: '50 - 100 Million' },
  { id: '100-999m', label: '100-999 Million' },
  { id: '1b-plus', label: '1B+' },
  { id: 'not-sure', label: 'Not sure' },
];

const QUERIES_PER_SECOND = [
  { id: 'lt-1', label: '<1' },
  { id: '1-10', label: '1-10' },
  { id: '10-100', label: '10-100' },
  { id: '100-1000', label: '100-1000' },
  { id: '1000-plus', label: '1000+' },
];

const APPLICATION_TYPES = [
  { id: 'semantic-search', label: 'Semantic Search' },
  { id: 'agents-chatbots', label: 'Agents and Chatbots' },
  { id: 'rag', label: 'RAG' },
  { id: 'classification-recommendation', label: 'Classification / Recommendation' },
];

const SERVERLESS_REGIONS = [
  { id: 'aws-us-east-1', label: 'AWS us-east-1 (N. Virginia)', cloud: 'AWS', p99Ms: 18 },
  { id: 'aws-us-west-2', label: 'AWS us-west-2 (Oregon)', cloud: 'AWS', p99Ms: 21 },
  { id: 'aws-eu-west-1', label: 'AWS eu-west-1 (Ireland)', cloud: 'AWS', p99Ms: 24 },
  { id: 'aws-eu-central-1', label: 'AWS eu-central-1 (Frankfurt)', cloud: 'AWS', p99Ms: 26 },
  { id: 'aws-ap-southeast-1', label: 'AWS ap-southeast-1 (Singapore)', cloud: 'AWS', p99Ms: 31 },
  { id: 'aws-ap-northeast-1', label: 'AWS ap-northeast-1 (Tokyo)', cloud: 'AWS', p99Ms: 29 },
  { id: 'aws-ca-central-1', label: 'AWS ca-central-1 (Canada)', cloud: 'AWS', p99Ms: 23 },
  { id: 'gcp-us-central1', label: 'GCP us-central1 (Iowa)', cloud: 'GCP', p99Ms: 20 },
  { id: 'gcp-us-east4', label: 'GCP us-east4 (Virginia)', cloud: 'GCP', p99Ms: 19 },
  { id: 'gcp-europe-west4', label: 'GCP europe-west4 (Netherlands)', cloud: 'GCP', p99Ms: 25 },
  { id: 'gcp-asia-northeast1', label: 'GCP asia-northeast1 (Tokyo)', cloud: 'GCP', p99Ms: 30 },
  { id: 'azure-eastus2', label: 'Azure eastus2 (Virginia)', cloud: 'Azure', p99Ms: 22 },
  { id: 'azure-westeurope', label: 'Azure westeurope (Netherlands)', cloud: 'Azure', p99Ms: 27 },
  { id: 'azure-southeastasia', label: 'Azure southeastasia (Singapore)', cloud: 'Azure', p99Ms: 33 },
];

const ROUTED_TEAMS = {
  sales: 'Enterprise Sales — Solutions Engineering',
  'product-information': 'Product Specialists',
  'security-information': 'Security & Compliance',
  marketing: 'Marketing',
  careers: 'Talent',
  'pricing-billing': 'Billing Support',
  'enterprise-trial': 'Enterprise Sales — Trials',
  'standard-trial': 'Customer Success — Trials',
  nexus: 'Nexus Early Access',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Pinecone "Contact our team" request form:',
  '- Service: `app/services/verticals/f308f1c7.js`',
  '- Route: `app/routes/verticals/f308f1c7.js`',
  '- Page: `app/public/verticals/f308f1c7.html` (served at `/pinecone` and `/pinecone/contact`)',
  '- Test: `tests/f308f1c7-contact-requests.test.js`',
  '',
  'The default "Reason for contacting us: Sales" request succeeds but takes ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `buildDeploymentPlan` and `probeRegionCapacity`. Preserve the latency budget, breach alert, simulated per-region latency, response shape, and region order.',
  'Fix the sequential region capacity probes with `Promise.all` while preserving result order.',
  'Run `npx jest tests/f308f1c7-contact-requests.test.js --runInBand` and `npm run lint`.',
  'Verify the default Sales contact request returns in under 3 seconds.',
  'Open a fix pull request against `main`.',
].join('\n');

function createValidationError(message, code, requestId) {
  const error = new Error(message);
  error.name = 'ValidationError';
  error.code = code;
  error.statusCode = 400;
  error.requestId = requestId;
  return error;
}

async function probeRegionCapacity(region) {
  const [min, max] = REGION_PROBE_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    id: region.id,
    label: region.label,
    cloud: region.cloud,
    available: true,
    p99Ms: region.p99Ms,
  };
}

async function buildDeploymentPlan(inquiryType, sizing = {}) {
  let regions;
  if (inquiryType === 'sales') {
    regions = [];
    for (const region of SERVERLESS_REGIONS) regions.push(await probeRegionCapacity(region));
  } else {
    regions = [await probeRegionCapacity(SERVERLESS_REGIONS[0])];
  }

  const recommendedRegion = regions.reduce((recommended, region) => (
    region.p99Ms < recommended.p99Ms ? region : recommended
  ));
  const enterpriseSizing = ['100-999m', '1b-plus'].includes(sizing.vectorCount)
    || sizing.queriesPerSecond === '1000-plus';

  return {
    regions,
    regionsChecked: regions.length,
    recommendedRegion: {
      id: recommendedRegion.id,
      label: recommendedRegion.label,
      p99Ms: recommendedRegion.p99Ms,
    },
    recommendedPlan: enterpriseSizing ? 'Enterprise' : 'Standard',
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, inquiryType, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      inquiry_type: inquiryType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      inquiryType,
    },
  });

  const alertKey = latencyAlertKey('f308f1c7', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Pinecone contact request latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/f308f1c7.js — buildDeploymentPlan',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Pinecone Contact Sales',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: 'f308f1c7',
    skipVulnerablePr: true,
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'inquiry_type', value: inquiryType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      inquiryType,
    },
    level: 'warning',
    platform: 'node',
    firstSeen: '',
    lastSeen: new Date().toISOString(),
    count: '',
    shortId: '',
    project: 'event-driven-devin',
    release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
    environment: process.env.DD_ENV || 'prod',
    triggeredRule: '',
  })).then((result) => {
    if (!startedInvestigation(result)) releaseLatencyAlert(alertKey, claim);
  }).catch((alertError) => {
    releaseLatencyAlert(alertKey, claim);
    logger.error('Failed to create Devin session for Pinecone contact request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

function validateContactRequest(data, requestId) {
  const inquiryType = data.inquiryType === undefined ? 'sales' : data.inquiryType;
  if (typeof inquiryType !== 'string' || !INQUIRY_TYPES.some(({ id }) => id === inquiryType)) {
    throw createValidationError('Please choose a reason for contacting us.', 'INVALID_INQUIRY_TYPE', requestId);
  }

  const required = {
    firstName: 'First name',
    lastName: 'Last name',
    email: 'Business email',
    jobTitle: 'Job title',
    companyName: 'Company name',
  };
  const missing = Object.keys(required).filter((key) => typeof data[key] !== 'string' || !data[key].trim());
  if (missing.length) {
    throw createValidationError(`Please complete the required fields: ${missing.map((key) => required[key]).join(', ')}.`, 'MISSING_FIELDS', requestId);
  }
  if (data.email.length > 254 || !EMAIL_PATTERN.test(data.email.trim())) {
    throw createValidationError('Please enter a valid business email address.', 'INVALID_EMAIL', requestId);
  }

  const vectorCount = data.vectorCount ?? '';
  if (vectorCount !== '' && (typeof vectorCount !== 'string' || !VECTOR_COUNTS.some(({ id }) => id === vectorCount))) {
    throw createValidationError('Please choose a valid vector count.', 'INVALID_VECTOR_COUNT', requestId);
  }
  const queriesPerSecond = data.queriesPerSecond ?? '';
  if (queriesPerSecond !== '' && (typeof queriesPerSecond !== 'string' || !QUERIES_PER_SECOND.some(({ id }) => id === queriesPerSecond))) {
    throw createValidationError('Please choose a valid queries per second range.', 'INVALID_QUERIES_PER_SECOND', requestId);
  }
  const applicationType = data.applicationType ?? '';
  if (applicationType !== '' && (typeof applicationType !== 'string' || !APPLICATION_TYPES.some(({ id }) => id === applicationType))) {
    throw createValidationError('Please choose a valid application type.', 'INVALID_APPLICATION_TYPE', requestId);
  }

  return { inquiryType, vectorCount, queriesPerSecond, applicationType };
}

async function submitContactRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `PC-CONTACT-${uuidv4().slice(0, 6).toUpperCase()}`;
  const {
    inquiryType, vectorCount, queriesPerSecond, applicationType,
  } = validateContactRequest(data, requestId);

  const plan = await buildDeploymentPlan(inquiryType, { vectorCount, queriesPerSecond });
  const durationMs = Date.now() - startTime;

  incrementMetric('contact_request.success', { route: ROUTE, inquiry_type: inquiryType });
  recordTiming('contact_request.latency', durationMs, { route: ROUTE, inquiry_type: inquiryType });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('contact_request.latency_budget_breach', { route: ROUTE, inquiry_type: inquiryType });
    logger.warn('Pinecone contact request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      inquiryType,
      regionsChecked: plan.regionsChecked,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      inquiryType,
      data,
    }));
  }

  return {
    success: true,
    requestId,
    contactRequest: {
      firstName: data.firstName.trim(),
      lastName: data.lastName.trim(),
      jobTitle: data.jobTitle.trim(),
      companyName: data.companyName.trim(),
      inquiryType,
      inquiryTypeLabel: INQUIRY_TYPES.find(({ id }) => id === inquiryType).label,
      vectorCount,
      vectorCountLabel: VECTOR_COUNTS.find(({ id }) => id === vectorCount)?.label || '',
      queriesPerSecond,
      queriesPerSecondLabel: QUERIES_PER_SECOND.find(({ id }) => id === queriesPerSecond)?.label || '',
      applicationType,
      applicationTypeLabel: APPLICATION_TYPES.find(({ id }) => id === applicationType)?.label || '',
      routedTeam: ROUTED_TEAMS[inquiryType],
    },
    plan,
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      regionsChecked: plan.regionsChecked,
    },
  };
}

module.exports = {
  submitContactRequest,
  buildDeploymentPlan,
  probeRegionCapacity,
  reportLatencyBreach,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  REGION_PROBE_POLICY,
  INQUIRY_TYPES,
  VECTOR_COUNTS,
  QUERIES_PER_SECOND,
  APPLICATION_TYPES,
  SERVERLESS_REGIONS,
  ROUTED_TEAMS,
  REMEDIATION_DIRECTIVE,
};
