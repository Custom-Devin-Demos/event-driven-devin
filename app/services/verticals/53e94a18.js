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

const SLACK_MEMBER_ID = process.env.VIP_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-53e94a18-demo-request';
const ROUTE = '/api/53e94a18/demo-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const DIVISION_LOOKUP_POLICY = { latencyMs: [450, 550] };

const COMPANY_TYPES = [
  { id: 'supplier', label: 'Supplier' },
  { id: 'distributor', label: 'Distributor' },
  { id: 'retailer', label: 'Retailer' },
];

const PREFILL = {
  companyType: 'supplier',
  email: 'jordan.rivera@bluehollow-brewing.example',
  firstName: 'Jordan',
  lastName: 'Rivera',
  phone: '+1 802 555 0148',
  company: 'Blue Hollow Brewing Co.',
  message: 'We want to modernize chain call management and trade marketing execution across our distributor network.',
};

// VIP distributor divisions polled to confirm chain-account coverage for a
// supplier demo request (Chain Call Management / event execution network).
const DISTRIBUTOR_DIVISIONS = [
  { name: 'Northeast Beverage Group — Boston', region: 'Northeast', office: 'Boston, MA', chains: ['Shaw\'s', 'Hannaford', 'Market Basket'], team: { name: 'Alicia Ferraro', title: 'Supplier Solutions Director, Northeast', email: 'aferraro@vip.example' } },
  { name: 'Atlantic Coast Distributing — Philadelphia', region: 'Mid-Atlantic', office: 'Philadelphia, PA', chains: ['Acme', 'Giant Food', 'Wawa'], team: { name: 'Marcus Bell', title: 'Chain Accounts Lead, Mid-Atlantic', email: 'mbell@vip.example' } },
  { name: 'Empire State Beverage — New York', region: 'Metro NY', office: 'New York, NY', chains: ['Key Food', 'ShopRite', 'Total Wine & More'], team: { name: 'Priya Nair', title: 'Supplier Solutions Director, Metro NY', email: 'pnair@vip.example' } },
  { name: 'Carolina Craft Distribution — Charlotte', region: 'Southeast', office: 'Charlotte, NC', chains: ['Harris Teeter', 'Publix', 'Food Lion'], team: { name: 'Dana Whitfield', title: 'Chain Accounts Lead, Southeast', email: 'dwhitfield@vip.example' } },
  { name: 'Sunshine State Beverage — Tampa', region: 'Florida', office: 'Tampa, FL', chains: ['Publix', 'ABC Fine Wine & Spirits', 'Winn-Dixie'], team: { name: 'Luis Ortega', title: 'Supplier Solutions Director, Florida', email: 'lortega@vip.example' } },
  { name: 'Great Lakes Distributing — Chicago', region: 'Great Lakes', office: 'Chicago, IL', chains: ['Jewel-Osco', 'Binny\'s Beverage Depot', 'Meijer'], team: { name: 'Kelsey Novak', title: 'Chain Accounts Lead, Great Lakes', email: 'knovak@vip.example' } },
  { name: 'Buckeye Beverage Partners — Columbus', region: 'Ohio Valley', office: 'Columbus, OH', chains: ['Kroger', 'Giant Eagle', 'Big Lots'], team: { name: 'Tom Renner', title: 'Supplier Solutions Director, Ohio Valley', email: 'trenner@vip.example' } },
  { name: 'Lone Star Beverage — Dallas', region: 'Texas', office: 'Dallas, TX', chains: ['H-E-B', '7-Eleven', 'Spec\'s'], team: { name: 'Maria Delgado', title: 'Chain Accounts Lead, Texas', email: 'mdelgado@vip.example' } },
  { name: 'Heartland Distributing — St. Louis', region: 'Midwest', office: 'St. Louis, MO', chains: ['Schnucks', 'Hy-Vee', 'Circle K'], team: { name: 'Evan Cole', title: 'Supplier Solutions Director, Midwest', email: 'ecole@vip.example' } },
  { name: 'Rocky Mountain Beverage — Denver', region: 'Mountain', office: 'Denver, CO', chains: ['King Soopers', 'Safeway', 'Argonaut Wine & Liquor'], team: { name: 'Jenna Hsu', title: 'Chain Accounts Lead, Mountain', email: 'jhsu@vip.example' } },
  { name: 'Pacific Crest Distributing — Portland', region: 'Pacific Northwest', office: 'Portland, OR', chains: ['Fred Meyer', 'New Seasons Market', 'BevMo!'], team: { name: 'Riley Park', title: 'Supplier Solutions Director, Pacific NW', email: 'rpark@vip.example' } },
  { name: 'Golden State Beverage — Los Angeles', region: 'Southern California', office: 'Los Angeles, CA', chains: ['Ralphs', 'BevMo!', 'Total Wine & More'], team: { name: 'Chris Amaro', title: 'Chain Accounts Lead, Southern CA', email: 'camaro@vip.example' } },
  { name: 'Bay Area Beverage Partners — San Francisco', region: 'Northern California', office: 'San Francisco, CA', chains: ['Safeway', 'Whole Foods Market', 'BevMo!'], team: { name: 'Nina Kowalski', title: 'Supplier Solutions Director, Northern CA', email: 'nkowalski@vip.example' } },
  { name: 'Desert Southwest Distributing — Phoenix', region: 'Southwest', office: 'Phoenix, AZ', chains: ['Fry\'s Food Stores', 'Total Wine & More', 'QuikTrip'], team: { name: 'Sam Whitaker', title: 'Chain Accounts Lead, Southwest', email: 'swhitaker@vip.example' } },
];

const FALLBACK_DIVISION = 'Great Lakes Distributing — Chicago';

const SPECIALIST_TEAMS = {
  distributor: {
    office: 'Colchester, VT',
    team: { name: 'Distributor Solutions Group', title: 'eoStar & Beverage RAS team', email: 'distributor-solutions@vip.example' },
  },
  retailer: {
    office: 'Colchester, VT',
    team: { name: 'Retail Commerce Group', title: 'Connect eCommerce team', email: 'retail-solutions@vip.example' },
  },
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the VIP (vipinsights.com) contact/demo request:',
  '- Service: `app/services/verticals/53e94a18.js`',
  '- Route: `app/routes/verticals/53e94a18.js`',
  '- Page: `app/public/verticals/53e94a18.html` (served at `/vip` and `/vip/contact`)',
  '- Test: `tests/53e94a18-demo-request.test.js`',
  '',
  'Default "Supplier" demo requests succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause in `checkChainCoverage` and `lookupDistributorDivision`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and order of distributor-division results.',
  'Fix the sequential distributor-division lookups with `Promise.all` while preserving result order.',
  'Run `npx jest tests/53e94a18-demo-request.test.js --runInBand` and `npm run lint`.',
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
  if (!COMPANY_TYPES.some(({ id }) => id === data.companyType)) {
    throw createValidationError('Select your company type.', 'INVALID_COMPANY_TYPE', requestId);
  }

  if (typeof data.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    throw createValidationError('Enter a valid email address.', 'INVALID_EMAIL', requestId);
  }

  if (!data.firstName || !data.lastName || !data.company) {
    throw createValidationError(
      'Enter your first name, last name and company name.',
      'CONTACT_DETAILS_REQUIRED',
      requestId,
    );
  }

  if (!data.phone) {
    throw createValidationError('Enter your phone number.', 'PHONE_REQUIRED', requestId);
  }
}

async function lookupDistributorDivision(division) {
  const [min, max] = DIVISION_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  return {
    division: division.name,
    office: division.office,
    chains: division.chains,
    activeEvents: 12 + Math.floor(Math.random() * 40),
  };
}

async function checkChainCoverage() {
  const results = [];
  for (const division of DISTRIBUTOR_DIVISIONS) {
    results.push(await lookupDistributorDivision(division));
  }

  const lead = results.find((result) => result.division === FALLBACK_DIVISION) || results[0];

  return {
    office: lead.office,
    desk: lead.division,
    team: DISTRIBUTOR_DIVISIONS.find(({ name }) => name === lead.division).team,
    divisionsChecked: results.length,
    chainAccounts: results.reduce((total, result) => total + result.chains.length, 0),
  };
}

async function routeDemoRequest(demoRequest) {
  if (demoRequest.companyType === 'supplier') {
    return checkChainCoverage();
  }

  const specialist = SPECIALIST_TEAMS[demoRequest.companyType];
  const [min, max] = DIVISION_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    office: specialist.office,
    desk: specialist.team.name,
    team: specialist.team,
    divisionsChecked: 1,
    chainAccounts: 0,
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, divisionsChecked, data,
  } = context;

  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      companyType: data.companyType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      divisionsChecked,
    },
  });

  const alertKey = latencyAlertKey('53e94a18', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('VIP demo request latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/53e94a18.js — checkChainCoverage',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'VIP Demo Request',
    promptAppendix: REMEDIATION_DIRECTIVE,
    skipVulnerablePr: true,
    customer: '53e94a18',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'company_type', value: data.companyType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      divisionsChecked,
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
    logger.error('Failed to create Devin session for VIP demo request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitDemoRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `VIP-DEMO-${uuidv4().slice(0, 6).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    email: String(requestData.email || '').trim(),
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    phone: String(requestData.phone || '').trim(),
    company: String(requestData.company || '').trim(),
    message: String(requestData.message || '').trim(),
    companyType: requestData.companyType === undefined ? 'supplier' : requestData.companyType,
  };

  validateDemoRequest(normalized, requestId);

  logger.info('Routing VIP demo request', {
    requestId,
    companyType: normalized.companyType,
    company: normalized.company,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await routeDemoRequest(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('demo_request.success', {
    route: ROUTE,
    companyType: normalized.companyType,
  });
  recordTiming('demo_request.latency', durationMs, {
    route: ROUTE,
  });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('demo_request.latency_budget_breach', {
      route: ROUTE,
      companyType: normalized.companyType,
    });
    logger.warn('VIP demo request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      divisionsChecked: routing.divisionsChecked,
      companyType: normalized.companyType,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      divisionsChecked: routing.divisionsChecked,
      data: normalized,
    }));
  }

  const companyType = COMPANY_TYPES.find(({ id }) => id === normalized.companyType);

  return {
    success: true,
    requestId,
    demoRequest: {
      id: requestId,
      status: 'submitted',
      companyType: normalized.companyType,
      companyTypeLabel: companyType.label,
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        phone: normalized.phone,
        company: normalized.company,
      },
      routedTo: {
        office: routing.office,
        desk: routing.desk,
        name: routing.team.name,
        title: routing.team.title,
        email: routing.team.email,
      },
      nextStep: `Your request has been submitted. A member of our ${routing.office} team will reach out within 2 business days to schedule your walk-through.`,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      divisionsChecked: routing.divisionsChecked,
      chainAccounts: routing.chainAccounts,
    },
  };
}

module.exports = {
  submitDemoRequest,
  lookupDistributorDivision,
  checkChainCoverage,
  routeDemoRequest,
  COMPANY_TYPES,
  PREFILL,
  DISTRIBUTOR_DIVISIONS,
  SPECIALIST_TEAMS,
  DIVISION_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
};
