process.env.NODE_ENV = 'test';

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve()),
}));

const { createSessionAndAlert } = require('../app/services/devin-session');
const { processCheckout, validateBasket, PRODUCTS } = require('../app/services/verticals/a3c4e037');

const FRESH_5_APPLES = '275280804';
const fullBasket = () => PRODUCTS.map((p) => ({ productId: p.id, quantity: 1 }));

describe('Tesco basket checkout (a3c4e037)', () => {
  beforeEach(() => createSessionAndAlert.mockClear());

  test('basket without the Fresh 5 line checks out', async () => {
    const items = fullBasket().filter((i) => i.productId !== FRESH_5_APPLES);
    const result = await processCheckout({ items, slotId: 'HD-TUE-1900' });
    expect(result.success).toBe(true);
    expect(result.orderNumber).toMatch(/^TES-[0-9A-F]{8}$/);
    expect(result.deliveryCharge).toBe(4.5);
    expect(result.savings).toBeCloseTo(1.5, 2);
    expect(result.clubcardPoints).toBe(Math.floor(result.total - result.deliveryCharge));
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  // Demo regression: the default basket must keep failing so the incident flow fires.
  test('default basket fails at checkout and raises the alert', async () => {
    await expect(processCheckout({ items: fullBasket(), slotId: 'HD-TUE-1900' })).rejects.toThrow(TypeError);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0]).toMatchObject({ customer: 'a3c4e037', errorType: 'TypeError' });
  });

  test('rejects empty, unknown and out-of-range baskets', () => {
    expect(validateBasket([])).toMatchObject({ code: 'EMPTY_BASKET' });
    expect(validateBasket([{ productId: 'nope', quantity: 1 }])).toMatchObject({ code: 'UNKNOWN_PRODUCT' });
    expect(validateBasket([{ productId: FRESH_5_APPLES, quantity: 0 }])).toMatchObject({ code: 'INVALID_QUANTITY' });
    expect(validateBasket(fullBasket())).toBeNull();
  });
});
