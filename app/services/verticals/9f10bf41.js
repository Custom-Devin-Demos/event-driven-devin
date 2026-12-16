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

const SLACK_MEMBER_ID = process.env.CHARGEFLOW_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-9f10bf41-demo-requests';
const ROUTE = '/api/9f10bf41/demo-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const COVERAGE_LOOKUP_POLICY = { latencyMs: [450, 550] };
const AVG_DISPUTE_USD = 95;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_PATTERN = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]\S*)?$/i;

const COMPANY_CATEGORIES = [
  { id: 'merchant', label: 'Merchant' },
  { id: 'platform', label: 'Platform / PSP' },
  { id: 'agency', label: 'Agency' },
  { id: 'other', label: 'Other' },
];

const MONTHLY_CHARGEBACK_RANGES = [
  { id: '0-25', label: '0 - 25', midpoint: 12 },
  { id: '25-100', label: '25 - 100', midpoint: 62 },
  { id: '100-500', label: '100 - 500', midpoint: 300 },
  { id: '500-1000', label: '500 - 1,000', midpoint: 750 },
  { id: '1000+', label: '1,000+', midpoint: 1500 },
];

// Processor coverage checks for merchant demo requests, in estimate order.
const PROCESSOR_COVERAGE = [
  { id: 'stripe', label: 'Stripe', winRate: 0.62 },
  { id: 'shopify-payments', label: 'Shopify Payments', winRate: 0.6 },
  { id: 'paypal', label: 'PayPal', winRate: 0.58 },
  { id: 'adyen', label: 'Adyen', winRate: 0.55 },
  { id: 'braintree', label: 'Braintree', winRate: 0.56 },
  { id: 'checkout-com', label: 'Checkout.com', winRate: 0.54 },
  { id: 'authorize-net', label: 'Authorize.net', winRate: 0.5 },
  { id: 'square', label: 'Square', winRate: 0.52 },
  { id: 'worldpay', label: 'Worldpay', winRate: 0.5 },
  { id: 'klarna', label: 'Klarna', winRate: 0.64 },
  { id: 'afterpay', label: 'Afterpay', winRate: 0.63 },
  { id: 'affirm', label: 'Affirm', winRate: 0.61 },
  { id: 'amazon-pay', label: 'Amazon Pay', winRate: 0.48 },
  { id: 'apple-pay', label: 'Apple Pay', winRate: 0.57 },
];

// Platforms, agencies and other companies are matched to a single program.
const CATEGORY_PROGRAMS = {
  platform: { id: 'connect', label: 'Chargeflow Connect (Embedded, Whitelabel or API)', winRate: 0.6 },
  agency: { id: 'agency-partners', label: 'Agency Partner Program', winRate: 0.58 },
  other: { id: 'partnerships', label: 'Partnerships', winRate: 0.55 },
};

const DEMO_TEAMS = {
  merchant: 'Merchant Success — Enterprise',
  platform: 'Chargeflow Connect — Platform Partnerships',
  agency: 'Partner Team — Agencies',
  other: 'Partner Team — General',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Chargeflow "Book a demo" request form:',
  '- Service: `app/services/verticals/9f10bf41.js`',
  '- Route: `app/routes/verticals/9f10bf41.js`',
  '- Page: `app/public/verticals/9f10bf41.html` (served at `/chargeflow` and `/chargeflow/request-demo`)',
  '- Test: `tests/9f10bf41-demo-requests.test.js`',
  '',
  'The default "Company Category: Merchant" demo request succeeds but takes ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `buildRecoveryEstimate` and `checkProcessorCoverage`. Preserve the latency budget, breach alert, simulated per-processor latency, response shape, and processor order.',
  'Fix the sequential processor coverage checks with `Promise.all` while preserving result order.',
  'Run `npx jest tests/9f10bf41-demo-requests.test.js --runInBand` and `npm run lint`.',
  'Verify the default Merchant demo request returns in under 3 seconds.',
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

async function checkProcessorCoverage(processor) {
  const [min, max] = COVERAGE_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    id: processor.id,
    label: processor.label,
    supported: true,
    winRate: processor.winRate,
  };
}

async function buildRecoveryEstimate(companyCategory, range) {
  let coverage;
  if (companyCategory === 'merchant') {
    coverage = [];
    for (const processor of PROCESSOR_COVERAGE) {
      coverage.push(await checkProcessorCoverage(processor));
    }
  } else {
    coverage = [await checkProcessorCoverage(CATEGORY_PROGRAMS[companyCategory])];
  }

  const winRate = coverage.reduce((sum, item) => sum + item.winRate, 0) / coverage.length;
  const disputedUsd = range.midpoint * AVG_DISPUTE_USD;
  return {
    coverage,
    coverageChecked: coverage.length,
    blendedWinRate: Math.round(winRate * 1000) / 1000,
    monthlyDisputedUsd: disputedUsd,
    estimatedMonthlyRecoveryUsd: Math.round(disputedUsd * winRate),
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, companyCategory, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      company_category: companyCategory,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      companyCategory,
    },
  });

  const alertKey = latencyAlertKey('9f10bf41', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Chargeflow demo request latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/9f10bf41.js — buildRecoveryEstimate',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Chargeflow Book a Demo',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '9f10bf41',
    skipVulnerablePr: true,
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'company_category', value: companyCategory },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      companyCategory,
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
    logger.error('Failed to create Devin session for Chargeflow demo request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

function validateDemoRequest(data, requestId) {
  const companyCategory = data.companyCategory === undefined ? 'merchant' : data.companyCategory;
  if (typeof companyCategory !== 'string' || !COMPANY_CATEGORIES.some(({ id }) => id === companyCategory)) {
    throw createValidationError('Please choose a company category.', 'INVALID_COMPANY_CATEGORY', requestId);
  }
  const required = {
    firstName: 'First Name', lastName: 'Last Name', email: 'Email', websiteUrl: 'Website URL',
  };
  const missing = Object.keys(required).filter((key) => typeof data[key] !== 'string' || !data[key].trim());
  if (missing.length) {
    throw createValidationError(`Please complete the required fields: ${missing.map((key) => required[key]).join(', ')}.`, 'MISSING_FIELDS', requestId);
  }
  if (data.email.length > 254 || !EMAIL_PATTERN.test(data.email.trim())) {
    throw createValidationError('Please enter a valid work email address.', 'INVALID_EMAIL', requestId);
  }
  if (data.websiteUrl.length > 2048 || !URL_PATTERN.test(data.websiteUrl.trim())) {
    throw createValidationError('Please enter a valid website URL.', 'INVALID_WEBSITE_URL', requestId);
  }
  const range = MONTHLY_CHARGEBACK_RANGES.find(({ id }) => id === data.monthlyChargebacks);
  if (!range) {
    throw createValidationError('Please select your estimated monthly chargebacks.', 'INVALID_MONTHLY_CHARGEBACKS', requestId);
  }
  return { companyCategory, range };
}

async function submitDemoRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `CF-DEMO-${uuidv4().slice(0, 6).toUpperCase()}`;
  const { companyCategory, range } = validateDemoRequest(data, requestId);

  const estimate = await buildRecoveryEstimate(companyCategory, range);
  const durationMs = Date.now() - startTime;

  incrementMetric('demo_request.success', { route: ROUTE, company_category: companyCategory });
  recordTiming('demo_request.latency', durationMs, { route: ROUTE, company_category: companyCategory });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('demo_request.latency_budget_breach', { route: ROUTE, company_category: companyCategory });
    logger.warn('Chargeflow demo request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      companyCategory,
      coverageChecked: estimate.coverageChecked,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      companyCategory,
      data,
    }));
  }

  return {
    success: true,
    requestId,
    demoRequest: {
      firstName: data.firstName.trim(),
      lastName: data.lastName.trim(),
      companyName: typeof data.companyName === 'string' ? data.companyName.trim() : '',
      companyCategory,
      companyCategoryLabel: COMPANY_CATEGORIES.find(({ id }) => id === companyCategory).label,
      monthlyChargebacks: range.id,
      monthlyChargebacksLabel: range.label,
      demoTeam: DEMO_TEAMS[companyCategory],
    },
    estimate,
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      coverageChecked: estimate.coverageChecked,
    },
  };
}

module.exports = {
  submitDemoRequest,
  buildRecoveryEstimate,
  checkProcessorCoverage,
  reportLatencyBreach,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  COVERAGE_LOOKUP_POLICY,
  PROCESSOR_COVERAGE,
  CATEGORY_PROGRAMS,
  COMPANY_CATEGORIES,
  MONTHLY_CHARGEBACK_RANGES,
  REMEDIATION_DIRECTIVE,
};
