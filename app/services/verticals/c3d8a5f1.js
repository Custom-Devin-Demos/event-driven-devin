const axios = require('axios');
const crypto = require('crypto');
const jira = require('../jira');
const { LINEAR_GRAPHQL_URL } = require('../linear');

/**
 * BBVA presenter mirror (unlisted): read-only Linear / Jira look-alikes of the
 * real demo tickets plus a few presenter actions that hit the real APIs, so
 * the real Devin automations fire for a presenter with no Linear/Jira login.
 * Reads and actions are scoped to BBVA demo tickets only.
 */
const SLUG = 'c3d8a5f1';
const LINEAR_TEAM_ID = process.env.BBVA_MIRROR_LINEAR_TEAM_ID || '16e7eee6-19af-42bf-961f-04f445871fb3';
const LINEAR_LABEL = 'bbva-sdlc';
const JIRA_EPIC = 'MBA-4075';
const JIRA_EXTRA_KEYS = ['MBA-4088', 'MBA-4089', 'DEMO-32'];
const JIRA_LABELS = ['bbva-frame'];
const JIRA_KEY_RE = /^(MBA|DEMO)-\d{1,6}$/;
const LINEAR_ID_RE = /^GOL-\d{1,6}$/;
// The Devin Jira app user (no email) that MBA-4088 is assigned to in the demo.
const DEFAULT_DEVIN_ACCOUNT_ID = '712020:71bc1d47-64bb-4e3d-a696-1cbf88297355';
const CACHE_MS = 3000;

function httpError(message, statusCode, code) {
  return Object.assign(new Error(message), { statusCode, code });
}

function presenterKey() {
  return process.env.BBVA_MIRROR_PRESENTER_KEY || process.env.BBVA_IDEAS_PRESENTER_KEY || '';
}

/** Actions touch real tickets, so production refuses them when no key is configured. */
function checkPresenter(key) {
  const expected = presenterKey();
  if (!expected) {
    if (process.env.NODE_ENV === 'production') throw httpError('Clave del presentador no configurada.', 503, 'PRESENTER_KEY_NOT_CONFIGURED');
    return;
  }
  const a = crypto.createHash('sha256').update(String(key || '')).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!crypto.timingSafeEqual(a, b)) throw httpError('Clave del presentador no válida.', 401, 'PRESENTER_KEY_REQUIRED');
}

const cache = new Map();
async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = fn();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key); });
  return promise;
}
const clearCache = () => cache.clear();

/* ------------------------------- Linear ------------------------------- */

async function linearQuery(query, variables = {}) {
  const apiKey = process.env.LINEAR_API_KEY;
  if (!apiKey) throw httpError('LINEAR_API_KEY no configurada.', 503, 'LINEAR_NOT_CONFIGURED');
  const { data } = await axios.post(LINEAR_GRAPHQL_URL, { query, variables }, {
    headers: { Authorization: apiKey, 'Content-Type': 'application/json' }, timeout: 10000,
  });
  if (data.errors && data.errors.length) throw httpError(data.errors.map((e) => e.message).join('; '), 502, 'LINEAR_ERROR');
  return data.data;
}

const ISSUE_FIELDS = `id identifier title priority priorityLabel url createdAt updatedAt
  state { id name type color } labels { nodes { id name color } } assignee { name avatarUrl }`;

// BBVA demo scope: labelled bbva-sdlc, or titled "BBVA…" (stays visible after the label is removed).
const scopeFilter = (extra = {}) => ({
  team: { id: { eq: LINEAR_TEAM_ID } },
  or: [{ labels: { name: { eq: LINEAR_LABEL } } }, { title: { startsWithIgnoreCase: 'BBVA' } }],
  ...extra,
});

const mapLinearIssue = (i) => ({ ...i, labels: i.labels.nodes });

function listLinear() {
  return cached('linear:list', async () => {
    const data = await linearQuery(`query($filter: IssueFilter, $team: String!) {
      issues(first: 50, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } }
      team(id: $team) { key name states { nodes { id name type color position } } }
    }`, { filter: scopeFilter(), team: LINEAR_TEAM_ID });
    return {
      team: { key: data.team.key, name: data.team.name },
      states: data.team.states.nodes.sort((a, b) => a.position - b.position),
      issues: data.issues.nodes.map(mapLinearIssue),
    };
  });
}

async function findScopedLinear(identifier) {
  if (!LINEAR_ID_RE.test(String(identifier || ''))) throw httpError('Issue no encontrada.', 404, 'ISSUE_NOT_FOUND');
  const [, num] = identifier.split('-');
  const data = await linearQuery(`query($filter: IssueFilter) { issues(first: 1, filter: $filter) { nodes { id identifier labels { nodes { id name } } } } }`,
    { filter: scopeFilter({ number: { eq: Number(num) } }) });
  const issue = data.issues.nodes[0];
  if (!issue) throw httpError('Issue no encontrada.', 404, 'ISSUE_NOT_FOUND');
  return issue;
}

function getLinear(identifier) {
  return cached(`linear:${identifier}`, async () => {
    const { id } = await findScopedLinear(identifier);
    const data = await linearQuery(`query($id: String!) { issue(id: $id) {
      ${ISSUE_FIELDS} description creator { name }
      comments(first: 100) { nodes { id body createdAt user { name avatarUrl } botActor { name } } }
      attachments { nodes { id title subtitle url sourceType } }
      history(first: 100) { nodes { id createdAt actor { name } botActor { name } fromState { name } toState { name }
        addedLabels { name } removedLabels { name } fromAssignee { name } toAssignee { name } } }
    } }`, { id });
    const i = data.issue;
    return {
      ...mapLinearIssue(i),
      comments: i.comments.nodes.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      attachments: i.attachments.nodes,
      history: i.history.nodes.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    };
  });
}

async function setLinearLabel(identifier, { add, presenter }) {
  checkPresenter(presenter);
  const issue = await findScopedLinear(identifier);
  const labels = await linearQuery(`query($name: String!) { issueLabels(first: 5, filter: { name: { eq: $name } }) { nodes { id name team { id } } } }`, { name: LINEAR_LABEL });
  const label = labels.issueLabels.nodes.find((l) => !l.team || l.team.id === LINEAR_TEAM_ID);
  if (!label) throw httpError(`Etiqueta ${LINEAR_LABEL} no encontrada.`, 404, 'LABEL_NOT_FOUND');
  const has = issue.labels.nodes.some((l) => l.id === label.id);
  if (has !== !!add) {
    const mutation = add ? 'issueAddLabel' : 'issueRemoveLabel';
    const result = await linearQuery(`mutation($id: String!, $labelId: String!) { ${mutation}(id: $id, labelId: $labelId) { success } }`, { id: issue.id, labelId: label.id });
    if (!result[mutation].success) throw httpError('Linear no ha aplicado el cambio.', 502, 'LINEAR_NOT_APPLIED');
  }
  clearCache();
  return { identifier, label: LINEAR_LABEL, applied: !!add, changed: has !== !!add };
}

async function setLinearState(identifier, { stateId, presenter }) {
  checkPresenter(presenter);
  const issue = await findScopedLinear(identifier);
  const { states } = await listLinear();
  const state = states.find((s) => s.id === stateId);
  if (!state) throw httpError('Estado no válido.', 400, 'INVALID_STATE');
  const result = await linearQuery('mutation($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }', { id: issue.id, stateId });
  if (!result.issueUpdate.success) throw httpError('Linear no ha aplicado el cambio.', 502, 'LINEAR_NOT_APPLIED');
  clearCache();
  return { identifier, state: state.name };
}

/* -------------------------------- Jira -------------------------------- */

function jiraClient() {
  if (!jira.isConfigured()) throw httpError('JIRA_EMAIL / JIRA_API_TOKEN no configuradas.', 503, 'JIRA_NOT_CONFIGURED');
  return axios.create({
    baseURL: jira.getBaseUrl(),
    auth: { username: process.env.JIRA_EMAIL, password: process.env.JIRA_API_TOKEN },
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    timeout: 10000,
  });
}

const JIRA_LIST_FIELDS = ['summary', 'status', 'labels', 'assignee', 'issuetype', 'priority', 'parent', 'updated'];
const person = (u) => (u ? { displayName: u.displayName, accountId: u.accountId, avatarUrl: u.avatarUrls && u.avatarUrls['48x48'] } : null);
const mapJiraIssue = (i) => ({
  key: i.key,
  id: i.id,
  summary: i.fields.summary,
  status: i.fields.status && i.fields.status.name,
  statusCategory: i.fields.status && i.fields.status.statusCategory && i.fields.status.statusCategory.key,
  labels: i.fields.labels || [],
  assignee: person(i.fields.assignee),
  issueType: i.fields.issuetype && i.fields.issuetype.name,
  priority: i.fields.priority && i.fields.priority.name,
  parent: i.fields.parent && i.fields.parent.key === JIRA_EPIC ? { key: JIRA_EPIC, summary: i.fields.parent.fields && i.fields.parent.fields.summary } : null,
  updated: i.fields.updated,
});
const inScope = (i) => i.key === JIRA_EPIC || JIRA_EXTRA_KEYS.includes(i.key) || (i.fields.parent && i.fields.parent.key === JIRA_EPIC);

function listJira() {
  return cached('jira:list', async () => {
    const keys = [JIRA_EPIC, ...JIRA_EXTRA_KEYS].join(',');
    const { data } = await jiraClient().post('/rest/api/3/search/jql', {
      jql: `key in (${keys}) OR parent = ${JIRA_EPIC} ORDER BY key ASC`,
      fields: [...JIRA_LIST_FIELDS, 'comment'],
      maxResults: 50,
    });
    const issues = (data.issues || []).map((i) => {
      const prs = new Set();
      publicComments(i.fields).forEach((c) => collectUrls(c.body, prs));
      return { ...mapJiraIssue(i), pullRequests: [...prs], actionsAllowed: actionsAllowed(i) };
    });
    return {
      epic: issues.find((i) => i.key === JIRA_EPIC) || null,
      stories: issues.filter((i) => i.parent && i.parent.key === JIRA_EPIC),
      others: issues.filter((i) => i.key !== JIRA_EPIC && !(i.parent && i.parent.key === JIRA_EPIC)),
      devinAccountId: devinAccountId(),
    };
  });
}

// Group/role-restricted Jira comments are never mirrored.
const publicComments = (f) => ((f.comment && f.comment.comments) || []).filter((c) => !c.visibility);
const devinAccountId = () => process.env.BBVA_MIRROR_JIRA_DEVIN_ACCOUNT_ID || DEFAULT_DEVIN_ACCOUNT_ID;
const PR_RE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;

function collectUrls(node, out) {
  if (!node || typeof node !== 'object') return out;
  if (typeof node.text === 'string') (node.text.match(PR_RE) || []).forEach((u) => out.add(u));
  (node.marks || []).forEach((m) => m.attrs && m.attrs.href && (m.attrs.href.match(PR_RE) || []).forEach((u) => out.add(u)));
  if (node.attrs && node.attrs.url) (String(node.attrs.url).match(PR_RE) || []).forEach((u) => out.add(u));
  (node.content || []).forEach((c) => collectUrls(c, out));
  return out;
}

async function fetchScopedJira(key) {
  if (!JIRA_KEY_RE.test(String(key || ''))) throw httpError('Incidencia no encontrada.', 404, 'ISSUE_NOT_FOUND');
  const api = jiraClient();
  let data;
  try {
    ({ data } = await api.get(`/rest/api/3/issue/${key}`, {
      params: { fields: [...JIRA_LIST_FIELDS, 'description', 'comment', 'issuelinks', 'reporter', 'created'].join(','), expand: 'changelog' },
    }));
  } catch (error) {
    if (error.response && error.response.status === 404) throw httpError('Incidencia no encontrada.', 404, 'ISSUE_NOT_FOUND');
    throw error;
  }
  if (!inScope(data)) throw httpError('Incidencia no encontrada.', 404, 'ISSUE_NOT_FOUND');
  return { api, data };
}

function getJira(key) {
  return cached(`jira:${key}`, async () => {
    const { api, data } = await fetchScopedJira(key);
    const f = data.fields;
    const comments = publicComments(f).map((c) => ({ id: c.id, author: person(c.author), created: c.created, body: c.body }));
    const prs = new Set();
    comments.forEach((c) => collectUrls(c.body, prs));
    const links = [];
    try {
      const { data: remote } = await api.get(`/rest/api/3/issue/${key}/remotelink`);
      (remote || []).forEach((r) => r.object && r.object.url && links.push({ title: r.object.title || r.object.url, url: r.object.url }));
    } catch { /* remote links are optional */ }
    links.forEach((l) => (l.url.match(PR_RE) || []).forEach((u) => prs.add(u)));
    const history = ((data.changelog && data.changelog.histories) || []).flatMap((h) => h.items
      .filter((it) => ['status', 'assignee', 'labels', 'summary'].includes(it.field))
      .map((it) => ({ created: h.created, author: h.author && h.author.displayName, field: it.field, from: it.fromString, to: it.toString })));
    const board = await listJira();
    const mirrored = new Set([JIRA_EPIC, ...JIRA_EXTRA_KEYS, ...board.stories.map((st) => st.key)]);
    const children = key === JIRA_EPIC ? board.stories : [];
    return {
      ...mapJiraIssue(data),
      created: f.created,
      reporter: person(f.reporter),
      description: f.description,
      comments,
      pullRequests: [...prs],
      links,
      issueLinks: (f.issuelinks || []).map((l) => {
        const other = l.outwardIssue || l.inwardIssue;
        return other && mirrored.has(other.key) && { type: l.outwardIssue ? l.type.outward : l.type.inward, key: other.key, summary: other.fields && other.fields.summary };
      }).filter(Boolean),
      history,
      children,
      devinAccountId: devinAccountId(),
      actionsAllowed: actionsAllowed(data),
      labelOptions: JIRA_LABELS,
    };
  });
}

// The epic and its 12 backlog stories are read-only here; actions are for the demo trigger tickets.
const actionsAllowed = (i) => i.key !== JIRA_EPIC && !(i.fields.parent && i.fields.parent.key === JIRA_EPIC);

async function scopedForAction(key, presenter) {
  checkPresenter(presenter);
  const scoped = await fetchScopedJira(key);
  if (!actionsAllowed(scoped.data)) throw httpError('Acción no permitida en esta incidencia.', 403, 'ACTION_NOT_ALLOWED');
  return scoped;
}

async function setJiraAssignee(key, { assign, presenter }) {
  const { api } = await scopedForAction(key, presenter);
  const accountId = assign ? devinAccountId() : null;
  await api.put(`/rest/api/3/issue/${key}/assignee`, { accountId });
  clearCache();
  return { key, assignee: assign ? 'Devin' : null };
}

async function setJiraLabel(key, { label, add, presenter }) {
  if (!JIRA_LABELS.includes(label)) throw httpError('Etiqueta no permitida.', 400, 'LABEL_NOT_ALLOWED');
  const { api } = await scopedForAction(key, presenter);
  await api.put(`/rest/api/3/issue/${key}`, { update: { labels: [add ? { add: label } : { remove: label }] } });
  clearCache();
  return { key, label, applied: !!add };
}

function status() {
  return {
    linearConfigured: !!process.env.LINEAR_API_KEY,
    jiraConfigured: jira.isConfigured(),
    presenterKeyRequired: !!presenterKey() || process.env.NODE_ENV === 'production',
  };
}

module.exports = {
  SLUG,
  LINEAR_LABEL,
  JIRA_EPIC,
  status,
  listLinear,
  getLinear,
  setLinearLabel,
  setLinearState,
  listJira,
  getJira,
  setJiraAssignee,
  setJiraLabel,
  clearCache,
};
