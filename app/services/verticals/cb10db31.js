/* global setImmediate */

const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { getCustomerConfig } = require('../../../config/customers');
const { createSessionAndAlert } = require('../devin-session');
const { declareDatadogIncident } = require('../datadog-incidents');
const { createLinearIssue, addLinearComment } = require('../linear');
const { postLinearIssueLink } = require('../slack');
const {
  claimLatencyAlert,
  latencyAlertKey,
  releaseLatencyAlert,
  startedInvestigation,
} = require('../latency-alert-cooldown');

const SLUG = 'cb10db31';
const SERVICE = `customer-${SLUG}-application-steps`;
const ROUTE = `/api/${SLUG}/application/steps`;
const LINEAR_TEAM_ID = process.env.LINEAR_TEAM_ID_CB10DB31
  || process.env.LINEAR_TEAM_ID_B25C3F24
  || '3c9f0e1e-54da-442d-8949-a62489060822';
const LINEAR_ASSIGNEE_ID = process.env.LINEAR_ASSIGNEE_ID_CB10DB31
  || process.env.LINEAR_ASSIGNEE_ID_B25C3F24
  || '4d616028-0c12-4ad9-b117-0661170e857e';
const LINEAR_STATE_IN_PROGRESS_ID = process.env.LINEAR_STATE_IN_PROGRESS_CB10DB31
  || process.env.LINEAR_STATE_IN_PROGRESS_B25C3F24
  || '99c9b96f-39b3-4a09-9112-53c054f3dbab';
const LINEAR_STATE_IN_REVIEW_ID = process.env.LINEAR_STATE_IN_REVIEW_CB10DB31
  || process.env.LINEAR_STATE_IN_REVIEW_B25C3F24
  || 'd79ea314-a400-4382-9140-d4861fb4e30f';

// Application step page-load objective: p95 under 1 second.
const LATENCY_SLO = { p95BudgetMs: 1000, windowSize: 50 };
// Simulated round trip to one loan program's guideline service.
const GUIDELINE_LOOKUP_POLICY = { latencyMs: [470, 530] };

const LOAN_PROGRAMS = [
  {
    id: 'conventional', name: 'Conventional', occupancies: ['primary', 'second-home', 'investment'], propertyTypes: ['single-family', 'condo', 'multi-family'], goals: ['buy', 'refinance', 'cash-out'],
  },
  {
    id: 'fha', name: 'FHA', occupancies: ['primary'], propertyTypes: ['single-family', 'condo', 'multi-family'], goals: ['buy', 'refinance', 'cash-out'],
  },
  {
    id: 'va', name: 'VA', occupancies: ['primary'], propertyTypes: ['single-family', 'condo', 'multi-family'], goals: ['buy', 'refinance', 'cash-out'],
  },
  {
    id: 'usda', name: 'USDA', occupancies: ['primary'], propertyTypes: ['single-family'], goals: ['buy', 'refinance'],
  },
  {
    id: 'jumbo', name: 'Jumbo', occupancies: ['primary', 'second-home'], propertyTypes: ['single-family', 'condo'], goals: ['buy', 'refinance', 'cash-out'],
  },
  {
    id: 'one-percent-down', name: '1% Down Payment Program', occupancies: ['primary'], propertyTypes: ['single-family', 'condo'], goals: ['buy'],
  },
];

const STATES = [
  'Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'District of Columbia', 'Florida',
  'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts',
  'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey', 'New Mexico',
  'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina',
  'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming',
];

const GOALS = [
  { id: 'buy', label: 'Buy a Home', icon: 'house' },
  { id: 'refinance', label: 'Refinance', icon: 'trend' },
  { id: 'cash-out', label: 'Get Cash Out Of My Home', icon: 'moneybag' },
  { id: 'contact', label: 'Contact Me', icon: 'chat' },
];

const PROPERTY_TYPES = [
  { id: 'single-family', label: 'Single Family Home', icon: 'house' },
  { id: 'condo', label: 'Condominium', icon: 'condo' },
  { id: 'multi-family', label: 'Multi-Family', icon: 'multi' },
];

const OCCUPANCIES = [
  { id: 'primary', label: 'Primary Residence', icon: 'mailbox' },
  { id: 'second-home', label: 'Second Home', icon: 'palm' },
  { id: 'investment', label: 'Investment Property', icon: 'forrent' },
];

const BUY_TIMELINES = [
  { id: 'contract', label: 'I have a contract for a house' },
  { id: 'offer-pending', label: 'Offer pending / Found a house' },
  { id: '30-days', label: 'I am buying within 30 days' },
  { id: '6-months', label: 'I am buying within 6 months' },
  { id: 'researching', label: 'I am researching options' },
];

const OTHER_TIMELINES = [
  { id: 'asap', label: 'As soon as possible' },
  { id: '30-days', label: 'Within 30 days' },
  { id: '6-months', label: 'Within 6 months' },
  { id: 'researching', label: 'I am researching options' },
];

const TOTAL_STEPS = 5;

const recentDurations = [];

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'Homebuyers starting a Union Home Mortgage application wait ~3 s for every step of the "Buy a Home" questionnaire to load (spinner between each question) — far over the 1 s p95 page-load objective.',
  `- Service: \`app/services/verticals/${SLUG}.js\``,
  `- Route: \`app/routes/verticals/${SLUG}.js\``,
  `- Page: \`app/public/verticals/${SLUG}.html\` (served at \`/unionhome\`)`,
  '',
  'Before changing code, pull the runtime evidence through your MCP integrations:',
  `- Sentry MCP: find the latest \`ApplicationStepLatencyBudgetExceeded\` issue for service \`${SERVICE}\` and read its tags (\`step\`, \`programs_checked\`, \`duration_ms\`, \`p95_ms\`).`,
  '- Datadog MCP: query `demo.uhm_application.step_load_latency` (p95) and `demo.uhm_application.step_budget_breach`, and the SEV-2 incident "Union Home Mortgage application step load p95 over budget".',
  '',
  'Find the root cause in the step load path (`loadProgramGuidelines` / `fetchProgramGuidelines`). Keep the simulated per-program latency, the latency objective and breach alert, the response shape and the order of `programs.checked`.',
  `Add regression coverage in \`tests/${SLUG}-application-steps.test.js\` proving each step loads well under the 1 s budget, and resolve the Datadog incident in the PR description.`,
  '',
  'Open a pull request against `main` with the fix. Do not merge it.',
].join('\n');

function buildRemediationDirective(issue) {
  if (!issue) return REMEDIATION_DIRECTIVE;
  return [
    REMEDIATION_DIRECTIVE,
    '',
    `*Linear ticket:* ${issue.identifier} — ${issue.url}`,
    'The ticket is created in In Progress, and the app comments your session link on it and posts the ticket link in the Slack alert thread. If the ticket is not In Progress or your session link is missing, do only that missing update yourself first.',
    `- As soon as your PR is open: comment on the ticket with the PR URL (Linear MCP \`create_comment\` / or the GraphQL API with \`LINEAR_API_KEY\`), add the PR link to the ticket, and move the ticket to the "In Review" state (id '${LINEAR_STATE_IN_REVIEW_ID}').`,
    '- Do NOT move the ticket to Done. The reviewer moves it to Done after approving and merging the PR.',
  ].join('\n');
}

function httpError(name, message, code, statusCode) {
  const error = new Error(message);
  error.name = name;
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function getConfig() {
  return {
    phone: '1-877-846-4968',
    totalSteps: TOTAL_STEPS,
    latency: { p95BudgetMs: LATENCY_SLO.p95BudgetMs },
  };
}

function percentile(values, pct) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((pct / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

function recordDuration(durationMs) {
  recentDurations.push(durationMs);
  if (recentDurations.length > LATENCY_SLO.windowSize) recentDurations.shift();
  return percentile(recentDurations, 95);
}

function resetLatencyWindow() {
  recentDurations.length = 0;
}

function pick(list, id) {
  return list.some((item) => item.id === id) ? id : undefined;
}

function normalizeAnswers(raw = {}) {
  const answers = raw && typeof raw === 'object' ? raw : {};
  return {
    goal: pick(GOALS, answers.goal),
    propertyType: pick(PROPERTY_TYPES, answers.propertyType),
    state: STATES.includes(answers.state) ? answers.state : undefined,
    occupancy: pick(OCCUPANCIES, answers.occupancy),
    timeline: pick([...BUY_TIMELINES, ...OTHER_TIMELINES], answers.timeline),
  };
}

function isEligible(program, answers) {
  if (answers.goal && answers.goal !== 'contact' && !program.goals.includes(answers.goal)) return false;
  if (answers.propertyType && !program.propertyTypes.includes(answers.propertyType)) return false;
  if (answers.occupancy && !program.occupancies.includes(answers.occupancy)) return false;
  return true;
}

async function fetchProgramGuidelines(program, answers) {
  const [min, max] = GUIDELINE_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return { programId: program.id, name: program.name, eligible: isEligible(program, answers) };
}

async function loadProgramGuidelines(answers) {
  const checked = [];
  for (const program of LOAN_PROGRAMS) {
    checked.push(await fetchProgramGuidelines(program, answers));
  }
  return {
    checked,
    eligible: checked.filter((program) => program.eligible).map((program) => program.name),
    programsChecked: checked.length,
  };
}

function stepContent(step, answers) {
  switch (step) {
    case 1:
      return { questions: [{ id: 'goal', type: 'choice', title: 'Welcome, how can we assist you on your journey?', options: GOALS }] };
    case 2:
      return {
        questions: [
          { id: 'propertyType', type: 'choice', title: 'What type of property is it?', options: PROPERTY_TYPES },
          { id: 'state', type: 'select', title: 'Which state is the property located in?', placeholder: 'Select a state...', options: STATES },
        ],
        next: true,
      };
    case 3:
      return { questions: [{ id: 'occupancy', type: 'choice', title: 'How will the property be used?', options: OCCUPANCIES }] };
    case 4:
      return answers.goal === 'buy'
        ? { questions: [{ id: 'timeline', type: 'choice', title: 'Where are you in your home buying journey?', options: BUY_TIMELINES }] }
        : { questions: [{ id: 'timeline', type: 'choice', title: 'When are you looking to get started?', options: OTHER_TIMELINES }] };
    default:
      return {
        questions: [{
          id: 'contact',
          type: 'contact',
          title: 'How can a loan officer reach you?',
          fields: [
            { id: 'firstName', label: 'First Name' },
            { id: 'lastName', label: 'Last Name' },
            { id: 'email', label: 'Email Address', type: 'email' },
            { id: 'phone', label: 'Phone Number', type: 'tel' },
          ],
        }],
        submit: true,
      };
  }
}

function validateStep(data) {
  const step = parseInt(data.step, 10);
  if (!Number.isInteger(step) || step < 1 || step > TOTAL_STEPS) {
    throw httpError('ValidationError', `Unknown application step: ${data.step}`, 'UNKNOWN_STEP', 400);
  }
  return step;
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, p95Ms, step, programs, data,
  } = context;
  const budgetMs = LATENCY_SLO.p95BudgetMs;
  const error = new Error(`POST ${ROUTE} p95 ${p95Ms}ms (budget ${budgetMs}ms); last request ${durationMs}ms`);
  error.name = 'ApplicationStepLatencyBudgetExceeded';
  const tags = {
    route: ROUTE,
    service: SERVICE,
    step: String(step),
    programs_checked: String(programs.programsChecked),
    duration_ms: String(durationMs),
    p95_ms: String(p95Ms),
  };

  Sentry.captureException(error, {
    level: 'warning',
    tags: { ...tags, alert_path: 'instant' },
    extra: { requestId, durationMs, p95Ms, budgetMs, applicationId: data.applicationId },
  });

  const alertKey = latencyAlertKey(SLUG, data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Union Home Mortgage application step latency alert suppressed by cooldown', { requestId, durationMs, p95Ms });
    return null;
  }

  declareDatadogIncident({
    title: 'Union Home Mortgage application step load p95 over budget',
    summary: `Application step load p95 is ${p95Ms}ms against a ${budgetMs}ms objective (last request ${durationMs}ms). Homebuyers see a spinner for ~3 s between every question of the Buy a Home application.`,
    runRef: requestId,
    service: SERVICE,
    triggeredBy: data.devinEmail || 'unionhome-application-steps',
    repoUrl: 'https://github.com/COG-GTM/event-driven-devin',
    severity: 'SEV-2',
  }).catch((err) => logger.warn('Failed to declare Datadog incident for Union Home Mortgage application steps', { error: err.message, requestId }));

  return (async () => {
    let issue = null;
    try {
      issue = await createLinearIssue({
        title: `[Union Home Mortgage] Application step load p95 ${(p95Ms / 1000).toFixed(1)}s — over the ${budgetMs}ms budget`,
        description: [
          'Homebuyers click Buy a Home → Get Started and wait ~3 s on a spinner before every step of the application loads.',
          '',
          `- Service: \`${SERVICE}\``,
          `- Route: \`POST ${ROUTE}\``,
          `- Step: ${step} of ${TOTAL_STEPS}`,
          `- Last request: ${durationMs}ms · p95: ${p95Ms}ms · objective: ${budgetMs}ms`,
          `- Request: \`${requestId}\``,
          '',
          `Repository: https://github.com/COG-GTM/event-driven-devin (\`app/services/verticals/${SLUG}.js\`).`,
          'Sentry has the `ApplicationStepLatencyBudgetExceeded` event; Datadog has a SEV-2 incident "Union Home Mortgage application step load p95 over budget".',
        ].join('\n'),
        teamId: LINEAR_TEAM_ID,
        assigneeId: LINEAR_ASSIGNEE_ID,
        priority: 2,
        stateId: LINEAR_STATE_IN_PROGRESS_ID,
      });
    } catch (err) {
      logger.warn('Failed to create Linear issue for Union Home Mortgage application steps', { error: err.message, requestId });
    }

    let outcome = null;
    try {
      outcome = await createSessionAndAlert({
        issueTitle: `${error.name}: ${error.message}`,
        issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
        culprit: `app/services/verticals/${SLUG}.js — loadProgramGuidelines`,
        errorType: error.name,
        errorValue: error.message,
        devinUserId: data.devinUserId,
        devinEmail: data.devinEmail,
        devinOrgId: data.devinOrgId,
        service: SERVICE,
        verticalLabel: 'Union Home Mortgage — Buy a Home application',
        promptAppendix: buildRemediationDirective(issue),
        customer: SLUG,
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
        extra: { requestId, durationMs, p95Ms, budgetMs },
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
        skipVulnerablePr: true,
      });
    } catch (err) {
      logger.error('Failed to alert and start Devin for Union Home Mortgage application step latency', { error: err.message, requestId });
    }
    if (!startedInvestigation(outcome)) releaseLatencyAlert(alertKey, claim);

    if (issue && outcome && outcome.threadTs) {
      await postLinearIssueLink(outcome.threadTs, issue, getCustomerConfig(SLUG).slackChannelId || undefined)
        .catch((err) => logger.warn('Failed to post Linear issue link to Slack alert thread', { error: err.message, requestId }));
    }
    if (issue && outcome && outcome.session) {
      await addLinearComment({
        issueId: issue.id,
        body: [
          `Devin picked this up: ${outcome.session.url}`,
          '',
          'The PR link will be posted here and the ticket moved to **In Review** once the fix is ready.',
        ].join('\n'),
      }).catch((err) => logger.warn('Failed to comment Devin session on Linear issue', { error: err.message, requestId }));
    }
    return { issue, outcome };
  })().catch((err) => {
    releaseLatencyAlert(alertKey, claim);
    logger.warn('Union Home Mortgage application step incident follow-up failed', { error: err.message, requestId });
    return null;
  });
}

async function loadStep(data = {}, { alerts = true } = {}) {
  const startTime = Date.now();
  const requestId = `UHM-STEP-${uuidv4().slice(0, 6).toUpperCase()}`;
  const step = validateStep(data || {});
  const answers = normalizeAnswers(data.answers);
  const applicationId = typeof data.applicationId === 'string' && data.applicationId ? data.applicationId : `app-${uuidv4()}`;
  const metricTags = { route: ROUTE, step: String(step) };

  const programs = await loadProgramGuidelines(answers);

  const durationMs = Date.now() - startTime;
  const p95Ms = recordDuration(durationMs);
  incrementMetric('uhm_application.step_load_success', metricTags);
  recordTiming('uhm_application.step_load_latency', durationMs, metricTags);

  const overBudget = p95Ms > LATENCY_SLO.p95BudgetMs;
  if (overBudget) {
    incrementMetric('uhm_application.step_budget_breach', metricTags);
    logger.warn('Union Home Mortgage application step load p95 over latency budget', {
      requestId, step, durationMs, p95Ms, budgetMs: LATENCY_SLO.p95BudgetMs, programsChecked: programs.programsChecked, service: SERVICE,
    });
    if (alerts) {
      setImmediate(() => reportLatencyBreach({
        requestId, durationMs, p95Ms, step, programs, data: { ...data, applicationId },
      }));
    }
  }

  return {
    success: true,
    requestId,
    applicationId,
    step,
    totalSteps: TOTAL_STEPS,
    ...stepContent(step, answers),
    programs: { checked: programs.checked, eligible: programs.eligible, programsChecked: programs.programsChecked },
    timing: { totalMs: durationMs, p95Ms, p95BudgetMs: LATENCY_SLO.p95BudgetMs },
  };
}

function submitApplication(data = {}) {
  const contact = data.contact && typeof data.contact === 'object' ? data.contact : {};
  const firstName = String(contact.firstName || '').trim();
  const lastName = String(contact.lastName || '').trim();
  const email = String(contact.email || '').trim();
  const phone = String(contact.phone || '').replace(/\D/g, '');
  if (!firstName || !lastName) throw httpError('ValidationError', 'Please enter your first and last name.', 'NAME_REQUIRED', 400);
  if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) throw httpError('ValidationError', 'Please enter a valid email address.', 'EMAIL_INVALID', 400);
  if (phone.length !== 10) throw httpError('ValidationError', 'Please enter a 10-digit phone number.', 'PHONE_INVALID', 400);
  const answers = normalizeAnswers(data.answers);
  return {
    success: true,
    referenceId: `UHM-${uuidv4().slice(0, 8).toUpperCase()}`,
    firstName,
    eligiblePrograms: LOAN_PROGRAMS.filter((program) => isEligible(program, answers)).map((program) => program.name),
  };
}

module.exports = {
  SLUG,
  SERVICE,
  ROUTE,
  LOAN_PROGRAMS,
  STATES,
  LATENCY_SLO,
  GUIDELINE_LOOKUP_POLICY,
  TOTAL_STEPS,
  REMEDIATION_DIRECTIVE,
  LINEAR_STATE_IN_PROGRESS_ID,
  LINEAR_STATE_IN_REVIEW_ID,
  getConfig,
  loadStep,
  submitApplication,
  fetchProgramGuidelines,
  loadProgramGuidelines,
  percentile,
  resetLatencyWindow,
  buildRemediationDirective,
  reportLatencyBreach,
};
