/* global afterEach, beforeEach, describe, expect, jest, test */

const { setImmediate } = require('timers');

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/services/datadog-incidents', () => ({
  declareDatadogIncident: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/services/linear', () => ({
  createLinearIssue: jest.fn().mockResolvedValue(null),
  addLinearComment: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/services/slack', () => ({
  postLinearIssueLink: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
}));

const express = require('express');
const http = require('http');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { createLinearIssue, addLinearComment } = require('../app/services/linear');
const { postLinearIssueLink } = require('../app/services/slack');
const { Sentry } = require('../app/telemetry/sentry');
const { getCustomerConfig, listAliases } = require('../config/customers');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const service = require('../app/services/verticals/568ac329');
const router = require('../app/routes/verticals/568ac329');

const SLUG = '568ac329';
const NUPTSE = '7529532';
const ORIGINAL_LATENCY = [...service.NODE_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = service.LATENCY_SLO.p95BudgetMs;

async function flushAsyncWork() {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function call(method, path, body, headers = {}) {
  const app = express();
  app.use(express.json());
  app.use(router);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body ? JSON.stringify(body) : '';
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path,
          method,
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers },
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => { raw += chunk; });
          res.on('end', () => server.close(() => resolve({ status: res.statusCode, body: JSON.parse(raw) })));
        },
      );
      req.on('error', (error) => server.close(() => reject(error)));
      req.end(payload);
    });
  });
}

describe('Nordstrom Cyber Sale Add to Bag (568ac329)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetLatencyAlertCooldowns();
    service.resetLatencyWindow();
    service.NODE_LOOKUP_POLICY.latencyMs = [1, 2];
    service.LATENCY_SLO.p95BudgetMs = ORIGINAL_BUDGET;
  });

  afterEach(() => {
    service.NODE_LOOKUP_POLICY.latencyMs = ORIGINAL_LATENCY;
    service.LATENCY_SLO.p95BudgetMs = ORIGINAL_BUDGET;
  });

  test('registers its own aliases without taking over /nordstrom', () => {
    const config = getCustomerConfig(SLUG);
    expect(config.label).toContain('Nordstrom');
    const aliases = listAliases();
    expect(aliases['nordstrom-cyber']).toBe(SLUG);
    expect(aliases.nordstrom).toBe('663500bd');
  });

  test('catalog carries the North Face Nuptse with the screenshot sizes and prices', () => {
    const { products, latency } = service.getCatalog();
    const nuptse = products.find((product) => product.id === NUPTSE);
    expect(nuptse.brand).toBe('The North Face');
    expect(nuptse.sizeTypes).toEqual({ 'Little Kid': ['XS'], 'Big Kid': ['S', 'M', 'L', 'XL'] });
    expect(nuptse.soldOut).toContain('Big Kid:XL');
    expect(nuptse.colors[0].image).toBe('/verticals/assets/568ac329/north-face-hooded-down-jacket-blue.jpg');
    expect(nuptse.priceCents).toBe(18200);
    expect(nuptse.originalPriceCents).toBe(26000);
    expect(latency.p95BudgetMs).toBe(800);
  });

  test('adds the chosen size to the bag after checking every fulfillment node', async () => {
    const result = await service.addToBag({
      productId: NUPTSE, color: 'tnf-black', sizeType: 'Big Kid', size: 'M',
    }, { alerts: false });
    expect(result.success).toBe(true);
    expect(result.bagId).toMatch(/^bag-/);
    expect(result.line).toMatchObject({ productId: NUPTSE, size: 'M', sizeType: 'Big Kid', quantity: 1, priceCents: 18200 });
    expect(result.line.color.label).toBe('Tnf Black Tnf Black R');
    expect(result.sourcing.nodes.map((node) => node.nodeId)).toEqual(service.FULFILLMENT_NODES.map((node) => node.id));
    expect(result.sourcing.shipFrom.nodeId).toBe('FC-0599');
  });

  test('rejects a missing size and a sold-out size', async () => {
    await expect(service.addToBag({ productId: NUPTSE, sizeType: 'Big Kid' }, { alerts: false }))
      .rejects.toMatchObject({ code: 'SIZE_REQUIRED', statusCode: 400 });
    await expect(service.addToBag({ productId: NUPTSE, sizeType: 'Big Kid', size: 'XL' }, { alerts: false }))
      .rejects.toMatchObject({ code: 'SOLD_OUT', statusCode: 409 });
  });

  test('computes p95 over the recent window', () => {
    expect(service.percentile([], 95)).toBe(0);
    expect(service.percentile([100, 200, 5000], 95)).toBe(5000);
    expect(service.percentile(Array.from({ length: 20 }, (_, i) => i + 1), 95)).toBe(19);
  });

  test('an over-budget Add to Bag opens a Sentry warning, Datadog incident, Linear ticket and Devin session once', async () => {
    service.LATENCY_SLO.p95BudgetMs = 0;
    const issue = { id: 'issue-1', identifier: 'GTM-9', url: 'https://linear.app/x/issue/GTM-9' };
    createLinearIssue.mockResolvedValueOnce(issue);
    createSessionAndAlert.mockResolvedValueOnce({ threadTs: '123.456', session: { url: 'https://app.devin.ai/sessions/s1' } });

    const result = await service.addToBag({
      productId: NUPTSE, sizeType: 'Big Kid', size: 'M', devinOrgId: 'org-1',
    });
    expect(result.timing.p95BudgetMs).toBe(0);
    await flushAsyncWork();

    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'AddToBagLatencyBudgetExceeded' }),
      expect.objectContaining({ level: 'warning', tags: expect.objectContaining({ alert_path: 'instant', product: NUPTSE }) }),
    );
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({ severity: 'SEV-2' }));
    expect(createLinearIssue).toHaveBeenCalledWith(expect.objectContaining({ stateId: service.LINEAR_STATE_IN_PROGRESS_ID }));
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.customer).toBe(SLUG);
    expect(alert.errorType).toBe('AddToBagLatencyBudgetExceeded');
    expect(isInstantPathEvent({ culprit: alert.culprit, tags: [] })).toBe(true);
    expect(isInstantPathEvent({
      issueTitle: alert.issueTitle, errorType: alert.errorType, culprit: 'processImmediate(node:internal/timers)', tags: [],
    })).toBe(true);
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.promptAppendix).toContain('!nordstrom_add_to_bag_latency');
    expect(alert.promptAppendix).toContain('GTM-9');
    expect(alert.promptAppendix).toContain(service.LINEAR_STATE_IN_REVIEW_ID);
    expect(postLinearIssueLink).toHaveBeenCalledWith('123.456', issue, getCustomerConfig(SLUG).slackChannelId || undefined);
    expect(addLinearComment).toHaveBeenCalledWith(expect.objectContaining({ issueId: 'issue-1' }));

    await service.addToBag({ productId: NUPTSE, sizeType: 'Big Kid', size: 'L', devinOrgId: 'org-1' });
    await flushAsyncWork();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('a failed alert releases the cooldown so the next breach can retry', async () => {
    service.LATENCY_SLO.p95BudgetMs = 0;
    await service.addToBag({ productId: NUPTSE, sizeType: 'Big Kid', size: 'M' });
    await flushAsyncWork();
    await service.addToBag({ productId: NUPTSE, sizeType: 'Big Kid', size: 'M' });
    await flushAsyncWork();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('alerts are suppressed when disabled', async () => {
    service.LATENCY_SLO.p95BudgetMs = 0;
    await service.addToBag({ productId: NUPTSE, sizeType: 'Big Kid', size: 'M' }, { alerts: false });
    await flushAsyncWork();
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  describe('routes', () => {
    test('GET catalog and POST bag items', async () => {
      const catalog = await call('GET', `/api/${SLUG}/catalog`);
      expect(catalog.status).toBe(200);
      expect(catalog.body.products.length).toBe(7);

      const added = await call('POST', `/api/${SLUG}/bag/items`, { productId: NUPTSE, sizeType: 'Big Kid', size: 'S' }, { 'X-Demo-Alerts': 'off' });
      expect(added.status).toBe(200);
      expect(added.body.line.size).toBe('S');

      const missing = await call('POST', `/api/${SLUG}/bag/items`, { productId: NUPTSE }, { 'X-Demo-Alerts': 'off' });
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('SIZE_REQUIRED');
    });

    test('X-Demo-Alerts: off keeps an over-budget request from paging', async () => {
      service.LATENCY_SLO.p95BudgetMs = 0;
      await call('POST', `/api/${SLUG}/bag/items`, { productId: NUPTSE, sizeType: 'Big Kid', size: 'M' }, { 'X-Demo-Alerts': 'off' });
      await flushAsyncWork();
      expect(createSessionAndAlert).not.toHaveBeenCalled();
    });
  });
});
