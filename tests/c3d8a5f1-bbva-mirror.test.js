/* global describe, expect, test, jest, beforeEach, afterAll */

const mockPost = jest.fn();
const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('axios', () => ({
  post: (...args) => mockPost(...args),
  create: () => ({ post: (...a) => mockPost(...a), get: (...a) => mockGet(...a), put: (...a) => mockPut(...a) }),
}));

const express = require('express');
const http = require('http');
const routes = require('../app/routes/verticals/c3d8a5f1');
const svc = require('../app/services/verticals/c3d8a5f1');

const ENV_KEYS = ['LINEAR_API_KEY', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'BBVA_MIRROR_PRESENTER_KEY', 'BBVA_IDEAS_PRESENTER_KEY', 'NODE_ENV'];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

function request(method, urlPath, { body, headers = {} } = {}) {
  const app = express();
  app.use(express.json());
  app.use(routes);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port: server.address().port, path: urlPath, method,
        headers: { 'Content-Type': 'application/json', ...headers, 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => server.close(() => resolve({ status: res.statusCode, text: data, body: res.headers['content-type']?.includes('json') ? JSON.parse(data) : null })));
      });
      req.on('error', reject);
      req.end(payload);
    });
  });
}

const gql = (data) => Promise.resolve({ data: { data } });
const LABEL = { id: 'lbl-1', name: 'bbva-sdlc', color: '#5e6ad2' };
const scoped = (labels = []) => gql({ issues: { nodes: [{ id: 'iss-1', identifier: 'GOL-900', labels: { nodes: labels } }] } });

beforeEach(() => {
  svc.clearCache();
  mockPost.mockReset(); mockGet.mockReset(); mockPut.mockReset();
  Object.assign(process.env, { LINEAR_API_KEY: 'lin_test', JIRA_EMAIL: 'demo@example.com', JIRA_API_TOKEN: 'tok', BBVA_MIRROR_PRESENTER_KEY: 'clave-test' });
  delete process.env.BBVA_IDEAS_PRESENTER_KEY;
  process.env.NODE_ENV = 'test';
});

afterAll(() => {
  ENV_KEYS.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
});

describe('BBVA presenter mirror (c3d8a5f1)', () => {
  test('serves both pages at their unlisted URLs', async () => {
    for (const p of ['/bbva/linear', '/bbva/jira']) {
      const res = await request('GET', p);
      expect(res.status).toBe(200);
      expect(res.text).toContain('Panel del presentador');
    }
  });

  test('lists BBVA-scoped Linear issues for the Golden Demos team', async () => {
    mockPost.mockReturnValueOnce(gql({
      issues: { nodes: [{ identifier: 'GOL-437', title: 'BBVA: resumen', state: { id: 's1', name: 'Todo', type: 'unstarted' }, labels: { nodes: [LABEL] } }] },
      team: { key: 'GOL', name: 'Golden Demos', states: { nodes: [{ id: 's2', name: 'Done', position: 2 }, { id: 's1', name: 'Todo', position: 1 }] } },
    }));
    const res = await request('GET', '/api/c3d8a5f1/linear/issues');
    expect(res.status).toBe(200);
    expect(res.body.issues[0].labels).toEqual([LABEL]);
    expect(res.body.states.map((s) => s.name)).toEqual(['Todo', 'Done']);
    const { variables } = mockPost.mock.calls[0][1];
    expect(variables.filter.team.id.eq).toBe('16e7eee6-19af-42bf-961f-04f445871fb3');
    expect(JSON.stringify(variables.filter.or)).toContain('bbva-sdlc');
  });

  test('issue detail outside the BBVA scope is a 404', async () => {
    mockPost.mockReturnValueOnce(gql({ issues: { nodes: [] } }));
    const res = await request('GET', '/api/c3d8a5f1/linear/issues/GOL-1');
    expect(res.status).toBe(404);
    expect((await request('GET', '/api/c3d8a5f1/linear/issues/ENG-1')).status).toBe(404);
  });

  test('label action requires the presenter key', async () => {
    const res = await request('POST', '/api/c3d8a5f1/linear/issues/GOL-900/label', { body: { add: true }, headers: { 'X-Presenter-Key': 'mala' } });
    expect(res.status).toBe(401);
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('production refuses actions when no presenter key is configured', async () => {
    delete process.env.BBVA_MIRROR_PRESENTER_KEY;
    process.env.NODE_ENV = 'production';
    const res = await request('POST', '/api/c3d8a5f1/linear/issues/GOL-900/label', { body: { add: true } });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PRESENTER_KEY_NOT_CONFIGURED');
  });

  test('adds bbva-sdlc through the real Linear mutation', async () => {
    mockPost
      .mockReturnValueOnce(scoped())
      .mockReturnValueOnce(gql({ issueLabels: { nodes: [{ ...LABEL, team: null }] } }))
      .mockReturnValueOnce(gql({ issueAddLabel: { success: true } }));
    const res = await request('POST', '/api/c3d8a5f1/linear/issues/GOL-900/label', { body: { add: true }, headers: { 'X-Presenter-Key': 'clave-test' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ applied: true, changed: true });
    expect(mockPost.mock.calls[2][1].query).toContain('issueAddLabel');
    expect(mockPost.mock.calls[2][1].variables).toEqual({ id: 'iss-1', labelId: 'lbl-1' });
  });

  test('removing a label that is not there is a no-op', async () => {
    mockPost.mockReturnValueOnce(scoped()).mockReturnValueOnce(gql({ issueLabels: { nodes: [{ ...LABEL, team: null }] } }));
    const res = await request('POST', '/api/c3d8a5f1/linear/issues/GOL-900/label', { body: { add: false }, headers: { 'X-Presenter-Key': 'clave-test' } });
    expect(res.body).toMatchObject({ applied: false, changed: false });
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  const jiraIssue = (key, fields = {}) => ({ data: { key, id: '1', fields: { summary: 'BBVA: resumen', status: { name: 'To Do', statusCategory: { key: 'new' } }, labels: [], ...fields } } });

  test('assigns a demo trigger ticket to the Devin app user and unassigns it', async () => {
    mockGet.mockResolvedValue(jiraIssue('MBA-4089'));
    mockPut.mockResolvedValue({});
    const headers = { 'X-Presenter-Key': 'clave-test' };
    expect((await request('POST', '/api/c3d8a5f1/jira/issues/MBA-4089/assignee', { body: { assign: true }, headers })).status).toBe(200);
    expect(mockPut).toHaveBeenLastCalledWith('/rest/api/3/issue/MBA-4089/assignee', { accountId: '712020:71bc1d47-64bb-4e3d-a696-1cbf88297355' });
    await request('POST', '/api/c3d8a5f1/jira/issues/MBA-4089/assignee', { body: { assign: false }, headers });
    expect(mockPut).toHaveBeenLastCalledWith('/rest/api/3/issue/MBA-4089/assignee', { accountId: null });
  });

  test('epic stories are read-only and only bbva-frame can be toggled', async () => {
    const headers = { 'X-Presenter-Key': 'clave-test' };
    mockGet.mockResolvedValue(jiraIssue('MBA-4076', { parent: { key: 'MBA-4075' } }));
    expect((await request('POST', '/api/c3d8a5f1/jira/issues/MBA-4076/assignee', { body: {}, headers })).status).toBe(403);
    expect((await request('POST', '/api/c3d8a5f1/jira/issues/DEMO-32/label', { body: { label: 'otra' }, headers })).status).toBe(400);
    mockGet.mockResolvedValue(jiraIssue('DEMO-32', { summary: '[BBVA demo] Accesos de terceros' }));
    mockPut.mockResolvedValue({});
    expect((await request('POST', '/api/c3d8a5f1/jira/issues/DEMO-32/label', { body: { label: 'bbva-frame', add: true }, headers })).status).toBe(200);
    expect(mockPut).toHaveBeenLastCalledWith('/rest/api/3/issue/DEMO-32', { update: { labels: [{ add: 'bbva-frame' }] } });
    expect(mockPut).toHaveBeenCalledTimes(1);
  });

  test('Jira issues outside BBVA scope or other projects are 404', async () => {
    mockGet.mockResolvedValue(jiraIssue('MBA-1', { summary: 'Restaurant365 bug' }));
    expect((await request('GET', '/api/c3d8a5f1/jira/issues/MBA-1')).status).toBe(404);
    expect((await request('GET', '/api/c3d8a5f1/jira/issues/BED-41')).status).toBe(404);
  });

  test('Jira detail extracts pull request links from comments', async () => {
    mockPost.mockResolvedValue({ data: { issues: [] } });
    mockGet.mockImplementation((url) => {
      if (url.endsWith('/remotelink')) return Promise.resolve({ data: [] });
      return Promise.resolve(jiraIssue('MBA-4088', {
        parent: { key: 'MBA-1', fields: { summary: 'Interno' } },
        issuelinks: [
          { type: { outward: 'relates to' }, outwardIssue: { key: 'MBA-4089', fields: { summary: 'Backup' } } },
          { type: { outward: 'relates to' }, outwardIssue: { key: 'MBA-1', fields: { summary: 'Interno' } } },
        ],
        comment: { comments: [{ id: 'c1', author: { displayName: 'Devin' }, created: '2026-12-15T10:00:00Z', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PR listo: https://github.com/COG-GTM/demo-bbva-empresas-gema/pull/30 (base x).' }] }] } },
          { id: 'c2', visibility: { type: 'role', value: 'Administrators' }, author: { displayName: 'Equipo' }, created: '2026-12-15T11:00:00Z', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'interno https://github.com/COG-GTM/x/pull/9' }] }] } }] },
      }));
    });
    const res = await request('GET', '/api/c3d8a5f1/jira/issues/MBA-4088');
    expect(res.status).toBe(200);
    expect(res.body.issue.pullRequests).toEqual(['https://github.com/COG-GTM/demo-bbva-empresas-gema/pull/30']);
    expect(res.body.issue.actionsAllowed).toBe(true);
    expect(res.body.issue.comments.map((c) => c.id)).toEqual(['c1']);
    expect(res.body.issue.issueLinks.map((l) => l.key)).toEqual(['MBA-4089']);
    expect(res.body.issue.parent).toBeNull();
  });

  test('reports missing Jira credentials clearly', async () => {
    delete process.env.JIRA_API_TOKEN;
    const res = await request('GET', '/api/c3d8a5f1/jira/issues');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('JIRA_NOT_CONFIGURED');
  });
});
