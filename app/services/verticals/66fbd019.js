const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const jira = require('../jira');
const { getCustomerConfig } = require('../../../config/customers');

const SLUG = '66fbd019';
const SERVICE = 'customer-66fbd019-iris-transmit';
const ROUTE = '/api/66fbd019/batches/:batchId/transmit';
const REPO = 'COG-GTM/event-driven-devin';

const JIRA_PROJECT_KEY = process.env.JIRA_PROJECT_KEY_66FBD019 || 'DV';
const JIRA_ISSUE_TYPE = process.env.JIRA_ISSUE_TYPE_66FBD019 || 'Task';
const JIRA_SUBTASK_TYPE = process.env.JIRA_SUBTASK_TYPE_66FBD019 || 'Sub-task';
const JIRA_ASSIGNEE_ACCOUNT_ID = process.env.JIRA_ASSIGNEE_ACCOUNT_ID_66FBD019 || '';
// Sessions are created in the Devin GTM org as the demo owner, whatever identity the browser forwards.
const OWNER = Object.freeze({
  email: process.env.DEVIN_EMAIL_66FBD019 || 'devanshi.gupta@cognition.ai',
  devinUserId: process.env.DEVIN_USER_ID_66FBD019 || 'google-oauth2|108095284777258271606',
  devinOrgId: process.env.DEVIN_ORG_ID_66FBD019 || 'org_69IXJFLrljx8zSAw',
});
const JIRA_SITE = 'cog-gtm.atlassian.net';
const JIRA_BOARD_URL = `https://${JIRA_SITE}/issues/?jql=${encodeURIComponent(`project = ${JIRA_PROJECT_KEY} ORDER BY created DESC`)}`;
const DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const TAX_YEAR = 2025;

const FORM_TYPES = {
  '1099-NEC': { label: 'Nonemployee Compensation' },
  '1099-MISC': { label: 'Miscellaneous Information' },
  '1099-INT': { label: 'Interest Income' },
  '1099-DIV': { label: 'Dividends and Distributions' },
  '1099-B': { label: 'Proceeds From Broker and Barter Exchange Transactions' },
  '1099-K': { label: 'Payment Card and Third Party Network Transactions' },
  '1099-DA': { label: 'Digital Asset Proceeds From Broker Transactions', isNew: true },
};

// Form type -> IRIS A2A schema used to build the transmission manifest.
const IRIS_SCHEMA_MAP = {
  '1099-NEC': { schemaId: 'IRS1099NEC', schemaVersion: '2025v1.0' },
  '1099-MISC': { schemaId: 'IRS1099MISC', schemaVersion: '2025v1.0' },
  '1099-INT': { schemaId: 'IRS1099INT', schemaVersion: '2025v1.0' },
  '1099-DIV': { schemaId: 'IRS1099DIV', schemaVersion: '2025v1.0' },
  '1099-B': { schemaId: 'IRS1099B', schemaVersion: '2025v1.1' },
  '1099-K': { schemaId: 'IRS1099K', schemaVersion: '2025v1.0' },
};

const BATCHES = {
  'TY25-0412': {
    id: 'TY25-0412',
    payer: 'Northwind Payroll Services, Inc.',
    payerTin: '**-***4471',
    preparedBy: 'Alicia Moreno',
    forms: [
      { type: '1099-NEC', count: 1284, amount: 18420350.0 },
      { type: '1099-MISC', count: 312, amount: 2104880.25 },
      { type: '1099-INT', count: 96, amount: 48210.77 },
    ],
  },
  'TY25-0419': {
    id: 'TY25-0419',
    payer: 'Contoso Digital Markets LLC',
    payerTin: '**-***9026',
    preparedBy: 'Ravi Shah',
    forms: [
      { type: '1099-B', count: 2210, amount: 96311402.6 },
      { type: '1099-INT', count: 418, amount: 211845.12 },
      { type: '1099-DA', count: 3842, amount: 41877209.33 },
    ],
  },
};

const WORKSTREAMS = [
  {
    id: 'fix',
    summary: 'Root-cause fix and regression test',
    directive: 'Reproduce the `TY25-0419` failure yourself first (step 1 commands), then find and fix the root cause of the transmission failure in `app/services/verticals/66fbd019.js`. A form type the IRIS manifest cannot handle must fail with an explicit 422 `ValidationError` naming the form type, never a `TypeError`. Add a regression test that fails before the fix and passes after. Open a PR against `main` whose title starts with the parent Jira key.',
  },
  {
    id: 'sweep',
    summary: 'Blast-radius sweep across every form type and batch',
    directive: 'Read-only. Check every entry in `FORM_TYPES` and every batch in `BATCHES` against what the IRIS manifest builder needs. Report which form types and payers are affected, with form counts and dollar totals, as a comment on your sub-task. No PR.',
  },
  {
    id: 'prevention',
    summary: 'Prevention control in CI',
    directive: 'Add a standalone check (script + Jest test under `tests/`) that fails CI when a supported form type cannot be transmitted to IRIS, so this class of failure cannot ship again. Open a separate PR against `main` whose title starts with the parent Jira key; its check is expected to fail until the workstream 1 fix PR merges, so say in the PR body that it depends on that PR. Do not edit the service fix itself.',
  },
  {
    id: 'impact',
    summary: 'Customer impact and filing-deadline triage',
    directive: 'Read-only. Using the batch fixtures, list affected payers, recipient counts and amounts, and rank them against the January 31 recipient/IRS filing deadline and IRS late-filing penalty tiers. Post the triage table and a short customer-facing status note as a comment on your sub-task. No PR.',
  },
];

const recentTickets = new Map();

function validationError(message, code) {
  const error = new Error(message);
  error.name = 'ValidationError';
  error.code = code;
  error.statusCode = 400;
  return error;
}

function getBatch(batchId) {
  const batch = Object.prototype.hasOwnProperty.call(BATCHES, batchId) ? BATCHES[batchId] : null;
  if (!batch) return null;
  const forms = batch.forms.map((f) => ({ ...f, label: FORM_TYPES[f.type].label, isNew: Boolean(FORM_TYPES[f.type].isNew) }));
  return {
    id: batch.id,
    taxYear: TAX_YEAR,
    payer: batch.payer,
    payerTin: batch.payerTin,
    preparedBy: batch.preparedBy,
    status: 'Ready to transmit',
    forms,
    totalForms: forms.reduce((sum, f) => sum + f.count, 0),
    totalAmount: Math.round(forms.reduce((sum, f) => sum + f.amount, 0) * 100) / 100,
  };
}

function listBatches() {
  return Object.keys(BATCHES).map((id) => {
    const b = getBatch(id);
    return { id: b.id, payer: b.payer, totalForms: b.totalForms, formTypes: b.forms.map((f) => f.type) };
  });
}

function buildIrisManifest(batch) {
  const submissions = batch.forms.map((form) => {
    const schema = IRIS_SCHEMA_MAP[form.type];
    return {
      formType: form.type,
      schemaId: schema.schemaId,
      schemaVersion: schema.schemaVersion,
      recordCount: form.count,
      totalAmount: form.amount,
    };
  });
  return {
    taxYear: batch.taxYear,
    transmitterControlCode: 'DG5BW',
    payerTin: batch.payerTin,
    submissions,
    recordCount: submissions.reduce((sum, s) => sum + s.recordCount, 0),
  };
}

/* ------------------------------------------------------------------ */
/*  Jira                                                               */
/* ------------------------------------------------------------------ */

const text = (value, marks) => (marks ? { type: 'text', text: String(value), marks } : { type: 'text', text: String(value) });
const link = (label, href) => text(label, [{ type: 'link', attrs: { href } }]);
const strong = (value) => text(value, [{ type: 'strong' }]);
const code = (value) => text(value, [{ type: 'code' }]);
const para = (...content) => ({ type: 'paragraph', content });
const heading = (value, level = 3) => ({ type: 'heading', attrs: { level }, content: [text(value)] });
const bullets = (items) => ({
  type: 'bulletList',
  content: items.map((content) => ({ type: 'listItem', content: [para(...content)] })),
});
const ordered = (items) => ({
  type: 'orderedList',
  content: items.map((content) => ({ type: 'listItem', content: [para(...content)] })),
});
const codeBlock = (value, language = 'text') => ({ type: 'codeBlock', attrs: { language }, content: [text(value)] });
const usd = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function sentryIssueUrl(eventId) {
  const org = process.env.SENTRY_ORG_SLUG || 'sentry-org';
  const project = process.env.SENTRY_PROJECT_ID || '';
  return `https://${org}.sentry.io/issues/?project=${project}&query=${eventId || 'is%3Aunresolved'}`;
}

function trimStack(stack) {
  const root = `${process.cwd()}/`;
  return String(stack || '').split('\n').slice(0, 8).map((line) => line.split(root).join('')).join('\n');
}

function buildJiraDescription({ error, transmissionId, batch, sentryEventId, sentryUrl }) {
  return {
    type: 'doc',
    version: 1,
    content: [
      para(
        strong('Auto-filed from Sentry. '),
        text(`Transmitting tax year ${batch.taxYear} information returns to the IRS IRIS A2A channel failed for batch ${batch.id} (${batch.payer}). `),
        text('Devin has been assigned and is splitting the work into the parallel sub-tasks below.'),
      ),
      heading('Error'),
      bullets([
        [strong('Exception: '), code(`${error.name}: ${error.message}`)],
        [strong('Culprit: '), code('app/services/verticals/66fbd019.js - buildIrisManifest')],
        [strong('Route: '), code(ROUTE)],
        [strong('Service: '), code(SERVICE)],
        [strong('Sentry event: '), sentryEventId ? link(sentryEventId, sentryUrl) : text('n/a')],
        [strong('Transmission ID: '), code(transmissionId)],
      ]),
      heading('Stack trace'),
      codeBlock(trimStack(error.stack), 'javascript'),
      heading('Business impact'),
      bullets([
        [text(`${batch.totalForms.toLocaleString()} information returns (${usd(batch.totalAmount)} reported) for ${batch.payer} are not transmitted to the IRS.`)],
        [text('FIRE is retired after December 31; IRIS is the only e-file channel, so there is no fallback route for this batch.')],
        [text('Recipient copies and IRS filing are due January 31; missed or late returns accrue per-return IRS penalties.')],
      ]),
      heading('Context'),
      bullets([
        [strong('Batch: '), text(`${batch.id} - ${batch.payer} (TIN ${batch.payerTin}), prepared by ${batch.preparedBy}`)],
        [strong('Form types in batch: '), text(batch.forms.map((f) => `${f.type} x${f.count.toLocaleString()}`).join(', '))],
        [strong('Healthy comparison: '), text('batch TY25-0412 (Northwind Payroll Services) transmits successfully.')],
      ]),
      heading('Steps to reproduce'),
      ordered([
        [text('Open '), code(`/${SLUG}`), text(' and select batch TY25-0419 Contoso Digital Markets LLC.')],
        [text('Click '), strong('Transmit to IRS IRIS'), text('.')],
        [text('Observe the transmission error and the Sentry event above.')],
      ]),
      heading('Expected vs actual'),
      bullets([
        [strong('Expected: '), text('The batch transmits to IRIS and an IRIS receipt ID is returned.')],
        [strong('Actual: '), text(`The transmission throws ${error.name} and nothing is sent to the IRS.`)],
      ]),
      heading('Parallel workstreams'),
      ordered(WORKSTREAMS.map((w) => [strong(w.summary)])),
      heading('Acceptance criteria'),
      bullets([
        [text('Batch TY25-0419 transmits and returns an IRIS receipt ID.')],
        [text('A form type that cannot be transmitted fails with an explicit validation error naming the form type, not a TypeError.')],
        [text('A regression test and a CI check cover every supported form type.')],
        [text('Batch TY25-0412 continues to transmit unchanged.')],
      ]),
      heading('Repository'),
      para(link(REPO, `https://github.com/${REPO}`)),
    ],
  };
}

async function fileParentTicket(context) {
  if (!jira.isConfigured()) {
    logger.warn('Jira not configured — skipping 66fbd019 ticket', { transmissionId: context.transmissionId });
    return null;
  }
  try {
    const issue = await jira.createIssue({
      projectKey: JIRA_PROJECT_KEY,
      issueType: JIRA_ISSUE_TYPE,
      summary: `[1099 Reporting] IRIS transmission fails with ${context.error.name} for batch ${context.batch.id}`,
      description: buildJiraDescription(context),
      labels: ['devin-triage', SLUG],
      priority: 'High',
      assigneeAccountId: JIRA_ASSIGNEE_ACCOUNT_ID || undefined,
    });
    logger.info('66fbd019 Jira ticket created', { key: issue.key, transmissionId: context.transmissionId });
    return issue;
  } catch (error) {
    logger.error('Failed to create 66fbd019 Jira ticket', {
      transmissionId: context.transmissionId,
      error: error.message,
      status: error.response?.status,
      data: error.response?.data,
    });
    return null;
  }
}

async function fileWorkstreamSubtasks(parent) {
  if (!parent) return [];
  const results = await Promise.allSettled(WORKSTREAMS.map((w, i) => jira.createIssue({
    projectKey: JIRA_PROJECT_KEY,
    issueType: JIRA_SUBTASK_TYPE,
    parentKey: parent.key,
    summary: `[${parent.key}] Workstream ${i + 1}: ${w.summary}`,
    description: `${w.directive}\n\nParent ticket: ${parent.url}`,
    labels: ['devin-triage', SLUG, `workstream-${w.id}`],
  })));
  return results.map((r, i) => {
    if (r.status === 'fulfilled') return { ...WORKSTREAMS[i], key: r.value.key, url: r.value.url };
    logger.warn('Failed to create 66fbd019 workstream sub-task', { parent: parent.key, workstream: WORKSTREAMS[i].id, error: r.reason?.message });
    return { ...WORKSTREAMS[i], key: null, url: null };
  });
}

const REMEDIATION_DIRECTIVE = [
  `*Repository:* \`${REPO}\``,
  '',
  'The failing code path is the 1099 Reporting IRIS transmission:',
  '- Service: `app/services/verticals/66fbd019.js` (`buildIrisManifest`)',
  '- Route: `app/routes/verticals/66fbd019.js`',
  '- Page: `app/public/verticals/66fbd019.html` (served at `/66fbd019`)',
  '- Tests: `tests/66fbd019-iris-transmit.test.js`',
  '',
  '*How to run this — you are the coordinator:*',
  '1. *Reproduce the bug before anything else — this is a gate.* Start the app with integrations disabled so the repro files no new ticket or session: `env -i PATH="$PATH" HOME="$HOME" PORT=3100 node app/server.js`. Then:',
  '   - `curl -s -w "\\nHTTP %{http_code}\\n" -X POST localhost:3100/api/66fbd019/batches/TY25-0419/transmit -H "Content-Type: application/json" -d "{}"` must return HTTP 500 with a `TypeError`.',
  '   - The same call for `TY25-0412` must return HTTP 200 with a `receiptId`.',
  '   - In the browser, open `localhost:3100/66fbd019`, select `TY25-0419`, click *Transmit to IRS IRIS*, and screenshot the error overlay.',
  '   - Run `npx jest tests/66fbd019-iris-transmit.test.js` for the baseline.',
  '   Post the commands, both responses and the screenshot on the parent Jira ticket as the reproduction. If the failure does not reproduce, say so on the ticket and stop: do not start any workstream.',
  `2. Comment on the parent Jira ticket that triage has started and move it to *In Progress*. Use the Atlassian MCP (cloudId \`${JIRA_SITE}\`) for every Jira action in this session and in every child session; do not use \`JIRA_EMAIL\`/\`JIRA_API_TOKEN\` or any personal Jira login.`,
  '3. *Start the four workstreams below as child Devin sessions in parallel* — one child per Jira sub-task, all launched at once, each with its sub-task key, the parent key, this repository and the exact reproduction steps and output from step 1. Comment each child session link on its sub-task and list all four links on the parent ticket.',
  '4. Each child moves its sub-task to *In Progress*, does only its workstream, comments its result (PR link or report) on its sub-task, and moves it to *In Review* (PR) or *Done* (report).',
  '5. When all children finish: post a roll-up comment on the parent ticket with the root cause, both PR links, the sweep and impact findings, and validation results; move the parent to *In Review*.',
  '',
  '*Rules for every PR:* reproduce the failure on your own branch before changing code; fix the root cause, not the symptom; include the before and after reproduction output (curl status and body) in the PR body; `npm test` and `npm run lint` pass (the prevention PR alone may stay red until the fix PR merges, and must say so); verify `/66fbd019` in the browser (both batches); PR title starts with the parent Jira key; PR body ends with the line `Devin-Org: engineering`; wait for CI and Devin Review and address comments; do not merge.',
].join('\n');

function buildJiraFilingSteps({ error, batch, sentryEventId, sentryUrl }) {
  const subtasks = WORKSTREAMS.map((w, i) => `   - \`[<parent key>] Workstream ${i + 1}: ${w.summary}\` (labels \`devin-triage\`, \`${SLUG}\`, \`workstream-${w.id}\`; description: its workstream directive below plus the parent link)`);
  return [
    `*Jira ticket:* not filed yet. *Step 0 — file it yourself before anything else,* with the Atlassian MCP (cloudId \`${JIRA_SITE}\`), in project \`${JIRA_PROJECT_KEY}\`:`,
    `1. Create a *${JIRA_ISSUE_TYPE}*, priority High,${JIRA_ASSIGNEE_ACCOUNT_ID ? ` assignee account \`${JIRA_ASSIGNEE_ACCOUNT_ID}\`,` : ''} labels \`devin-triage\` and \`${SLUG}\`, summary \`[1099 Reporting] IRIS transmission fails with ${error.name} for batch ${batch.id}\`. Description sections: Error (\`${error.name}: ${error.message}\`, culprit \`app/services/verticals/66fbd019.js - buildIrisManifest\`, route \`${ROUTE}\`, service \`${SERVICE}\`, Sentry event ${sentryEventId ? `${sentryEventId} ${sentryUrl}` : 'n/a'}); Business impact (${batch.totalForms.toLocaleString()} returns, ${usd(batch.totalAmount)} for ${batch.payer} not transmitted; IRIS is the only e-file channel once FIRE retires; January 31 deadline); Steps to reproduce on \`/${SLUG}\` (select ${batch.id}, click *Transmit to IRS IRIS*); Expected vs actual; the four parallel workstreams; Acceptance criteria; repository link. Describe the symptom and evidence only, not the root cause.`,
    `2. Create one *${JIRA_SUBTASK_TYPE}* per workstream under it, all at once:`,
    ...subtasks,
    '3. Comment this session\'s URL on the parent and on each sub-task, then use those keys for every step below.',
  ];
}

function buildPromptAppendix(issue, subtasks, sentryEventId, context) {
  const header = issue
    ? [`*Jira ticket:* ${issue.key} - ${issue.url}`]
    : buildJiraFilingSteps({ sentryEventId, ...context });
  if (sentryEventId) header.push(`*Sentry event ID:* \`${sentryEventId}\``);
  const fallback = issue ? ' (no Jira sub-task - post its result on the parent ticket)' : '';
  const streams = WORKSTREAMS.map((w, i) => {
    const sub = subtasks.find((s) => s.id === w.id);
    const key = sub?.key ? ` (${sub.key} - ${sub.url})` : fallback;
    return `${i + 1}. *${w.summary}*${key} — ${w.directive}`;
  });
  return [...header, '', REMEDIATION_DIRECTIVE, '', '*Parallel workstreams (one child session each):*', ...streams].join('\n');
}

async function linkSessionOnTickets(issue, subtasks, alertResult) {
  const sessionUrl = alertResult?.session?.url;
  if (!issue || !sessionUrl) return;
  const filed = subtasks.filter((s) => s.key);
  const keys = [issue.key, ...filed.map((s) => s.key)];
  await Promise.all(keys.map((key) => jira.addComment(
    key,
    key === issue.key
      ? `Devin is investigating this issue: ${sessionUrl}\n\nThe coordinator session will fan out ${WORKSTREAMS.length} parallel child sessions, one per workstream (${filed.length} filed as sub-tasks).`
      : `Devin coordinator session: ${sessionUrl} — a child session for this workstream will be linked here.`,
  ).catch((error) => {
    logger.warn('Failed to comment Devin session on Jira ticket', { key, error: error.message });
  })));
}

function startRemediation({ error, batch, issue, sentryEventId, sentryUrl, transmissionId }) {
  return fileWorkstreamSubtasks(issue)
    .then((subtasks) => createSessionAndAlert({
      title: issue ? `${issue.key}: 1099 IRIS transmission failure` : '1099 IRIS transmission failure',
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: sentryUrl,
      culprit: 'app/services/verticals/66fbd019.js — buildIrisManifest',
      errorType: error.name || 'Error',
      errorValue: error.message,
      devinUserId: OWNER.devinUserId,
      devinEmail: OWNER.email,
      devinOrgId: OWNER.devinOrgId,
      service: SERVICE,
      verticalLabel: '1099 Reporting IRIS transmission',
      promptAppendix: buildPromptAppendix(issue, subtasks, sentryEventId, { error, batch, sentryUrl }),
      customer: SLUG,
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'batch_id', value: batch.id },
        ...(issue ? [{ key: 'jira', value: issue.key }] : []),
      ],
      extra: { transmissionId, jiraKey: issue?.key || '', jiraUrl: issue?.url || '' },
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
    }).then((result) => linkSessionOnTickets(issue, subtasks, result)))
    .catch((alertError) => {
      logger.error('Failed to start Devin remediation for 66fbd019', { error: alertError.message, transmissionId });
    });
}

/* ------------------------------------------------------------------ */
/*  Transmit                                                           */
/* ------------------------------------------------------------------ */

async function transmitBatch(data) {
  const startTime = Date.now();
  const batch = getBatch(data.batchId);
  if (!batch) throw validationError('Select a filing batch before transmitting.', 'IRIS_BATCH_REQUIRED');
  const transmissionId = `IRIS-${uuidv4().slice(0, 8).toUpperCase()}`;

  logger.info('Transmitting 1099 batch to IRIS', { transmissionId, batchId: batch.id, service: SERVICE, route: ROUTE });

  try {
    const manifest = buildIrisManifest(batch);
    incrementMetric('iris_transmit.success', { route: ROUTE, batchId: batch.id });
    recordTiming('iris_transmit.latency', Date.now() - startTime, { route: ROUTE });
    return {
      success: true,
      transmissionId,
      status: 'accepted',
      receiptId: `${TAX_YEAR}-${batch.id.slice(-4)}-${transmissionId.slice(5)}`,
      manifest,
      batch,
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    incrementMetric('iris_transmit.failure', { route: ROUTE, batchId: batch.id, errorClass: error.name });
    recordTiming('iris_transmit.latency', duration, { route: ROUTE, error: 'true' });
    logger.error('IRIS transmission failed', {
      transmissionId, error: error.message, errorClass: error.name, durationMs: duration, batchId: batch.id, service: SERVICE,
    });

    const signature = `${batch.id}|${error.name}|${error.message}`;
    const recent = recentTickets.get(signature);
    if (recent && Date.now() - recent.at < DEDUPE_WINDOW_MS) {
      error.transmissionId = transmissionId;
      error.sentryEventId = recent.sentryEventId;
      error.jira = recent.jira;
      error.devinAssigned = recent.devinAssigned;
      throw error;
    }

    const sentryEventId = Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, batch_id: batch.id, alert_path: 'instant' },
      extra: { transmissionId, formTypes: batch.forms.map((f) => f.type) },
    });
    const sentryUrl = sentryIssueUrl(sentryEventId);
    const issue = await fileParentTicket({ error, transmissionId, batch, sentryEventId, sentryUrl });
    const jiraRef = issue ? { key: issue.key, url: issue.url } : null;
    const devinAssigned = Boolean(getCustomerConfig(SLUG).apiKey);
    recentTickets.set(signature, { at: Date.now(), sentryEventId, jira: jiraRef, devinAssigned });

    startRemediation({ error, batch, issue, sentryEventId, sentryUrl, transmissionId });

    error.transmissionId = transmissionId;
    error.sentryEventId = sentryEventId;
    error.jira = jiraRef;
    error.devinAssigned = devinAssigned;
    throw error;
  }
}

module.exports = {
  transmitBatch,
  getBatch,
  listBatches,
  buildIrisManifest,
  buildJiraDescription,
  buildPromptAppendix,
  FORM_TYPES,
  IRIS_SCHEMA_MAP,
  BATCHES,
  WORKSTREAMS,
  REMEDIATION_DIRECTIVE,
  JIRA_PROJECT_KEY,
  JIRA_BOARD_URL,
  OWNER,
  _recentTickets: recentTickets,
};
