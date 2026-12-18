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

const SLACK_MEMBER_ID = process.env.RADICALAI_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-198526c6-partnership-inquiries';
const ROUTE = '/api/198526c6/partnership-inquiries';

const LATENCY_SLO = { budgetMs: 3000 };
const LAB_CAMPAIGN_POLICY = { latencyMs: [450, 550] };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const INDUSTRIES = [
  { id: 'aerospace-defense', label: 'Aerospace & defense' },
  { id: 'semiconductors', label: 'Semiconductors & electronics' },
  { id: 'energy', label: 'Energy & hydrogen' },
  { id: 'advanced-manufacturing', label: 'Advanced manufacturing' },
  { id: 'research', label: 'National lab / research institution' },
  { id: 'other', label: 'Other' },
];

// Candidate material families the self-driving lab can run a discovery campaign on.
const MATERIAL_FAMILIES = [
  { id: 'nb-refractory', label: 'Nb-based refractory alloys', industry: 'aerospace-defense', maxServiceTempC: 1500, campaignWeeks: 6 },
  { id: 'mo-refractory', label: 'Mo-based refractory alloys', industry: 'aerospace-defense', maxServiceTempC: 1650, campaignWeeks: 7 },
  { id: 'ta-w-refractory', label: 'Ta–W refractory alloys', industry: 'aerospace-defense', maxServiceTempC: 1900, campaignWeeks: 9 },
  { id: 'rhea', label: 'Refractory high-entropy alloys', industry: 'aerospace-defense', maxServiceTempC: 1700, campaignWeeks: 8 },
  { id: 'ni-superalloys', label: 'Ni-based superalloys', industry: 'aerospace-defense', maxServiceTempC: 1150, campaignWeeks: 5 },
  { id: 'co-superalloys', label: 'Co-based superalloys', industry: 'aerospace-defense', maxServiceTempC: 1100, campaignWeeks: 5 },
  { id: 'ti-aluminides', label: 'Titanium aluminides', industry: 'aerospace-defense', maxServiceTempC: 850, campaignWeeks: 4 },
  { id: 'cr-silicides', label: 'Cr–Si oxidation-resistant alloys', industry: 'aerospace-defense', maxServiceTempC: 1350, campaignWeeks: 6 },
  { id: 'uhtc', label: 'Ultra-high-temperature ceramics', industry: 'aerospace-defense', maxServiceTempC: 2400, campaignWeeks: 10 },
  { id: 'mo-si-b', label: 'Mo–Si–B composites', industry: 'aerospace-defense', maxServiceTempC: 1600, campaignWeeks: 8 },
  { id: 'fe-al-cr', label: 'Fe–Al–Cr alloys', industry: 'aerospace-defense', maxServiceTempC: 1250, campaignWeeks: 4 },
  { id: 'v-cr-ti', label: 'V–Cr–Ti alloys', industry: 'aerospace-defense', maxServiceTempC: 900, campaignWeeks: 5 },
  { id: 'hf-zr-carbides', label: 'Hf–Zr carbides', industry: 'aerospace-defense', maxServiceTempC: 2800, campaignWeeks: 11 },
  { id: 'ebc', label: 'Environmental barrier coatings', industry: 'aerospace-defense', maxServiceTempC: 1450, campaignWeeks: 6 },
];

const SINGLE_FAMILY_BY_INDUSTRY = {
  semiconductors: { id: 'interconnect-metals', label: 'Low-resistivity interconnect metals', industry: 'semiconductors', maxServiceTempC: 450, campaignWeeks: 5 },
  energy: { id: 'h2-membranes', label: 'Hydrogen purification membranes', industry: 'energy', maxServiceTempC: 600, campaignWeeks: 6 },
  'advanced-manufacturing': { id: 'am-alloys', label: 'Printable high-strength alloys', industry: 'advanced-manufacturing', maxServiceTempC: 700, campaignWeeks: 5 },
  research: { id: 'open-exploration', label: 'Open composition-space exploration', industry: 'research', maxServiceTempC: 1200, campaignWeeks: 8 },
  other: { id: 'scoping', label: 'Materials scoping campaign', industry: 'other', maxServiceTempC: 800, campaignWeeks: 4 },
};

const ROUTED_TEAMS = {
  'aerospace-defense': 'Aerospace & Defense Programs',
  semiconductors: 'Semiconductor Materials',
  energy: 'Energy Transition Partnerships',
  'advanced-manufacturing': 'Industrial Partnerships',
  research: 'Research Collaborations',
  other: 'Partnerships',
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the Radical AI "Partner with Radical" inquiry form:',
  '- Service: `app/services/verticals/198526c6.js`',
  '- Route: `app/routes/verticals/198526c6.js`',
  '- Page: `app/public/verticals/198526c6.html` (served at `/radical-ai` and `/radical-ai/partner`)',
  '- Test: `tests/198526c6-partnership-inquiries.test.js`',
  '',
  'The default "Aerospace & defense" partnership inquiry succeeds but takes ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `buildDiscoveryBrief` and `scopeLabCampaign`. Preserve the latency budget, breach alert, simulated per-family lab latency, response shape, and material family order.',
  'Fix the sequential lab campaign scoping with `Promise.all` while preserving result order.',
  'Run `npx jest tests/198526c6-partnership-inquiries.test.js --runInBand` and `npm run lint`.',
  'Verify the default Aerospace & defense inquiry returns in under 3 seconds.',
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

async function scopeLabCampaign(family) {
  const [min, max] = LAB_CAMPAIGN_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return {
    id: family.id,
    label: family.label,
    maxServiceTempC: family.maxServiceTempC,
    campaignWeeks: family.campaignWeeks,
    labSlotAvailable: true,
  };
}

async function buildDiscoveryBrief(industry) {
  let families;
  if (industry === 'aerospace-defense') {
    families = [];
    for (const family of MATERIAL_FAMILIES) families.push(await scopeLabCampaign(family));
  } else {
    families = [await scopeLabCampaign(SINGLE_FAMILY_BY_INDUSTRY[industry])];
  }

  const topCandidate = families.reduce((top, family) => (
    family.maxServiceTempC > top.maxServiceTempC ? family : top
  ));

  return {
    families,
    familiesScoped: families.length,
    topCandidate: {
      id: topCandidate.id,
      label: topCandidate.label,
      maxServiceTempC: topCandidate.maxServiceTempC,
    },
    estimatedWeeks: Math.max(...families.map((family) => family.campaignWeeks)),
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, industry, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      industry,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      industry,
    },
  });

  const alertKey = latencyAlertKey('198526c6', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Radical AI partnership inquiry latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/198526c6.js — buildDiscoveryBrief',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'Radical AI Partner with Radical',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '198526c6',
    skipVulnerablePr: true,
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'industry', value: industry },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      industry,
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
    logger.error('Failed to create Devin session for Radical AI partnership inquiry latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

function validateInquiry(data, requestId) {
  const industry = data.industry === undefined ? 'aerospace-defense' : data.industry;
  if (typeof industry !== 'string' || !INDUSTRIES.some(({ id }) => id === industry)) {
    throw createValidationError('Please choose a valid industry.', 'INVALID_INDUSTRY', requestId);
  }

  const required = {
    firstName: 'First name',
    lastName: 'Last name',
    email: 'Work email',
    organization: 'Organization',
    title: 'Title',
    performanceGoal: 'Material performance goal',
  };
  const missing = Object.keys(required).filter((key) => typeof data[key] !== 'string' || !data[key].trim());
  if (missing.length) {
    throw createValidationError(`Please complete the required fields: ${missing.map((key) => required[key]).join(', ')}.`, 'MISSING_FIELDS', requestId);
  }
  if (data.email.length > 254 || !EMAIL_PATTERN.test(data.email.trim())) {
    throw createValidationError('Please enter a valid work email address.', 'INVALID_EMAIL', requestId);
  }

  return industry;
}

async function submitPartnershipInquiry(data = {}) {
  const startTime = Date.now();
  const requestId = `RAD-${uuidv4().slice(0, 6).toUpperCase()}`;
  const industry = validateInquiry(data, requestId);
  const discoveryBrief = await buildDiscoveryBrief(industry);
  const durationMs = Date.now() - startTime;

  incrementMetric('partnership_inquiry.success', { route: ROUTE, industry });
  recordTiming('partnership_inquiry.latency', durationMs, { route: ROUTE, industry });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('partnership_inquiry.latency_budget_breach', { route: ROUTE, industry });
    logger.warn('Radical AI partnership inquiry exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      industry,
      familiesScoped: discoveryBrief.familiesScoped,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      industry,
      data,
    }));
  }

  return {
    success: true,
    requestId,
    inquiry: {
      firstName: data.firstName.trim(),
      lastName: data.lastName.trim(),
      title: data.title.trim(),
      organization: data.organization.trim(),
      industry,
      industryLabel: INDUSTRIES.find(({ id }) => id === industry).label,
      routedTeam: ROUTED_TEAMS[industry],
    },
    discoveryBrief,
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      familiesScoped: discoveryBrief.familiesScoped,
    },
  };
}

module.exports = {
  submitPartnershipInquiry,
  buildDiscoveryBrief,
  scopeLabCampaign,
  reportLatencyBreach,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  LAB_CAMPAIGN_POLICY,
  INDUSTRIES,
  MATERIAL_FAMILIES,
  SINGLE_FAMILY_BY_INDUSTRY,
  ROUTED_TEAMS,
  REMEDIATION_DIRECTIVE,
};
