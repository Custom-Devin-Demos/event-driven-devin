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
  CATALOG,
  SHIPPING_METHODS,
  STATE_TAX,
  ENGRAVING_FEE,
  GIFT_WRAP_FEE,
  LATENCY_SLO,
  VAULT_LOOKUP_POLICY,
  FULFILLMENT_VAULTS,
  REMEDIATION_DIRECTIVE,
} = require('../app/services/verticals/e42aa844');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');

const PETITE_SOLITAIRE = 'BN-56413';
const STUD_EARRINGS = 'BN-92054';

const ORIGINAL_LATENCY = [...VAULT_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = LATENCY_SLO.budgetMs;

function summary(items, overrides = {}) {
  return buildOrderSummary({
    orderId: '0123abcd-0000-4000-8000-000000000000',
    lines: buildBagLines(items),
    shipping: SHIPPING_METHODS.standard,
    taxRule: STATE_TAX.WA,
    giftWrap: false,
    ...overrides,
  });
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

function defaultOrder(overrides = {}) {
  return {
    items: [{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1 }],
    devinUserId: 'presenter-user',
    devinOrgId: 'presenter-org',
    devinEmail: 'presenter@example.com',
    ...overrides,
  };
}

beforeEach(() => resetLatencyAlertCooldowns());

afterEach(() => {
  VAULT_LOOKUP_POLICY.latencyMs = [...ORIGINAL_LATENCY];
  LATENCY_SLO.budgetMs = ORIGINAL_BUDGET;
  createSessionAndAlert.mockClear();
});

describe('Blue Nile order totals', () => {
  test('applies the sale price, WA tax and free standard shipping', () => {
    const order = summary([{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1 }]);
    expect(order.subtotal).toBe(872);
    expect(order.savings).toBe(218);
    expect(order.shipping).toEqual({ method: 'Free Standard Shipping', fee: 0, eta: '3-5 business days', complimentary: true });
    expect(order.tax.amount).toBe(89.38);
    expect(order.total).toBe(961.38);
    expect(order.orderNumber).toBe('BN0123ABCD00');
  });

  test('adds the engraving fee and gift wrap for a gift order', () => {
    const order = summary([{ sku: PETITE_SOLITAIRE, ringSize: '7', qty: 1, engraving: 'always & forever' }], { giftWrap: true });
    expect(order.lines[0].engraving).toBe('always & forever');
    expect(order.lines[0].lineTotal).toBe(872 + ENGRAVING_FEE);
    expect(order.giftWrap.fee).toBe(GIFT_WRAP_FEE);
  });

  test('rounds half-cent tax up for NY express shipping', () => {
    const order = summary([{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1 }], { shipping: SHIPPING_METHODS.express, taxRule: STATE_TAX.NY });
    expect(order.shipping.fee).toBe(20);
    expect(order.tax.amount).toBe(79.17);
    expect(order.total).toBe(971.17);
  });

  test('express shipping charges a fee and Oregon has no tax', () => {
    const order = summary([{ sku: STUD_EARRINGS, qty: 1 }], { shipping: SHIPPING_METHODS.express, taxRule: STATE_TAX.OR });
    expect(order.shipping.fee).toBe(20);
    expect(order.tax.amount).toBe(0);
    expect(order.total).toBe(515);
  });
});

describe('Blue Nile bag validation', () => {
  test('rejects unknown styles, bad quantities, sizes and engravings as 400s', async () => {
    VAULT_LOOKUP_POLICY.latencyMs = [0, 0];
    const cases = [
      [{ items: [{ sku: 'nope', qty: 1 }] }, 'UNKNOWN_SKU'],
      [{ items: [{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 0 }] }, 'INVALID_QUANTITY'],
      [{ items: [{ sku: PETITE_SOLITAIRE, ringSize: '13', qty: 1 }] }, 'INVALID_RING_SIZE'],
      [{ items: [{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1, engraving: 'this message is far too long to engrave' }] }, 'INVALID_ENGRAVING'],
      [{ items: [{ sku: STUD_EARRINGS, qty: 1, engraving: 'hi' }] }, 'ENGRAVING_UNAVAILABLE'],
      [{ items: [] }, 'EMPTY_BAG'],
      [{ items: [{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1 }], shippingMethod: 'drone' }, 'UNKNOWN_SHIPPING_METHOD'],
      [{ items: [{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1 }], state: 'ZZ' }, 'UNSUPPORTED_STATE'],
      [{ items: [{ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1 }], shippingMethod: 'overnight', state: 'NY' }, 'SHIPPING_UNAVAILABLE'],
      [{ items: Array.from({ length: 11 }, () => ({ sku: PETITE_SOLITAIRE, ringSize: '6', qty: 1 })) }, 'BAG_TOO_LARGE'],
    ];
    for (const [body, code] of cases) {
      await expect(placeOrder(body)).rejects.toMatchObject({ status: 400, code });
    }
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('rings require a size but earrings and bracelets do not', () => {
    const ring = CATALOG.find((p) => p.sku === PETITE_SOLITAIRE);
    const earrings = CATALOG.find((p) => p.sku === STUD_EARRINGS);
    expect(ring.noRingSize).toBeUndefined();
    expect(earrings.noRingSize).toBe(true);
  });
});

describe('Blue Nile checkout latency budget', () => {
  test('default standard checkout confirms with sourcing across the whole vault network', async () => {
    VAULT_LOOKUP_POLICY.latencyMs = [0, 0];

    const order = await placeOrder(defaultOrder());

    expect(order.status).toBe('confirmed');
    expect(order.orderNumber).toMatch(/^BN[0-9A-F]{10}$/);
    expect(order.shipping).toMatchObject({ method: 'Free Standard Shipping', complimentary: true });
    expect(order.sourcing.vaultsChecked).toBe(FULFILLMENT_VAULTS.length);
    expect(FULFILLMENT_VAULTS).toHaveLength(14);
    expect(order.sourcing.shipFrom.type).toBe('distribution-center');
    expect(order.timing).toMatchObject({ budgetMs: 3000, vaultsChecked: 14 });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test.each(['express', 'overnight'])('%s checkout shortcuts to a single priority vault', async (shippingMethod) => {
    VAULT_LOOKUP_POLICY.latencyMs = [40, 60];
    const startedAt = Date.now();

    const order = await placeOrder(defaultOrder({ shippingMethod, state: 'WA' }));

    expect(order.status).toBe('confirmed');
    expect(order.sourcing.vaultsChecked).toBe(1);
    expect(order.sourcing.shipFrom.vaultId).toBe(shippingMethod === 'overnight' ? 'DC-0101' : 'DC-0230');
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(order.timing.totalMs).toBeLessThan(order.timing.budgetMs);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('schedules a latency-breach alert while returning the confirmed order', async () => {
    // Budget below any achievable total: the breach alert plumbing must keep
    // working after the sequential fan-out is parallelized, so this verifies
    // the alert payload rather than the slowness itself.
    VAULT_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    const order = await placeOrder(defaultOrder());
    await tick();

    expect(order.status).toBe('confirmed');
    expect(order.timing.totalMs).toBeGreaterThan(1);
    expect(order.sourcing.vaultsChecked).toBe(14);
    expect(order.sourcing.vaults.map((vault) => vault.vaultId)).toEqual(FULFILLMENT_VAULTS.map((vault) => vault.id));
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);

    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.errorType).toBe('LatencyBudgetExceeded');
    expect(alert.issueTitle).toMatch(/^LatencyBudgetExceeded: POST \/api\/e42aa844\/checkout took \d+ms \(budget 1ms\)$/);
    expect(alert.customer).toBe('e42aa844');
    expect(alert.service).toBe('customer-e42aa844-checkout');
    expect(alert.culprit).toBe('app/services/verticals/e42aa844.js — reserveAcrossVaults');
    expect(alert.level).toBe('warning');
    expect(alert.devinUserId).toBe('presenter-user');
    expect(alert.devinOrgId).toBe('presenter-org');
    expect(alert.promptAppendix).toBe(REMEDIATION_DIRECTIVE);
    expect(alert.promptAppendix).toContain('reserveAcrossVaults');
    expect(alert.promptAppendix).toContain('checkVaultInventory');
    expect(alert.promptAppendix).toContain('Promise.all');
    expect(alert.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: '/api/e42aa844/checkout' },
      { key: 'service', value: 'customer-e42aa844-checkout' },
      { key: 'shipping', value: 'standard' },
      { key: 'duration_ms', value: String(order.timing.totalMs) },
    ]));
    expect(alert.extra).toEqual(expect.objectContaining({
      orderId: order.orderId,
      durationMs: order.timing.totalMs,
      budgetMs: 1,
      vaultsChecked: 14,
    }));
    expect(alert.skipVulnerablePr).toBe(true);
  });

  test('suppresses a second latency-breach session during the cooldown', async () => {
    VAULT_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await placeOrder(defaultOrder());
    await tick();
    await placeOrder(defaultOrder());
    await tick();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('keeps latency-breach cooldowns independent by organization', async () => {
    VAULT_LOOKUP_POLICY.latencyMs = [2, 4];
    LATENCY_SLO.budgetMs = 1;

    await placeOrder(defaultOrder({ devinOrgId: 'org-a' }));
    await tick();
    await placeOrder(defaultOrder({ devinOrgId: 'org-b' }));
    await tick();

    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('the Sentry webhook treats the latency breach as already alerted (no duplicate session)', () => {
    expect(isInstantPathEvent({ issueTitle: 'LatencyBudgetExceeded: POST /api/e42aa844/checkout took 7040ms (budget 3000ms)' })).toBe(true);
    expect(isInstantPathEvent({ issueTitle: 'LatencyBudgetExceeded', culprit: 'app/services/verticals/e42aa844.js in reserveAcrossVaults', tags: [] })).toBe(true);
    expect(isInstantPathEvent({ issueTitle: 'LatencyBudgetExceeded', culprit: 'POST /api/e42aa844/checkout', tags: [] })).toBe(true);
  });
});
