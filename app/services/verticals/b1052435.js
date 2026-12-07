const { randomUUID } = require('crypto');
const Sentry = require('@sentry/node');
const { createSessionAndAlert } = require('../devin-session');
const logger = require('../../telemetry/logger');
const { latencyAlertKey, claimLatencyAlert, releaseLatencyAlert, startedInvestigation } = require('../latency-alert-cooldown');

const CUSTOMER = 'b1052435';
const SERVICE = 'customer-b1052435-claim-scrubber';
const ROUTE = 'POST /api/b1052435/claims/:claimId/scrub';
const CULPRIT = 'app/services/verticals/b1052435.js — priceChargeLine';

const PRACTICE = { name: 'Harborview Medical Group', department: 'Harborview Primary Care — Quincy', user: 'bmartin8', taxId: '**-***4821' };

// CMS place-of-service codes the rules engine can price. `setting` selects the fee-schedule column.
const PLACE_OF_SERVICE = {
  '02': { label: 'Telehealth — other than patient home', setting: 'facility' },
  11: { label: 'Office', setting: 'nonFacility' },
  21: { label: 'Inpatient hospital', setting: 'facility' },
  22: { label: 'On campus — outpatient hospital', setting: 'facility' },
};

// Allowable per unit in dollars (synthetic).
const FEE_SCHEDULE = {
  99204: { description: 'OFFICE/OUTPATIENT VISIT NEW', nonFacility: 167.1, facility: 131.2 },
  99213: { description: 'OFFICE/OUTPATIENT VISIT EST', nonFacility: 92.05, facility: 67.4 },
  99214: { description: 'OFFICE/OUTPATIENT VISIT EST', nonFacility: 129.77, facility: 98.63 },
  20610: { description: 'DRAIN/INJ JOINT/BURSA W/O US', nonFacility: 66.3, facility: 48.92 },
  90686: { description: 'IIV4 VACC NO PRSV 0.5 ML IM', nonFacility: 21.4, facility: 21.4 },
  90471: { description: 'IMMUNIZATION ADMIN', nonFacility: 20.73, facility: 20.73 },
  G2211: { description: 'COMPLEX E/M VISIT ADD ON', nonFacility: 16.05, facility: 12.8 },
};

const PAYER_MULTIPLIER = { 'Medicare Part B': 1, Humana: 1.08, Aetna: 1.22, 'BCBS of Massachusetts': 1.31, UnitedHealthcare: 1.18, Cigna: 1.2 };

const charge = (cpt, modifiers, units, diagnosisCodes, billed) => ({ cpt, modifiers, units, diagnosisCodes, billed });
const CLAIMS = [
  {
    id: '10471', dateOfService: '2026-11-18', visitType: 'Established patient visit', placeOfService: '11',
    patient: { name: 'Marisol OKAFOR', sex: 'F', age: 42, dob: '03-14-1984', id: '14852', phone: '(617) 555-0138' },
    payer: 'Humana', plan: 'HUMANA — OPEN ACCESS PPO', memberId: 'H48201773', provider: 'Dana Whitfield, MD',
    charges: [charge('99214', [], 1, ['M25.562', 'F90.2'], 185), charge('90686', [], 1, ['Z23'], 34), charge('90471', [], 1, ['Z23'], 30)],
  },
  {
    id: '10472', dateOfService: '2026-11-19', visitType: 'Established patient visit', placeOfService: '11',
    patient: { name: 'Jennifer MCCARTHY', sex: 'F', age: 57, dob: '07-02-1969', id: '14864', phone: '(617) 555-0171' },
    payer: 'Aetna', plan: 'AETNA — CHOICE POS II', memberId: 'W20931145', provider: 'Dana Whitfield, MD',
    charges: [charge('99213', [], 1, ['I10', 'E78.5'], 140)],
  },
  {
    id: '10473', dateOfService: '2026-11-19', visitType: 'Telehealth visit (clinic site)', placeOfService: '02',
    patient: { name: 'Hernando FRANK', sex: 'M', age: 35, dob: '11-21-1991', id: '14851', phone: '(617) 555-0114' },
    payer: 'BCBS of Massachusetts', plan: 'BCBS-MA — HMO BLUE', memberId: 'XXP83011952', provider: 'Priya Raman, NP',
    charges: [charge('99213', ['95'], 1, ['J06.9'], 140)],
  },
  {
    id: '10474', dateOfService: '2026-11-20', visitType: 'Telehealth visit (patient home)', placeOfService: '10',
    patient: { name: 'Linda GREGORY', sex: 'F', age: 71, dob: '05-09-1955', id: '14853', phone: '(617) 555-0162' },
    payer: 'Medicare Part B', plan: 'MEDICARE B — MASSACHUSETTS (NGS)', memberId: '4KJ7-TR2-NW51', provider: 'Priya Raman, NP',
    charges: [charge('99214', ['95'], 1, ['E11.9', 'I10'], 185), charge('G2211', [], 1, ['E11.9'], 25)],
  },
  {
    id: '10475', dateOfService: '2026-11-20', visitType: 'Procedure visit', placeOfService: '11',
    patient: { name: 'Carrie KATHERINE', sex: 'F', age: 63, dob: '01-30-1963', id: '15046', phone: '(617) 555-0190' },
    payer: 'UnitedHealthcare', plan: 'UHC — CHOICE PLUS', memberId: '927104466', provider: 'Dana Whitfield, MD',
    charges: [charge('99213', ['25'], 1, ['M17.11'], 140), charge('20610', ['RT'], 1, [], 160)],
  },
  {
    id: '10476', dateOfService: '2026-11-21', visitType: 'New patient visit (hospital outpatient)', placeOfService: '22',
    patient: { name: 'Frank CURTOS', sex: 'M', age: 48, dob: '09-12-1978', id: '15045', phone: '(617) 555-0127' },
    payer: 'Cigna', plan: 'CIGNA — OPEN ACCESS PLUS', memberId: 'U5530921804', provider: 'Samuel Ortega, DO',
    charges: [charge('99204', [], 1, ['R07.9', 'R06.02'], 260)],
  },
];

const REMEDIATION_DIRECTIVE = [
  'Investigate and fix COG-GTM/event-driven-devin. Open a pull request against main; do not merge or deploy.',
  'athenaOne Claims Workspace (/athenaone or /b1052435): Scrub & Submit Claim fails with HTTP 500 for claim #10474, a Medicare telehealth visit billed with place of service 10 (telehealth provided in the patient\'s home). The claim stays in Hold and is never sent to the payer.',
  'Reproduce: open the page, select claim #10474 (Linda GREGORY) in the worklist, click Scrub & Submit Claim. Or POST /api/b1052435/claims/10474/scrub. Claims with place of service 02, 11 and 22 succeed.',
  'Inspect app/services/verticals/b1052435.js (PLACE_OF_SERVICE, priceChargeLine, scrubClaim) and app/routes/verticals/b1052435.js.',
  'The rules engine has no entry for place of service 10. CMS pays POS 10 telehealth at the non-facility rate. Add it, and make an unknown place of service produce a rule hold on the claim rather than an unhandled exception.',
  'Add regression coverage in tests/b1052435-claim-scrub.test.js and update the planted-failure expectation after the fix.',
  'Do not disable Sentry/alerts, swallow errors, remove the claim from the worklist, change its place of service, or fake a successful response in the browser.',
].join('\n');

const round = value => Math.round(value * 100) / 100;
const findClaim = id => CLAIMS.find(claim => claim.id === id);
const isEm = cpt => /^992\d\d$/.test(cpt);

function summarize(claim) {
  return {
    id: claim.id, dateOfService: claim.dateOfService, patient: `${claim.patient.name.split(' ').reverse().join(', ')} #${claim.patient.id}`,
    payer: claim.payer, status: 'HOLD', totalCharges: round(claim.charges.reduce((sum, line) => sum + line.billed * line.units, 0)),
  };
}

function describe(claim) {
  const pos = PLACE_OF_SERVICE[claim.placeOfService];
  return {
    ...claim, status: 'HOLD',
    placeOfServiceLabel: pos ? pos.label : 'Telehealth — patient home',
    totalCharges: summarize(claim).totalCharges,
    charges: claim.charges.map(line => ({ ...line, description: FEE_SCHEDULE[line.cpt].description })),
  };
}

function getWorklist() { return { practice: PRACTICE, claims: CLAIMS.map(summarize) }; }
function getClaim(id) { const claim = findClaim(id); return claim ? describe(claim) : null; }

function priceChargeLine(claim, line) {
  const pos = PLACE_OF_SERVICE[claim.placeOfService];
  const rate = FEE_SCHEDULE[line.cpt][pos.setting];
  return round(rate * (PAYER_MULTIPLIER[claim.payer] || 1) * line.units);
}

// Applies payer rules to a copy of the claim. `fix` rules correct the claim, `hold` rules stop submission.
function scrubClaim(claim) {
  const rules = [];
  const charges = claim.charges.map(line => ({ ...line, modifiers: [...line.modifiers] }));
  const em = charges.find(line => isEm(line.cpt));
  const hasSameDayService = charges.some(line => !isEm(line.cpt) && line.cpt !== 'G2211');
  if (em && hasSameDayService && !em.modifiers.includes('25')) {
    em.modifiers.push('25');
    rules.push({ id: 1894, outcome: 'fix', message: `Modifier 25 added to ${em.cpt}: E&M billed with a same-day procedure or vaccine.` });
  }
  for (const line of charges) {
    if (!line.diagnosisCodes.length) rules.push({ id: 2071, outcome: 'hold', message: `Procedure ${line.cpt} has no diagnosis code pointer.` });
  }
  if (/telehealth/i.test(claim.visitType) && em && !em.modifiers.includes('95')) {
    rules.push({ id: 3310, outcome: 'hold', message: `Telehealth E&M ${em.cpt} requires modifier 95 for ${claim.payer}.` });
  }
  const priced = charges.map(line => ({ ...line, expectedAllowed: priceChargeLine(claim, line) }));
  rules.push({ id: 1004, outcome: 'pass', message: `Expected allowable priced from the ${claim.payer} fee schedule.` });
  const held = rules.some(rule => rule.outcome === 'hold');
  return {
    status: held ? 'HOLD' : 'SUBMITTED', rules, charges: priced,
    expectedAllowed: round(priced.reduce((sum, line) => sum + line.expectedAllowed, 0)),
  };
}

async function scrubAndSubmitClaim(data = {}) {
  const claim = findClaim(String(data.claimId));
  if (!claim) throw Object.assign(new Error('Claim not found'), { name: 'NotFoundError', status: 404, code: 'CLAIM_NOT_FOUND' });
  const requestId = randomUUID();
  try {
    const result = scrubClaim(claim);
    logger.info('athenaOne claim scrubbed', { service: SERVICE, requestId, claimId: claim.id, status: result.status });
    return {
      success: true, requestId, claimId: claim.id, ...result,
      batchId: result.status === 'SUBMITTED' ? `EDI-${claim.dateOfService.replace(/-/g, '')}-${claim.id}` : null,
    };
  } catch (error) {
    const context = { requestId, claimId: claim.id, payer: claim.payer, placeOfService: claim.placeOfService, procedureCodes: claim.charges.map(line => line.cpt) };
    const tags = { route: ROUTE, service: SERVICE, customer: CUSTOMER, alert_path: 'instant' };
    Sentry.captureException(error, { tags, extra: context });
    logger.error('athenaOne claim scrub failed', { ...context, service: SERVICE, error: error.message });
    const failure = Object.assign(error, { status: 500, code: 'CLAIM_SCRUB_FAILED' });
    // One alert and Devin session per cooldown window for the whole vertical.
    const alertKey = latencyAlertKey(CUSTOMER);
    const cooldownClaim = claimLatencyAlert(alertKey);
    if (!cooldownClaim) {
      logger.info('athenaOne claim scrub alert suppressed by cooldown', { service: SERVICE, requestId });
      throw failure;
    }
    logger.info('Posting alert and triggering Devin', { service: SERVICE, requestId });
    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: CULPRIT, errorType: error.name, errorValue: error.message,
      customer: CUSTOMER, service: SERVICE, verticalLabel: 'athenahealth — athenaOne Claims Workspace',
      level: 'error', platform: 'node',
      devinUserId: data.devinUserId, devinOrgId: data.devinOrgId, devinEmail: data.devinEmail,
      promptAppendix: REMEDIATION_DIRECTIVE, skipVulnerablePr: true,
      tags: Object.entries(tags).map(([key, value]) => ({ key, value })), extra: context,
    }).then(result => { if (!(result && result.triggered) && !startedInvestigation(result)) releaseLatencyAlert(alertKey, cooldownClaim); })
      .catch(err => {
        releaseLatencyAlert(alertKey, cooldownClaim);
        logger.error('Failed to create Devin session for athenaOne claim scrub', { error: err.message, requestId });
      });
    throw failure;
  }
}

module.exports = {
  CUSTOMER, SERVICE, ROUTE, CULPRIT, PLACE_OF_SERVICE, REMEDIATION_DIRECTIVE,
  getWorklist, getClaim, priceChargeLine, scrubClaim, scrubAndSubmitClaim,
};
