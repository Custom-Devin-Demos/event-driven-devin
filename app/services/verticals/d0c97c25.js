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

const SLACK_MEMBER_ID = process.env.BGBX_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-d0c97c25-consultation-request';
const ROUTE = '/api/d0c97c25/consultation-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const FIELD_OFFICE_LOOKUP_POLICY = { latencyMs: [450, 550] };

const PRACTICE_AREAS = [
  { id: 'commercial-strategy', label: 'Commercial & Go-to-Market Strategy' },
  { id: 'medical-communications', label: 'Medical Communications' },
  { id: 'market-access', label: 'Pricing & Market Access' },
  { id: 'new-product-planning', label: 'New Product Planning' },
  { id: 'other', label: 'Other' },
];

const COMPANY_SIZES = ['1-50', '51-200', '201-1,000', '1,001-5,000', '5,000+'];
const COUNTRIES = [
  'United States',
  'United Kingdom',
  'Canada',
  'Germany',
  'France',
  'Australia',
  'Singapore',
  'Japan',
  'India',
  'Other',
];

const PREFILL = {
  firstName: 'Alex',
  lastName: 'Reyes',
  email: 'alex.reyes@halcyonbio.com',
  company: 'Halcyon Biotherapeutics',
  jobTitle: 'VP, Commercial Strategy',
  country: 'United States',
  phone: '+1 (609) 555-0173',
  practiceArea: 'commercial-strategy',
  companySize: '201-1,000',
  message: "We're preparing launch readiness for our lead immunology asset and want to explore a connected consulting + communications engagement.",
};

const FIELD_OFFICES = [
  {
    name: 'North America – New York',
    region: 'New York',
    companies: ['Halcyon Biotherapeutics'],
    practiceAreas: ['medical-communications'],
    practiceLead: { name: 'Jordan Whitaker', email: 'jordan.whitaker@bgbx.com' },
  },
  {
    name: 'North America – Philadelphia',
    region: 'Philadelphia',
    companies: [],
    practiceAreas: ['market-access'],
    practiceLead: { name: 'Riley Donnelly', email: 'riley.donnelly@bgbx.com' },
  },
  {
    name: 'North America – Boston',
    region: 'Boston',
    companies: [],
    practiceAreas: ['new-product-planning'],
    practiceLead: { name: 'Morgan Achebe', email: 'morgan.achebe@bgbx.com' },
  },
  {
    name: 'North America – San Francisco',
    region: 'San Francisco',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Cameron Ito', email: 'cameron.ito@bgbx.com' },
  },
  {
    name: 'North America – Chicago',
    region: 'Chicago',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Alex Brennan', email: 'alex.brennan@bgbx.com' },
  },
  {
    name: 'Europe – London',
    region: 'United Kingdom',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Taylor Ashworth', email: 'taylor.ashworth@bgbx.com' },
  },
  {
    name: 'Europe – Basel',
    region: 'Switzerland',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Jamie Keller', email: 'jamie.keller@bgbx.com' },
  },
  {
    name: 'Europe – Frankfurt',
    region: 'Germany',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Casey Brandt', email: 'casey.brandt@bgbx.com' },
  },
  {
    name: 'APAC – Singapore',
    region: 'Singapore',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Sam Liew', email: 'sam.liew@bgbx.com' },
  },
  {
    name: 'APAC – Tokyo',
    region: 'Japan',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Avery Kondo', email: 'avery.kondo@bgbx.com' },
  },
  {
    name: 'APAC – Sydney',
    region: 'Australia',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Drew Callahan', email: 'drew.callahan@bgbx.com' },
  },
  {
    name: 'LatAm – São Paulo',
    region: 'Latin America',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Robin Duarte', email: 'robin.duarte@bgbx.com' },
  },
  {
    name: 'Emerging Biotech Practice',
    region: 'Emerging Biotech',
    companies: [],
    practiceAreas: ['other'],
    practiceLead: { name: 'Quinn Salazar', email: 'quinn.salazar@bgbx.com' },
  },
  {
    name: 'Rare Disease & Specialty Practice',
    region: 'Rare Disease & Specialty',
    companies: [],
    practiceAreas: [],
    practiceLead: { name: 'Emerson Vale', email: 'emerson.vale@bgbx.com' },
  },
];

const NON_DEFAULT_OFFICES = {
  'medical-communications': 'North America – New York',
  'market-access': 'North America – Philadelphia',
  'new-product-planning': 'North America – Boston',
  other: 'Emerging Biotech Practice',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the BGBx consultation request:',
  '- Service: `app/services/verticals/d0c97c25.js`',
  '- Route: `app/routes/verticals/d0c97c25.js`',
  '- Page: `app/public/verticals/d0c97c25.html` (served at `/bgbx`)',
  '- Test: `tests/d0c97c25-consultation-request.test.js`',
  '',
  'Default commercial-strategy requests succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause in `matchPracticeAcrossFieldOffices` and `lookupFieldOffice`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and order of field-office results.',
  'Fix the sequential field-office lookups with `Promise.all` while preserving result order.',
  'Run `npx jest tests/d0c97c25-consultation-request.test.js --runInBand` and `npm run lint`.',
  'Verify the default consultation request returns in under 3 seconds.',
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

function validateConsultationRequest(data, requestId) {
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

  if (!PRACTICE_AREAS.some(({ id }) => id === data.practiceArea)) {
    throw createValidationError(
      'Select a valid practice area.',
      'INVALID_PRACTICE_AREA',
      requestId,
    );
  }
}

async function lookupFieldOffice(office, company, practiceArea) {
  const [min, max] = FIELD_OFFICE_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  const companyMatches = office.companies.includes(company);
  const practiceMatches = practiceArea && office.practiceAreas.includes(practiceArea);
  if (!companyMatches && !practiceMatches) return null;

  return {
    practiceLead: office.practiceLead,
    region: office.region,
  };
}

async function matchPracticeAcrossFieldOffices(company) {
  let match = null;
  for (const office of FIELD_OFFICES) {
    const result = await lookupFieldOffice(office, company);
    if (result && !match) match = result;
  }

  if (!match) {
    const fallbackOffice = FIELD_OFFICES.find((office) => office.name === 'Emerging Biotech Practice');
    match = {
      practiceLead: fallbackOffice.practiceLead,
      region: fallbackOffice.region,
    };
  }

  return {
    ...match,
    fieldOfficesChecked: FIELD_OFFICES.length,
  };
}

async function routeToPracticeLead(request) {
  if (request.practiceArea === 'commercial-strategy') {
    return matchPracticeAcrossFieldOffices(request.company);
  }

  const officeName = NON_DEFAULT_OFFICES[request.practiceArea];
  const office = FIELD_OFFICES.find((entry) => entry.name === officeName);
  const result = await lookupFieldOffice(office, request.company, request.practiceArea);
  return {
    ...result,
    fieldOfficesChecked: 1,
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, fieldOfficesChecked, data,
  } = context;

  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      practiceArea: data.practiceArea,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      fieldOfficesChecked,
    },
  });

  const alertKey = latencyAlertKey('d0c97c25', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('BGBx consultation request latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/d0c97c25.js — matchPracticeAcrossFieldOffices',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'BGBx Consultation Request',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: 'd0c97c25',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'practice_area', value: data.practiceArea },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      fieldOfficesChecked,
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
    logger.error('Failed to create Devin session for BGBx consultation-request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitConsultationRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `BGBX-CR-${uuidv4().slice(0, 5).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    email: String(requestData.email || '').trim(),
    company: String(requestData.company || '').trim(),
    practiceArea: requestData.practiceArea === undefined
      ? 'commercial-strategy'
      : requestData.practiceArea,
  };

  validateConsultationRequest(normalized, requestId);

  logger.info('Routing BGBx consultation request', {
    requestId,
    practiceArea: normalized.practiceArea,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await routeToPracticeLead(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('consultation_request.success', {
    route: ROUTE,
    practiceArea: normalized.practiceArea,
  });
  recordTiming('consultation_request.latency', durationMs, {
    route: ROUTE,
  });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('consultation_request.latency_budget_breach', {
      route: ROUTE,
      practiceArea: normalized.practiceArea,
    });
    logger.warn('BGBx consultation request exceeded latency budget', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      fieldOfficesChecked: routing.fieldOfficesChecked,
      practiceArea: normalized.practiceArea,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      fieldOfficesChecked: routing.fieldOfficesChecked,
      data: normalized,
    }));
  }

  return {
    success: true,
    requestId,
    consultationRequest: {
      id: requestId,
      status: 'scheduled',
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        company: normalized.company,
        jobTitle: normalized.jobTitle || '',
      },
      practiceArea: normalized.practiceArea,
      practiceLead: {
        name: routing.practiceLead.name,
        title: 'Practice Lead, Commercial Solutions',
        email: routing.practiceLead.email,
        region: routing.region,
      },
      nextStep: 'Your BGBx practice lead will reach out within 1 business day to schedule an introductory consultation.',
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      fieldOfficesChecked: routing.fieldOfficesChecked,
    },
  };
}

module.exports = {
  submitConsultationRequest,
  lookupFieldOffice,
  matchPracticeAcrossFieldOffices,
  routeToPracticeLead,
  PRACTICE_AREAS,
  COMPANY_SIZES,
  COUNTRIES,
  PREFILL,
  FIELD_OFFICES,
  FIELD_OFFICE_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
};
