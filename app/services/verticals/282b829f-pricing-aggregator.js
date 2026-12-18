const BULK_PATH = '/api/v2/pricing/bulk';
const RATES = { 'RP-820': { 'CS-20': { centsPerUnit: 205 } } };

function calculateBulkPricing({ sku, packCode, unitsPerCase, quantity }) {
  const rate = RATES[sku]?.[packCode];
  if (!rate) throw new TypeError(`No distributor rate for ${sku}, pack "${packCode}"`);
  if (!Number.isSafeInteger(unitsPerCase) || unitsPerCase < 1) {
    throw new TypeError(`Invalid case count for ${sku}: ${unitsPerCase}`);
  }
  return { casePriceCents: rate.centsPerUnit * unitsPerCase, unitsPerCase, quantity };
}

function requestBulkPricing(payload) {
  try {
    return { status: 200, quote: calculateBulkPricing(payload) };
  } catch (error) {
    return { status: 500, error };
  }
}

module.exports = { BULK_PATH, requestBulkPricing };
