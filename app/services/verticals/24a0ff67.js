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

const SLACK_MEMBER_ID = process.env.ACUITYMD_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-24a0ff67-demo-requests';
const ROUTE = '/api/24a0ff67/demo-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const SPECIALTY_LOOKUP_POLICY = { latencyMs: [450, 550] };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const COMPANY_TYPES = [
  { id: 'device-manufacturer', label: 'Medical device manufacturer' },
  { id: 'diagnostics', label: 'Diagnostics / lab company' },
  { id: 'distributor', label: 'Independent distributor / agency' },
  { id: 'investor', label: 'Investor / private equity' },
  { id: 'other', label: 'Other' },
];

const SPECIALTY_MARKETS = [
  { id: 'joint-reconstruction', label: 'Orthopedics — Joint Reconstruction', annualProcedures: 1650000, surgeons: 18000 },
  { id: 'spine', label: 'Spine', annualProcedures: 1400000, surgeons: 10000 },
  { id: 'sports-medicine', label: 'Sports Medicine', annualProcedures: 2900000, surgeons: 24000 },
  { id: 'trauma', label: 'Orthopedic Trauma', annualProcedures: 1100000, surgeons: 13000 },
  { id: 'cardiovascular', label: 'Cardiovascular', annualProcedures: 3000000, surgeons: 15000 },
  { id: 'electrophysiology', label: 'Electrophysiology', annualProcedures: 450000, surgeons: 7000 },
  { id: 'neurovascular', label: 'Neurovascular', annualProcedures: 300000, surgeons: 4000 },
  { id: 'peripheral-vascular', label: 'Peripheral Vascular', annualProcedures: 1250000, surgeons: 8000 },
  { id: 'general-surgery', label: 'General Surgery', annualProcedures: 12000000, surgeons: 40000 },
  { id: 'urology', label: 'Urology', annualProcedures: 3600000, surgeons: 13000 },
  { id: 'gastroenterology', label: 'Gastroenterology', annualProcedures: 4500000, surgeons: 9000 },
  { id: 'womens-health', label: "Women's Health", annualProcedures: 1100000, surgeons: 8000 },
  { id: 'ent', label: 'ENT', annualProcedures: 2200000, surgeons: 12000 },
  { id: 'wound-care', label: 'Wound Care', annualProcedures: 500000, surgeons: 9000 },
];

const ROUTED_TEAMS = {
  'device-manufacturer': 'MedTech Commercial Strategy — Enterprise',
  diagnostics: 'Diagnostics Solutions',
  distributor: 'Channel Partnerships',
  investor: 'Strategic Partnerships',
  other: 'Customer Development',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the AcuityMD "Request a demo" form:',
  '- Service: `app/services/verticals/24a0ff67.js`',
  '- Route: `app/routes/verticals/24a0ff67.js`',
  '- Page: `app/public/verticals/24a0ff67.html` (served at `/acuitymd` and `/acuitymd/talk-to-an-expert`)',
  '- Test: `tests/24a0ff67-demo-requests.test.js`',
  '',
  'The default "Medical device manufacturer" demo request succeeds but takes ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `buildMarketBrief` and `loadSpecialtyMarket`. Preserve the latency budget, breach alert, simulated per-specialty latency, response shape, and specialty order.',
  'Fix the sequential specialty market lookups with `Promise.all` while preserving result order.',
  'Run `npx jest tests/24a0ff67-demo-requests.test.js --runInBand` and `npm run lint`.',
  'Verify the default Medical device manufacturer demo request returns in under 3 seconds.',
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

async function loadSpecialtyMarket(specialty) {
  const [min, max] = SPECIALTY_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    id: specialty.id,
    label: specialty.label,
    annualProcedures: specialty.annualProcedures,
    surgeons: specialty.surgeons,
    available: true,
  };
}

async function buildMarketBrief(companyType) {
  let specialties;
  if (companyType === 'device-manufacturer') {
    specialties = [];
    for (const specialty of SPECIALTY_MARKETS) specialties.push(await loadSpecialtyMarket(specialty));
  } else {
    specialties = [await loadSpecialtyMarket(SPECIALTY_MARKETS[0])];
  }

  const topSpecialty = specialties.reduce((top, specialty) => (
    specialty.annualProcedures > top.annualProcedures ? specialty : top
  ));

  return {
    specialties,
    specialtiesChecked: specialties.length,
    topSpecialty: {
      id: topSpecialty.id,
      label: topSpecialty.label,
      annualProcedures: topSpecialty.annualProcedures,
    },
    totalAnnualProcedures: specialties.reduce((total, specialty) => total + specialty.annualProcedures, 0),
    totalSurgeons: specialties.reduce((total, specialty) => total + specialty.surgeons, 0),
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, companyType, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      company_type: companyType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      companyType,
    },
  });

  const alertKey = latencyAlertKey('24a0ff67', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('AcuityMD demo request latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/24a0ff67.js — buildMarketBrief',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'AcuityMD Request a Demo',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '24a0ff67',
    skipVulnerablePr: true,
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'company_type', value: companyType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      companyType,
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
    logger.error('Failed to create Devin session for AcuityMD demo request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

function validateDemoRequest(data, requestId) {
  const companyType = data.companyType === undefined ? 'device-manufacturer' : data.companyType;
  if (typeof companyType !== 'string' || !COMPANY_TYPES.some(({ id }) => id === companyType)) {
    throw createValidationError('Please choose a valid company type.', 'INVALID_COMPANY_TYPE', requestId);
  }

  const required = {
    email: 'Work Email',
    firstName: 'First Name',
    lastName: 'Last Name',
    jobTitle: 'Job Title',
    companyName: 'Company name',
    phone: 'Phone Number',
  };
  const missing = Object.keys(required).filter((key) => typeof data[key] !== 'string' || !data[key].trim());
  if (missing.length) {
    throw createValidationError(`Please complete the required fields: ${missing.map((key) => required[key]).join(', ')}.`, 'MISSING_FIELDS', requestId);
  }
  if (data.email.length > 254 || !EMAIL_PATTERN.test(data.email.trim())) {
    throw createValidationError('Please enter a valid work email address.', 'INVALID_EMAIL', requestId);
  }

  return companyType;
}

async function submitDemoRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `AMD-DEMO-${uuidv4().slice(0, 6).toUpperCase()}`;
  const companyType = validateDemoRequest(data, requestId);
  const marketBrief = await buildMarketBrief(companyType);
  const durationMs = Date.now() - startTime;

  incrementMetric('demo_request.success', { route: ROUTE, company_type: companyType });
  recordTiming('demo_request.latency', durationMs, { route: ROUTE, company_type: companyType });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('demo_request.latency_budget_breach', { route: ROUTE, company_type: companyType });
    logger.warn('AcuityMD demo request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      companyType,
      specialtiesChecked: marketBrief.specialtiesChecked,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      companyType,
      data,
    }));
  }

  return {
    success: true,
    requestId,
    demoRequest: {
      firstName: data.firstName.trim(),
      lastName: data.lastName.trim(),
      jobTitle: data.jobTitle.trim(),
      companyName: data.companyName.trim(),
      companyType,
      companyTypeLabel: COMPANY_TYPES.find(({ id }) => id === companyType).label,
      routedTeam: ROUTED_TEAMS[companyType],
    },
    marketBrief,
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      specialtiesChecked: marketBrief.specialtiesChecked,
    },
  };
}

module.exports = {
  submitDemoRequest,
  buildMarketBrief,
  loadSpecialtyMarket,
  reportLatencyBreach,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  SPECIALTY_LOOKUP_POLICY,
  COMPANY_TYPES,
  SPECIALTY_MARKETS,
  ROUTED_TEAMS,
  REMEDIATION_DIRECTIVE,
};
