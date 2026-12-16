const express = require('express');
const path = require('path');
const { timingSafeEqual } = require('crypto');
const { verifySessionSecret } = require('../../middleware/verify-session-secret');
const { checkout, getCart, resetCheckout } = require('../../services/verticals/6d7f6f98');
const { getFrictionRanking, getFrictionDetails, getSessionReplay } = require('../../services/verticals/6d7f6f98-qm');

const router = express.Router();
const BASE = '/api/6d7f6f98';
const MCP = BASE + '/qm/mcp';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const TOOLS = [
  { name: 'get_friction_ranking', description: 'Rank synthetic journey frictions by estimated revenue at risk.', execute: getFrictionRanking },
  { name: 'get_friction_details', description: 'Read impact estimates and recorded checkout failures for a friction ID.', arg: 'friction_id', execute: getFrictionDetails },
  { name: 'get_session_replay', description: 'Read the synthetic journey events and the observed checkout request ID.', arg: 'session_id', execute: getSessionReplay },
];

const reportsEnabled = req => req.body?.reports === 'on' && !req.get('x-synthetic');
const authorizeReports = (req, res, next) => reportsEnabled(req) ? verifySessionSecret(req, res, next) : next();
const stringOrUndefined = value => typeof value === 'string' && value ? value : undefined;

router.get('/6d7f6f98/qm', (_req, res) => res.sendFile(path.join(__dirname, '../../public/verticals/6d7f6f98/qm.html')));
router.get(BASE + '/cart', (req, res) => res.set('Cache-Control', 'no-store').json(getCart({ reports: req.query.reports === 'on' })));
router.post(BASE + '/checkout', authorizeReports, (req, res) => {
  const { priceList, order, devinOrgId, devinUserId, devinEmail } = req.body || {};
  const { status, body } = checkout({
    priceList,
    order,
    requestId: req.requestId,
    reports: reportsEnabled(req),
    synthetic: Boolean(req.get('x-synthetic')),
    presenter: {
      devinOrgId: stringOrUndefined(devinOrgId),
      devinUserId: stringOrUndefined(devinUserId),
      devinEmail: stringOrUndefined(devinEmail),
    },
  });
  res.status(status).json(body);
});
router.post(BASE + '/checkout/reset', authorizeReports, (req, res) => {
  const cart = resetCheckout({ reports: reportsEnabled(req), synthetic: Boolean(req.get('x-synthetic')) });
  return cart ? res.json(cart) : res.status(409).json({ error: 'The alert is being sent. Try again in a moment.' });
});
router.get(BASE + '/qm', (req, res) => {
  const data = req.query.session_id ? getSessionReplay(req.query.session_id)
    : req.query.friction_id ? getFrictionDetails(req.query.friction_id) : getFrictionRanking();
  return res.set('Cache-Control', 'no-store').status(data ? 200 : 404).json(data || { error: 'Not found' });
});

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const toolResult = (id, data, isError = false) => rpcResult(id, {
  content: [{ type: 'text', text: isError ? data : JSON.stringify(data) }],
  ...(isError ? { isError } : {}),
});

function handleMessage(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
    || (message.id !== undefined && !['string', 'number'].includes(typeof message.id))) {
    return rpcError(null, -32600, 'Invalid Request');
  }
  const { id, method, params } = message;
  if (id === undefined) return null;
  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    return rpcResult(id, {
      protocolVersion: PROTOCOLS.includes(requested) ? requested : PROTOCOLS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'qm-demo', version: '1.0.0' },
      instructions: 'Synthetic experience analytics and checkout replay events; not a Quantum Metric tenant.',
    });
  }
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') {
    return rpcResult(id, { tools: TOOLS.map(({ name, description, arg }) => ({
      name,
      description,
      inputSchema: {
        type: 'object',
        properties: arg ? { [arg]: { type: 'string' } } : {},
        ...(arg ? { required: [arg] } : {}),
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    })) });
  }
  if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found');
  const tool = TOOLS.find(item => item.name === params?.name);
  if (!tool) return rpcError(id, -32602, 'Unknown tool');
  const arg = tool.arg && params?.arguments?.[tool.arg];
  if (tool.arg && (typeof arg !== 'string' || !arg.trim())) {
    return toolResult(id, `Missing or invalid ${tool.arg}`, true);
  }
  const data = tool.execute(arg);
  return data ? toolResult(id, data) : toolResult(id, 'Not found', true);
}

router.use(MCP, (req, res, next) => {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).end();
    } catch {
      return res.status(403).end();
    }
  }

  const secret = process.env.QM_MCP_TOKEN_6D7F6F98;
  if (secret) {
    const expected = Buffer.from(`Bearer ${secret}`);
    const actual = Buffer.from(req.get('authorization') || '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return res.set('WWW-Authenticate', 'Bearer').status(401).end();
    }
  }
  res.set('Cache-Control', 'no-store');
  return next();
});
router.post(MCP, (req, res) => {
  const version = req.get('mcp-protocol-version');
  if (version && !PROTOCOLS.includes(version)) return res.status(400).json(rpcError(null, -32600, 'Unsupported protocol version'));
  const response = handleMessage(req.body);
  return response ? res.json(response) : res.status(202).end();
});
router.all(MCP, (_req, res) => res.set('Allow', 'POST').status(405).end());

module.exports = router;
