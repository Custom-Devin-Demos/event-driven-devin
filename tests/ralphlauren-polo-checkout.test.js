/* global afterEach, beforeEach, describe, expect, jest, test, setImmediate */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: {} })),
}));

const { createSessionAndAlert } = require('../app/services/devin-session');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const {
  placeOrder,
  buildBagLines,
  buildOrderSummary,
  resolveSizeRun,
  CATALOG,
  FITS,
  SHIPPING_METHODS,
  STATE_TAX,
  MONOGRAM_FEE,
  LATENCY_SLO,
  NODE_LOOKUP_POLICY,
  FULFILLMENT_NODES,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/ralphlauren');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');

const ICONIC_MESH = '401480-P';
const CLASSIC_SOFT_COTTON = '545294';
const TAILORED_PERFORMANCE = '100098525';

const ORIGINAL_LATENCY = [...NODE_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;

function summary(items, overrides = {}) {
  return buildOrderSummary({
    orderId: '0123abcd-0000-4000-8000-000000000000',
    lines: buildBagLines(items),
    shipping: SHIPPING_METHODS.standard,
    taxRule: STATE_TAX.NY,
    rlAccount: true,
    ...overrides,
  });
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

function defaultOrder(overrides = {}) {
  return {
    items: [{ sku: ICONIC_MESH, size: 'M', qty: 1 }],
    rlAccount: true,
    devinUserId: 'presenter-user',
    devinOrgId: 'presenter-org',
    devinEmail: 'presenter@example.com',
    ...overrides,
  };
}

beforeEach(() => resetLatencyAlertCooldowns());

afterEach(() => {
  NODE_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Ralph Lauren bag totals', () => {
  test('applies the sale price, NY tax and complimentary RL Account shipping', () => {
    const order = summary([{ sku: ICONIC_MESH, size: 'M', qty: 1 }]);
    expect(order.subtotal).toBe(89.99);
    expect(order.savings).toBe(28.01);
    expect(order.shipping).toEqual({ method: 'Standard', fee: 0, eta: '3-5 business days', complimentary: true });
    expect(order.tax.amount).toBe(7.99);
    expect(order.total).toBe(97.98);
    expect(order.orderNumber).toBe('RL0123ABCD00');
  });

  test('charges standard shipping and the monogram fee for a guest', () => {
    const order = summary([{ sku: ICONIC_MESH, size: 'L', qty: 2, monogram: 'rl' }], { rlAccount: false });
    expect(order.lines[0].monogram).toBe('RL');
    expect(order.lines[0].lineTotal).toBe((89.99 + MONOGRAM_FEE) * 2);
    expect(order.shipping.fee).toBe(10);
    expect(order.shipping.complimentary).toBe(false);
  });

  test('express shipping is never complimentary and Oregon has no tax', () => {
    const order = summary([{ sku: CLASSIC_SOFT_COTTON, size: 'M', qty: 1 }], { shipping: SHIPPING_METHODS.express, taxRule: STATE_TAX.OR });
    expect(order.shipping.fee).toBe(20);
    expect(order.tax.amount).toBe(0);
    expect(order.total).toBe(145);
  });
});

describe('Ralph Lauren bag validation', () => {
  test('rejects unknown styles, bad quantities, colors, sizes and monograms as 400s', async () => {
    NODE_LOOKUP_POLICY.latencyMs = [0, 0];
    const cases = [
      [{ items: [{ sku: 'nope', size: 'M', qty: 1 }] }, 'UNKNOWN_SKU'],
      [{ items: [{ sku: ICONIC_MESH, size: 'M', qty: 0 }] }, 'INVALID_QUANTITY'],
      [{ items: [{ sku: ICONIC_MESH, size: 'M', qty: 1, color: 'Chartreuse' }] }, 'INVALID_COLOR'],
      [{ items: [{ sku: ICONIC_MESH, size: 'XXXL', qty: 1 }] }, 'INVALID_SIZE'],
      [{ items: [{ sku: ICONIC_MESH, size: 'M', qty: 1, monogram: 'R2D2' }] }, 'INVALID_MONOGRAM'],
      [{ items: [{ sku: CLASSIC_SOFT_COTTON, size: 'M', qty: 1, monogram: 'RL' }] }, 'MONOGRAM_UNAVAILABLE'],
      [{ items: [] }, 'EMPTY_BAG'],
      [{ items: [{ sku: ICONIC_MESH, size: 'M', qty: 1 }], shippingMethod: 'drone' }, 'UNKNOWN_SHIPPING_METHOD'],
      [{ items: [{ sku: ICONIC_MESH, size: 'M', qty: 1 }], state: 'ZZ' }, 'UNSUPPORTED_STATE'],
      [{ items: [{ sku: ICONIC_MESH, size: 'M', qty: 1 }], shippingMethod: 'same-day', state: 'OR' }, 'SHIPPING_UNAVAILABLE'],
      [{ items: Array.from({ length: 21 }, () => ({ sku: ICONIC_MESH, size: 'M', qty: 1 })) }, 'BAG_TOO_LARGE'],
    ];
    for (const [body, code] of cases) {
      await expect(placeOrder(body)).rejects.toMatchObject({ status: 400, code });
    }
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('every catalogue fit is a known fit with a size run', () => {
    for (const product of CATALOG) {
      expect(FITS[product.fit]).toBeDefined();
      expect(resolveSizeRun(product)).toBeDefined();
    }
  });
});

describe('Ralph Lauren checkout latency budget', () => {
  test('default standard checkout confirms with sourcing across the whole network', async () => {
    NODE_LOOKUP_POLICY.latencyMs = [0, 0];

    const order = await placeOrder(defaultOrder());

    expect(order.status).toBe('confirmed');
    expect(order.orderNumber).toMatch(/^RL[0-9A-F]{10}$/);
    expect(order.shipping).toMatchObject({ method: 'Standard', complimentary: true });
    expect(order.sourcing.nodesChecked).toBe(FULFILLMENT_NODES.length);
    expect(FULFILLMENT_NODES).toHaveLength(14);
    expect(order.sourcing.shipFrom.type).toBe('distribution-center');
    expect(order.timing).toMatchObject({ budgetMs: 3000, nodesChecked: 14 });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each(['express', 'same-day'])('%s checkout shortcuts to a single priority node', async (shippingMethod) => {
    NODE_LOOKUP_POLICY.latencyMs = [40, 60];
    const startedAt = Date.now();

    const order = await placeOrder(defaultOrder({ shippingMethod, state: 'NJ' }));

    expect(order.status).toBe('confirmed');
    expect(order.sourcing.nodesChecked).toBe(1);
    expect(order.sourcing.shipFrom.nodeId).toBe(shippingMethod === 'same-day' ? 'ST-0711' : 'DC-0142');
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(order.timing.totalMs).toBeLessThan(order.timing.budgetMs);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert while returning the confirmed order', async () => {
    // Budget below any achievable total: the breach alert plumbing must keep
    // working after the sequential fan-out is parallelized, so this verifies
    // the alert payload rather than the slowness itself.
    NODE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const order = await placeOrder(defaultOrder());
    await tick();

    expect(order.status).toBe('confirmed');
    expect(order.timing.totalMs).toBeGreaterThan(1);
    expect(order.sourcing.nodesChecked).toBe(14);
    expect(order.sourcing.nodes.map((node) => node.nodeId)).toEqual(FULFILLMENT_NODES.map((node) => node.id));
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/ralphlauren\/checkout took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('ralphlauren');
    expect(alert.service).toBe('customer-ralphlauren-checkout');
    expect(alert.culprit).toBe('app/services/verticals/ralphlauren.js — reserveAcrossNetwork');
    expect(alert.level).toBe('warning');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('reserveAcrossNetwork');
    expect(alert.promptAppendix).toContain('checkNodeInventory');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/ralphlauren/checkout' },
      { key: 'service', value: 'customer-ralphlauren-checkout' },
      { key: 'shipping', value: 'standard' },
      { key: 'duration_ms', value: String(order.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      orderId: order.orderId,
      durationMs: order.timing.totalMs,
      budgetMs: 1,
      nodesChecked: 14,
    }));
    expect(alert.skipVulnerablePr).toBe(true);
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    NODE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await placeOrder(defaultOrder());
    await tick();
    await placeOrder(defaultOrder());
    await tick();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    NODE_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await placeOrder(defaultOrder({ devinOrgId: 'org-a' }));
    await tick();
    await placeOrder(defaultOrder({ devinOrgId: 'org-b' }));
    await tick();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('a tailored fit polo checks out cleanly', async () => {
    NODE_LOOKUP_POLICY.latencyMs = [0, 0];

    const order = await placeOrder(defaultOrder({
      items: [{ sku: TAILORED_PERFORMANCE, size: 'M', qty: 1 }],
      shippingMethod: 'express',
    }));

    expect(order.status).toBe('confirmed');
    expect(order.lines[0].fit).toBe('Tailored Fit');
  });

  test('the Sentry webhook treats the latency breach as already alerted (no duplicate session)', () => {
    expect(isInstantPathEvent({ issueTitle: 'LatencyBudgetExceeded: POST /api/ralphlauren/checkout took 7040ms (budget 3000ms)' })).toBe(true);
    expect(isInstantPathEvent({ issueTitle: 'LatencyBudgetExceeded', culprit: 'app/services/verticals/ralphlauren.js in reserveAcrossNetwork', tags: [] })).toBe(true);
    expect(isInstantPathEvent({ issueTitle: 'LatencyBudgetExceeded', culprit: 'POST /api/ralphlauren/checkout', tags: [] })).toBe(true);
  });
});
