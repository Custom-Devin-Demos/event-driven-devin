const express = require('express');
const { randomUUID } = require('crypto');
const { readFileSync } = require('fs');
const { join } = require('path');
const vm = require('vm');

jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock('../app/telemetry/datadog', () => ({ incrementMetric: jest.fn(), recordTiming: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(async () => {
    const { currentAlertDestination } = jest.requireActual('../app/services/alert-destination');
    return currentAlertDestination();
  }),
}));

const router = require('../app/routes/verticals/6d7f6f98');
const { resetCheckout } = require('../app/services/verticals/6d7f6f98');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');

const tokenEnv = 'QM_MCP_TOKEN_6D7F6F98';
const secret = 'test-session-secret';
const oldEnv = {
  SESSION_SECRET: process.env.SESSION_SECRET,
  [tokenEnv]: process.env[tokenEnv],
  DOMAIN_NAME: process.env.DOMAIN_NAME,
  ONCALL_DEMO_BASE_URL: process.env.ONCALL_DEMO_BASE_URL,
};
let server;
let base;

beforeAll(async () => {
  const app = express();
  app.use((req, res, next) => {
    req.requestId = req.get('x-request-id') || randomUUID();
    res.set('x-request-id', req.requestId);
    next();
  });
  app.use(express.json(), router);
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/6d7f6f98`;
});

beforeEach(() => {
  process.env.SESSION_SECRET = secret;
  delete process.env[tokenEnv];
  resetCheckout({ reports: true });
  jest.clearAllMocks();
});

afterAll(async () => {
  for (const [key, value] of Object.entries(oldEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await new Promise(resolve => server.close(resolve));
});

const post = (url, body, headers = {}) => fetch(base + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const rpc = (method, params, id = 1, headers = {}) => post('/qm/mcp', { jsonrpc: '2.0', id, method, params }, headers);
const tool = async (name, args = {}) => {
  const response = await rpc('tools/call', { name, arguments: args });
  const { result } = await response.json();
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0].text);
};

test.each([
  ['qm-earlier', 'earlier'],
  ['qm-missing', 'The requested session replay is no longer available.'],
])('replay URL %s shows its own request ID or an unavailable message', async (session, expected) => {
  const makeNode = () => ({
    children: [], textContent: '',
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const details = makeNode();
  const html = readFileSync(join(__dirname, '../app/public/verticals/6d7f6f98/qm.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const render = new Promise(resolve => {
    const replaceChildren = details.replaceChildren;
    details.replaceChildren = function (...children) {
      replaceChildren.apply(this, children);
      resolve();
    };
  });
  const friction = { frictionId: 'QM-4821', requestIds: ['latest', 'earlier'], sessionIds: ['qm-latest', 'qm-earlier'] };
  vm.runInNewContext(script, {
    document: { getElementById: id => id === 'details' ? details : makeNode(), createElement: makeNode },
    window: { addEventListener() {} },
    location: { search: '?session_id=' + session, hash: '#QM-4821' },
    URLSearchParams,
    fetch: async url => {
      if (url.endsWith('qm-missing')) return { status: 404, ok: false };
      return { ok: true, json: async () => url.endsWith('qm-earlier')
        ? { frictionId: 'QM-4821', requestId: 'earlier', events: [] }
        : url.includes('?') ? friction : { frictions: [friction] } };
    },
  });
  await render;
  const text = node => [node.textContent, ...node.children.flatMap(text)];
  expect(text(details)).toContain(expected);
  expect(text(details)).not.toContain('latest');
});

test('negotiates MCP, lists three read-only tools, and accepts initialized notification', async () => {
  const response = await rpc('initialize', { protocolVersion: '2025-06-18' }, 'init');
  expect(await response.json()).toMatchObject({ jsonrpc: '2.0', id: 'init', result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } });
  const { result } = await (await rpc('tools/list')).json();
  expect(result.tools.map(t => t.name)).toEqual(['get_friction_ranking', 'get_friction_details', 'get_session_replay']);
  expect(result.tools[1].inputSchema.required).toEqual(['friction_id']);
  expect(result.tools.every(t => t.annotations.readOnlyHint)).toBe(true);
  expect((await post('/qm/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  expect((await fetch(base + '/qm/mcp')).status).toBe(405);
});

test('MCP is ranked by synthetic revenue and correlates an actual failure to replay and dashboard', async () => {
  const initial = await tool('get_friction_ranking');
  expect(initial.frictions.map(f => f.revenueAtRiskUSD)).toEqual([48200, 12400, 5800]);
  expect(initial.frictions[0]).toMatchObject({ observedDemoFailures: 0, runtimeError: null });
  const order = {
    dealerId: 'decatur', lines: [{ sku: '1R-0750', quantity: 3 }], hasPo: true,
    delivery: 'pickup', payment: 'account', address: 'Not replay evidence', po: 'Not replay evidence',
  };
  const response = await post('/checkout', { priceList: 'dealer', order }, { 'x-request-id': 'checkout-evidence-request' });
  expect(response.status).toBe(500);
  const { requestId } = await response.json();
  expect(response.headers.get('x-request-id')).toBe('checkout-evidence-request');
  expect(requestId).toBe(response.headers.get('x-request-id'));
  const details = await tool('get_friction_details', { friction_id: 'QM-4821' });
  expect(details).toMatchObject({
    synthetic: true, observedDemoFailures: 1, status: 500, endpoint: 'POST /api/6d7f6f98/checkout',
    requestIds: [requestId], firstSeen: expect.any(String), lastSeen: expect.any(String), runtimeError: expect.stringContaining('TypeError'),
  });
  const replay = await tool('get_session_replay', { session_id: details.sessionIds[0] });
  expect(replay).toMatchObject({
    synthetic: true, requestId, events: [
      { type: 'page' },
      { type: 'cart', label: 'Dealer selected: Heartland Machinery · Decatur' },
      { type: 'cart', label: 'Changed 1R-0750 quantity from 2 to 3' },
      { type: 'cart', label: 'Removed 1R-1807' },
      { type: 'cart', label: 'Purchase order number entered' },
      { type: 'delivery', label: 'Selected pickup at dealer' },
      { type: 'payment', label: 'Selected dealer account (Net 30)' },
      { type: 'page', label: 'Reviewed order' },
      { type: 'click', label: 'Place Order' },
      { type: 'network', status: 500, requestId }, { type: 'error', label: details.runtimeError },
    ],
  });
  expect(JSON.stringify(replay)).not.toContain('Not replay evidence');
  expect(await (await fetch(base + '/qm?friction_id=QM-4821')).json()).toEqual(details);
  expect(await (await fetch(base + '/cart')).json()).toMatchObject({ resetAvailable: true });
  expect(await (await fetch(base + '/cart?reports=on')).json()).toMatchObject({ resetAvailable: false });
  expect(createSessionAndAlert).not.toHaveBeenCalled();
});

test('MCP rejects bad parameters, foreign origins, and missing or invalid configured bearer auth', async () => {
  expect((await rpc('tools/list', {}, 1, { Origin: 'https://example.com' })).status).toBe(403);
  const missing = await rpc('tools/call', { name: 'get_session_replay' });
  expect(await missing.json()).toMatchObject({ result: { isError: true } });
  const unknown = await rpc('tools/call', { name: 'get_friction_details', arguments: { friction_id: 'missing' } });
  expect(await unknown.json()).toMatchObject({ result: { isError: true } });
  process.env[tokenEnv] = 'synthetic-test-token';
  expect((await rpc('tools/list')).status).toBe(401);
  expect((await rpc('tools/list', {}, 1, { Authorization: 'Bearer wrong' })).status).toBe(401);
  expect((await rpc('tools/list', {}, 1, { Authorization: 'Bearer synthetic-test-token' })).status).toBe(200);
});

test('the retail control succeeds and synthetic or unauthorized runs do not dispatch', async () => {
  const retail = await post('/checkout', { priceList: 'retail' });
  expect(retail.status).toBe(200);
  expect(await retail.json()).toMatchObject({ totalCents: 19210, currency: 'USD' });
  const synthetic = await post('/checkout', { priceList: 'dealer', reports: 'on' }, { 'x-synthetic': '1' });
  expect(synthetic.status).toBe(500);
  expect((await post('/checkout', { priceList: 'dealer', reports: 'on' })).status).toBe(401);
  expect(createSessionAndAlert).not.toHaveBeenCalled();
  expect((await tool('get_friction_ranking')).frictions[0].observedDemoFailures).toBe(0);
});

test('submitted retail orders price the selected quantities and shipping and reject invalid lines', async () => {
  const order = { dealerId: 'decatur', lines: [{ sku: '1R-0750', quantity: 3 }], delivery: 'ship', payment: 'card' };
  const retail = await post('/checkout', { priceList: 'retail', order });
  expect(retail.status).toBe(200);
  expect(await retail.json()).toMatchObject({ totalCents: 19175, orderNumber: expect.stringMatching(/^CAT-[A-F0-9]{8}$/) });
  const invalid = await post('/checkout', { priceList: 'retail', order: { ...order, lines: [{ sku: '1R-0750', quantity: 0 }] } });
  expect(invalid.status).toBe(400);
});

test('only an authorized reset re-arms Teams delivery; the Experience Alert shows impact and links to its replay', async () => {
  process.env.DOMAIN_NAME = 'demo.example.test';
  delete process.env.ONCALL_DEMO_BASE_URL;
  const { recordCheckoutFailure } = require('../app/services/verticals/6d7f6f98-qm');
  const rehearsalAt = '2026-01-01T00:00:00.000Z';
  recordCheckoutFailure({ requestId: 'earlier-rehearsal', message: 'Rehearsal error', at: rehearsalAt, reports: false });
  const headers = { 'x-session-secret': secret };
  const fire = () => post('/checkout', { priceList: 'dealer', reports: 'on' }, headers);
  const responses = await Promise.all([fire(), fire()]);
  expect(responses.map(r => r.status)).toEqual([500, 500]);
  expect(await (await fetch(base + '/cart?reports=on')).json()).toMatchObject({ resetAvailable: true });
  expect(await (await fetch(base + '/cart')).json()).toMatchObject({ resetAvailable: false });
  expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({
    tags: expect.objectContaining({ alert_path: 'instant' }),
  }));
  await expect(createSessionAndAlert.mock.results[0].value).resolves.toBe('teams');
  const alert = createSessionAndAlert.mock.calls[0][0];
  expect(alert).toMatchObject({
    qmAlert: { id: 'QM-4821', headline: expect.any(String), dashboardUrl: 'https://demo.example.test/6d7f6f98/qm#QM-4821' },
    slackMemberId: 'U0BDHHQUM24', skipVulnerablePr: true, promptAppendix: expect.stringContaining('get_session_replay'),
  });
  expect(alert).not.toHaveProperty('quantumMetric');
  expect(alert).not.toHaveProperty('errorValue');
  expect(alert.promptAppendix).toContain('https://demo.example.test/api/6d7f6f98/qm/mcp');
  const { buildPrompt, buildTeamsAlertCardForAlert } = jest.requireActual('../app/services/devin-session');
  expect(buildPrompt(alert)).toContain('quantum-metric-friction-triage');
  expect(buildPrompt(alert)).not.toMatch(/sentry/i);
  const adaptiveCard = buildTeamsAlertCardForAlert(alert);
  const card = JSON.stringify(adaptiveCard);
  expect(card).toContain('Quantum Metric · Experience Alert');
  expect(card).toContain('QM-4821');
  expect(card).toContain('get_friction_details');
  expect(card).not.toContain('reading');
  expect(card).not.toContain('posted only to Microsoft Teams');
  const alertSession = alert.promptAppendix.match(/this alert's session_id: (qm-[\w-]+)\./)[1];
  const requestIds = responses.map(response => response.headers.get('x-request-id'));
  expect(alertSession).toBe(`qm-${Sentry.captureException.mock.calls[0][1].extra.requestId}`);
  expect(requestIds).toContain(alertSession.slice(3));
  expect(card).toContain(alertSession);
  const liveDetails = await tool('get_friction_details', { friction_id: 'QM-4821' });
  expect(alert.qmAlert).toMatchObject({
    revenueAtRiskUSD: liveDetails.revenueAtRiskUSD,
    affectedSessions: liveDetails.affectedSessions,
    conversionDropPoints: liveDetails.conversionDropPoints,
    status: liveDetails.status,
  });
  const triggeringReplay = await tool('get_session_replay', { session_id: alertSession });
  expect(alert.qmAlert.firstSeen).toBe(triggeringReplay.events.find(event => event.type === 'click').at);
  expect(liveDetails.firstSeen).toBe(rehearsalAt);
  const facts = Object.fromEntries(adaptiveCard.body.find(block => block.type === 'FactSet').facts.map(({ title, value }) => [title, value]));
  expect(facts).toMatchObject({
    'Friction ID': 'QM-4821',
    'Estimated revenue at risk': '$48,200',
    'Affected sessions (est.)': '326',
    'Checkout conversion': '−18.4 pp',
    Error: 'HTTP 500 on checkout',
    'First seen': expect.stringMatching(/UTC$/),
    'On-call owner': 'Devin On-call',
  });
  const actions = adaptiveCard.body.find(block => block.type === 'ActionSet').actions;
  expect(actions).toEqual([
    { type: 'Action.OpenUrl', title: 'View friction dashboard', url: alert.qmAlert.dashboardUrl },
    { type: 'Action.OpenUrl', title: 'Watch session replay', url: `https://demo.example.test/6d7f6f98/qm?session_id=${alertSession}#QM-4821` },
  ]);
  expect(adaptiveCard.body.at(-1)).toMatchObject({
    type: 'TextBlock', size: 'Small', isSubtle: true, text: expect.stringContaining(alertSession),
  });
  const { teamsCardText } = require('../app/services/teams');
  expect(teamsCardText(adaptiveCard)).toContain(alertSession);
  expect(teamsCardText(adaptiveCard)).toContain('quantum-metric-friction-triage');
  expect(teamsCardText(adaptiveCard)).toContain('QM MCP only');
  expect(teamsCardText(adaptiveCard)).not.toMatch(/sentry/i);
  expect(adaptiveCard.body.at(-1).text).toContain('$48,200 at risk · 326 affected sessions (est.)');
  expect(adaptiveCard.body.at(-1).text).toContain(alert.qmAlert.dashboardUrl);
  expect(adaptiveCard.body.at(-1).text).not.toMatch(/[\r\n]/);
  expect(await (await fetch(base + '/qm?session_id=' + encodeURIComponent(alertSession))).json())
    .toMatchObject({ sessionId: alertSession, requestId: alertSession.slice(3) });
  const liveSession = liveDetails.sessionIds[0];
  for (let i = 0; i < 21; i++) {
    expect((await post('/checkout', { priceList: 'dealer' })).status).toBe(500);
  }
  const newest = await (await post('/checkout', { priceList: 'dealer' })).json();
  const mixedDetails = await tool('get_friction_details', { friction_id: 'QM-4821' });
  expect(mixedDetails.requestIds[0]).toBe(newest.requestId);
  expect(mixedDetails.sessionIds[0]).toBe(`qm-${newest.requestId}`);
  expect(await tool('get_session_replay', { session_id: liveSession })).toMatchObject({ sessionId: liveSession });
  expect((await post('/checkout/reset', { reports: 'on' })).status).toBe(401);
  expect((await post('/checkout/reset', { reports: 'on' }, headers)).status).toBe(200);
  expect(await (await fetch(base + '/cart?reports=on')).json()).toMatchObject({ resetAvailable: false });
  expect((await tool('get_friction_ranking')).frictions[0].observedDemoFailures).toBe(2);
  expect(await tool('get_session_replay', { session_id: liveSession })).toMatchObject({ sessionId: liveSession });
  const nextRun = await fire();
  expect(nextRun.status).toBe(500);
  expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  expect(createSessionAndAlert.mock.calls[1][0].promptAppendix)
    .toContain(`this alert's session_id: qm-${nextRun.headers.get('x-request-id')}.`);
  expect(await tool('get_session_replay', { session_id: alertSession })).toMatchObject({ sessionId: alertSession });
});

test('an invalid demo base URL omits links without leaving live Reset locked', async () => {
  const previousBase = process.env.ONCALL_DEMO_BASE_URL;
  process.env.ONCALL_DEMO_BASE_URL = 'not a valid URL';
  try {
    const headers = { 'x-session-secret': secret };
    const response = await post('/checkout', { priceList: 'dealer', reports: 'on' }, headers);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: 'CHECKOUT_PRICING_FAILED' });
    const alert = createSessionAndAlert.mock.calls[0][0];
    const { buildTeamsAlertCardForAlert } = jest.requireActual('../app/services/devin-session');
    expect(buildTeamsAlertCardForAlert(alert).body.some(block => block.type === 'ActionSet')).toBe(false);
    expect(require('../app/telemetry/logger').warn).toHaveBeenCalledWith(
      'Invalid demo base URL; omitting checkout alert links', { service: '6d7f6f98-api' },
    );
    expect((await post('/checkout/reset', { reports: 'on' }, headers)).status).toBe(200);
  } finally {
    if (previousBase === undefined) delete process.env.ONCALL_DEMO_BASE_URL;
    else process.env.ONCALL_DEMO_BASE_URL = previousBase;
  }
});
