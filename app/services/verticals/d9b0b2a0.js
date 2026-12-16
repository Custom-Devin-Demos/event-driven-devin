const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { getCustomerConfig } = require('../../../config/customers');
const { createSessionAndAlert } = require('../devin-session');
const { declareDatadogIncident } = require('../datadog-incidents');
const { createLinearIssue, addLinearComment } = require('../linear');
const { postLinearIssueLink } = require('../slack');

const SLUG = 'd9b0b2a0';
const SERVICE = `customer-${SLUG}-adviceworks-portfolio`;
const ROUTE = `/api/${SLUG}/portfolio`;
const CONFIGURED_COOLDOWN_MS = Number.parseInt(process.env.ALERT_COOLDOWN_MS_D9B0B2A0 ?? '', 10);
const ALERT_COOLDOWN_MS = CONFIGURED_COOLDOWN_MS >= 0 ? CONFIGURED_COOLDOWN_MS : 5 * 60 * 1000;
const LINEAR_TEAM_ID = process.env.LINEAR_TEAM_ID_D9B0B2A0
  || process.env.LINEAR_TEAM_ID_B25C3F24
  || '3c9f0e1e-54da-442d-8949-a62489060822';
const LINEAR_ASSIGNEE_ID = process.env.LINEAR_ASSIGNEE_ID_D9B0B2A0
  || process.env.LINEAR_ASSIGNEE_ID_B25C3F24
  || '4d616028-0c12-4ad9-b117-0661170e857e';
const LINEAR_STATE_IN_PROGRESS_ID = process.env.LINEAR_STATE_IN_PROGRESS_D9B0B2A0
  || process.env.LINEAR_STATE_IN_PROGRESS_B25C3F24
  || '99c9b96f-39b3-4a09-9112-53c054f3dbab';
const LINEAR_STATE_IN_REVIEW_ID = process.env.LINEAR_STATE_IN_REVIEW_D9B0B2A0
  || process.env.LINEAR_STATE_IN_REVIEW_B25C3F24
  || 'd79ea314-a400-4382-9140-d4861fb4e30f';

const ADVISOR = { name: 'Jordan Ellis, CFP', office: 'Ellis Wealth Partners', repCode: 'EW41' };
const ACQUIRED_FIRM = { name: 'Summit Ridge Advisors', convertedOn: '2026-11-29', households: 214 };

// Closing prices for the session (synthetic).
const QUOTES = {
  AAPL: { name: 'Apple Inc.', price: 231.42 },
  MSFT: { name: 'Microsoft Corp.', price: 438.17 },
  JNJ: { name: 'Johnson & Johnson', price: 156.08 },
  VTI: { name: 'Vanguard Total Stock Market ETF', price: 288.55 },
  BND: { name: 'Vanguard Total Bond Market ETF', price: 73.21 },
  VXUS: { name: 'Vanguard Total International Stock ETF', price: 64.9 },
  PG: { name: 'Procter & Gamble Co.', price: 168.33 },
  KO: { name: 'Coca-Cola Co.', price: 69.4 },
  AGG: { name: 'iShares Core U.S. Aggregate Bond ETF', price: 99.12 },
  SCHD: { name: 'Schwab U.S. Dividend Equity ETF', price: 28.64 },
  NEE: { name: 'NextEra Energy Inc.', price: 77.85 },
};

// Households set up natively in AdviceWorks.
const NATIVE_HOUSEHOLDS = [
  {
    id: 'hh-harper',
    name: 'Harper Family Trust',
    accountType: 'Revocable trust',
    accountNumber: '4471-2209',
    cash: 18250.0,
    holdings: [
      { symbol: 'VTI', quantity: 620, costBasis: { amount: 121480.0, currency: 'USD' } },
      { symbol: 'BND', quantity: 900, costBasis: { amount: 68940.0, currency: 'USD' } },
      { symbol: 'AAPL', quantity: 140, costBasis: { amount: 19880.0, currency: 'USD' } },
      { symbol: 'MSFT', quantity: 85, costBasis: { amount: 26350.0, currency: 'USD' } },
      { symbol: 'JNJ', quantity: 110, costBasis: { amount: 17930.0, currency: 'USD' } },
      { symbol: 'VXUS', quantity: 400, costBasis: { amount: 23200.0, currency: 'USD' } },
    ],
  },
  {
    id: 'hh-nguyen',
    name: 'Nguyen Household',
    accountType: 'Joint brokerage',
    accountNumber: '4471-3518',
    cash: 6420.55,
    holdings: [
      { symbol: 'SCHD', quantity: 1500, costBasis: { amount: 38250.0, currency: 'USD' } },
      { symbol: 'PG', quantity: 75, costBasis: { amount: 11100.0, currency: 'USD' } },
      { symbol: 'AGG', quantity: 300, costBasis: { amount: 30630.0, currency: 'USD' } },
    ],
  },
];

// Rows as received in the Summit Ridge Advisors conversion file. Positions
// transferred in from another custodian before Summit Ridge often arrived
// without cost basis, so cost_total is blank for them.
const SUMMIT_RIDGE_EXPORT = [
  { source_acct: 'SRA-00918', household: 'Delgado Household', acct_type: 'Rollover IRA', symbol: 'MSFT', shares: '60', cost_total: '14820.00' },
  { source_acct: 'SRA-00918', household: 'Delgado Household', acct_type: 'Rollover IRA', symbol: 'KO', shares: '400', cost_total: '' },
  { source_acct: 'SRA-00918', household: 'Delgado Household', acct_type: 'Rollover IRA', symbol: 'VTI', shares: '210', cost_total: '45150.00' },
  { source_acct: 'SRA-00918', household: 'Delgado Household', acct_type: 'Rollover IRA', symbol: 'NEE', shares: '250', cost_total: '' },
  { source_acct: 'SRA-00918', household: 'Delgado Household', acct_type: 'Rollover IRA', symbol: 'BND', shares: '500', cost_total: '37900.00' },
  { source_acct: 'SRA-01207', household: 'Okafor Retirement', acct_type: 'Traditional IRA', symbol: 'VTI', shares: '180', cost_total: '39600.00' },
  { source_acct: 'SRA-01207', household: 'Okafor Retirement', acct_type: 'Traditional IRA', symbol: 'AGG', shares: '420', cost_total: '42840.00' },
  { source_acct: 'SRA-01207', household: 'Okafor Retirement', acct_type: 'Traditional IRA', symbol: 'JNJ', shares: '50', cost_total: '7700.00' },
];

const SUMMIT_RIDGE_CASH = { 'SRA-00918': 3105.12, 'SRA-01207': 11980.4 };

function httpError(name, message, code, statusCode) {
  const error = new Error(message);
  error.name = name;
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function mapConvertedHolding(row) {
  return {
    symbol: row.symbol,
    quantity: Number(row.shares),
    costBasis: row.cost_total === '' ? null : { amount: Number(row.cost_total), currency: 'USD' },
  };
}

function convertSummitRidgeHouseholds(rows = SUMMIT_RIDGE_EXPORT) {
  const byAccount = new Map();
  rows.forEach((row) => {
    if (!byAccount.has(row.source_acct)) {
      byAccount.set(row.source_acct, {
        id: `hh-${row.source_acct.toLowerCase()}`,
        name: row.household,
        accountType: row.acct_type,
        accountNumber: row.source_acct,
        sourceFirm: ACQUIRED_FIRM.name,
        cash: SUMMIT_RIDGE_CASH[row.source_acct] || 0,
        holdings: [],
      });
    }
    byAccount.get(row.source_acct).holdings.push(mapConvertedHolding(row));
  });
  return [...byAccount.values()];
}

function allHouseholds() {
  return [...NATIVE_HOUSEHOLDS, ...convertSummitRidgeHouseholds()];
}

function marketValueOf(household) {
  const invested = household.holdings.reduce((sum, h) => sum + QUOTES[h.symbol].price * h.quantity, 0);
  return round2(invested + household.cash);
}

function listBook() {
  return {
    advisor: ADVISOR,
    conversion: ACQUIRED_FIRM,
    households: allHouseholds().map((household) => ({
      id: household.id,
      name: household.name,
      accountType: household.accountType,
      accountNumber: household.accountNumber,
      sourceFirm: household.sourceFirm || null,
      positions: household.holdings.length,
      totalValue: marketValueOf(household),
    })),
  };
}

function summarizeHolding(holding) {
  const quote = QUOTES[holding.symbol];
  const marketValue = round2(quote.price * holding.quantity);
  const basis = round2(holding.costBasis.amount);
  const gain = round2(marketValue - basis);
  return {
    symbol: holding.symbol,
    name: quote.name,
    quantity: holding.quantity,
    price: quote.price,
    marketValue,
    costBasis: basis,
    gain,
    gainPct: basis === 0 ? 0 : round2((gain / basis) * 100),
  };
}

function buildPortfolio(household) {
  const positions = household.holdings.map(summarizeHolding);
  const invested = positions.reduce((sum, p) => sum + p.marketValue, 0);
  const totalBasis = positions.reduce((sum, p) => sum + p.costBasis, 0);
  return {
    household: {
      id: household.id,
      name: household.name,
      accountType: household.accountType,
      accountNumber: household.accountNumber,
      sourceFirm: household.sourceFirm || null,
    },
    positions,
    totals: {
      marketValue: round2(invested),
      cash: household.cash,
      totalValue: round2(invested + household.cash),
      costBasis: round2(totalBasis),
      gain: round2(invested - totalBasis),
    },
    asOf: 'Market close, Nov 30',
  };
}

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The failing code path is the AdviceWorks advisor portfolio page:',
  `- Service: \`app/services/verticals/${SLUG}.js\` (\`buildPortfolio\` / \`summarizeHolding\`, and the conversion mapping \`mapConvertedHolding\`)`,
  `- Route: \`app/routes/verticals/${SLUG}.js\``,
  `- Page: \`app/public/verticals/${SLUG}.html\` (served at \`/cetera\`)`,
  '',
  `Context: on ${ACQUIRED_FIRM.convertedOn} the ${ACQUIRED_FIRM.name} book was converted into AdviceWorks. Advisors can open native households, but some converted households fail to load.`,
  '',
  'Before changing code, pull the runtime evidence through your MCP integrations:',
  `- Sentry MCP: find the latest \`TypeError\` for service \`${SERVICE}\` (search by error class; add \`is:resolved\` if nothing shows) and read its stack trace and tags (\`household\`, \`source_firm\`).`,
  '- Datadog MCP: query `demo.adviceworks.portfolio_load_failure` and `demo.adviceworks.portfolio_load_success` by `source_firm`, and the SEV-2 incident "AdviceWorks portfolio page failing for converted Summit Ridge households".',
  '',
  'Fix requirements:',
  '- A position with no cost basis on file must still be shown with its quantity, price and market value, and counted in the market value and total value.',
  '- Its cost basis and gain/loss must show as not on file (null in the API, "—" on the page). Never invent a basis (0 or market value would misstate the client\'s gains).',
  '- Portfolio-level cost basis and gain/loss must only add up positions that have a basis, and the response must say how many positions are missing one.',
  '- Do not drop positions, hide columns, or catch and swallow the error.',
  `- Add regression coverage in \`tests/${SLUG}-adviceworks-portfolio.test.js\` (missing basis, a converted household with full basis, a native household).`,
  '',
  'Open a pull request against `main` with the fix and before/after screenshots of the Delgado Household portfolio. Always load the page with `?reports=off` (sends `X-Demo-Alerts: off`), locally too, so your screenshots do not file another incident.',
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
    '- If you push follow-up commits after review feedback, leave the ticket In Review and add a short comment.',
  ].join('\n');
}

let lastAlertAt = 0;

function shouldAlert(now) {
  if (ALERT_COOLDOWN_MS > 0 && lastAlertAt && now - lastAlertAt < ALERT_COOLDOWN_MS) return false;
  lastAlertAt = now;
  return true;
}

function resetAlertCooldown() {
  lastAlertAt = 0;
}

function raiseIncident(error, { household, reference, data }) {
  const sourceFirm = household.sourceFirm || 'native';
  Sentry.captureException(error, {
    tags: {
      route: ROUTE,
      service: SERVICE,
      household: household.id,
      source_firm: sourceFirm,
      reference,
      alert_path: 'instant',
    },
    extra: { reference, householdName: household.name, accountNumber: household.accountNumber },
  });

  declareDatadogIncident({
    title: 'AdviceWorks portfolio page failing for converted Summit Ridge households',
    summary: `${error.name}: ${error.message}. Advisors open a household converted from ${ACQUIRED_FIRM.name} and the portfolio page fails to load.`,
    runRef: reference,
    service: SERVICE,
    triggeredBy: data.devinEmail || 'adviceworks-portfolio',
    repoUrl: 'https://github.com/COG-GTM/event-driven-devin',
    severity: 'SEV-2',
  }).catch((err) => logger.warn('Failed to declare Datadog incident for AdviceWorks portfolio', { error: err.message, reference }));

  (async () => {
    let issue = null;
    try {
      issue = await createLinearIssue({
        title: `[Cetera AdviceWorks] ${error.name}: ${error.message}`,
        description: [
          `Advisors open a household converted from ${ACQUIRED_FIRM.name} and the portfolio page fails with an error reference instead of positions.`,
          '',
          `- Service: \`${SERVICE}\``,
          `- Route: \`POST ${ROUTE}\``,
          `- Household: \`${household.id}\` (${household.name}, ${household.accountNumber})`,
          `- Source firm: \`${sourceFirm}\``,
          `- Reference: \`${reference}\``,
          `- Error: \`${error.name}: ${error.message}\``,
          '',
          `Repository: https://github.com/COG-GTM/event-driven-devin (\`app/services/verticals/${SLUG}.js\`).`,
          'Sentry has the stack trace for this service; Datadog has a SEV-2 incident "AdviceWorks portfolio page failing for converted Summit Ridge households".',
        ].join('\n'),
        teamId: LINEAR_TEAM_ID,
        assigneeId: LINEAR_ASSIGNEE_ID,
        priority: 2,
        stateId: LINEAR_STATE_IN_PROGRESS_ID,
      });
    } catch (err) {
      logger.warn('Failed to create Linear issue for AdviceWorks portfolio', { error: err.message, reference });
    }

    const outcome = await createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: `app/services/verticals/${SLUG}.js — summarizeHolding`,
      errorType: error.name || 'Error',
      errorValue: error.message,
      devinUserId: data.devinUserId,
      devinEmail: data.devinEmail,
      devinOrgId: data.devinOrgId,
      service: SERVICE,
      verticalLabel: 'Cetera AdviceWorks — Advisor Portfolio',
      promptAppendix: buildRemediationDirective(issue),
      customer: SLUG,
      skipVulnerablePr: true,
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'household', value: household.id },
        { key: 'source_firm', value: sourceFirm },
        { key: 'reference', value: reference },
      ],
      extra: { reference, householdName: household.name, accountNumber: household.accountNumber },
      level: 'error',
      platform: 'node',
      firstSeen: '',
      lastSeen: new Date().toISOString(),
      count: '',
      shortId: '',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
      environment: process.env.DD_ENV || 'prod',
      triggeredRule: '',
    });

    if (issue && outcome && outcome.threadTs) {
      try {
        await postLinearIssueLink(outcome.threadTs, issue, getCustomerConfig(SLUG).slackChannelId || undefined);
      } catch (err) {
        logger.warn('Failed to post Linear issue link to Slack alert thread', { error: err.message, identifier: issue.identifier, reference });
      }
    }

    if (issue && outcome && outcome.session) {
      await addLinearComment({
        issueId: issue.id,
        body: [
          `Devin picked this up: ${outcome.session.url}`,
          '',
          'The PR link will be posted here and the ticket moved to **In Review** once the fix is ready.',
        ].join('\n'),
      }).catch((err) => logger.warn('Failed to comment Devin session on Linear issue', { error: err.message, identifier: issue.identifier, reference }));
    }
  })().catch((err) => logger.warn('AdviceWorks portfolio incident follow-up failed', { error: err.message, reference }));
}

function loadPortfolio(data = {}) {
  const household = allHouseholds().find((candidate) => candidate.id === data.householdId);
  if (!household) throw httpError('ValidationError', `Unknown household: ${data.householdId || '(none)'}`, 'UNKNOWN_HOUSEHOLD', 400);

  const reference = `AW-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const metricTags = { household: household.id, source_firm: household.sourceFirm ? 'summit_ridge' : 'native' };
  const startTime = Date.now();

  try {
    const portfolio = buildPortfolio(household);
    incrementMetric('adviceworks.portfolio_load_success', metricTags);
    recordTiming('adviceworks.portfolio_load_latency', Date.now() - startTime, { ...metricTags, error: 'false' });
    return { success: true, ...portfolio };
  } catch (error) {
    const duration = Date.now() - startTime;
    error.statusCode = error.statusCode || 500;
    error.code = error.code || 'PORTFOLIO_LOAD_FAILED';
    error.reference = reference;
    incrementMetric('adviceworks.portfolio_load_failure', { ...metricTags, errorClass: error.name });
    recordTiming('adviceworks.portfolio_load_latency', duration, { ...metricTags, error: 'true' });
    logger.error('AdviceWorks portfolio failed to load', {
      reference,
      householdId: household.id,
      sourceFirm: household.sourceFirm || 'native',
      error: error.message,
      errorClass: error.name,
      durationMs: duration,
      service: SERVICE,
      route: ROUTE,
    });

    if (data.reportsEnabled !== false && shouldAlert(Date.now())) {
      raiseIncident(error, { household, reference, data });
    } else {
      logger.info('AdviceWorks portfolio alert suppressed', { reference, reportsEnabled: data.reportsEnabled !== false });
    }
    throw error;
  }
}

module.exports = {
  SLUG,
  SERVICE,
  ADVISOR,
  ACQUIRED_FIRM,
  QUOTES,
  NATIVE_HOUSEHOLDS,
  SUMMIT_RIDGE_EXPORT,
  mapConvertedHolding,
  convertSummitRidgeHouseholds,
  listBook,
  buildPortfolio,
  loadPortfolio,
  resetAlertCooldown,
  REMEDIATION_DIRECTIVE,
  buildRemediationDirective,
  LINEAR_STATE_IN_PROGRESS_ID,
  LINEAR_STATE_IN_REVIEW_ID,
};
