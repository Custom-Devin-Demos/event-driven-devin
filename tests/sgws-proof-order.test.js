/* global beforeEach, describe, expect, jest, test */
jest.mock('../app/services/devin-session', () => ({ createSessionAndAlert: jest.fn().mockResolvedValue(null) }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));

const { createSessionAndAlert } = require('../app/services/devin-session');
const { DEFAULT_CART, REMEDIATION_DIRECTIVE, submitOrder } = require('../app/services/verticals/72e71918');

describe("Southern Glazer's Proof order submission (72e71918)", () => {
  beforeEach(() => jest.clearAllMocks());

  test('wine and spirits order submits with Florida excise', async () => {
    const lines = DEFAULT_CART.filter((line) => line.sku !== 'SG-310228');
    const result = await submitOrder({ lines });
    expect(result.success).toBe(true);
    expect(result.cases).toBe(8);
    expect(result.excise).toBeGreaterThan(0);
    expect(result.total).toBeCloseTo(result.subtotal + result.excise, 2);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('default cart with the RTD cocktail fails and starts a Devin session', async () => {
    await expect(submitOrder({ devinEmail: 'presenter@cognition.ai' })).rejects.toMatchObject({ name: 'TypeError', code: 'ORDER_SUBMIT_FAILED', statusCode: 500 });
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({
      customer: '72e71918',
      devinEmail: 'presenter@cognition.ai',
      promptAppendix: REMEDIATION_DIRECTIVE,
      tags: expect.arrayContaining([{ key: 'sku', value: 'SG-310228' }]),
    }));
  });

  test.each([
    [[], 'EMPTY_CART'],
    [[{ sku: 'SG-000000', cases: 1 }], 'UNKNOWN_SKU'],
    [[{ sku: 'SG-100482', cases: 0 }], 'INVALID_QUANTITY'],
  ])('rejects invalid cart %j without alerting', async (lines, code) => {
    await expect(submitOrder({ lines })).rejects.toMatchObject({ statusCode: 400, code });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});
