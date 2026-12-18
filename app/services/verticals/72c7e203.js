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

const SLACK_MEMBER_ID = process.env.G2_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-72c7e203-demo-request';
const ROUTE = '/api/72c7e203/demo-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const POD_LOOKUP_POLICY = { latencyMs: [450, 550] };

const COMPANY_SIZES = [
  { id: 'self', label: 'Self' },
  { id: '1-10', label: '1-10' },
  { id: '11-50', label: '11-50' },
  { id: '51-100', label: '51-100' },
  { id: '101-500', label: '101-500' },
  { id: '501-1000', label: '501-1000' },
  { id: '1001-5000', label: '1001-5000' },
  { id: '5001-10000', label: '5001-10000' },
  { id: '10000+', label: '10000+' },
];

const COUNTRIES = [
  'United States',
  'United Kingdom',
  'Canada',
  'India',
  'Germany',
  'France',
  'Australia',
  'Singapore',
  'Japan',
  'Other',
];

const PREFILL = {
  firstName: 'Jordan',
  lastName: 'Rivera',
  email: 'jordan.rivera@northbeam.example',
  company: 'Northbeam Systems',
  jobTitle: 'VP of Marketing',
  country: 'United States',
  phone: '+1 (415) 555-0132',
  companySize: '101-500',
};

const SALES_PODS = [
  {
    name: 'AMER – Northeast',
    region: 'Northeast',
    companies: ['Northbeam Systems'],
    companySizes: ['101-500'],
    accountOwner: { name: 'Avery Collins', email: 'avery.collins@g2.com' },
  },
  {
    name: 'AMER – West',
    region: 'West',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Riley Donovan', email: 'riley.donovan@g2.com' },
  },
  {
    name: 'AMER – Central',
    region: 'Central',
    companies: [],
    companySizes: ['51-100'],
    accountOwner: { name: 'Morgan Reyes', email: 'morgan.reyes@g2.com' },
  },
  {
    name: 'AMER – Southeast',
    region: 'Southeast',
    companies: [],
    companySizes: ['11-50'],
    accountOwner: { name: 'Cameron Hale', email: 'cameron.hale@g2.com' },
  },
  {
    name: 'EMEA – UK & Ireland',
    region: 'United Kingdom',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Alex Whitfield', email: 'alex.whitfield@g2.com' },
  },
  {
    name: 'EMEA – DACH',
    region: 'Germany',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Taylor Braun', email: 'taylor.braun@g2.com' },
  },
  {
    name: 'EMEA – France',
    region: 'France',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Jamie Laurent', email: 'jamie.laurent@g2.com' },
  },
  {
    name: 'APAC – India',
    region: 'India',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Sam Iyer', email: 'sam.iyer@g2.com' },
  },
  {
    name: 'APAC – ANZ',
    region: 'Australia',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Casey Brooks', email: 'casey.brooks@g2.com' },
  },
  {
    name: 'APAC – Singapore',
    region: 'Singapore',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Devon Tan', email: 'devon.tan@g2.com' },
  },
  {
    name: 'Strategic Accounts',
    region: 'Strategic',
    companies: [],
    companySizes: ['1001-5000', '5001-10000', '10000+'],
    accountOwner: { name: 'Quinn Marsh', email: 'quinn.marsh@g2.com' },
  },
  {
    name: 'Mid-Market Digital',
    region: 'Mid-Market',
    companies: [],
    companySizes: ['501-1000'],
    accountOwner: { name: 'Emerson Vale', email: 'emerson.vale@g2.com' },
  },
  {
    name: 'SMB Growth',
    region: 'SMB',
    companies: [],
    companySizes: ['self', '1-10'],
    accountOwner: { name: 'Robin Osei', email: 'robin.osei@g2.com' },
  },
  {
    name: 'Emerging Brands',
    region: 'Emerging',
    companies: [],
    companySizes: [],
    accountOwner: { name: 'Drew Kaplan', email: 'drew.kaplan@g2.com' },
  },
];

const DIRECT_PODS = {
  self: 'SMB Growth',
  '1-10': 'SMB Growth',
  '11-50': 'AMER – Southeast',
  '51-100': 'AMER – Central',
  '501-1000': 'Mid-Market Digital',
  '1001-5000': 'Strategic Accounts',
  '5001-10000': 'Strategic Accounts',
  '10000+': 'Strategic Accounts',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the G2 request-a-demo submission:',
  '- Service: `app/services/verticals/72c7e203.js`',
  '- Route: `app/routes/verticals/72c7e203.js`',
  '- Page: `app/public/verticals/72c7e203.html` (served at `/g2` and `/g2/request-a-demo`)',
  '- Test: `tests/72c7e203-demo-request.test.js`',
  '',
  'Default 101-500 employee demo requests succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause in `matchCompanyAcrossPods` and `lookupSalesPod`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and order of sales-pod results.',
  'Fix the sequential sales-pod lookups with `Promise.all` while preserving result order.',
  'Run `npx jest tests/72c7e203-demo-request.test.js --runInBand` and `npm run lint`.',
  'Verify the default demo request returns in under 3 seconds.',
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

function validateDemoRequest(data, requestId) {
  if (!data.firstName || !data.lastName || !data.company) {
    throw createValidationError(
      'Enter your first name, last name and company name.',
      'CONTACT_DETAILS_REQUIRED',
      requestId,
    );
  }

  if (typeof data.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    throw createValidationError(
      'Enter a valid email address.',
      'INVALID_EMAIL',
      requestId,
    );
  }

  if (!COMPANY_SIZES.some(({ id }) => id === data.companySize)) {
    throw createValidationError(
      'Select a valid company size.',
      'INVALID_COMPANY_SIZE',
      requestId,
    );
  }
}

async function lookupSalesPod(pod, company, companySize) {
  const [min, max] = POD_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  const companyMatches = pod.companies.includes(company);
  const sizeMatches = companySize && pod.companySizes.includes(companySize);
  if (!companyMatches && !sizeMatches) return null;

  return {
    accountOwner: pod.accountOwner,
    region: pod.region,
  };
}

async function matchCompanyAcrossPods(company) {
  let match = null;
  for (const pod of SALES_PODS) {
    const result = await lookupSalesPod(pod, company);
    if (result && !match) match = result;
  }

  if (!match) {
    const fallbackPod = SALES_PODS.find((pod) => pod.name === 'Mid-Market Digital');
    match = {
      accountOwner: fallbackPod.accountOwner,
      region: fallbackPod.region,
    };
  }

  return {
    ...match,
    salesPodsChecked: SALES_PODS.length,
  };
}

async function routeToAccountOwner(request) {
  if (request.companySize === '101-500') {
    return matchCompanyAcrossPods(request.company);
  }

  const podName = DIRECT_PODS[request.companySize];
  const pod = SALES_PODS.find((entry) => entry.name === podName);
  const result = await lookupSalesPod(pod, request.company, request.companySize);
  return {
    ...result,
    salesPodsChecked: 1,
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, salesPodsChecked, data,
  } = context;

  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      companySize: data.companySize,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      salesPodsChecked,
    },
  });

  const alertKey = latencyAlertKey('72c7e203', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('G2 Request a Demo latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/72c7e203.js — matchCompanyAcrossPods',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'G2 Request a Demo',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '72c7e203',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'company_size', value: data.companySize },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      salesPodsChecked,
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
    logger.error('Failed to create Devin session for G2 demo-request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitDemoRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `G2-DR-${uuidv4().slice(0, 5).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    email: String(requestData.email || '').trim(),
    company: String(requestData.company || '').trim(),
    companySize: requestData.companySize === undefined
      ? '101-500'
      : requestData.companySize,
  };

  validateDemoRequest(normalized, requestId);

  logger.info('Routing G2 request-a-demo submission', {
    requestId,
    companySize: normalized.companySize,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await routeToAccountOwner(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('demo_request.success', {
    route: ROUTE,
    companySize: normalized.companySize,
  });
  recordTiming('demo_request.latency', durationMs, {
    route: ROUTE,
  });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('demo_request.latency_budget_breach', {
      route: ROUTE,
      companySize: normalized.companySize,
    });
    logger.warn('G2 demo request exceeded latency budget', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      salesPodsChecked: routing.salesPodsChecked,
      companySize: normalized.companySize,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      salesPodsChecked: routing.salesPodsChecked,
      data: normalized,
    }));
  }

  return {
    success: true,
    requestId,
    demoRequest: {
      id: requestId,
      status: 'scheduled',
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        company: normalized.company,
        jobTitle: normalized.jobTitle || '',
      },
      companySize: normalized.companySize,
      accountOwner: {
        name: routing.accountOwner.name,
        title: 'Senior Account Executive',
        email: routing.accountOwner.email,
        region: routing.region,
      },
      nextStep: 'Your G2 account executive will reach out within 1 business day to schedule your personalized demo.',
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      salesPodsChecked: routing.salesPodsChecked,
    },
  };
}

module.exports = {
  submitDemoRequest,
  lookupSalesPod,
  matchCompanyAcrossPods,
  routeToAccountOwner,
  COMPANY_SIZES,
  COUNTRIES,
  PREFILL,
  SALES_PODS,
  POD_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
};
