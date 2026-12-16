/* global describe, expect, test, jest, beforeEach */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: { url: 'https://app.devin.ai/sessions/abc' } })),
}));
jest.mock('../app/services/jira', () => ({
  isConfigured: jest.fn(() => true),
  createIssue: jest.fn(() => Promise.resolve({ id: '1', key: 'DV-900', url: 'https://cog-gtm.atlassian.net/browse/DV-900' })),
  addComment: jest.fn(() => Promise.resolve({ id: '2' })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const jira = require('../app/services/jira');
const routes = require('../app/routes/verticals/66fbd019');
const {
  transmitBatch, getBatch, buildIrisManifest, buildPromptAppendix, WORKSTREAMS, JIRA_PROJECT_KEY, OWNER,
} = require('../app/services/verticals/66fbd019');

function request(method, path, body) {
  const app = express();
  app.use(express.json());
  app.use(routes);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path,
        method,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => server.close(() => resolve({ status: res.statusCode, body: JSON.parse(raw) })));
      });
      req.on('error', (err) => server.close(() => reject(err)));
      req.end(payload);
    });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('batch fixtures', () => {
  test('TY25-0412 totals its forms', () => {
    const batch = getBatch('TY25-0412');
    expect(batch.totalForms).toBe(1692);
    expect(batch.forms.map((f) => f.type)).toEqual(['1099-NEC', '1099-MISC', '1099-INT']);
  });

  test('unknown and prototype keys are not batches', () => {
    expect(getBatch('nope')).toBeNull();
    expect(getBatch('__proto__')).toBeNull();
  });
});

describe('transmitBatch', () => {
  test('TY25-0412 is accepted with a receipt and files nothing', async () => {
    const result = await transmitBatch({ batchId: 'TY25-0412' });
    expect(result.success).toBe(true);
    expect(result.status).toBe('accepted');
    expect(result.receiptId).toMatch(/^2025-0412-/);
    expect(result.manifest.recordCount).toBe(1692);
    expect(result.manifest.submissions.map((s) => s.schemaId)).toEqual(['IRS1099NEC', 'IRS1099MISC', 'IRS1099INT']);
    expect(jira.createIssue).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('an unknown batch is a 400 with no ticket or session', async () => {
    await expect(transmitBatch({ batchId: 'TY25-9999' })).rejects.toMatchObject({
      statusCode: 400, code: 'IRIS_BATCH_REQUIRED',
    });
    expect(jira.createIssue).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('manifest for TY25-0412 carries every form', () => {
    const manifest = buildIrisManifest(getBatch('TY25-0412'));
    expect(manifest.submissions).toHaveLength(3);
    expect(manifest.taxYear).toBe(2025);
  });
});

describe('remediation wiring', () => {
  test('defaults to the DV project', () => {
    expect(JIRA_PROJECT_KEY).toBe('DV');
  });

  test('creates sessions in the Devin GTM org as the demo owner', () => {
    expect(OWNER).toEqual({
      email: 'devanshi.gupta@cognition.ai',
      devinUserId: 'google-oauth2|108095284777258271606',
      devinOrgId: 'org_69IXJFLrljx8zSAw',
    });
  });

  test('prompt lists one parallel child session per sub-task', () => {
    const subtasks = WORKSTREAMS.map((w, i) => ({ ...w, key: `DV-90${i + 1}`, url: `https://x/DV-90${i + 1}` }));
    const prompt = buildPromptAppendix({ key: 'DV-900', url: 'https://x/DV-900' }, subtasks, 'evt1');
    expect(prompt).toContain('*Jira ticket:* DV-900');
    expect(prompt).toContain('child Devin sessions in parallel');
    expect(prompt).toContain('Reproduce the bug before anything else');
    expect(prompt).toContain('batches/TY25-0419/transmit');
    expect(prompt).toContain('do not start any workstream');
    subtasks.forEach((s) => expect(prompt).toContain(s.key));
    expect(prompt).toContain('Devin-Org: engineering');
  });

  test('prompt has the session file the Jira ticket and sub-tasks when the server could not', () => {
    const error = new TypeError("Cannot read properties of undefined (reading 'schemaId')");
    const prompt = buildPromptAppendix(null, [], 'evt1', { error, batch: getBatch('TY25-0419'), sentryUrl: 'https://sentry/evt1' });
    expect(prompt).toContain('Step 0');
    expect(prompt).toContain('Atlassian MCP');
    expect(prompt).toContain('project `DV`');
    expect(prompt).toContain('batch TY25-0419');
    WORKSTREAMS.forEach((w, i) => expect(prompt).toContain(`Workstream ${i + 1}: ${w.summary}`));
    expect(prompt).not.toContain('skip the Jira steps');
    expect(prompt).toContain('do not use `JIRA_EMAIL`/`JIRA_API_TOKEN`');
  });
});

describe('routes', () => {
  test('GET /api/66fbd019/batches lists both batches', async () => {
    const res = await request('GET', '/api/66fbd019/batches');
    expect(res.body.batches.map((b) => b.id)).toEqual(['TY25-0412', 'TY25-0419']);
  });

  test('GET /api/66fbd019/batches/:id returns 404 for unknown batches', async () => {
    const res = await request('GET', '/api/66fbd019/batches/nope');
    expect(res.status).toBe(404);
  });

  test('POST transmit succeeds for TY25-0412', async () => {
    const res = await request('POST', '/api/66fbd019/batches/TY25-0412/transmit', {});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});
