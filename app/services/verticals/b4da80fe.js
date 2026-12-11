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

const SLACK_MEMBER_ID = process.env.RELATIENT_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-b4da80fe-demo-dash';
const ROUTE = '/api/b4da80fe/demo-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const CONNECTOR_CHECK_POLICY = { latencyMs: [450, 550] };

const ORGANIZATION_TYPES = [
  { id: 'health-system', label: 'Hospital / Health System' },
  { id: 'specialty-practice', label: 'Specialty Group or Practice' },
  { id: 'medical-group', label: 'Multi-Specialty Medical Group' },
  { id: 'fqhc', label: 'Federally Qualified Health Center' },
  { id: 'call-center', label: 'Centralized Call Center' },
];

const PRIMARY_EHRS = [
  { id: 'epic', label: 'Epic' },
  { id: 'athenahealth', label: 'athenahealth' },
  { id: 'oracle-health', label: 'Oracle Health' },
  { id: 'modmed', label: 'ModMed' },
  { id: 'greenway', label: 'Greenway Health' },
  { id: 'eclinicalworks', label: 'eClinicalWorks' },
  { id: 'nextgen', label: 'NextGen' },
  { id: 'veradigm', label: 'Veradigm' },
  { id: 'other', label: 'Other / Not sure' },
];

const PREFILL = {
  email: 'morgan.patel@lakesidehealth.org',
  firstName: 'Morgan',
  lastName: 'Patel',
  organization: 'Lakeside Health System',
  jobTitle: 'VP, Patient Access',
  phone: '(404) 555-0187',
  organizationType: 'health-system',
  primaryEhr: 'epic',
  locations: '24',
};

const SCHEDULING_CONNECTORS = [
  { name: 'Epic', realTimeScheduling: true },
  { name: 'athenahealth', realTimeScheduling: true },
  { name: 'Oracle Health', realTimeScheduling: true },
  { name: 'ModMed', realTimeScheduling: true },
  { name: 'Greenway Health', realTimeScheduling: true },
  { name: 'eClinicalWorks', realTimeScheduling: true },
  { name: 'NextGen', realTimeScheduling: true },
  { name: 'Veradigm', realTimeScheduling: true },
  { name: 'MEDITECH', realTimeScheduling: false },
  { name: 'AdvancedMD', realTimeScheduling: true },
  { name: 'Nextech', realTimeScheduling: true },
  { name: 'Compulink', realTimeScheduling: false },
  { name: 'Qualifacts', realTimeScheduling: true },
  { name: 'Unlimited Systems', realTimeScheduling: true },
];

const ENTERPRISE_TEAM = {
  name: 'Avery Coleman',
  title: 'Enterprise Patient Access Strategist',
  email: 'acoleman@relatient.example',
  team: 'Health System Solutions',
};

const SPECIALIST_TEAMS = {
  'specialty-practice': {
    name: 'Jordan Blake',
    title: 'Specialty Practice Account Executive',
    email: 'jblake@relatient.example',
    team: 'Specialty Groups',
  },
  'medical-group': {
    name: 'Riley Nguyen',
    title: 'Medical Group Solutions Consultant',
    email: 'rnguyen@relatient.example',
    team: 'Medical Groups',
  },
  fqhc: {
    name: 'Casey Monroe',
    title: 'Community Health Partnerships Manager',
    email: 'cmonroe@relatient.example',
    team: 'FQHC Partnerships',
  },
  'call-center': {
    name: 'Taylor Brooks',
    title: 'Dash Voice AI Solutions Engineer',
    email: 'tbrooks@relatient.example',
    team: 'Contact Center Optimization',
  },
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Relatient Request a Demo (Dash) form:',
  '- Service: `app/services/verticals/b4da80fe.js`',
  '- Route: `app/routes/verticals/b4da80fe.js`',
  '- Page: `app/public/verticals/b4da80fe.html` (served at `/relatient` and `/relatient/demo-dash`)',
  '- Test: `tests/b4da80fe-demo-request.test.js`',
  '',
  'Default Hospital / Health System demo requests succeed but take ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `assessIntegrationReadiness` and `checkSchedulingConnector`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and connector order.',
  'Fix the sequential scheduling-connector checks with `Promise.all` while preserving result order.',
  'Run `npx jest tests/b4da80fe-demo-request.test.js --runInBand` and `npm run lint`.',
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
  if (typeof data.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    throw createValidationError('Please enter a valid work email address.', 'INVALID_EMAIL', requestId);
  }

  if (!data.firstName || !data.lastName || !data.organization) {
    throw createValidationError(
      'Please enter your first name, last name and organization.',
      'CONTACT_DETAILS_REQUIRED',
      requestId,
    );
  }

  if (data.phone && data.phone.replace(/\D/g, '').length < 10) {
    throw createValidationError('Please enter a valid phone number.', 'INVALID_PHONE', requestId);
  }

  if (!ORGANIZATION_TYPES.some(({ id }) => id === data.organizationType)) {
    throw createValidationError('Please select your organization type.', 'INVALID_ORGANIZATION_TYPE', requestId);
  }

  if (!PRIMARY_EHRS.some(({ id }) => id === data.primaryEhr)) {
    throw createValidationError('Please select your primary EHR / PM system.', 'INVALID_PRIMARY_EHR', requestId);
  }
}

async function checkSchedulingConnector(connector) {
  const [min, max] = CONNECTOR_CHECK_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  return connector.realTimeScheduling;
}

async function assessIntegrationReadiness(organizationType) {
  if (organizationType !== 'health-system') {
    const specialist = SPECIALIST_TEAMS[organizationType];
    const [min, max] = CONNECTOR_CHECK_POLICY.latencyMs;
    await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
    return {
      team: specialist,
      readiness: [],
      connectorsChecked: 1,
    };
  }

  const readiness = [];
  for (const connector of SCHEDULING_CONNECTORS) {
    readiness.push({
      connector: connector.name,
      realTimeScheduling: await checkSchedulingConnector(connector),
    });
  }

  return {
    team: ENTERPRISE_TEAM,
    readiness,
    connectorsChecked: SCHEDULING_CONNECTORS.length,
  };
}

async function routeDemoRequest(demoRequest) {
  return assessIntegrationReadiness(demoRequest.organizationType);
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, connectorsChecked, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      organizationType: data.organizationType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      connectorsChecked,
    },
  });

  const alertKey = latencyAlertKey('b4da80fe', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Relatient demo request latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/b4da80fe.js — assessIntegrationReadiness',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Relatient Request a Demo',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: 'b4da80fe',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'organization_type', value: data.organizationType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      connectorsChecked,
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
    logger.error('Failed to create Devin session for Relatient demo request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitDemoRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `REL-DASH-${uuidv4().slice(0, 6).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    email: String(requestData.email || '').trim(),
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    organization: String(requestData.organization || '').trim(),
    jobTitle: String(requestData.jobTitle || '').trim(),
    phone: String(requestData.phone || '').trim(),
    locations: String(requestData.locations || '').trim(),
    organizationType: requestData.organizationType === undefined ? 'health-system' : requestData.organizationType,
    primaryEhr: requestData.primaryEhr === undefined ? 'epic' : requestData.primaryEhr,
  };

  validateDemoRequest(normalized, requestId);

  logger.info('Routing Relatient Dash demo request', {
    requestId,
    organizationType: normalized.organizationType,
    primaryEhr: normalized.primaryEhr,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await routeDemoRequest(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('demo_request.success', {
    route: ROUTE,
    organizationType: normalized.organizationType,
  });
  recordTiming('demo_request.latency', durationMs, { route: ROUTE });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('demo_request.latency_budget_breach', {
      route: ROUTE,
      organizationType: normalized.organizationType,
    });
    logger.warn('Relatient demo request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      connectorsChecked: routing.connectorsChecked,
      organizationType: normalized.organizationType,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      connectorsChecked: routing.connectorsChecked,
      data: normalized,
    }));
  }

  const organizationType = ORGANIZATION_TYPES.find(({ id }) => id === normalized.organizationType);
  const primaryEhr = PRIMARY_EHRS.find(({ id }) => id === normalized.primaryEhr);
  const readyConnectors = routing.readiness.filter(({ realTimeScheduling }) => realTimeScheduling).length;

  return {
    success: true,
    requestId,
    request: {
      id: requestId,
      status: 'submitted',
      organizationType: normalized.organizationType,
      organizationTypeLabel: organizationType.label,
      primaryEhr: normalized.primaryEhr,
      primaryEhrLabel: primaryEhr.label,
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        organization: normalized.organization,
        jobTitle: normalized.jobTitle,
        phone: normalized.phone,
      },
      routedTo: {
        team: routing.team.team,
        name: routing.team.name,
        title: routing.team.title,
        email: routing.team.email,
      },
      integrationReadiness: routing.readiness,
      readyConnectors,
      nextStep: `Thanks, ${normalized.firstName}! ${routing.team.name} from our ${routing.team.team} team will reach out within 1 business day to schedule your personalized Dash demo.`,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      connectorsChecked: routing.connectorsChecked,
    },
  };
}

module.exports = {
  submitDemoRequest,
  checkSchedulingConnector,
  assessIntegrationReadiness,
  routeDemoRequest,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  CONNECTOR_CHECK_POLICY,
  ORGANIZATION_TYPES,
  PRIMARY_EHRS,
  PREFILL,
  SCHEDULING_CONNECTORS,
  SPECIALIST_TEAMS,
  ENTERPRISE_TEAM,
  REMEDIATION_DIRECTIVE,
};
