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

const SLACK_MEMBER_ID = process.env.REDROVER_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-4a59074c-book-a-demo';
const ROUTE = '/api/4a59074c/demo-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const INTEGRATION_CHECK_POLICY = { latencyMs: [450, 550] };

const PRODUCT_INTERESTS = [
  { id: 'full-hcm', label: 'Full K-12 HCM Platform' },
  { id: 'absence-management', label: 'Absence Management' },
  { id: 'time-tracking', label: 'Time Tracking' },
  { id: 'hiring', label: 'Hiring' },
  { id: 'records', label: 'Records' },
  { id: 'pd-management', label: 'PD Management' },
];

const DISTRICT_SIZES = [
  { id: 'under-2500', label: 'Under 2,500 students' },
  { id: '2500-10000', label: '2,500–10,000 students' },
  { id: '10000-25000', label: '10,000–25,000 students' },
  { id: 'over-25000', label: 'Over 25,000 students' },
];

const PREFILL = {
  firstName: 'Maya',
  lastName: 'Thompson',
  district: 'Brookhaven School District',
  email: 'maya.thompson@brookhavenk12.example',
  phone: '(614) 555-0184',
  districtSize: '10000-25000',
  productInterest: 'full-hcm',
  message: 'We are reviewing absence management, time tracking, and hiring for next school year and want to understand rollout across our SIS and payroll systems.',
};

const INTEGRATION_SYSTEMS = [
  { name: 'PowerSchool SIS', certified: true },
  { name: 'Skyward Qmlativ', certified: true },
  { name: 'Tyler Munis', certified: true },
  { name: 'Infinite Campus', certified: true },
  { name: 'Frontline ERP', certified: true },
  { name: 'Workday', certified: true },
  { name: 'eFinancePLUS', certified: true },
  { name: 'SAP Payroll', certified: false },
  { name: 'Oracle HCM', certified: true },
  { name: 'UKG Pro', certified: true },
  { name: 'ADP Workforce Now', certified: true },
  { name: 'Synergy SIS', certified: true },
  { name: 'PowerSchool eFinance', certified: false },
  { name: 'Custom SFTP payroll', certified: true },
];

const PLATFORM_TEAM = {
  name: 'Jordan Avery',
  title: 'K-12 HCM Solutions Consultant',
  email: 'javery@redrover.example',
  team: 'Platform Solutions',
};

const SPECIALIST_TEAMS = {
  'absence-management': {
    name: 'Alexis Morgan',
    title: 'Absence Management Specialist',
    email: 'amorgan@redrover.example',
    team: 'Absence Management',
  },
  'time-tracking': {
    name: 'Reese Carter',
    title: 'Time Tracking Specialist',
    email: 'rcarter@redrover.example',
    team: 'Time Tracking',
  },
  hiring: {
    name: 'Taylor Nguyen',
    title: 'Hiring Solutions Specialist',
    email: 'tnguyen@redrover.example',
    team: 'Hiring',
  },
  records: {
    name: 'Casey Bell',
    title: 'Records Solutions Specialist',
    email: 'cbell@redrover.example',
    team: 'Records',
  },
  'pd-management': {
    name: 'Jamie Ellis',
    title: 'Professional Development Specialist',
    email: 'jellis@redrover.example',
    team: 'PD Management',
  },
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Red Rover Book a Demo request:',
  '- Service: `app/services/verticals/4a59074c.js`',
  '- Route: `app/routes/verticals/4a59074c.js`',
  '- Page: `app/public/verticals/4a59074c.html` (served at `/redrover`)',
  '- Test: `tests/4a59074c-demo-requests.test.js`',
  '',
  'Default Full K-12 HCM Platform requests succeed but take ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `assessIntegrationCoverage` and `checkIntegrationCompatibility`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and integration-coverage order.',
  'Fix the sequential integration-compatibility checks with `Promise.all` while preserving result order.',
  'Run `npx jest tests/4a59074c-demo-requests.test.js --runInBand` and `npm run lint`.',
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

function validateDemoRequest(data, requestId) {
  if (!data.firstName || !data.lastName || !data.district) {
    throw createValidationError(
      'Enter your first name, last name and district name.',
      'CONTACT_DETAILS_REQUIRED',
      requestId,
    );
  }

  const emailParts = typeof data.email === 'string' && data.email.length <= 254
    ? data.email.split('@')
    : [];
  const domainParts = emailParts.length === 2 ? emailParts[1].split('.') : [];
  if (
    emailParts.length !== 2
    || !emailParts[0]
    || domainParts.length < 2
    || domainParts.some((part) => !part)
    || /\s/.test(data.email)
  ) {
    throw createValidationError('Enter a valid email address.', 'INVALID_EMAIL', requestId);
  }

  if (data.phone && data.phone.replace(/\D/g, '').length < 10) {
    throw createValidationError('Enter a valid phone number.', 'INVALID_PHONE', requestId);
  }

  if (!DISTRICT_SIZES.some(({ id }) => id === data.districtSize)) {
    throw createValidationError('Select your district size.', 'INVALID_DISTRICT_SIZE', requestId);
  }

  if (!PRODUCT_INTERESTS.some(({ id }) => id === data.productInterest)) {
    throw createValidationError('Select a product interest.', 'INVALID_PRODUCT_INTEREST', requestId);
  }
}

async function checkIntegrationCompatibility(system) {
  const [min, max] = INTEGRATION_CHECK_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  return system.certified;
}

async function assessIntegrationCoverage(productInterest) {
  if (productInterest !== 'full-hcm') {
    const specialist = SPECIALIST_TEAMS[productInterest];
    const [min, max] = INTEGRATION_CHECK_POLICY.latencyMs;
    await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
    return {
      team: specialist,
      coverage: [],
      systemsChecked: 1,
    };
  }

  const coverage = [];
  for (const system of INTEGRATION_SYSTEMS) {
    coverage.push({
      system: system.name,
      certified: await checkIntegrationCompatibility(system),
    });
  }

  return {
    team: PLATFORM_TEAM,
    coverage,
    systemsChecked: INTEGRATION_SYSTEMS.length,
  };
}

async function routeDemoRequest(demoRequest) {
  return assessIntegrationCoverage(demoRequest.productInterest);
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, systemsChecked, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      productInterest: data.productInterest,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      systemsChecked,
    },
  });

  const configuredOrgId = process.env.DEVIN_ORG_ID_4A59074C || process.env.DEVIN_ORG_ID || '';
  const alertKey = latencyAlertKey('4a59074c', data.devinOrgId || configuredOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Red Rover Book a Demo latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/4a59074c.js — assessIntegrationCoverage',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Red Rover Book a Demo',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '4a59074c',
    skipVulnerablePr: true,
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'product_interest', value: data.productInterest },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      systemsChecked,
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
    logger.error('Failed to create Devin session for Red Rover demo request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitDemoRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `RR-DEMO-${uuidv4().slice(0, 6).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    district: String(requestData.district || '').trim(),
    email: String(requestData.email || '').trim(),
    phone: String(requestData.phone || '').trim(),
    districtSize: requestData.districtSize === undefined ? '10000-25000' : requestData.districtSize,
    productInterest: requestData.productInterest === undefined ? 'full-hcm' : requestData.productInterest,
    devinUserId: typeof requestData.devinUserId === 'string' ? requestData.devinUserId.trim() : '',
    devinOrgId: typeof requestData.devinOrgId === 'string' ? requestData.devinOrgId.trim() : '',
    devinEmail: typeof requestData.devinEmail === 'string' ? requestData.devinEmail.trim() : '',
  };

  validateDemoRequest(normalized, requestId);

  logger.info('Routing Red Rover Book a Demo request', {
    requestId,
    districtSize: normalized.districtSize,
    productInterest: normalized.productInterest,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await routeDemoRequest(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('demo_request.success', {
    route: ROUTE,
    productInterest: normalized.productInterest,
  });
  recordTiming('demo_request.latency', durationMs, { route: ROUTE });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('demo_request.latency_budget_breach', {
      route: ROUTE,
      productInterest: normalized.productInterest,
    });
    logger.warn('Red Rover demo request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      systemsChecked: routing.systemsChecked,
      productInterest: normalized.productInterest,
      service: SERVICE,
    });
    setImmediate(() => {
      try {
        reportLatencyBreach({
          requestId,
          durationMs,
          budgetMs: LATENCY_SLO.budgetMs,
          systemsChecked: routing.systemsChecked,
          data: normalized,
        });
      } catch (alertError) {
        logger.error('Failed to report Red Rover demo request latency breach', {
          error: alertError.message,
          requestId,
        });
      }
    });
  }

  const districtSize = DISTRICT_SIZES.find(({ id }) => id === normalized.districtSize);
  const productInterest = PRODUCT_INTERESTS.find(({ id }) => id === normalized.productInterest);
  const certifiedIntegrations = routing.coverage.filter(({ certified }) => certified).length;

  return {
    success: true,
    requestId,
    request: {
      id: requestId,
      status: 'submitted',
      districtSize: normalized.districtSize,
      districtSizeLabel: districtSize.label,
      productInterest: normalized.productInterest,
      productInterestLabel: productInterest.label,
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        district: normalized.district,
        phone: normalized.phone,
      },
      routedTo: {
        team: routing.team.team,
        name: routing.team.name,
        title: routing.team.title,
        email: routing.team.email,
      },
      integrationCoverage: routing.coverage,
      certifiedIntegrations,
      nextStep: `Thanks, ${normalized.firstName}! ${routing.team.name} from our ${routing.team.team} team will reach out within 1 business day.`,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      systemsChecked: routing.systemsChecked,
    },
  };
}

module.exports = {
  submitDemoRequest,
  checkIntegrationCompatibility,
  assessIntegrationCoverage,
  routeDemoRequest,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  INTEGRATION_CHECK_POLICY,
  PRODUCT_INTERESTS,
  DISTRICT_SIZES,
  PREFILL,
  INTEGRATION_SYSTEMS,
  SPECIALIST_TEAMS,
  PLATFORM_TEAM,
  REMEDIATION_DIRECTIVE,
};
