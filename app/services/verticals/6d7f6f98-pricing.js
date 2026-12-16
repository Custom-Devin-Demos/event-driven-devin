const PARTS = [
  { sku: '1R-0750', name: 'Advanced Efficiency Secondary Fuel Filter', quantity: 2, listCents: 5860, dealerCents: 5120 },
  { sku: '1R-1807', name: 'Advanced Efficiency Engine Oil Filter', quantity: 1, listCents: 7490, dealerCents: 6730 },
];

async function readDealerUnitPrice(part) {
  return { currency: 'USD', cents: part.dealerCents };
}

function quoteCart(parts, priceList) {
  if (priceList === 'dealer') {
    return Promise.resolve({
      currency: 'USD',
      lines: parts.map(async part => ({
        sku: part.sku, quantity: part.quantity, unit: await readDealerUnitPrice(part),
      })),
    });
  }

  return {
    currency: 'USD',
    lines: parts.map(part => ({
      sku: part.sku, quantity: part.quantity, unit: { currency: 'USD', cents: part.listCents },
    })),
  };
}

module.exports = { PARTS, quoteCart };
