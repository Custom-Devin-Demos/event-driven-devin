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

const SLACK_MEMBER_ID = process.env.LOGICBROKER_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-59688140-talk-to-sales';
const ROUTE = '/api/59688140/sales-requests';

const LATENCY_SLO = { budgetMs: 3000 };
const CONNECTOR_CHECK_POLICY = { latencyMs: [450, 550] };

const BUSINESS_MODELS = [
  { id: 'retailer', label: "I'm a retailer" },
  { id: 'supplier', label: "I'm a supplier" },
  { id: 'distributor', label: "I'm a distributor" },
  { id: 'agentic', label: 'Agentic commerce / AI storefront' },
  { id: 'other', label: 'Something else' },
];

const PREFILL = {
  firstName: 'Avery',
  lastName: 'Collins',
  email: 'avery.collins@northwindhome.example',
  phone: '(646) 555-0187',
  company: 'Northwind Home Goods',
  businessModel: 'retailer',
  message: 'We want to launch a dropship program with 150 suppliers and route orders across our 3PL network before peak season.',
};

const COMMERCE_CONNECTORS = [
  { name: 'Shopify Plus', supported: true },
  { name: 'Salesforce Commerce Cloud', supported: true },
  { name: 'Adobe Commerce', supported: true },
  { name: 'NetSuite', supported: true },
  { name: 'SAP S/4HANA', supported: true },
  { name: 'Microsoft Dynamics 365', supported: true },
  { name: 'Oracle Retail', supported: true },
  { name: 'Amazon Vendor Central', supported: true },
  { name: 'Walmart Marketplace', supported: true },
  { name: 'Target Plus', supported: false },
  { name: 'Mirakl', supported: true },
  { name: 'ChannelAdvisor', supported: true },
  { name: 'SPS Commerce EDI', supported: false },
  { name: 'SFTP/CSV', supported: true },
];

const RETAILER_TEAM = {
  name: 'Morgan Hale',
  title: 'Enterprise Account Executive, Retail',
  email: 'mhale@logicbroker.example',
  team: 'Retail Solutions',
};

const SPECIALIST_TEAMS = {
  supplier: {
    name: 'Jordan Kim',
    title: 'Supplier Network Manager',
    email: 'jkim@logicbroker.example',
    team: 'Supplier Network',
  },
  distributor: {
    name: 'Taylor Brooks',
    title: 'Distributor Solutions Consultant',
    email: 'tbrooks@logicbroker.example',
    team: 'Distributor Solutions',
  },
  agentic: {
    name: 'Casey Morgan',
    title: 'Agentic Commerce Strategist',
    email: 'cmorgan@logicbroker.example',
    team: 'Agentic Commerce',
  },
  other: {
    name: 'Riley Chen',
    title: 'Commerce Solutions Advisor',
    email: 'rchen@logicbroker.example',
    team: 'Commerce Solutions',
  },
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Logicbroker Talk to Sales request:',
  '- Service: `app/services/verticals/59688140.js`',
  '- Route: `app/routes/verticals/59688140.js`',
  '- Page: `app/public/verticals/59688140.html` (served at `/logicbroker-com` and `/logicbroker/talk-to-sales`)',
  '- Test: `tests/59688140-sales-request.test.js`',
  '',
  'Default retailer requests succeed but take ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `assessConnectorCoverage` and `checkConnectorReadiness`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and connector order.',
  'Fix the sequential connector-readiness checks with `Promise.all` while preserving result order.',
  'Run `npx jest tests/59688140-sales-request.test.js --runInBand` and `npm run lint`.',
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

function validateSalesRequest(data, requestId) {
  if (!data.firstName || !data.lastName) {
    throw createValidationError(
      'Enter your first name and last name.',
      'CONTACT_DETAILS_REQUIRED',
      requestId,
    );
  }

  if (typeof data.email !== 'string' || data.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    throw createValidationError('Enter a valid work email address.', 'INVALID_EMAIL', requestId);
  }

  if (data.phone && data.phone.replace(/\D/g, '').length < 10) {
    throw createValidationError('Enter a valid phone number.', 'INVALID_PHONE', requestId);
  }

  if (!BUSINESS_MODELS.some(({ id }) => id === data.businessModel)) {
    throw createValidationError('Select your business model.', 'INVALID_BUSINESS_MODEL', requestId);
  }
}

async function checkConnectorReadiness(connector) {
  const [min, max] = CONNECTOR_CHECK_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  return connector.supported;
}

async function assessConnectorCoverage(businessModel) {
  if (businessModel !== 'retailer') {
    const specialist = SPECIALIST_TEAMS[businessModel];
    const [min, max] = CONNECTOR_CHECK_POLICY.latencyMs;
    await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
    return {
      team: specialist,
      coverage: [],
      connectorsChecked: 1,
    };
  }

  const coverage = [];
  for (const connector of COMMERCE_CONNECTORS) {
    coverage.push({
      connector: connector.name,
      supported: await checkConnectorReadiness(connector),
    });
  }

  return {
    team: RETAILER_TEAM,
    coverage,
    connectorsChecked: COMMERCE_CONNECTORS.length,
  };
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
      businessModel: data.businessModel,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      connectorsChecked,
    },
  });

  const alertKey = latencyAlertKey('59688140', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Logicbroker Talk to Sales latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/59688140.js — assessConnectorCoverage',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Logicbroker Talk to Sales',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '59688140',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'business_model', value: data.businessModel },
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
    logger.error('Failed to create Devin session for Logicbroker sales request latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function submitSalesRequest(data = {}) {
  const startTime = Date.now();
  const requestId = `LB-TTS-${uuidv4().slice(0, 6).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    firstName: String(requestData.firstName || '').trim(),
    lastName: String(requestData.lastName || '').trim(),
    email: String(requestData.email || '').trim(),
    phone: String(requestData.phone || '').trim(),
    company: String(requestData.company || '').trim(),
    businessModel: requestData.businessModel === undefined ? 'retailer' : requestData.businessModel,
  };

  validateSalesRequest(normalized, requestId);

  logger.info('Routing Logicbroker Talk to Sales request', {
    requestId,
    businessModel: normalized.businessModel,
    service: SERVICE,
    route: ROUTE,
  });

  const routing = await assessConnectorCoverage(normalized.businessModel);
  const durationMs = Date.now() - startTime;

  incrementMetric('sales_request.success', {
    route: ROUTE,
    businessModel: normalized.businessModel,
  });
  recordTiming('sales_request.latency', durationMs, { route: ROUTE });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('sales_request.latency_budget_breach', {
      route: ROUTE,
      businessModel: normalized.businessModel,
    });
    logger.warn('Logicbroker sales request exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      connectorsChecked: routing.connectorsChecked,
      businessModel: normalized.businessModel,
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

  const businessModel = BUSINESS_MODELS.find(({ id }) => id === normalized.businessModel);
  const supportedConnectors = routing.coverage.filter(({ supported }) => supported).length;

  return {
    success: true,
    requestId,
    request: {
      id: requestId,
      status: 'submitted',
      businessModel: normalized.businessModel,
      businessModelLabel: businessModel.label,
      contact: {
        name: `${normalized.firstName} ${normalized.lastName}`,
        email: normalized.email,
        company: normalized.company,
        phone: normalized.phone,
      },
      routedTo: {
        team: routing.team.team,
        name: routing.team.name,
        title: routing.team.title,
        email: routing.team.email,
      },
      connectorCoverage: routing.coverage,
      supportedConnectors,
      nextStep: `Thanks, ${normalized.firstName}! ${routing.team.name} from our ${routing.team.team} team will reach out within 1 business day.`,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      connectorsChecked: routing.connectorsChecked,
    },
  };
}

module.exports = {
  submitSalesRequest,
  checkConnectorReadiness,
  assessConnectorCoverage,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  CONNECTOR_CHECK_POLICY,
  BUSINESS_MODELS,
  PREFILL,
  COMMERCE_CONNECTORS,
  SPECIALIST_TEAMS,
  RETAILER_TEAM,
  REMEDIATION_DIRECTIVE,
};
