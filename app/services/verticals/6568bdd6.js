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

const SLACK_MEMBER_ID = process.env.JLL_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-6568bdd6-report-generation';
const ROUTE = '/api/6568bdd6/reports';

const LATENCY_SLO = { budgetMs: 3000 };
const FEED_LOOKUP_POLICY = { latencyMs: [450, 550] };

const REPORT_TYPES = [
  { id: 'portfolio-performance', label: 'Portfolio performance summary' },
  { id: 'rent-roll', label: 'Rent roll report' },
  { id: 'financials', label: 'Financial performance report' },
  { id: 'occupancy', label: 'Occupancy & expiry analysis' },
  { id: 'lease-events', label: 'Lease events digest' },
  { id: 'capital', label: 'Capital tracking report' },
];

const ASSETS = [
  { id: '12-island-ave', name: '12 Island Ave NW', market: 'Washington, DC', glaSf: 90000 },
  { id: '480-penn-plaza', name: '480 Penn Plaza', market: 'Washington, DC', glaSf: 142000 },
  { id: 'one-harbor-center', name: 'One Harbor Center', market: 'Boston, MA', glaSf: 210000 },
];

const PREFILL = {
  reportType: 'portfolio-performance',
  assetId: '12-island-ave',
  email: 'alex.morgan@castlekingreit.example',
  name: 'Alex Morgan',
  company: 'Castle King Office Portfolio',
};

const DATA_FEEDS = [
  { name: 'Rent roll', source: 'Yardi Voyager', sections: 6 },
  { name: 'General ledger', source: 'MRI Financials', sections: 4 },
  { name: 'Lease abstraction', source: 'Lease abstract store', sections: 3 },
  { name: 'Occupancy & stacking', source: 'Stacking plan service', sections: 4 },
  { name: 'AR & collections', source: 'MRI Accounts Receivable', sections: 2 },
  { name: 'Operating expenses', source: 'Yardi Expense Recovery', sections: 3 },
  { name: 'Capital projects', source: 'Capital tracking', sections: 3 },
  { name: 'Debt & valuation', source: 'Valuation model', sections: 2 },
  { name: 'Market comparables', source: 'JLL Research', sections: 4 },
  { name: 'Tenant ledger', source: 'Tenant billing', sections: 2 },
  { name: 'Work orders', source: 'Facilities operations', sections: 2 },
  { name: 'Energy & sustainability', source: 'Energy management', sections: 2 },
  { name: 'Lease events', source: 'Events calendar', sections: 3 },
  { name: 'Budgets & forecasts', source: 'Budgeting service', sections: 3 },
];

const SINGLE_FEED_MAP = {
  'rent-roll': DATA_FEEDS[0],
  financials: DATA_FEEDS[1],
  occupancy: DATA_FEEDS[3],
  'lease-events': DATA_FEEDS[12],
  capital: DATA_FEEDS[6],
};

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the JLL Asset Beacon AI Reports Studio generation:',
  '- Service: `app/services/verticals/6568bdd6.js`',
  '- Route: `app/routes/verticals/6568bdd6.js`',
  '- Page: `app/public/verticals/6568bdd6.html` (served at `/asset-beacon`)',
  '- Test: `tests/6568bdd6-report-generation.test.js`',
  '',
  'Default "Portfolio performance summary" reports succeed but take ~7s, breaching the 3000ms latency budget and paging on-call.',
  'Find the root cause in `compilePortfolioReport` and `readDataFeed`. Preserve the latency budget, breach alert, simulated per-call latency, response shape, and order of data-feed results.',
  'Fix the sequential data-feed reads with `Promise.all` while preserving result order.',
  'Run `npx jest tests/6568bdd6-report-generation.test.js --runInBand` and `npm run lint`.',
  'Verify the default report returns in under 3 seconds.',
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

function validateReportRequest(data, requestId) {
  if (!REPORT_TYPES.some(({ id }) => id === data.reportType)) {
    throw createValidationError('Select a report type.', 'INVALID_REPORT_TYPE', requestId);
  }

  if (!ASSETS.some(({ id }) => id === data.assetId)) {
    throw createValidationError('Select an asset.', 'INVALID_ASSET', requestId);
  }

  if (typeof data.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    throw createValidationError('Enter a valid email address.', 'INVALID_EMAIL', requestId);
  }

  if (!data.name || !data.company) {
    throw createValidationError('Enter your name and company.', 'CONTACT_DETAILS_REQUIRED', requestId);
  }
}

async function readDataFeed(feed) {
  const [min, max] = FEED_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));

  return {
    feed: feed.name,
    source: feed.source,
    sections: feed.sections,
    status: 'ready',
  };
}

async function compilePortfolioReport() {
  const results = [];
  for (const feed of DATA_FEEDS) {
    results.push(await readDataFeed(feed));
  }

  return {
    feedsCompiled: results.length,
    sections: results.reduce((total, result) => total + result.sections, 0),
    primaryFeed: 'Portfolio data lake',
    source: 'All connected data feeds',
  };
}

async function compileReport(request) {
  if (request.reportType === 'portfolio-performance') {
    return compilePortfolioReport();
  }

  const feed = SINGLE_FEED_MAP[request.reportType];
  const result = await readDataFeed(feed);
  return {
    feedsCompiled: 1,
    sections: result.sections,
    primaryFeed: result.feed,
    source: result.source,
  };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, feedsCompiled, data,
  } = context;

  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      reportType: data.reportType,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      feedsCompiled,
    },
  });

  const alertKey = latencyAlertKey('6568bdd6', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('JLL Asset Beacon latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/6568bdd6.js — compilePortfolioReport',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'JLL Asset Beacon Report Generation',
    promptAppendix: REMEDIATION_DIRECTIVE,
    skipVulnerablePr: true,
    customer: '6568bdd6',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'report_type', value: data.reportType },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      feedsCompiled,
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
    logger.error('Failed to create Devin session for Asset Beacon report latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function generateReport(data = {}) {
  const startTime = Date.now();
  const requestId = `JLL-RPT-${uuidv4().slice(0, 6).toUpperCase()}`;
  const requestData = data && typeof data === 'object' ? data : {};
  const normalized = {
    ...requestData,
    email: String(requestData.email || '').trim(),
    name: String(requestData.name || '').trim(),
    company: String(requestData.company || '').trim(),
    reportType: requestData.reportType === undefined ? 'portfolio-performance' : requestData.reportType,
    assetId: requestData.assetId === undefined ? '12-island-ave' : requestData.assetId,
  };

  validateReportRequest(normalized, requestId);

  logger.info('Compiling Asset Beacon report', {
    requestId,
    reportType: normalized.reportType,
    assetId: normalized.assetId,
    service: SERVICE,
    route: ROUTE,
  });

  const compiled = await compileReport(normalized);
  const durationMs = Date.now() - startTime;

  incrementMetric('report.success', {
    route: ROUTE,
    reportType: normalized.reportType,
  });
  recordTiming('report.latency', durationMs, {
    route: ROUTE,
  });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('report.latency_budget_breach', {
      route: ROUTE,
      reportType: normalized.reportType,
    });
    logger.warn('Asset Beacon report exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      feedsCompiled: compiled.feedsCompiled,
      reportType: normalized.reportType,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      feedsCompiled: compiled.feedsCompiled,
      data: normalized,
    }));
  }

  const reportType = REPORT_TYPES.find(({ id }) => id === normalized.reportType);
  const asset = ASSETS.find(({ id }) => id === normalized.assetId);

  return {
    success: true,
    requestId,
    report: {
      id: requestId,
      status: 'ready',
      reportType: normalized.reportType,
      reportLabel: reportType.label,
      asset: asset.name,
      market: asset.market,
      recipient: {
        name: normalized.name,
        email: normalized.email,
        company: normalized.company,
      },
      compiledFrom: {
        primaryFeed: compiled.primaryFeed,
        source: compiled.source,
        feedsCompiled: compiled.feedsCompiled,
        sections: compiled.sections,
      },
      nextStep: `Your ${reportType.label.toLowerCase()} for ${asset.name} is ready. A download link has been sent to ${normalized.email}.`,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      feedsCompiled: compiled.feedsCompiled,
    },
  };
}

module.exports = {
  generateReport,
  readDataFeed,
  compilePortfolioReport,
  compileReport,
  REPORT_TYPES,
  ASSETS,
  PREFILL,
  DATA_FEEDS,
  FEED_LOOKUP_POLICY,
  LATENCY_SLO,
  REMEDIATION_DIRECTIVE,
};
