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

const SLACK_MEMBER_ID = process.env.GROUP1001_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-5d5c409f-partnership-inquiries';
const ROUTE = '/api/5d5c409f/partnership-inquiries';

const LATENCY_SLO = { budgetMs: 3000 };
const AGREEMENT_CHECK_POLICY = { latencyMs: [450, 550] };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PARTNERSHIP_TYPES = [
  { id: 'sports-sponsorship', label: 'Sports & motorsports sponsorship' },
  { id: 'community-education', label: 'Community & education program' },
  { id: 'athlete-ambassador', label: 'Athlete ambassador' },
  { id: 'business-development', label: 'Business development' },
  { id: 'media', label: 'Media & press' },
];

const PARTNER_AGREEMENTS = [
  { id: 'andretti-global', label: 'Andretti Global', category: 'Motorsports', brand: 'Gainbridge' },
  { id: 'billie-jean-king-cup', label: 'Billie Jean King Cup', category: 'Tennis', brand: 'Gainbridge' },
  { id: 'f1-miami-grand-prix', label: 'Formula 1 Miami Grand Prix', category: 'Motorsports', brand: 'Gainbridge' },
  { id: 'gainbridge-fieldhouse', label: 'Gainbridge Fieldhouse', category: 'Basketball', brand: 'Gainbridge' },
  { id: 'gainbridge-super-league', label: 'Gainbridge Super League', category: 'Soccer', brand: 'Gainbridge' },
  { id: 'imsa', label: 'International Motor Sports Association', category: 'Motorsports', brand: 'Delaware Life' },
  { id: 'indianapolis-500', label: 'Indianapolis 500', category: 'Motorsports', brand: 'Gainbridge' },
  { id: 'spire-motorsports', label: 'Spire Motorsports', category: 'Motorsports', brand: 'Delaware Life' },
  { id: 'the-annika', label: 'The ANNIKA driven by Gainbridge at Pelican', category: 'Golf', brand: 'Gainbridge' },
  { id: 'pacers-foundation', label: 'Pacers Foundation', category: 'Community', brand: 'Group 1001' },
  { id: 'indiana-sports-corp', label: 'Indiana Sports Corp', category: 'Community', brand: 'Group 1001' },
  { id: 'cal-ripken-foundation', label: 'Cal Ripken, Sr. Foundation', category: 'Education', brand: 'Group 1001' },
  { id: 'gleaners-food-bank', label: 'Gleaners Food Bank of Indiana', category: 'Community', brand: 'Group 1001' },
  { id: 'habitat-boone-county', label: 'Habitat for Humanity of Boone County', category: 'Community', brand: 'Group 1001' },
];

const ROUTED_TEAMS = {
  'sports-sponsorship': 'Strategic Partnerships — Sports & Entertainment',
  'community-education': 'Community Impact',
  'athlete-ambassador': 'Gainbridge® Brand Partnerships',
  'business-development': 'Corporate Development',
  media: 'Corporate Communications',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Group 1001 "Partner with Group 1001" inquiry form:',
  '- Service: `app/services/verticals/5d5c409f.js`',
  '- Route: `app/routes/verticals/5d5c409f.js`',
  '- Page: `app/public/verticals/5d5c409f.html` (served at `/group1001` and `/group1001/partnerships`)',
  '- Test: `tests/5d5c409f-partnership-inquiries.test.js`',
  '',
  'The default "Sports & motorsports sponsorship" inquiry succeeds but takes ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `screenPartnerExclusivity` and `checkPartnerAgreement`. Preserve the latency budget, breach alert, simulated per-agreement latency, response shape, and agreement order.',
  'Fix the sequential partner agreement checks with `Promise.all` while preserving result order.',
  'Run `npx jest tests/5d5c409f-partnership-inquiries.test.js --runInBand` and `npm run lint`.',
  'Verify the default Sports & motorsports sponsorship inquiry returns in under 3 seconds.',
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

async function checkPartnerAgreement(agreement) {
  const [min, max] = AGREEMENT_CHECK_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    id: agreement.id,
    label: agreement.label,
    category: agreement.category,
    brand: agreement.brand,
    exclusivityConflict: false,
    cleared: true,
  };
}

async function screenPartnerExclusivity(partnershipType) {
  let agreements;
  if (partnershipType === 'sports-sponsorship') {
    agreements = [];
    for (const agreement of PARTNER_AGREEMENTS) agreements.push(await checkPartnerAgreement(agreement));
  } else {
    agreements = [await checkPartnerAgreement(PARTNER_AGREEMENTS[0])];
  }

  const conflictsFound = agreements.filter(({ exclusivityConflict }) => exclusivityConflict).length;
  return {
    agreements,
    agreementsScreened: agreements.length,
    conflictsFound,
    cleared: conflictsFound === 0,
    categories: [...new Set(agreements.map(({ category }) => category))],
    brands: [...new Set(agreements.map(({ brand }) => brand))],
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, partnershipType, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      partnership_type: partnershipType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      partnershipType,
    },
  });

  const alertKey = latencyAlertKey('5d5c409f', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Group 1001 partnership inquiry latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/5d5c409f.js — screenPartnerExclusivity',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Group 1001 Partnership Inquiry',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '5d5c409f',
    skipVulnerablePr: true,
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'partnership_type', value: partnershipType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      partnershipType,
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
    logger.error('Failed to create Devin session for Group 1001 partnership inquiry latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

function validatePartnershipInquiry(data, requestId) {
  const partnershipType = data.partnershipType === undefined ? 'sports-sponsorship' : data.partnershipType;
  if (typeof partnershipType !== 'string' || !PARTNERSHIP_TYPES.some(({ id }) => id === partnershipType)) {
    throw createValidationError('Please choose a valid partnership type.', 'INVALID_PARTNERSHIP_TYPE', requestId);
  }

  const required = {
    firstName: 'First name',
    lastName: 'Last name',
    email: 'Email',
    organization: 'Organization',
    jobTitle: 'Title',
    phone: 'Phone',
  };
  const missing = Object.keys(required).filter((key) => typeof data[key] !== 'string' || !data[key].trim());
  if (missing.length) {
    throw createValidationError(`Please complete the required fields: ${missing.map((key) => required[key]).join(', ')}.`, 'MISSING_FIELDS', requestId);
  }
  if (data.email.length > 254 || !EMAIL_PATTERN.test(data.email.trim())) {
    throw createValidationError('Please enter a valid email address.', 'INVALID_EMAIL', requestId);
  }

  return partnershipType;
}

async function submitPartnershipInquiry(data = {}) {
  const startTime = Date.now();
  const requestId = `G1001-PI-${uuidv4().slice(0, 6).toUpperCase()}`;
  const partnershipType = validatePartnershipInquiry(data, requestId);
  const exclusivityScreen = await screenPartnerExclusivity(partnershipType);
  const durationMs = Date.now() - startTime;

  incrementMetric('partnership_inquiry.success', { route: ROUTE, partnership_type: partnershipType });
  recordTiming('partnership_inquiry.latency', durationMs, { route: ROUTE, partnership_type: partnershipType });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('partnership_inquiry.latency_budget_breach', { route: ROUTE, partnership_type: partnershipType });
    logger.warn('Group 1001 partnership inquiry exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      partnershipType,
      agreementsScreened: exclusivityScreen.agreementsScreened,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      partnershipType,
      data,
    }));
  }

  return {
    success: true,
    requestId,
    inquiry: {
      firstName: data.firstName.trim(),
      lastName: data.lastName.trim(),
      organization: data.organization.trim(),
      jobTitle: data.jobTitle.trim(),
      partnershipType,
      partnershipTypeLabel: PARTNERSHIP_TYPES.find(({ id }) => id === partnershipType).label,
      routedTeam: ROUTED_TEAMS[partnershipType],
    },
    exclusivityScreen,
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      agreementsScreened: exclusivityScreen.agreementsScreened,
    },
  };
}

module.exports = {
  submitPartnershipInquiry,
  screenPartnerExclusivity,
  checkPartnerAgreement,
  reportLatencyBreach,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  AGREEMENT_CHECK_POLICY,
  PARTNERSHIP_TYPES,
  PARTNER_AGREEMENTS,
  ROUTED_TEAMS,
  REMEDIATION_DIRECTIVE,
};
