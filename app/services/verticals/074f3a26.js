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

const SLACK_MEMBER_ID = process.env.HOSTAWAY_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-074f3a26-pricing-request';
const ROUTE = '/api/074f3a26/pricing-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const CHANNEL_CHECK_POLICY = { latencyMs: [450, 550] };

const BUSINESS_TYPES = [
  { id: 'property-manager', label: 'Vacation Rental Property Manager' },
  { id: 'vacation-home-owner', label: 'Vacation Home Owner' },
  { id: 'airbnb-host', label: 'Airbnb Host' },
  { id: 'serviced-apartments', label: 'Serviced Apartments Operator' },
  { id: 'other', label: 'Other' },
];

const PORTFOLIO_SIZES = ['1-10', '11-50', '51-200', '201-1,000', '1,000+'];

const PREFILL = {
  firstName: 'Alex',
  lastName: 'Marlowe',
  email: 'alex.marlowe@blueridgeretreats.com',
  company: 'Blue Ridge Retreats',
  portfolioSize: '51-200',
  businessType: 'property-manager',
  message: 'We manage 120 cabins across three markets and want to consolidate channels, messaging and dynamic pricing onto one platform.',
};

const DISTRIBUTION_CHANNELS = [
  {
    name: 'Airbnb',
    tier: 'Preferred+ Software Partner',
    accounts: ['Blue Ridge Retreats'],
    businessTypes: ['airbnb-host'],
    accountOwner: { name: 'Jordan Blake', email: 'jordan.blake@hostaway.com' },
  },
  {
    name: 'Vrbo',
    tier: 'Elite Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Riley Chen', email: 'riley.chen@hostaway.com' },
  },
  {
    name: 'Booking.com',
    tier: 'Premier Plus Connectivity Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Morgan Patel', email: 'morgan.patel@hostaway.com' },
  },
  {
    name: 'Expedia',
    tier: 'Vacation Rental Distribution Partner',
    accounts: [],
    businessTypes: ['vacation-home-owner'],
    accountOwner: { name: 'Cameron Davis', email: 'cameron.davis@hostaway.com' },
  },
  {
    name: 'Google Vacation Rentals',
    tier: 'Travel Partner Integration',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Alex Morgan', email: 'alex.morgan@hostaway.com' },
  },
  {
    name: 'Homes & Villas by Marriott Bonvoy',
    tier: 'Luxury Vacation Rental Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Taylor Fischer', email: 'taylor.fischer@hostaway.com' },
  },
  {
    name: 'Hopper Homes',
    tier: 'Distribution Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Jamie Tan', email: 'jamie.tan@hostaway.com' },
  },
  {
    name: 'HomeToGo',
    tier: 'Distribution Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Casey Wright', email: 'casey.wright@hostaway.com' },
  },
  {
    name: 'Holidu',
    tier: 'Distribution Partner',
    accounts: [],
    businessTypes: ['serviced-apartments'],
    accountOwner: { name: 'Sam Nakamura', email: 'sam.nakamura@hostaway.com' },
  },
  {
    name: 'Whimstay',
    tier: 'Last-Minute Distribution Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Avery Singh', email: 'avery.singh@hostaway.com' },
  },
  {
    name: 'Plum Guide',
    tier: 'Curated Distribution Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Drew Haddad', email: 'drew.haddad@hostaway.com' },
  },
  {
    name: 'TravelNest',
    tier: 'Distribution Partner',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Robin Silva', email: 'robin.silva@hostaway.com' },
  },
  {
    name: 'RedAwning',
    tier: 'Distribution Partner',
    accounts: [],
    businessTypes: ['other'],
    accountOwner: { name: 'Quinn Foster', email: 'quinn.foster@hostaway.com' },
  },
  {
    name: 'Direct Booking Engine',
    tier: 'Hostaway Native',
    accounts: [],
    businessTypes: [],
    accountOwner: { name: 'Emerson Reed', email: 'emerson.reed@hostaway.com' },
  },
];

const SINGLE_CHANNEL_BOOKS = {
  'vacation-home-owner': 'Expedia',
  'airbnb-host': 'Airbnb',
  'serviced-apartments': 'Holidu',
  other: 'RedAwning',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Hostaway get-pricing request:',
  '- Service: `app/services/verticals/074f3a26.js`',
  '- Route: `app/routes/verticals/074f3a26.js`',
  '- Page: `app/public/verticals/074f3a26.html` (served at `/hostaway`)',
  '- Test: `tests/074f3a26-pricing-request.test.js`',
  '',
  'Default property-manager requests succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause in `verifyChannelConnections` and `checkChannelConnection`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and order of channel results.',
  'Fix the sequential channel checks with `Promise.all` while preserving result order.',
  'Run `npx jest tests/074f3a26-pricing-request.test.js --runInBand` and `npm run lint`.',
  'Verify the default pricing request returns in under 3 seconds.',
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

function validatePricingRequest(data, requestId) {
  if (!data.firstName || !data.lastName || !data.company) {
    throw createValidationError(
      'Enter your first name, last name and company.',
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

  if (!BUSINESS_TYPES.some(({ id }) => id === data.businessType)) {
    throw createValidationError(
      'Select a valid business type.',
      'INVALID_BUSINESS_TYPE',
      requestId,
    );
  }
}

async function checkChannelConnection(channel, company, businessType) {
  const [min, max] = CHANNEL_CHECK_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  const companyMatches = channel.accounts.includes(company);
  const typeMatches = businessType && channel.businessTypes.includes(businessType);
  if (!companyMatches && !typeMatches) return null;

  return {
    accountOwner: channel.accountOwner,
    channel: channel.name,
    tier: channel.tier,
  };
}

async function verifyChannelConnections(company) {
  let match = null;
  for (const channel of DISTRIBUTION_CHANNELS) {
    const result = await checkChannelConnection(channel, company);
    if (result && !match) match = result;
  }

  if (!match) {
    const fallbackChannel = DISTRIBUTION_CHANNELS.find((channel) => channel.name === 'Direct Booking Engine');
    match = {
      accountOwner: fallbackChannel.accountOwner,
      channel: fallbackChannel.name,
      tier: fallbackChannel.tier,
    };
  }

  return {
    ...match,
    channelsChecked: DISTRIBUTION_CHANNELS.length,
  };
}

async function routeToAccountOwner(request) {
  if (request.businessType === 'property-manager') {
    return verifyChannelConnections(request.company);
  }

  const channelName = SINGLE_CHANNEL_BOOKS[request.businessType];
  const channel = DISTRIBUTION_CHANNELS.find((entry) => entry.name === channelName);
  const result = await checkChannelConnection(channel, request.company, request.businessType);
  return {
    ...result,
    channelsChecked: 1,
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, channelsChecked, data,
  } = context;

  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      businessType: data.businessType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      channelsChecked,
    },
  });

  const alertKey = latencyAlertKey('074f3a26', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Hostaway Get Pricing latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/074f3a26.js — verifyChannelConnections',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Hostaway Get Pricing Request',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '074f3a26',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'business_type', value: data.businessType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      channelsChecked,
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
    logger.error('Failed to create Devin session for Hostaway pricing-request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitPricingRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `HWA-PR-${uuidv4().slice(0, 5).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    email: String(requestData.email || '').trim(),
    company: String(requestData.company || '').trim(),
    businessType: requestData.businessType === undefined
      ? 'property-manager'
      : requestData.businessType,
  };

  validatePricingRequest(normalized, requestId);

  logger.info('Routing Hostaway get-pricing request', {
    requestId,
    businessType: normalized.businessType,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await routeToAccountOwner(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('pricing_request.success', {
    route: ROUTE,
    businessType: normalized.businessType,
  });
  recordTiming('pricing_request.latency', durationMs, {
    route: ROUTE,
  });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('pricing_request.latency_budget_breach', {
      route: ROUTE,
      businessType: normalized.businessType,
    });
    logger.warn('Hostaway pricing request exceeded latency budget', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      channelsChecked: routing.channelsChecked,
      businessType: normalized.businessType,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      channelsChecked: routing.channelsChecked,
      data: normalized,
    }));
  }

  return {
    success: true,
    requestId,
    pricingRequest: {
      id: requestId,
      status: 'scheduled',
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        company: normalized.company,
        portfolioSize: normalized.portfolioSize || '',
      },
      businessType: normalized.businessType,
      accountOwner: {
        name: routing.accountOwner.name,
        title: 'Enterprise Account Executive',
        email: routing.accountOwner.email,
        channel: routing.channel,
      },
      nextStep: 'Your Hostaway account executive will reach out within 1 business day with tailored pricing and a live demo.',
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      channelsChecked: routing.channelsChecked,
    },
  };
}

module.exports = {
  submitPricingRequest,
  checkChannelConnection,
  verifyChannelConnections,
  routeToAccountOwner,
  BUSINESS_TYPES,
  PORTFOLIO_SIZES,
  PREFILL,
  DISTRIBUTION_CHANNELS,
  CHANNEL_CHECK_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
};
