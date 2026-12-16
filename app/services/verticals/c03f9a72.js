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

const SLACK_MEMBER_ID = process.env.MANIFEST_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-c03f9a72-intake';
const ROUTE = '/api/c03f9a72/inquiries';

const LATENCY_SLO = { budgetMs: 3000 };
const DESK_LOOKUP_POLICY = { latencyMs: [450, 550] };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLE_OPTIONS = [
  { id: 'attorney', label: 'Attorney' },
  { id: 'candidate', label: 'Candidate' },
  { id: 'other', label: 'Other' },
];

// Intake desks in triage order. "Other" inquiries are checked against every
// desk; attorneys and candidates go straight to their dedicated desk.
const INTAKE_DESKS = [
  { id: 'general-intake', label: 'General Intake', team: 'Client Intake — New York', responseHours: 4, accepting: true },
  { id: 'individual-immigration', label: 'Individual Immigration', team: 'Manifest Law — Individual Practice', responseHours: 5, accepting: true },
  { id: 'corporate-immigration', label: 'Corporate Immigration', team: 'Manifest Law — Corporate Practice', responseHours: 5, accepting: true },
  { id: 'client-portal', label: 'Individual Client Portal', team: 'Product Support', responseHours: 3, accepting: true },
  { id: 'manager-portal', label: 'Immigration Manager Portal', team: 'Enterprise Success', responseHours: 4, accepting: true },
  { id: 'ai-drafter', label: 'AI Drafter', team: 'Platform Partnerships', responseHours: 8, accepting: false },
  { id: 'ai-case-evaluation', label: 'AI Case Evaluation', team: 'Platform Partnerships', responseHours: 8, accepting: false },
  { id: 'billing', label: 'Billing & Collections', team: 'Centralized Back Office', responseHours: 6, accepting: true },
  { id: 'data-privacy', label: 'Data Privacy & Security', team: 'Trust & Compliance', responseHours: 12, accepting: true },
  { id: 'compliance', label: 'Compliance', team: 'Trust & Compliance', responseHours: 12, accepting: true },
  { id: 'communities', label: 'Our Communities', team: 'Community Programs', responseHours: 24, accepting: true },
  { id: 'press', label: 'Press', team: 'Communications', responseHours: 24, accepting: true },
  { id: 'attorney-network', label: 'Attorney Network', team: 'Lawyer Partnerships', responseHours: 4, accepting: true },
  { id: 'talent', label: 'Careers', team: 'Talent Acquisition', responseHours: 24, accepting: true },
];

const ROLE_DESKS = { attorney: 'attorney-network', candidate: 'talent' };

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Manifest OS "Take the first step." contact form:',
  '- Service: `app/services/verticals/c03f9a72.js`',
  '- Route: `app/routes/verticals/c03f9a72.js`',
  '- Page: `app/public/verticals/c03f9a72.html` (served at `/manifestos` and `/manifestos/form`)',
  '- Test: `tests/c03f9a72-inquiry-routing.test.js`',
  '',
  'The default "I am a: Other" inquiry succeeds but takes ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `routeInquiry` and `checkIntakeDesk`. Preserve the latency budget, breach alert, simulated per-desk latency, response shape, and desk triage order.',
  'Fix the sequential intake desk checks with `Promise.all` while preserving result order.',
  'Run `npx jest tests/c03f9a72-inquiry-routing.test.js --runInBand` and `npm run lint`.',
  'Verify the default "Other" inquiry returns in under 3 seconds.',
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

async function checkIntakeDesk(desk) {
  const [min, max] = DESK_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    id: desk.id,
    label: desk.label,
    team: desk.team,
    accepting: desk.accepting,
    responseHours: desk.responseHours,
  };
}

async function routeInquiry(role) {
  if (role !== 'other') {
    const desk = await checkIntakeDesk(INTAKE_DESKS.find(({ id }) => id === ROLE_DESKS[role]));
    return { desks: [desk], routedTo: desk, desksChecked: 1 };
  }

  const desks = [];
  for (const desk of INTAKE_DESKS) {
    desks.push(await checkIntakeDesk(desk));
  }
  return { desks, routedTo: desks.find(({ accepting }) => accepting), desksChecked: 14 };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, role, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      role,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      role,
    },
  });

  const alertKey = latencyAlertKey('c03f9a72', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Manifest OS inquiry latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/c03f9a72.js — routeInquiry',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Manifest OS Contact Form',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: 'c03f9a72',
    skipVulnerablePr: true,
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'role', value: role },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      role,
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
    logger.error('Failed to create Devin session for Manifest OS inquiry latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

function validateInquiry(data, requestId) {
  const role = data.role === undefined ? 'other' : data.role;
  if (typeof role !== 'string' || !ROLE_OPTIONS.some(({ id }) => id === role)) {
    throw createValidationError('Please tell us who you are: Attorney, Candidate or Other.', 'INVALID_ROLE', requestId);
  }
  const required = { fullName: 'Full Name', email: 'Email', phone: 'Phone Number' };
  const missing = Object.keys(required).filter((key) => typeof data[key] !== 'string' || !data[key].trim());
  if (missing.length) {
    throw createValidationError(`Please complete the required fields: ${missing.map((key) => required[key]).join(', ')}.`, 'MISSING_FIELDS', requestId);
  }
  if (data.email.length > 254 || !EMAIL_PATTERN.test(data.email.trim())) {
    throw createValidationError('Please enter a valid email address.', 'INVALID_EMAIL', requestId);
  }
  if (data.termsAccepted !== true) {
    throw createValidationError('Please agree to Manifest’s Terms and Privacy Policy.', 'TERMS_NOT_ACCEPTED', requestId);
  }
  return role;
}

async function submitInquiry(data = {}) {
  const startTime = Date.now();
  const requestId = `MOS-INQ-${uuidv4().slice(0, 6).toUpperCase()}`;
  const role = validateInquiry(data, requestId);

  const result = await routeInquiry(role);
  const durationMs = Date.now() - startTime;

  incrementMetric('inquiry_routing.success', { route: ROUTE, role });
  recordTiming('inquiry_routing.latency', durationMs, { route: ROUTE, role });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('inquiry_routing.latency_budget_breach', { route: ROUTE, role });
    logger.warn('Manifest OS inquiry routing exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      role,
      desksChecked: result.desksChecked,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      role,
      data,
    }));
  }

  return {
    success: true,
    requestId,
    inquiry: {
      role,
      roleLabel: ROLE_OPTIONS.find(({ id }) => id === role).label,
      fullName: data.fullName.trim(),
      marketingOptIn: data.marketingOptIn === true,
      routedTo: result.routedTo,
      desks: result.desks,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      desksChecked: result.desksChecked,
    },
  };
}

module.exports = {
  submitInquiry,
  routeInquiry,
  checkIntakeDesk,
  reportLatencyBreach,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  DESK_LOOKUP_POLICY,
  INTAKE_DESKS,
  ROLE_OPTIONS,
  REMEDIATION_DIRECTIVE,
};
