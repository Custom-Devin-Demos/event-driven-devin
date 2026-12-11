jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const { placeMsiOrder, quoteInstallments, MSI_ACQUIRER_FEES } = require('../app/services/oncall-verticals/msicheckout');
const { PRODUCTS } = require('../app/services/verticals/6566fc71');

const order = (installments) => ({
  order: {
    items: [{ sku: '100278405', quantity: 1 }],
    fulfillment: { method: 'tienda', storeId: 'santa-fe' },
    payment: { cardId: 'banamex-credito-4821', installments },
  },
});

describe('Office Depot México on-call MSI checkout — 18 meses sin intereses', () => {
  test('every MSI plan offered by the catalog has an acquirer fee', () => {
    const offered = new Set(Object.values(PRODUCTS).flatMap((p) => p.msiPlans));
    for (const plan of offered) expect(MSI_ACQUIRER_FEES[plan]).toEqual({ sobretasaBps: expect.any(Number) });
  });

  test('18 MSI quotes the 1950 bps sobretasa in integer cents', () => {
    expect(quoteInstallments(669900, 18)).toEqual({ installments: 18, monthlyPaymentCents: 37217, merchantFeeCents: 130631 });
  });

  test('Pagar ahora with 18 MSI confirms the order with the same response contract', async () => {
    const data = await placeMsiOrder(order(18));
    expect(data).toMatchObject({
      success: true, currency: 'MXN', totalCents: 669900, installments: 18, monthlyPaymentCents: 37217,
      card: { id: 'banamex-credito-4821', type: 'credito' }, fulfillment: { method: 'tienda', storeId: 'santa-fe' },
    });
    expect(data.orderId).toMatch(/^OD\d{9}$/);
    expect(data).not.toHaveProperty('merchantFeeCents');
  });
});
