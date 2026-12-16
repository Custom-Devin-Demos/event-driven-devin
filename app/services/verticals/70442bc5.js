const crypto = require('crypto');
const Sentry = require('@sentry/node');
const { createSessionAndAlert } = require('../devin-session');
const { runWithAlertDestination } = require('../alert-destination');
const logger = require('../../telemetry/logger');

const CUSTOMER = '70442bc5';
const SERVICE = 'customer-70442bc5-account-connections';
const ROUTE = 'POST /api/70442bc5/connections';
const CULPRIT = 'app/services/verticals/70442bc5.js — tradingPolicy';
const ERROR_CODE = 'PNT-CNX-5021';
const VERTICAL_LABEL = 'Pontera — Connect a workplace retirement account';
const ALERT_COOLDOWN_MS = Number(process.env.PONTERA_ALERT_COOLDOWN_MS || 60000);

// Employer-sponsored account types a saver can connect to their advisor.
const ACCOUNT_TYPES = [
  { id: 'tsp', label: 'Thrift Savings Plan (TSP)', audience: 'Federal employees and uniformed services', recordkeepers: ['frtib'], isNew: true },
  { id: '401k', label: '401(k)', audience: 'Private-sector employers', recordkeepers: ['fidelity', 'empower', 'vanguard'] },
  { id: '403b', label: '403(b)', audience: 'Schools, hospitals and non-profits', recordkeepers: ['tiaa', 'empower'] },
  { id: '457b', label: '457(b)', audience: 'State and local government', recordkeepers: ['empower', 'nationwide'] },
];

const RECORDKEEPERS = {
  frtib: { name: 'Federal Retirement Thrift Investment Board', portal: 'tsp.gov' },
  fidelity: { name: 'Fidelity NetBenefits', portal: 'netbenefits.com' },
  empower: { name: 'Empower', portal: 'empower.com' },
  vanguard: { name: 'Vanguard Retirement Plans', portal: 'vanguard.com' },
  tiaa: { name: 'TIAA', portal: 'tiaa.org' },
  nationwide: { name: 'Nationwide Retirement Solutions', portal: 'nationwide.com' },
};

// Synthetic invite the saver opened from their advisor's email.
const ADVISOR = {
  inviteCode: 'HPW-4821', firm: 'Harbor & Pine Wealth Partners', name: 'Dana Whitfield, CFP®', crd: '7310452',
  photo: '/verticals/70442bc5-assets/img/advisor-avatar.jpg?v=1',
};
const SAVER = { name: 'Jordan Ellis', email: 'jordan.ellis@example.com' };

// Advisors can only view and rebalance; never withdraw, transfer out, change beneficiaries or contributions.
const PERMISSIONS = ['View balances and holdings', 'Rebalance existing investments', 'Change future contribution allocation'];
const BLOCKED = ['Withdraw or transfer funds out', 'Change beneficiaries', 'Change contribution amounts', 'Initiate distributions or loans'];

// Trading policies published by the plan-rules team, by account type.
const TRADING_POLICIES = {
  '401k': { maxTradesPerMonth: null, afterLimit: null, cutoff: '4:00 p.m. ET (market close)', settlementDays: 1 },
  '403b': { maxTradesPerMonth: null, afterLimit: null, cutoff: '4:00 p.m. ET (market close)', settlementDays: 1 },
  '457b': { maxTradesPerMonth: null, afterLimit: null, cutoff: '4:00 p.m. ET (market close)', settlementDays: 1 },
};

// Recordkeeper rules that take precedence over the account-type policy.
// TSP: two unrestricted interfund transfers per calendar month, after that transfers into the G Fund only.
const RECORDKEEPER_POLICIES = {
  frtib: { maxTradesPerMonth: 2, afterLimit: 'Transfers into the G Fund only', cutoff: '12:00 p.m. ET', settlementDays: 1 },
};

// Synthetic balances per account type for the connected-account preview.
const BALANCES = {
  tsp: { balance: 318412.57, allocation: [['C Fund', 46], ['S Fund', 18], ['I Fund', 14], ['G Fund', 12], ['F Fund', 10]] },
  '401k': { balance: 241548.0, allocation: [['Large-cap', 40], ['Small-cap', 30], ['Mid-cap', 15], ['Fixed income', 10], ['Other', 5]] },
  '403b': { balance: 187230.44, allocation: [['Large-cap', 38], ['Target date 2045', 32], ['Fixed income', 18], ['Mid-cap', 8], ['Other', 4]] },
  '457b': { balance: 96874.12, allocation: [['Large-cap', 42], ['Stable value', 24], ['Mid-cap', 16], ['International', 12], ['Other', 6]] },
};

const REMEDIATION_DIRECTIVE = [
  'Repository: COG-GTM/event-driven-devin. Open a ready-for-review (not draft) pull request against main with a conventional title (e.g. "fix(account-connections): ..."); never merge or deploy.',
  'FIRST, before reading any code: reply in the alert\'s Slack thread (channel and thread_ts are at the end of this prompt; curl chat.postMessage with $SLACK_BOT_TOKEN) with your Devin session link only, e.g. ":robot_face: Investigating — <your session URL>".',
  'Treat this alert as a new incident even if the same error alerted before: do not look for, wait on, reuse or link earlier alerts, threads, sessions, branches or PRs.',
  'Customer impact: Pontera account connections (/pontera#connect) return HTTP 500 ' + ERROR_CODE + ' when a federal employee connects their Thrift Savings Plan (TSP), the account type launched this week. 401(k), 403(b) and 457(b) connections go through.',
  'Reproduce: open /pontera?reports=off#connect, keep the pre-selected Thrift Savings Plan (TSP), press "Continue" twice, tick the consent box and press "Authorize connection". Pick 401(k) and the same connection succeeds.',
  'Inspect app/services/verticals/70442bc5.js (tradingPolicy, TRADING_POLICIES, RECORDKEEPER_POLICIES, buildConnection, connectAccount), app/routes/verticals/70442bc5.js and app/public/verticals/70442bc5-assets/connect.js. Find and state the root cause before changing code.',
  'Business rule: a recordkeeper rule in RECORDKEEPER_POLICIES takes precedence over the account-type policy in TRADING_POLICIES, and the connection records which source it used (recordkeeper or account-type). TSP connections must carry the two-interfund-transfers-per-month limit and the G Fund rule. An account with neither policy connects as view-only (no rebalancing permission), never a 500.',
  'Keep every account type and recordkeeper, the advisor permissions and blocked actions, the trade cutoffs, error reporting and the server-generated connection reference intact.',
  'Add regression coverage in tests/70442bc5-pontera-account-connection.test.js and update the existing failure expectation after the fix. Run npx jest tests/70442bc5-pontera-account-connection.test.js and npm run lint.',
  'Do not disable Sentry/alerts, swallow the error, remove TSP from the account types, or fake a successful response in the browser.',
  'QA before the PR: once the fix passes tests on your branch, start three child Devin sessions in parallel (one each: desktop browser at 1440x900, iPhone-size viewport 390x844 with touch emulation, Android-size viewport 412x915 with touch emulation). Each child runs the app locally from your branch in its own environment with alerts suppressed (?reports=off), first reproduces the HTTP 500 on main with the TSP connection, then verifies on your branch that the TSP connection is confirmed with the 2-transfers-per-month limit and G Fund rule shown and that a 401(k) connection still works, and returns a pass/fail verdict with a screen recording and screenshots. Wait for all three; if any fails, fix it and re-run all three children on the new commit. Open the PR only after all three pass on the same final commit, and put that commit SHA, the three verdicts and recordings in the PR description.',
  'After opening the PR, request Devin Review on it and wait for the Devin Review checks to finish; fix every actionable finding on the same branch and reply to each review comment. If those fixes change the code, re-run all three QA children on the new final commit and update the SHA, verdicts and recordings in the PR description. Then post a short root-cause + PR + Devin Review summary to the Slack thread and stop for human approval.',
].join('\n');

const MAX_STORED_CONNECTIONS = 500;
const connections = new Map();
let lastAlertAt = 0;
const invalid = (message, field) => Object.assign(new Error(message), { name: 'ValidationError', status: 400, code: 'INVALID_CONNECTION', field });

function getCatalog() {
  return {
    accountTypes: ACCOUNT_TYPES.map(t => ({ ...t, recordkeepers: t.recordkeepers.map(id => ({ id, ...RECORDKEEPERS[id] })) })),
    advisor: { ...ADVISOR }, saver: { ...SAVER }, permissions: [...PERMISSIONS], blocked: [...BLOCKED],
  };
}

function validateConnection(input = {}) {
  const accountType = ACCOUNT_TYPES.find(t => t.id === input.accountTypeId);
  if (!accountType) throw invalid('Choose the type of account to connect.', 'accountTypeId');
  const recordkeeperId = input.recordkeeperId || accountType.recordkeepers[0];
  if (!accountType.recordkeepers.includes(recordkeeperId)) throw invalid('Choose your plan provider.', 'recordkeeperId');
  if (input.inviteCode !== undefined && input.inviteCode !== ADVISOR.inviteCode) throw invalid('That advisor invite code is not valid.', 'inviteCode');
  if (input.consent !== true) throw invalid('Please confirm the advisor permissions to continue.', 'consent');
  return { accountType, recordkeeper: { id: recordkeeperId, ...RECORDKEEPERS[recordkeeperId] } };
}

// Trading policy the advisor's rebalances must follow on this account.
function tradingPolicy(accountType, recordkeeper) {
  const policy = TRADING_POLICIES[accountType.id];
  return {
    maxTradesPerMonth: policy.maxTradesPerMonth, afterLimit: policy.afterLimit, cutoff: policy.cutoff,
    settlementDays: policy.settlementDays, source: 'account-type', recordkeeperId: recordkeeper.id,
  };
}

function buildConnection({ accountType, recordkeeper }) {
  const policy = tradingPolicy(accountType, recordkeeper);
  const { balance, allocation } = BALANCES[accountType.id];
  return {
    permissions: [...PERMISSIONS], blocked: [...BLOCKED], tradingPolicy: policy,
    balance, allocation: allocation.map(([label, pct]) => ({ label, pct })),
  };
}

function remember(id, connection) {
  connections.set(id, connection);
  if (connections.size > MAX_STORED_CONNECTIONS) connections.delete(connections.keys().next().value);
}

function reportFailure(error, context, data) {
  const tags = { route: ROUTE, service: SERVICE, customer: CUSTOMER, error_code: ERROR_CODE, alert_path: 'instant' };
  logger.error('Account connection failed', { ...context, service: SERVICE, error: error.message });
  if (data.suppressAlerts) return;
  Sentry.captureException(error, { tags, extra: context });
  const now = Date.now();
  if (now - lastAlertAt < ALERT_COOLDOWN_MS) {
    logger.info('Account connection alert skipped (cooldown)', { service: SERVICE, connectionId: context.connectionId });
    return;
  }
  lastAlertAt = now;
  logger.info('Posting alert and triggering Devin', { service: SERVICE, connectionId: context.connectionId });
  // Pontera alerts always go to #oncall-alerts, whatever destination the hub cookie picked.
  runWithAlertDestination('slack', () => createSessionAndAlert({
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: CULPRIT, errorType: error.name, errorValue: error.message,
    customer: CUSTOMER, service: SERVICE, verticalLabel: VERTICAL_LABEL,
    level: 'error', platform: 'node', release: 'account-connections@2026.12.1', environment: process.env.DD_ENV || 'prod',
    skipVulnerablePr: true,
    promptAppendix: `Incident Ref: ${context.connectionId}\n${REMEDIATION_DIRECTIVE}`,
    tags: Object.entries(tags).map(([key, value]) => ({ key, value })), extra: context,
  })).then((result) => {
    if (!result && lastAlertAt === now) lastAlertAt = 0;
  }).catch((err) => {
    if (lastAlertAt === now) lastAlertAt = 0;
    logger.error('Failed to create Devin session for account connection failure', { error: err.message, connectionId: context.connectionId });
  });
}

async function connectAccount(data = {}, now = new Date()) {
  const selection = validateConnection(data);
  const { accountType, recordkeeper } = selection;
  let connectionId;
  do connectionId = `CNX-${now.getUTCFullYear()}-${String(crypto.randomInt(0, 1e7)).padStart(7, '0')}`; while (connections.has(connectionId));
  try {
    const details = buildConnection(selection);
    const connection = {
      success: true, connectionId, status: 'CONNECTED', accountTypeId: accountType.id, accountType: accountType.label,
      recordkeeperId: recordkeeper.id, recordkeeper: recordkeeper.name, advisor: ADVISOR.name, firm: ADVISOR.firm,
      ...details, connectedAt: now.toISOString(),
    };
    remember(connectionId, connection);
    logger.info('Account connected', { service: SERVICE, connectionId, accountTypeId: accountType.id, recordkeeperId: recordkeeper.id, policySource: details.tradingPolicy.source });
    return connection;
  } catch (error) {
    const context = { connectionId, accountTypeId: accountType.id, recordkeeperId: recordkeeper.id, inviteCode: ADVISOR.inviteCode, errorCode: ERROR_CODE };
    reportFailure(error, context, data);
    throw Object.assign(error, { status: 500, code: ERROR_CODE, reference: connectionId });
  }
}

function getConnection(connectionId) {
  const connection = typeof connectionId === 'string' ? connections.get(connectionId) : undefined;
  if (!connection) throw Object.assign(new Error('Connection not found.'), { name: 'NotFoundError', status: 404, code: 'CONNECTION_NOT_FOUND' });
  return connection;
}

function resetAlertCooldown() { lastAlertAt = 0; }

module.exports = {
  CUSTOMER, SERVICE, ROUTE, CULPRIT, ERROR_CODE, ACCOUNT_TYPES, RECORDKEEPERS, ADVISOR, PERMISSIONS, BLOCKED,
  TRADING_POLICIES, RECORDKEEPER_POLICIES, BALANCES, REMEDIATION_DIRECTIVE, getCatalog, validateConnection, tradingPolicy,
  buildConnection, connectAccount, getConnection, resetAlertCooldown,
};
