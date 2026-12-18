const PRODUCT = {
  sku: 'RP-820',
  name: 'N95 Particulate Respirator',
  model: 'RP Series',
  unitsPerCase: 20,
  unitPriceCents: 240,
  currency: 'USD',
};

function getBulkCatalogItem() {
  return { sku: PRODUCT.sku, packSize: 'Case of 20' };
}

function toBulkPricingRequest(quantity) {
  const { sku, packSize } = getBulkCatalogItem();
  const [, unitsPerCase] = /^CS-(\d+)$/.exec(packSize) || [];
  return { sku, packCode: packSize, unitsPerCase: Number(unitsPerCase), quantity };
}

module.exports = { PRODUCT, toBulkPricingRequest };
