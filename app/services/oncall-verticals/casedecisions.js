const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { tracer, incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const SERVICE = 'decision-engine-api';
const ROUTE = '/api/oncall/casedecisions/decisions';
const RELEASE = 'decision-engine@2026.12.1';

/**
 * New-business transfer cases waiting in the review queue. `intake` is how the
 * ceding carrier's paperwork reached the carrier. All data is synthetic.
 */
const CASES = new Map([
  ['NB-240817', { owner: 'M. Okafor', product: 'Fixed Indexed Annuity 10', transferType: '1035 exchange', cedingCarrier: 'Pinecrest Mutual', amount: 184500, state: 'OH', intake: 'esign', pages: 6 }],
  ['NB-240822', { owner: 'R. Lindqvist', product: 'MYGA 5', transferType: 'Direct rollover', cedingCarrier: 'Calloway Retirement', amount: 92000, state: 'TX', intake: 'fax', pages: 11 }],
  ['NB-240826', { owner: 'D. Amaya', product: 'Fixed Indexed Annuity 7', transferType: '1035 exchange', cedingCarrier: 'Northgate Life', amount: 310250, state: 'AZ', intake: 'portal_upload', pages: 8 }],
  ['NB-240831', { owner: 'S. Whitcombe', product: 'MYGA 3', transferType: 'Trustee transfer', cedingCarrier: 'Bellhaven Trust', amount: 57800, state: 'FL', intake: 'fax', pages: 14 }],
  ['NB-240835', { owner: 'P. Venkataraman', product: 'Fixed Indexed Annuity 10', transferType: '1035 exchange', cedingCarrier: 'Pinecrest Mutual', amount: 226000, state: 'NC', intake: 'esign', pages: 5 }],
  ['NB-240840', { owner: 'J. Castellanos', product: 'MYGA 5', transferType: 'Direct rollover', cedingCarrier: 'Ardent Benefit Plans', amount: 141300, state: 'GA', intake: 'mail_scan', pages: 9 }],
  ['NB-240844', { owner: 'T. Brennan', product: 'Fixed Indexed Annuity 7', transferType: '1035 exchange', cedingCarrier: 'Northgate Life', amount: 78900, state: 'PA', intake: 'portal_upload', pages: 7 }],
  ['NB-240849', { owner: 'L. Haddad', product: 'MYGA 3', transferType: 'Trustee transfer', cedingCarrier: 'Calloway Retirement', amount: 119750, state: 'MI', intake: 'fax', pages: 12 }],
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
 * Transfer suitability and good-order rules applied by the decision step.
 */
const RULES = [
  { id: 'NIGO-01', label: 'Owner signature present on transfer form', check: () => true },
  { id: 'NIGO-04', label: 'Ceding carrier contract number matches application', check: () => true },
  { id: 'SUIT-02', label: 'Replacement disclosure signed for 1035 exchange', check: (c) => c.transferType !== '1035 exchange' || c.amount < 300000 },
  { id: 'AML-03', label: 'Source of funds within expected range', check: (c) => c.amount < 250000 },
];

function rejectRequest(message) {
  return Object.assign(new Error(message), { code: 'INVALID_DECISION_REQUEST' });
}

function validateRequest(request = {}) {
  const caseId = typeof request.caseId === 'string' ? request.caseId : '';
  const record = CASES.get(caseId);
  if (!record) throw rejectRequest('We couldn\u2019t find that case in the review queue.');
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

function applyRules(record) {
  return RULES.map((rule) => ({
    ruleId: rule.id,
    finding: rule.label,
    result: rule.check(record) ? 'pass' : 'needs_review',
    evidence: `Transfer packet p.${1 + (rule.id.charCodeAt(rule.id.length - 1) % record.pages)}`,
  }));
}

function listCases() {
  return Array.from(CASES, ([caseId, record]) => ({
    caseId,
    owner: record.owner,
    product: record.product,
    transferType: record.transferType,
    cedingCarrier: record.cedingCarrier,
    amount: record.amount,
    state: record.state,
    intake: record.intake,
    pages: record.pages,
  }));
}

/**
 * Run the Decision Engine on one transfer case: classify the packet, route the
 * extraction step to a model, apply the rules and return evidence-linked
 * findings for the reviewer.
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
      logger.info('Transfer case decision produced', { ...tags, decisionId, caseId, model: extraction.model });
      return {
        success: true,
        decisionId,
        caseId,
        recommendation: needsReview ? 'ROUTE_TO_REVIEWER' : 'IN_GOOD_ORDER',
        confidence: needsReview ? 0.81 : 0.97,
        model: extraction.model,
        pages: extraction.pages,
        costUsd: extraction.costUsd,
        findings,
        decidedAt: new Date().toISOString(),
      };
    } catch (error) {
      incrementMetric('decision_engine.case.failure', { ...tags, errorClass: error.name });
      recordTiming('decision_engine.case.latency', Date.now() - started, { ...tags, error: 'true' });
      logger.error('Transfer case decision failed', {
        ...tags, decisionId, caseId, error: error.message, errorClass: error.name, stack: error.stack,
      });
      Sentry.captureException(error, { tags, extra: { decisionId, caseId, intake: record.intake, docClass } });
      throw error;
    }
  });
}

module.exports = { CASES, listCases, runDecision };
