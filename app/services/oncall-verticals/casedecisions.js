const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { tracer, incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const SERVICE = 'decision-engine-api';
const ROUTE = '/api/oncall/casedecisions/decisions';
const RELEASE = 'decision-engine@2026.12.1';

/**
 * Open claims in the coverage workspace. `intake` is how the policy on file
 * reached the carrier. All data is synthetic.
 */
const CASES = new Map([
  ['CLM-26-7103', { matter: 'Whitfield v. Corvane Systems', line: 'Employment practices liability', insured: 'Corvane Systems', demand: 1850000, issue: 'Equity compensation demand', policyForm: 'CRV-EPL-001', intake: 'esign', pages: 42 }],
  ['CLM-26-7111', { matter: 'Marsh v. Halden Advisory', line: 'Employment practices liability', insured: 'Halden Advisory', demand: 2000000, issue: 'Back-pay allocation', policyForm: 'HLD-EPL-014', intake: 'fax', pages: 38 }],
  ['CLM-26-7118', { matter: 'Tran v. Brightwater Capital', line: 'Directors and officers', insured: 'Brightwater Capital', demand: 800000, issue: 'Prior-knowledge exclusion', policyForm: 'BWC-DO-220', intake: 'portal_upload', pages: 56 }],
  ['CLM-26-7124', { matter: 'Osei v. Pellam Holdings', line: 'Employment practices liability', insured: 'Pellam Holdings', demand: 640000, issue: 'Wage-and-hour sublimit', policyForm: 'PLM-EPL-007', intake: 'fax', pages: 31 }],
  ['CLM-26-7129', { matter: 'Kowalski v. Larkfield Foods', line: 'Employment practices liability', insured: 'Larkfield Foods', demand: 415000, issue: 'Punitive damages carve-out', policyForm: 'LKF-EPL-031', intake: 'esign', pages: 44 }],
  ['CLM-26-7136', { matter: 'Reyes v. Tamarack Logistics', line: 'Directors and officers', insured: 'Tamarack Logistics', demand: 1200000, issue: 'Insured-versus-insured exclusion', policyForm: 'TMK-DO-102', intake: 'mail_scan', pages: 39 }],
  ['CLM-26-7141', { matter: 'Bianchi v. Solstice Health', line: 'Employment practices liability', insured: 'Solstice Health', demand: 275000, issue: 'Severance obligation demand', policyForm: 'SOL-EPL-019', intake: 'portal_upload', pages: 47 }],
  ['CLM-26-7147', { matter: 'Novak v. Calder Freight', line: 'Employment practices liability', insured: 'Calder Freight', demand: 960000, issue: 'Contractual bonus demand', policyForm: 'CDF-EPL-026', intake: 'fax', pages: 35 }],
]);

/**
 * Document parser v2 classification of a packet by how it was received.
 */
const PARSER_DOC_CLASS = {
  esign: 'digital.native',
  portal_upload: 'digital.native',
  fax: 'image.fax',
  mail_scan: 'image.scan',
};

/**
 * Model router: which model handles the extraction step for each document
 * class, and what a page costs on it.
 */
const EXTRACTION_ROUTES = {
  digital: { model: 'extract-small-v4', costPerPageUsd: 0.0021, maxPages: 60 },
  scanned: { model: 'vision-large-v2', costPerPageUsd: 0.0148, maxPages: 40 },
};

/**
 * Coverage checks applied before a reservation of rights is drafted.
 */
const RULES = [
  { id: 'COV-01', label: 'Claim first made within the policy period', check: () => true },
  { id: 'COV-03', label: 'Demand falls within the definition of Loss', check: (c) => c.demand < 1000000 },
  { id: 'EXC-02', label: 'No exclusion applies to the disputed amount', check: (c) => c.line !== 'Directors and officers' },
  { id: 'NOT-04', label: 'Notice given as soon as practicable', check: () => true },
];

function rejectRequest(message) {
  return Object.assign(new Error(message), { code: 'INVALID_DECISION_REQUEST' });
}

function validateRequest(request = {}) {
  const caseId = typeof request.caseId === 'string' ? request.caseId : '';
  const record = CASES.get(caseId);
  if (!record) throw rejectRequest('We couldn\u2019t find that claim in the workspace.');
  return { caseId, record };
}

function classifyPacket(record) {
  return PARSER_DOC_CLASS[record.intake];
}

function routeFamily(docClass) {
  return docClass.split('.')[0];
}

function routeExtraction(docClass, pages) {
  const route = EXTRACTION_ROUTES[routeFamily(docClass)];
  return {
    model: route.model,
    costUsd: Number((route.costPerPageUsd * pages).toFixed(4)),
    pages,
  };
}

function citedPage(ruleId, record) {
  return 1 + (ruleId.charCodeAt(ruleId.length - 1) % record.pages);
}

function draftLetter(record, findings) {
  const open = findings.filter((f) => f.result === 'needs_review');
  const cited = open[0] || findings[0];
  return {
    title: `Reservation of Rights \u00b7 ${record.matter}`,
    status: 'Draft',
    body: [
      `Dear ${record.insured} Counsel,`,
      `We continue to defend ${record.insured} under a reservation of rights. We reserve rights as to the ${record.issue.toLowerCase()} under the policy terms cited below.`,
      'Please provide an allocation of the requested damages before mediation.',
    ],
    cites: [{ form: record.policyForm, page: citedPage(cited.ruleId, record), ruleId: cited.ruleId }],
  };
}

function applyRules(record) {
  return RULES.map((rule) => ({
    ruleId: rule.id,
    finding: rule.label,
    result: rule.check(record) ? 'pass' : 'needs_review',
    evidence: `${record.policyForm} p.${citedPage(rule.id, record)}`,
  }));
}

function listCases() {
  return Array.from(CASES, ([caseId, record]) => ({ caseId, ...record }));
}

/**
 * Run the Decision Engine on one claim: classify the policy on file, route the
 * extraction step to a model, apply the coverage checks and return
 * evidence-linked findings with a draft reservation of rights for the reviewer.
 */
async function runDecision(data) {
  const { caseId, record } = validateRequest(data);
  const decisionId = uuidv4();
  const started = Date.now();
  const docClass = classifyPacket(record);
  const tags = { service: SERVICE, route: ROUTE, release: RELEASE, intake: record.intake, docClass };
  return tracer.trace('decision_engine.case.decide', { service: SERVICE, resource: `POST ${ROUTE}`, tags }, async () => {
    try {
      const extraction = routeExtraction(docClass, record.pages);
      const findings = applyRules(record);
      const needsReview = findings.filter((f) => f.result === 'needs_review').length;
      incrementMetric('decision_engine.case.success', tags);
      recordTiming('decision_engine.case.latency', Date.now() - started, tags);
      logger.info('Coverage decision drafted', { ...tags, decisionId, caseId, model: extraction.model });
      return {
        success: true,
        decisionId,
        caseId,
        recommendation: needsReview ? 'RESERVATION_RECOMMENDED' : 'NO_RESERVATION_NEEDED',
        confidence: needsReview ? 0.81 : 0.97,
        model: extraction.model,
        pages: extraction.pages,
        costUsd: extraction.costUsd,
        findings,
        letter: draftLetter(record, findings),
        decidedAt: new Date().toISOString(),
      };
    } catch (error) {
      incrementMetric('decision_engine.case.failure', { ...tags, errorClass: error.name });
      recordTiming('decision_engine.case.latency', Date.now() - started, { ...tags, error: 'true' });
      logger.error('Coverage decision failed', {
        ...tags, decisionId, caseId, error: error.message, errorClass: error.name, stack: error.stack,
      });
      Sentry.captureException(error, { tags, extra: { decisionId, caseId, intake: record.intake, docClass } });
      throw error;
    }
  });
}

module.exports = { CASES, listCases, runDecision };
