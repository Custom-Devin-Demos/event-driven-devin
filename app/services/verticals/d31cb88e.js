const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { runWithAlertDestination } = require('../alert-destination');
const { legacyAlertsSuppressed } = require('../oncall-suppression');
const { assessAdjustment, prepareAdjustment } = require('./d31cb88e-adjustment');
const { serializeAdjustment, verifyJournalEntry } = require('./d31cb88e-journal');

const SERVICE = 'd31cb88e-api';
const ROUTE = '/api/d31cb88e/claims/:claimId/adjustments';
const REASONS = [
  { code: 'corrected-time', label: 'Corrected time from work order' },
  { code: 'duplicate-labor', label: 'Remove duplicate labor' },
  { code: 'inspection-update', label: 'Updated inspection' },
];
const CLAIMS = [
  { id: 'F-101', division: 'Foundry', dealer: 'Cedar Junction Service', asset: 'Folding boom assembly', date: '2026-12-08',
    source: 'Claims Workspace', quarterHours: 4, laborRateCents: 13000, partsCents: 512, partType: 'Standard', creditCents: 10012, queue: 'Ready to pay' },
  { id: 'F-104', division: 'Foundry', dealer: 'Ridgeway Industrial', asset: 'Hydraulic valve block', date: '2026-12-09',
    source: 'Claims Workspace', quarterHours: 18, laborRateCents: 14500, partsCents: 16556, partType: 'Standard', creditCents: 59306, queue: 'Supervisor review' },
  { id: 'H-202', division: 'Harbor', dealer: 'Pier 7 Service & Repair', asset: 'Liftgate hydraulic pump', date: '2026-12-10',
    source: 'Imported register', quarterHours: 24, laborRateCents: 14000, partsCents: 8950, partType: 'Standard', creditCents: 75000, queue: 'Supervisor review' },
  { id: 'H-204', division: 'Harbor', dealer: 'Tidewater Equipment', asset: 'Control harness', date: '2026-12-10',
    source: 'Claims Workspace', quarterHours: 18, laborRateCents: 14500, partsCents: 16556, partType: 'Standard', creditCents: 66100, queue: 'Ready to pay' },
  { id: 'U-302', division: 'Upland', dealer: 'Summit Service Depot', asset: 'Stabilizer assembly', date: '2026-12-09',
    source: 'Claims Workspace', quarterHours: 16, laborRateCents: 12000, partsCents: 6000, partType: 'Standard', creditCents: 40000, queue: 'Ready to pay' },
  { id: 'U-303', division: 'Upland', dealer: 'High Pass Repairs', asset: 'Service filter kit', date: '2026-12-10',
    source: 'Claims Workspace', quarterHours: 8, laborRateCents: 10000, partsCents: 9100, partType: 'Consumable', creditCents: 17000, queue: 'Ready to pay' },
];
const posted = new Map();
let incident = null;
let pending = false;

const INSTRUCTIONS = 'Work in the terminal. Run COG-GTM/event-driven-devin locally without outbound alert credentials. '
  + 'Use the revision serving /d31cb88e and find the demo under app/services/verticals/d31cb88e*.js. '
  + 'Reproduce on H-202 with 5.50 labor hours and reason corrected-time; record the HTTP status and request reference. '
  + 'Trace the imported adjustment through intake and the journal. Add regression coverage that a successful adjustment '
  + 'posts the correct whole-dollar Harbor credit ($695 / 69500 cents) AND retains the selected audit reason. '
  + 'Prove no duplicate credit is posted, and verify a current Harbor claim is unchanged. Do not bypass the journal checks. '
  + 'Record the terminal repro, test, and before/after results; then show the same browser workflow. '
  + 'Open a reviewable PR, reply in the alert thread with the evidence, and do not deploy or merge.';

function requestError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

function readClaim(claimId) {
  const claim = CLAIMS.find(row => row.id === claimId);
  if (!claim) throw requestError('Claim not found.', 404);
  const adjustment = posted.get(claimId);
  return adjustment ? { ...claim, ...adjustment, posted: true } : { ...claim, posted: false };
}

function getWorklist() {
  return {
    claims: CLAIMS.map(claim => readClaim(claim.id)), reasons: REASONS,
    status: incident ? 'Adjustment interrupted' : 'Ready',
    incident, postedCount: posted.size,
  };
}

function resetAdjustments() {
  if (pending) throw requestError('An adjustment is still posting.', 409);
  const cleared = posted.size + Number(Boolean(incident));
  posted.clear();
  incident = null;
  incrementMetric('d31cb88e.adjustment.reset', [`service:${SERVICE}`]);
  logger.info('Claims workspace reset', { service: SERVICE, cleared });
  return { success: true, cleared, ...getWorklist() };
}

function normalizeRequest(data) {
  const quarterHours = typeof data.hours === 'number' ? data.hours * 4 : NaN;
  if (!Number.isInteger(quarterHours) || quarterHours < 2 || quarterHours > 80) {
    throw requestError('Enter 0.5 to 20 labor hours in quarter-hour increments.', 400);
  }
  if (!REASONS.some(reason => reason.code === data.reason)) throw requestError('Select a correction reason.', 400);
  return { quarterHours, reason: data.reason };
}

function dispatchAlert(error, identity, context) {
  logger.info('Invoking createSessionAndAlert', { service: SERVICE, alertDestination: 'teams', ...context });
  runWithAlertDestination('teams', () => createSessionAndAlert({
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/`,
    culprit: 'app/services/verticals/d31cb88e.js — postAdjustment',
    errorType: error.name,
    errorValue: [error.message, ...(error.stack || '').split('\n').slice(1, 4)].join('\n'),
    devinUserId: identity.devinUserId,
    devinOrgId: identity.devinOrgId,
    devinEmail: identity.devinEmail,
    service: SERVICE,
    verticalLabel: 'Claims Workspace',
    slackMemberId: 'U0BDHHQUM24',
    promptAppendix: INSTRUCTIONS,
    skipVulnerablePr: true,
    tags: [{ key: 'service', value: SERVICE }, { key: 'route', value: ROUTE }],
    runEvidence: { requestId: context.requestId },
    extra: context,
    level: 'error', platform: 'node', project: 'event-driven-devin',
    firstSeen: '', lastSeen: new Date().toISOString(), count: '', shortId: '', triggeredRule: '',
    release: process.env.SENTRY_RELEASE || 'd31cb88e@1.0.0',
    environment: process.env.DD_ENV || 'prod',
  })).catch(err => logger.error('Session dispatch failed', { service: SERVICE, error: err.message }));
}

async function postAdjustment(claimId, data) {
  const claim = readClaim(claimId);
  const request = normalizeRequest(data);
  if (claim.posted) throw requestError('This adjustment has already been posted.', 409);
  if (pending) throw requestError('An adjustment is still posting.', 409);

  pending = true;
  const started = Date.now();
  const requestId = uuidv4();
  const tags = [`service:${SERVICE}`, `division:${claim.division}`];
  try {
    await new Promise(resolve => setTimeout(resolve, 90));
    const assessment = assessAdjustment(claim, request.quarterHours);
    const adjustment = prepareAdjustment(claim, request, assessment);
    const entry = verifyJournalEntry(serializeAdjustment(adjustment), assessment, request);
    const receipt = `ADJ-${requestId.slice(0, 8).toUpperCase()}`;
    posted.set(claimId, { receipt, quarterHours: adjustment.quarterHours, creditCents: entry.creditCents, queue: entry.queue, reason: entry.reason });
    incrementMetric('d31cb88e.adjustment.success', tags);
    logger.info('Claim adjustment posted', { service: SERVICE, requestId, claimId, receipt });
    return { success: true, requestId, claim: readClaim(claimId) };
  } catch (error) {
    const context = { requestId, claimId, division: claim.division, source: claim.source, hours: data.hours, reason: request.reason };
    incrementMetric('d31cb88e.adjustment.failure', tags);
    logger.error('Claim adjustment failed', { service: SERVICE, ...context, error: error.message });
    if (!incident) {
      Sentry.captureException(error, { tags: { service: SERVICE, route: ROUTE, alert_path: 'instant' }, extra: context });
      if (!legacyAlertsSuppressed()) {
        incident = { claimId, requestId };
        dispatchAlert(error, data, context);
      }
    }
    throw Object.assign(error, { requestId: incident?.requestId ?? requestId });
  } finally {
    pending = false;
    recordTiming('d31cb88e.adjustment.latency', Date.now() - started, tags);
  }
}

module.exports = { getWorklist, readClaim, postAdjustment, resetAdjustments };
