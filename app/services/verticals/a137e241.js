const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const ROUTE = '/api/a137e241/requests';
const SERVICE = 'password-safe-access-requests';
const SLACK_MEMBER_ID = process.env.BEYONDTRUST_SLACK_MEMBER_ID || '';

const USER = { name: 'Jordan Ellis', initial: 'JE', role: 'Database Administrator', username: 'jellis@meridianhealth.example' };
const SITE = { name: 'Meridian Health - Production', tenant: 'Meridian Health (synthetic)' };

const ACCESS_POLICY = { name: 'Default Auto-Approve Access Policy', maxMinutes: 480, reasonRequired: true };
const TICKET_SYSTEMS = ['ServiceNow', 'Jira Service Management'];

/**
 * How Password Safe releases credentials on each platform: the connector that
 * talks to the target, the session protocol it proxies, and what happens to
 * the password when the release ends.
 */
const PLATFORM_RELEASE_HANDLERS = {
  Windows: { connector: 'winrm', sessionProtocol: 'RDP', checkoutMode: 'exclusive', changeAfterRelease: true },
  Linux: { connector: 'ssh', sessionProtocol: 'SSH', checkoutMode: 'exclusive', changeAfterRelease: true },
  'Active Directory': { connector: 'ldaps', sessionProtocol: 'RDP', checkoutMode: 'exclusive', changeAfterRelease: true },
  'MS SQL Server': { connector: 'tds', sessionProtocol: 'RDP', checkoutMode: 'shared', changeAfterRelease: true },
  PostgreSQL: { connector: 'libpq', sessionProtocol: 'SSH', checkoutMode: 'shared', changeAfterRelease: true },
  Oracle: { connector: 'oci', sessionProtocol: 'SSH', checkoutMode: 'shared', changeAfterRelease: true },
  'Amazon Web Services': { connector: 'aws-iam', sessionProtocol: 'Web', checkoutMode: 'exclusive', changeAfterRelease: false },
};

const SYSTEMS = {
  'ehr-app-01': { id: 'ehr-app-01', name: 'EHR-APP-01', ip: '10.20.4.11', platform: 'Windows', workgroup: 'Clinical Apps', zone: 'DC1-Clinical' },
  'lnx-epic-db01': { id: 'lnx-epic-db01', name: 'lnx-epic-db01', ip: '10.20.6.21', platform: 'Linux', workgroup: 'Clinical Data', zone: 'DC1-Clinical' },
  'sqlprod-claims': { id: 'sqlprod-claims', name: 'SQLPROD-CLAIMS', ip: '10.30.2.40', platform: 'MS SQL Server', workgroup: 'Revenue Cycle', zone: 'DC1-Finance' },
  'meridian-ad': { id: 'meridian-ad', name: 'meridian.local', ip: '10.10.0.5', platform: 'Active Directory', workgroup: 'Identity', zone: 'DC1-Core' },
  'pg-analytics-02': { id: 'pg-analytics-02', name: 'pg-analytics-02', ip: '10.40.8.12', platform: 'PostgreSQL', workgroup: 'Analytics', zone: 'AWS_VPC_Pathfinder' },
  'ora-fin-01': { id: 'ora-fin-01', name: 'ora-fin-01', ip: '10.30.5.18', platform: 'Oracle', workgroup: 'Finance', zone: 'DC1-Finance' },
  'aws-prod': { id: 'aws-prod', name: 'aws-meridian-prod (4471-2209-8812)', ip: '--', platform: 'Amazon Web Services', workgroup: 'Cloud Platform', zone: 'AWS_VPC_Pathfinder' },
  'snowflake-prod': { id: 'snowflake-prod', name: 'snowflake-prod (meridian.us-east-1)', ip: '--', platform: 'Snowflake', workgroup: 'Analytics', zone: 'AWS_VPC_Pathfinder', onboardedBy: 'Discovery Scan', onboardedAt: '2026-12-11T15:20:00Z' },
};

const ACCOUNTS = {
  'svc-snowflake-etl': { id: 'svc-snowflake-etl', name: 'svc_snowflake_etl', systemId: 'snowflake-prod', category: 'local', description: 'Nightly claims ETL loader (ACCOUNTADMIN)', favorite: true, lastChanged: '2026-12-11T15:24:00Z', lastChangeResult: 'Success', nextChange: '2026-12-18T15:24:00Z' },
  'ehr-administrator': { id: 'ehr-administrator', name: 'administrator', systemId: 'ehr-app-01', category: 'local', description: 'Local administrator', favorite: true, lastChanged: '2026-12-14T08:30:00Z', lastChangeResult: 'Success', nextChange: '2026-12-21T08:30:00Z' },
  'epic-root': { id: 'epic-root', name: 'root', systemId: 'lnx-epic-db01', category: 'local', description: 'Clinical DB host root', favorite: true, lastChanged: '2026-12-15T02:00:00Z', lastChangeResult: 'Success', nextChange: '2026-12-22T02:00:00Z' },
  'claims-sa': { id: 'claims-sa', name: 'sa', systemId: 'sqlprod-claims', category: 'local', description: 'Claims database system administrator', favorite: true, lastChanged: '2026-12-09T17:00:00Z', lastChangeResult: 'Success', nextChange: '2026-12-16T17:00:00Z' },
  'da-jellis': { id: 'da-jellis', name: 'da-jellis', systemId: 'meridian-ad', category: 'directory', directory: 'MERIDIAN', description: 'Domain admin (tier 0)', favorite: false, lastChanged: '2026-12-15T19:30:00Z', lastChangeResult: 'Success', nextChange: '2026-12-16T19:30:00Z' },
  'svc-backup': { id: 'svc-backup', name: 'svc_backup', systemId: 'meridian-ad', category: 'directory', directory: 'MERIDIAN', description: 'Veeam backup service account', favorite: false, lastChanged: '2026-11-02T04:00:00Z', lastChangeResult: 'Failed', nextChange: '2026-12-02T04:00:00Z' },
  'pg-postgres': { id: 'pg-postgres', name: 'postgres', systemId: 'pg-analytics-02', category: 'local', description: 'Analytics warehouse superuser', favorite: false, lastChanged: '2026-12-12T06:00:00Z', lastChangeResult: 'Success', nextChange: '2026-12-19T06:00:00Z' },
  'ora-system': { id: 'ora-system', name: 'SYSTEM', systemId: 'ora-fin-01', category: 'local', description: 'Oracle EBS finance DBA', favorite: false, lastChanged: '2026-10-28T12:00:00Z', lastChangeResult: 'Failed', nextChange: '2026-11-28T12:00:00Z' },
  'aws-breakglass': { id: 'aws-breakglass', name: 'breakglass-admin', systemId: 'aws-prod', category: 'application', application: 'AWS Console', description: 'Production account break-glass IAM user', favorite: false, lastChanged: '2026-12-01T10:00:00Z', lastChangeResult: 'Success', nextChange: '2027-01-01T10:00:00Z' },
};

const RESOURCE_BROKERS = [
  { name: 'rb-dc1-01', zone: 'DC1-Clinical', status: 'Healthy', ip: '10.20.0.9', version: '25.3.0.2104' },
  { name: 'rb-dc1-02', zone: 'DC1-Finance', status: 'Healthy', ip: '10.30.0.9', version: '25.3.0.2104' },
  { name: 'rb-aws-use1', zone: 'AWS_VPC_Pathfinder', status: 'Healthy', ip: '172.31.12.40', version: '25.3.0.2104' },
];


function seedApprovals() {
  return [
    { requestId: 10471, requester: 'Priya Shah', accountId: 'claims-sa', type: 'Password', requested: '2026-12-16T14:02:00Z', durationMinutes: 120, reason: 'Month-end claims reconciliation job failed; need to rerun stored procedure', ticket: 'ServiceNow INC0049213', status: 'Pending' },
    { requestId: 10473, requester: 'Marcus Webb', accountId: 'epic-root', type: 'SSH Session', requested: '2026-12-16T14:40:00Z', durationMinutes: 60, reason: 'Apply kernel patch window CHG0031877', ticket: 'ServiceNow CHG0031877', status: 'Pending' },
    { requestId: 10474, requester: 'Elena Ortiz', accountId: 'da-jellis', type: 'RDP Session', requested: '2026-12-16T15:05:00Z', durationMinutes: 30, reason: 'Reset GPO for nursing kiosks', ticket: '', status: 'Pending' },
  ];
}

function seedSessions() {
  return {
    active: [
      { sessionId: 'S-88213', user: 'Marcus Webb', accountId: 'pg-postgres', protocol: 'SSH', started: '2026-12-16T15:12:00Z', host: 'pg-analytics-02' },
    ],
    completed: [
      { sessionId: 'S-88190', user: 'Tom Nakamura', accountId: 'ehr-administrator', protocol: 'RDP', started: '2026-12-16T09:01:00Z', ended: '2026-12-16T09:37:00Z', host: 'EHR-APP-01',
        commandLog: [{ at: '09:02:14', event: 'Opened Services.msc' }, { at: '09:05:41', event: 'Restarted service "Epic Interconnect"' }, { at: '09:30:02', event: 'Viewed Event Viewer > Application' }] },
      { sessionId: 'S-88177', user: 'Priya Shah', accountId: 'epic-root', protocol: 'SSH', started: '2026-12-15T22:10:00Z', ended: '2026-12-15T22:24:00Z', host: 'lnx-epic-db01',
        commandLog: [{ at: '22:10:31', event: 'df -h /var/lib/epic' }, { at: '22:12:09', event: 'journalctl -u cache-db --since "1 hour ago"' }, { at: '22:19:55', event: 'systemctl restart cache-db' }] },
    ],
  };
}

function seedRequests() {
  return [
    { requestId: 10466, accountId: 'pg-postgres', type: 'Password', requested: '2026-12-15T16:20:00Z', durationMinutes: 60, reason: 'Vacuum analytics schema after load', ticket: '', status: 'Expired', approvedBy: ACCESS_POLICY.name },
    { requestId: 10459, accountId: 'ehr-administrator', type: 'RDP Session', requested: '2026-12-14T10:05:00Z', durationMinutes: 30, reason: 'Install Epic Hyperspace hotfix', ticket: 'ServiceNow CHG0031802', status: 'Checked in', approvedBy: ACCESS_POLICY.name },
  ];
}

// Demo state per browser (x-demo-id), so presenters do not affect each other.
const states = new Map();
let nextRequestId = 10480;

function stateFor(demoId) {
  const key = demoId || '';
  if (!states.has(key)) states.set(key, { requests: seedRequests(), approvals: seedApprovals(), sessions: seedSessions() });
  return states.get(key);
}

function accountView(account) {
  const system = SYSTEMS[account.systemId];
  return { ...account, systemName: system.name, ip: system.ip, platform: system.platform, workgroup: system.workgroup, status: 'Available' };
}

function requestView(r) {
  const rest = { ...r };
  delete rest.password;
  const a = ACCOUNTS[r.accountId];
  const expired = r.status === 'Approved' && r.expiresAt && new Date(r.expiresAt) <= new Date();
  return { ...rest, status: expired ? 'Expired' : r.status, account: a.name, systemName: SYSTEMS[a.systemId].name, platform: SYSTEMS[a.systemId].platform, directory: a.directory || '' };
}

function getWorkspace(demoId) {
  const s = stateFor(demoId);
  return {
    user: USER,
    site: SITE,
    accessPolicy: ACCESS_POLICY,
    ticketSystems: TICKET_SYSTEMS,
    accounts: Object.values(ACCOUNTS).map(accountView),
    systems: Object.values(SYSTEMS).map((sys) => ({ ...sys, accountCount: Object.values(ACCOUNTS).filter((a) => a.systemId === sys.id).length })),
    resourceBrokers: RESOURCE_BROKERS,
    requests: s.requests.map(requestView),
    approvals: s.approvals.map(requestView),
    sessions: {
      active: s.sessions.active.map((x) => ({ ...x, account: ACCOUNTS[x.accountId].name })),
      completed: s.sessions.completed.map((x) => ({ ...x, account: ACCOUNTS[x.accountId].name })),
    },
  };
}

function resetDemo(demoId) {
  states.delete(demoId || '');
}

function validationError(message) {
  const err = new Error(message);
  err.name = 'ValidationError';
  return err;
}

/**
 * Applies the access policy to a request: resolves how the target platform
 * releases credentials and works out the release window.
 */
function buildRelease(account, request) {
  const system = SYSTEMS[account.systemId];
  const handler = PLATFORM_RELEASE_HANDLERS[system.platform];
  const rotateOnCheckin = handler.changeAfterRelease;
  if (request.accessType === 'session' && handler.sessionProtocol === 'Web') {
    throw validationError(`${system.platform} accounts do not support proxied sessions; request the password instead`);
  }
  return {
    connector: handler.connector,
    checkoutMode: handler.checkoutMode,
    protocol: request.accessType === 'session' ? handler.sessionProtocol : null,
    rotateOnCheckin,
    expiresAt: new Date(Date.now() + request.durationMinutes * 60000).toISOString(),
  };
}

function normalizeRequest(data) {
  const reason = typeof data.reason === 'string' ? data.reason.trim() : '';
  const durationMinutes = Number(data.durationMinutes);
  const accessType = data.accessType === 'session' ? 'session' : 'password';
  const ticketSystem = TICKET_SYSTEMS.includes(data.ticketSystem) ? data.ticketSystem : '';
  const ticketNumber = typeof data.ticketNumber === 'string' ? data.ticketNumber.trim().slice(0, 40) : '';
  if (ACCESS_POLICY.reasonRequired && !reason) throw validationError('A reason is required by the access policy');
  if (reason.length > 200) throw validationError('Reason must be 200 characters or fewer');
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > ACCESS_POLICY.maxMinutes) {
    throw validationError(`Duration must be between 15 minutes and ${ACCESS_POLICY.maxMinutes / 60} hours`);
  }
  if (ticketSystem && !ticketNumber) throw validationError(`Enter a ${ticketSystem} ticket number`);
  return { reason, durationMinutes, accessType, ticketSystem, ticketNumber };
}

async function submitAccessRequest(data) {
  const startTime = Date.now();
  const account = ACCOUNTS[data.accountId];
  const system = SYSTEMS[account.systemId];
  const requestId = data.requestId || uuidv4();
  const request = normalizeRequest(data);
  const psRequestId = nextRequestId++;

  logger.info('Submitting Password Safe access request', {
    psRequestId, requestId, accountId: account.id, platform: system.platform, accessType: request.accessType, service: SERVICE, route: ROUTE,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 700 + Math.random() * 400));

    const release = buildRelease(account, request);

    incrementMetric('ps.access_request.success', { route: ROUTE });
    recordTiming('ps.access_request.latency', Date.now() - startTime, { route: ROUTE });

    const record = {
      requestId: psRequestId,
      accountId: account.id,
      type: request.accessType === 'session' ? `${release.protocol} Session` : 'Password',
      requested: new Date().toISOString(),
      durationMinutes: request.durationMinutes,
      reason: request.reason,
      ticket: request.ticketSystem ? `${request.ticketSystem} ${request.ticketNumber}` : '',
      status: 'Approved',
      approvedBy: ACCESS_POLICY.name,
      expiresAt: release.expiresAt,
      rotateOnCheckin: release.rotateOnCheckin,
    };
    stateFor(data.demoId).requests.unshift(record);
    return { success: true, request: requestView(record) };
  } catch (error) {
    error.psRequestId = psRequestId;
    if (error.name === 'ValidationError') throw error;

    const duration = Date.now() - startTime;
    incrementMetric('ps.access_request.failure', { route: ROUTE, errorClass: error.name });
    recordTiming('ps.access_request.latency', duration, { route: ROUTE, error: 'true' });

    logger.error('Password Safe access request failed', {
      psRequestId, requestId, accountId: account.id, platform: system.platform, error: error.message, errorClass: error.name, durationMs: duration, service: SERVICE,
    });

    if (data.alertsSuppressed) throw error;

    Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, source: 'beyondtrust-password-safe-request', alert_path: 'instant' },
      extra: { psRequestId, accountId: account.id, platform: system.platform, system: system.name },
    });

    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: 'app/services/verticals/a137e241.js \u2014 buildRelease',
      errorType: error.name || 'Error',
      errorValue: error.message,
      customer: 'a137e241',
      devinUserId: data.devinUserId,
      devinEmail: data.devinEmail,
      devinOrgId: data.devinOrgId,
      slackMemberIdFallback: SLACK_MEMBER_ID,
      service: SERVICE,
      verticalLabel: 'BeyondTrust Password Safe \u2014 Privileged access request',
      skipVulnerablePr: true,
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'platform', value: system.platform },
        { key: 'managed_system', value: system.name },
        { key: 'access_type', value: request.accessType },
      ],
      extra: { psRequestId, account: account.name, system: system.name, platform: system.platform, accessPolicy: ACCESS_POLICY.name },
      level: 'error',
      platform: 'node',
      firstSeen: '',
      lastSeen: new Date().toISOString(),
      count: '',
      shortId: '',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || `${SERVICE}@2026.12`,
      environment: process.env.DD_ENV || 'prod',
      triggeredRule: '',
    }).catch((err) => {
      logger.error('Failed to trigger Devin session from Password Safe access request error', { error: err.message });
    });

    throw error;
  }
}

function findRequest(demoId, id) {
  return stateFor(demoId).requests.find((r) => String(r.requestId) === String(id));
}

function isActive(r) {
  return r.status === 'Approved' && (!r.expiresAt || new Date(r.expiresAt) > new Date());
}

// Synthetic credential for the demo; nothing real is stored or released.
function retrievePassword(demoId, id) {
  const r = findRequest(demoId, id);
  if (!r) return null;
  if (!isActive(r) || r.type !== 'Password') throw validationError('This request has no active password release');
  if (!r.password) r.password = `${crypto.randomBytes(12).toString('base64').replace(/[+/=]/g, '').slice(0, 16)}!7`;
  return r.password;
}

function checkInRequest(demoId, id) {
  const r = findRequest(demoId, id);
  if (!r) return null;
  if (!isActive(r)) throw validationError('Only active requests can be checked in');
  r.status = 'Checked in';
  return requestView(r);
}

module.exports = {
  submitAccessRequest,
  buildRelease,
  retrievePassword,
  checkInRequest,
  getWorkspace,
  resetDemo,
  ACCOUNTS,
  SYSTEMS,
  PLATFORM_RELEASE_HANDLERS,
  ACCESS_POLICY,
  USER,
};
