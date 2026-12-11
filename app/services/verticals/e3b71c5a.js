const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { PLANS, quotePlans } = require('./e3b71c5a-plans');
const { STATES, validateDeliveryAddress } = require('./e3b71c5a-address');

const CUSTOMER = 'e3b71c5a';
const SERVICE = 'e3b71c5a-api';
const REVIEW_ROUTE = '/api/e3b71c5a/v1/review-options';
const REFILL_ROUTE = '/api/e3b71c5a/v1/refill';
const QM_SKILL = 'quantum-metric-health-triage';
const QM_DASHBOARD_URL = 'https://health.quantummetric.com/#/dashboard/1b5b5d98-b11e-4188-af50-f5687fb27972?teamID=2a425e88-72ce-4767-9f2d-d46e2e6c119b';

// Snapshot of the Quantum Metric `health` demo subscription (Quantum Metric's synthetic "Quinn & Murray" demo traffic), 4-10 Dec 2026 UTC.
// The alert is posted by this app, not by Quantum Metric; the responder re-queries QM for current numbers.
const QM_SIGNAL = {
  event: 'API 500 Error on /api/v1/review-options',
  segment: 'Shop Plans · Review Plan Options',
  affectedSessions: '4,792',
  window: '4–10 Dec 2026 snapshot, QM health demo data',
  rageClicks: '8,732',
  rageClickTarget: 'Next Step',
  conversionDrop: '7.2% of affected sessions reach Payment Details',
  revenueAtRisk: 'not estimated (enrollment journey)',
  sessionId: 'QM health demo workspace, Triage Center dashboard',
  replayUrl: QM_DASHBOARD_URL,
  // The link opens the Triage Center dashboard, not a session replay, so the alert labels it as such.
  linkLabel: 'Open in QM Triage Center',
};

const REMEDIATION_DIRECTIVE = `Use the ${QM_SKILL} skill. This alert was posted by the Health100 demo replica app, not fired by Quantum Metric, and all data is synthetic. Use the Quantum Metric MCP as the only experience connector: confirm the API 500 Error on /api/v1/review-options in the Shop Plans funnel, quantify affected sessions and how many reach Payment Details, and pull one example session. Then reproduce POST ${REVIEW_ROUTE} in COG-GTM/event-driven-devin, find the root cause in the plan quoting code, and open a reviewable fix PR with a Playwright regression in e2e/e3b71c5a-journeys.spec.js. Report impact and root cause in this alert's thread. No merge or deploy.`;

const PRESCRIPTIONS = [
  { id: 'rx-7741203', name: 'Atorvastatin 20 mg tablet', quantity: 90, refillsLeft: 3, copayCents: 1000 },
  { id: 'rx-7741388', name: 'Lisinopril 10 mg tablet', quantity: 90, refillsLeft: 2, copayCents: 500 },
  { id: 'rx-7745512', name: 'Metformin ER 500 mg tablet', quantity: 180, refillsLeft: 0, copayCents: 1000 },
];
const DELIVERY_OPTIONS = [
  { id: 'standard', label: 'Standard delivery · 3–5 business days', feeCents: 0 },
  { id: 'two-day', label: '2-day delivery', feeCents: 599 },
  { id: 'pickup', label: 'Pick up at Demo Pharmacy', feeCents: 0 },
];

let alertAttempted = false;

function getCatalog() {
  return {
    states: STATES,
    prescriptions: PRESCRIPTIONS,
    deliveryOptions: DELIVERY_OPTIONS,
    planCount: PLANS.length,
    alertArmed: !alertAttempted,
  };
}

function validApplicant(applicant) {
  if (!applicant || typeof applicant.dateOfBirth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(applicant.dateOfBirth)) return false;
  const dob = new Date(`${applicant.dateOfBirth}T00:00:00Z`);
  return !Number.isNaN(dob.getTime()) && dob < new Date() && dob.getUTCFullYear() >= 1900;
}

function reportFailure(error, context, presenter) {
  if (alertAttempted) return;
  alertAttempted = true;
  Sentry.captureException(error, {
    tags: { route: REVIEW_ROUTE, service: SERVICE, customer: CUSTOMER, experience_monitor: 'quantum-metric', alert_path: 'instant' },
    extra: context,
  });
  logger.info('Posting alert and triggering Devin', { service: SERVICE, ...context });
  createSessionAndAlert({
    issueTitle: 'Shop Plans — API 500 on review-options',
    culprit: `POST ${REVIEW_ROUTE}`,
    errorType: error.name || 'Error',
    errorValue: error.message,
    ...presenter,
    service: SERVICE,
    verticalLabel: 'Health100 demo replica — Shop Plans',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: CUSTOMER,
    quantumMetric: QM_SIGNAL,
    skipVulnerablePr: true,
    omitPlaybookMacro: true,
    omitDatadogLink: true,
    level: 'error',
    platform: 'node',
    environment: 'demo',
    tags: [
      { key: 'route', value: REVIEW_ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'experience_monitor', value: 'quantum-metric' },
    ],
    extra: context,
  }).catch(err => logger.error('Review options alert dispatch failed', { service: SERVICE, error: err.message }));
}

function reviewOptions({ applicant, reports, synthetic, presenter, requestId = uuidv4() }) {
  if (!validApplicant(applicant)) return { status: 400, body: { error: 'Enter a valid date of birth.' } };
  const context = { requestId, coverage: applicant.coverage === 'family' ? 'family' : 'individual' };
  try {
    const plans = quotePlans({ dateOfBirth: applicant.dateOfBirth, tobacco: applicant.tobacco === true });
    incrementMetric('e3b71c5a.review_options.success', { service: SERVICE });
    return { status: 200, body: { requestId, plans } };
  } catch (error) {
    logger.error('Review options quote failed', { service: SERVICE, ...context, error: error.message, stack: error.stack });
    incrementMetric('e3b71c5a.review_options.failure', { service: SERVICE });
    if (reports && !synthetic) reportFailure(error, context, presenter);
    return { status: 500, body: { requestId, code: 'REVIEW_OPTIONS_FAILED', error: 'We couldn’t load your plan options. Please try again.' } };
  }
}

function enroll({ planId, requestId = uuidv4() }) {
  const plan = PLANS.find(item => item.id === planId);
  if (!plan) return { status: 400, body: { error: 'Choose a plan.' } };
  return { status: 200, body: { requestId, confirmation: `H100-${uuidv4().slice(0, 8).toUpperCase()}`, planName: plan.name } };
}

function readRefill(rxIds) {
  if (!Array.isArray(rxIds) || !rxIds.length) return null;
  const selected = [...new Set(rxIds)].map(id => PRESCRIPTIONS.find(rx => rx.id === id && rx.refillsLeft > 0));
  return selected.every(Boolean) ? selected : null;
}

function submitRefill({ rxIds, address, optionId, requestId = uuidv4() }) {
  const selected = readRefill(rxIds);
  if (!selected) return { status: 400, body: { error: 'Select at least one prescription with refills remaining.' } };
  const option = DELIVERY_OPTIONS.find(item => item.id === optionId);
  if (!option) return { status: 400, body: { error: 'Choose a delivery option.' } };
  const pickup = option.id === 'pickup';
  const { errors, address: normalized } = pickup ? { errors: {} } : validateDeliveryAddress(address);
  if (Object.keys(errors).length) {
    logger.warn('Refill delivery address rejected', { service: SERVICE, requestId, route: REFILL_ROUTE, fields: Object.keys(errors) });
    incrementMetric('e3b71c5a.refill.validation_error', { service: SERVICE });
    return { status: 422, body: { requestId, code: 'FORM_VALIDATION_ERROR', errors } };
  }
  const totalCents = selected.reduce((sum, rx) => sum + rx.copayCents, 0) + option.feeCents;
  return { status: 200, body: { requestId, confirmation: `RX-${uuidv4().slice(0, 8).toUpperCase()}`, totalCents, delivery: option.label, address: normalized } };
}

function resetAlert() {
  alertAttempted = false;
  return getCatalog();
}

module.exports = { getCatalog, reviewOptions, enroll, submitRefill, resetAlert, QM_DASHBOARD_URL };
