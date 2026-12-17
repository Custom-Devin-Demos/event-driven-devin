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

const SLACK_MEMBER_ID = process.env.DUOLINGO_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-a987117d-business-request';
const ROUTE = '/api/a987117d/business-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const HUB_LOOKUP_POLICY = { latencyMs: [450, 550] };

const ORG_TYPES = [
  { id: 'company-enterprise', label: 'Company — 1,000+ learners' },
  { id: 'company-small', label: 'Company — under 1,000 learners' },
  { id: 'school-university', label: 'School or university' },
  { id: 'nonprofit', label: 'Nonprofit organization' },
  { id: 'government', label: 'Government agency' },
];

const LEARNER_BANDS = [
  { id: 'under-1000', label: 'Under 1,000 learners' },
  { id: '1000-2500', label: '1,000 – 2,500 learners' },
  { id: '2500-5000', label: '2,500 – 5,000 learners' },
  { id: '5000-10000', label: '5,000 – 10,000 learners' },
  { id: '10000-plus', label: '10,000+ learners' },
];

const COUNTRIES = [
  'United States',
  'United Kingdom',
  'Canada',
  'Australia',
  'Germany',
  'France',
  'Spain',
  'Italy',
  'Netherlands',
  'Brazil',
  'Mexico',
  'Japan',
  'India',
  'Singapore',
  'Other',
];

const PREFILL = {
  orgType: 'company-enterprise',
  learnerBand: '2500-5000',
  email: 'jordan.rivera@fablelinestudios.example',
  firstName: 'Jordan',
  lastName: 'Rivera',
  company: 'Fableline Studios',
  country: 'United States',
  message: 'We want to offer language learning as a benefit for our whole team.',
};

const PROVISIONING_HUBS = [
  { name: 'NA-East — Pittsburgh', region: 'North America East', seatsAvailable: 4120, lead: { name: 'Maya Chen', title: 'Enterprise Onboarding Lead, NA-East', email: 'mchen@duolingo.example' } },
  { name: 'NA-West — Seattle', region: 'North America West', seatsAvailable: 3850, lead: { name: 'Derek Hollis', title: 'Enterprise Onboarding Lead, NA-West', email: 'dhollis@duolingo.example' } },
  { name: 'Canada — Toronto', region: 'Canada', seatsAvailable: 1475, lead: { name: 'Priya Nair', title: 'Enterprise Onboarding Lead, Canada', email: 'pnair@duolingo.example' } },
  { name: 'LATAM — Mexico City', region: 'Latin America', seatsAvailable: 2210, lead: { name: 'Sofia Mendoza', title: 'Enterprise Onboarding Lead, LATAM', email: 'smendoza@duolingo.example' } },
  { name: 'Brazil — São Paulo', region: 'Brazil', seatsAvailable: 1980, lead: { name: 'Rafael Costa', title: 'Enterprise Onboarding Lead, Brazil', email: 'rcosta@duolingo.example' } },
  { name: 'UK&I — London', region: 'United Kingdom & Ireland', seatsAvailable: 2640, lead: { name: 'Oliver Bennett', title: 'Enterprise Onboarding Lead, UK&I', email: 'obennett@duolingo.example' } },
  { name: 'EU-West — Amsterdam', region: 'Europe West', seatsAvailable: 2315, lead: { name: 'Lotte Vermeer', title: 'Enterprise Onboarding Lead, EU-West', email: 'lvermeer@duolingo.example' } },
  { name: 'EU-Central — Berlin', region: 'Europe Central', seatsAvailable: 2090, lead: { name: 'Jonas Krüger', title: 'Enterprise Onboarding Lead, EU-Central', email: 'jkruger@duolingo.example' } },
  { name: 'Nordics — Stockholm', region: 'Nordics', seatsAvailable: 1260, lead: { name: 'Elin Sjöström', title: 'Enterprise Onboarding Lead, Nordics', email: 'esjostrom@duolingo.example' } },
  { name: 'Iberia — Madrid', region: 'Spain & Portugal', seatsAvailable: 1540, lead: { name: 'Lucía Ortega', title: 'Enterprise Onboarding Lead, Iberia', email: 'lortega@duolingo.example' } },
  { name: 'India — Bengaluru', region: 'India', seatsAvailable: 3370, lead: { name: 'Arjun Patel', title: 'Enterprise Onboarding Lead, India', email: 'apatel@duolingo.example' } },
  { name: 'Japan — Tokyo', region: 'Japan', seatsAvailable: 1685, lead: { name: 'Hana Suzuki', title: 'Enterprise Onboarding Lead, Japan', email: 'hsuzuki@duolingo.example' } },
  { name: 'APAC — Singapore', region: 'Asia Pacific', seatsAvailable: 2450, lead: { name: 'Wei Lin Koh', title: 'Enterprise Onboarding Lead, APAC', email: 'wkoh@duolingo.example' } },
  { name: 'ANZ — Sydney', region: 'Australia & New Zealand', seatsAvailable: 1325, lead: { name: 'Georgia Reid', title: 'Enterprise Onboarding Lead, ANZ', email: 'greid@duolingo.example' } },
];

const SPECIALIST_TEAMS = {
  'company-small': {
    hub: 'Self-Service — Pittsburgh',
    team: { name: 'Duolingo for Business Self-Service', title: 'Small business onboarding', email: 'business-selfserve@duolingo.example' },
  },
  'school-university': {
    hub: 'Duolingo for Schools — Pittsburgh',
    team: { name: 'Schools Partnerships', title: 'Education onboarding', email: 'schools@duolingo.example' },
  },
  nonprofit: {
    hub: 'Impact Partnerships — Pittsburgh',
    team: { name: 'Nonprofit Partnerships', title: 'Impact onboarding', email: 'impact@duolingo.example' },
  },
  government: {
    hub: 'Public Sector — Washington DC',
    team: { name: 'Public Sector Partnerships', title: 'Government onboarding', email: 'publicsector@duolingo.example' },
  },
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Duolingo for Business submit-a-request form:',
  '- Service: `app/services/verticals/a987117d.js`',
  '- Route: `app/routes/verticals/a987117d.js`',
  '- Page: `app/public/verticals/a987117d.html` (served at `/duolingo`)',
  '- Test: `tests/a987117d-business-request.test.js`',
  '',
  'Default "Company — 1,000+ learners" requests succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause in `validateEnterpriseCapacity` and `lookupProvisioningHub`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and order of provisioning-hub results.',
  'Fix the sequential provisioning-hub lookups with `Promise.all` while preserving result order.',
  'Run `npx jest tests/a987117d-business-request.test.js --runInBand` and `npm run lint`.',
  'Verify the default request returns in under 3 seconds.',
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

function validateRequest(data, requestId) {
  if (!ORG_TYPES.some(({ id }) => id === data.orgType)) {
    throw createValidationError('Select your organization type.', 'INVALID_ORG_TYPE', requestId);
  }

  if (!LEARNER_BANDS.some(({ id }) => id === data.learnerBand)) {
    throw createValidationError('Select how many learners are on your team.', 'INVALID_LEARNER_BAND', requestId);
  }

  if (typeof data.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    throw createValidationError('Enter a valid work email address.', 'INVALID_EMAIL', requestId);
  }

  if (!data.firstName || !data.lastName || !data.company) {
    throw createValidationError(
      'Enter your first name, last name and organization name.',
      'CONTACT_DETAILS_REQUIRED',
      requestId,
    );
  }

  if (!data.country) {
    throw createValidationError('Select your country.', 'COUNTRY_REQUIRED', requestId);
  }
}

async function lookupProvisioningHub(hub) {
  const [min, max] = HUB_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  return {
    hub: hub.name,
    region: hub.region,
    seatsAvailable: hub.seatsAvailable,
    lead: hub.lead,
  };
}

async function validateEnterpriseCapacity() {
  const results = [];
  for (const hub of PROVISIONING_HUBS) {
    results.push(await lookupProvisioningHub(hub));
  }

  const totalSeats = results.reduce((sum, hub) => sum + hub.seatsAvailable, 0);
  const primary = results.reduce((best, hub) => (hub.seatsAvailable > best.seatsAvailable ? hub : best), results[0]);

  return {
    hub: primary.hub,
    region: primary.region,
    team: primary.lead,
    hubsChecked: results.length,
    totalSeatsAvailable: totalSeats,
    hubs: results,
  };
}

async function routeRequest(request) {
  if (request.orgType === 'company-enterprise') {
    return validateEnterpriseCapacity();
  }

  const specialist = SPECIALIST_TEAMS[request.orgType];
  const [min, max] = HUB_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    hub: specialist.hub,
    region: specialist.hub,
    team: specialist.team,
    hubsChecked: 1,
    totalSeatsAvailable: null,
    hubs: [],
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, hubsChecked, data,
  } = context;

  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      orgType: data.orgType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      hubsChecked,
    },
  });

  const alertKey = latencyAlertKey('a987117d', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Duolingo latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/a987117d.js — validateEnterpriseCapacity',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Duolingo for Business Submit a Request',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: 'a987117d',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'org_type', value: data.orgType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      hubsChecked,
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
    logger.error('Failed to create Devin session for Duolingo business-request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitBusinessRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `DUO-BIZ-${uuidv4().slice(0, 6).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    email: String(requestData.email || '').trim(),
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    company: String(requestData.company || '').trim(),
    country: String(requestData.country || '').trim(),
    message: String(requestData.message || '').trim(),
    orgType: requestData.orgType === undefined ? 'company-enterprise' : requestData.orgType,
    learnerBand: requestData.learnerBand === undefined ? '1000-2500' : requestData.learnerBand,
  };

  validateRequest(normalized, requestId);

  logger.info('Routing Duolingo for Business request', {
    requestId,
    orgType: normalized.orgType,
    learnerBand: normalized.learnerBand,
    country: normalized.country,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await routeRequest(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('business_request.success', {
    route: ROUTE,
    orgType: normalized.orgType,
  });
  recordTiming('business_request.latency', durationMs, {
    route: ROUTE,
  });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('business_request.latency_budget_breach', {
      route: ROUTE,
      orgType: normalized.orgType,
    });
    logger.warn('Duolingo business request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      hubsChecked: routing.hubsChecked,
      orgType: normalized.orgType,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      hubsChecked: routing.hubsChecked,
      data: normalized,
    }));
  }

  const orgType = ORG_TYPES.find(({ id }) => id === normalized.orgType);
  const learnerBand = LEARNER_BANDS.find(({ id }) => id === normalized.learnerBand);

  return {
    success: true,
    requestId,
    request: {
      id: requestId,
      status: 'submitted',
      orgType: normalized.orgType,
      orgTypeLabel: orgType.label,
      learnerBand: normalized.learnerBand,
      learnerBandLabel: learnerBand.label,
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        company: normalized.company,
        country: normalized.country,
      },
      routedTo: {
        hub: routing.hub,
        region: routing.region,
        name: routing.team.name,
        title: routing.team.title,
        email: routing.team.email,
      },
      capacity: routing.totalSeatsAvailable === null ? null : {
        hubsChecked: routing.hubsChecked,
        totalSeatsAvailable: routing.totalSeatsAvailable,
      },
      nextStep: `Your request has been submitted. A member of our ${routing.hub} team will respond within 2 business days.`,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      hubsChecked: routing.hubsChecked,
    },
  };
}

module.exports = {
  submitBusinessRequest,
  lookupProvisioningHub,
  validateEnterpriseCapacity,
  routeRequest,
  ORG_TYPES,
  LEARNER_BANDS,
  COUNTRIES,
  PREFILL,
  PROVISIONING_HUBS,
  SPECIALIST_TEAMS,
  HUB_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
};
