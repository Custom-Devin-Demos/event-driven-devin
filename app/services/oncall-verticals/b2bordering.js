const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ORDERS_ROUTE = '/api/oncall/b2bordering/orders';
const SERVICE = 'checkout-api';
const DISPLAY_SERVICE = 'partners-order-api';
const RELEASE = 'partners-order-api@2026.12.1';
const MAX_LINES = 40;
const MAX_CASES_PER_LINE = 500;
const SUBMIT_LATENCY_MS = [260, 480];

/** Illustrative signed-in outlet; account details are fictional. */
const ACCOUNT = {
  number: '0041738802',
  outlet: 'Lakeview Market #0417',
  buyer: 'Dana Whitfield',
  address: '2140 W Lakeview Ave, Chicago, IL 60618',
  paymentTerms: 'Invoice — Net 30',
  deliveryDays: ['Tuesday', 'Friday'],
};

const CATEGORIES = [
  { id: 'softDrinks', name: 'Soft Drinks' },
  { id: 'sportsDrinks', name: 'Sports Drinks' },
  { id: 'energyDrinks', name: 'Energy Drinks' },
  { id: 'coffeesTeas', name: 'Coffees/Teas' },
  { id: 'juicesLemonades', name: 'Juices and Lemonades' },
  { id: 'supplies', name: 'Supplies' },
];

/**
 * Brand family -> funding owner for promotional allowances. Partnership
 * brands are funded through the joint venture, not PepsiCo Beverages.
 */
const BRAND_OWNERS = {
  pepsi: 'pepsico-bev-na',
  'mountain-dew': 'pepsico-bev-na',
  mug: 'pepsico-bev-na',
  gatorade: 'pepsico-bev-na',
  propel: 'pepsico-bev-na',
  rockstar: 'pepsico-bev-na',
  tropicana: 'tropicana-brands-group',
  naked: 'tropicana-brands-group',
  lipton: 'pepsi-lipton',
  'pure-leaf': 'pepsi-lipton',
  starbucks: 'nacp',
  celsius: 'celsius-holdings',
};

/** Share of a bundle allowance each funding owner carries, in basis points. */
const BUNDLE_FUNDING = {
  'pepsico-bev-na': { shareBps: 7000, fundCode: 'PBNA-TPM-4410' },
  'pepsi-lipton-partnership': { shareBps: 3000, fundCode: 'PLP-TPM-2207' },
};

/** Case prices are illustrative; SKUs, pack sizes and case quantities follow the public catalog. */
const PRODUCTS = [
  ['5866', 'Pepsi', 'pepsi', 'softDrinks', '20oz bottle', 24, 27.48],
  ['102979', 'Pepsi Zero Sugar', 'pepsi', 'softDrinks', '20oz bottle', 24, 27.48],
  ['83776', 'Mountain Dew (2/12 Packs)', 'mountain-dew', 'softDrinks', '12oz can', 24, 15.96],
  ['8729', 'Diet Pepsi', 'pepsi', 'softDrinks', '2l bottle', 8, 17.52],
  ['19685', 'Mug Root Beer', 'mug', 'softDrinks', '20oz bottle', 24, 26.88],
  ['5242', 'Pepsi (Fountain)', 'pepsi', 'softDrinks', '5gal bag in box', 1, 112.5],
  ['85520', 'Gatorade Lemon Lime', 'gatorade', 'sportsDrinks', '20oz wide mouth', 24, 31.2],
  ['92443', 'Gatorade Cool Blue', 'gatorade', 'sportsDrinks', '20oz wide mouth', 24, 31.2],
  ['166746', 'Gatorade Zero Glacier Cherry', 'gatorade', 'sportsDrinks', '28oz bottle', 15, 24.6],
  ['199214', 'Gatorade Gatorlyte Strawberry Kiwi', 'gatorade', 'sportsDrinks', '20oz bottle', 12, 23.88],
  ['199657', 'Propel Black Cherry', 'propel', 'sportsDrinks', '20oz bottle', 12, 15.48],
  ['120721', 'Rockstar Energy Original', 'rockstar', 'energyDrinks', '16oz can', 24, 38.16],
  ['320146', 'CELSIUS Sparkling Orange', 'celsius', 'energyDrinks', '12oz can', 12, 21.48],
  ['325854', 'Starbucks Iced Energy Tropical Peach', 'starbucks', 'energyDrinks', '12oz can', 12, 26.28],
  ['200204', 'Pure Leaf Raspberry', 'pure-leaf', 'coffeesTeas', '16.9oz bottle', 12, 18.6],
  ['198143', 'Lipton Iced Tea Texas Sweet Tea', 'lipton', 'coffeesTeas', '64oz bottle', 8, 19.92],
  ['206683', 'Lipton Zero Sugar Green Tea Pineapple Mango', 'lipton', 'coffeesTeas', '16.9oz bottle', 24, 22.56],
  ['325663', 'Tropicana Pure Premium No Pulp Original Orange Juice', 'tropicana', 'juicesLemonades', '11oz bottle', 12, 19.8],
  ['129395', 'Naked Green Machine', 'naked', 'juicesLemonades', '15.2oz bottle', 8, 28.4],
  ['148782', 'Double Sided Poly Cup', null, 'supplies', '16oz count', 1200, 64.75],
  ['148781', 'Plastic Lid - Universal', null, 'supplies', 'fits 12/16/21/24oz cups', 2400, 58.2],
  ['39623', 'Straws', null, 'supplies', '7.75in count', 5000, 36.4],
  ['4504', 'CO2 Tank', null, 'supplies', '20lb tank', 1, 42.0],
].map(([sku, name, brand, category, packSize, caseQty, casePrice]) => ({
  sku, name, brand, category, packSize, caseQty, casePrice, image: `/verticals/c87772b3/${sku}.jpg`,
}));
const PRODUCTS_BY_SKU = new Map(PRODUCTS.map((p) => [p.sku, p]));

const PROMOTIONS = {
  WINTERMIX: {
    code: 'WINTERMIX',
    type: 'multi-brand-bundle',
    name: 'Winter Mix & Match Bundle',
    description: 'Save $1.50 per case when your order mixes Pepsi, Gatorade and Lipton, 10+ eligible cases.',
    eligibleBrands: ['pepsi', 'gatorade', 'lipton'],
    minCases: 10,
    perCaseAllowance: 1.5,
  },
  GATORADE5: {
    code: 'GATORADE5',
    type: 'single-brand',
    name: 'Gatorade Hydration Deal',
    description: '5% off Gatorade 20oz and 28oz bottles, 5+ cases.',
    eligibleBrands: ['gatorade'],
    minCases: 5,
    percentOff: 5,
  },
};

/** Last week's delivered invoice, shown under Orders & Invoices. */
const LAST_INVOICE = {
  invoiceNumber: '9187340562',
  orderNumber: 'PO-LKV-1208',
  deliveredOn: '2026-12-08',
  lines: [['5866', 6], ['83776', 4], ['85520', 5], ['92443', 3], ['198143', 2], ['148782', 1]],
};

const roundCurrency = (n) => Math.round(n * 100) / 100;
const delay = ([minMs, maxMs]) => new Promise((resolve) => {
  setTimeout(resolve, minMs + Math.random() * (maxMs - minMs));
});

function invalidOrder(message) {
  const error = new Error(message);
  error.code = 'INVALID_ORDER';
  return error;
}

function buildLines(items) {
  if (!Array.isArray(items) || !items.length) throw invalidOrder('Your cart is empty.');
  if (items.length > MAX_LINES) throw invalidOrder(`Orders are limited to ${MAX_LINES} lines.`);
  const casesBySku = new Map();
  for (const item of items) {
    const product = item && PRODUCTS_BY_SKU.get(String(item.sku));
    if (!product) throw invalidOrder(`SKU ${item && item.sku} is not available for your account.`);
    const cases = Number(item.cases);
    if (!Number.isInteger(cases) || cases < 1 || cases > MAX_CASES_PER_LINE) {
      throw invalidOrder(`Enter between 1 and ${MAX_CASES_PER_LINE} cases for SKU ${product.sku}.`);
    }
    casesBySku.set(product.sku, (casesBySku.get(product.sku) || 0) + cases);
  }
  return [...casesBySku].map(([sku, cases]) => {
    const product = PRODUCTS_BY_SKU.get(sku);
    return { ...product, cases, lineTotal: roundCurrency(product.casePrice * cases) };
  });
}

/**
 * Price the promotion against the cart. Bundle allowances are split across
 * the funding owners of the brands in the bundle so each owner's trade fund
 * is charged its share.
 */
function applyPromotion(promo, lines) {
  const eligible = lines.filter((l) => promo.eligibleBrands.includes(l.brand));
  const eligibleCases = eligible.reduce((sum, l) => sum + l.cases, 0);
  if (eligibleCases < promo.minCases) {
    throw invalidOrder(`${promo.name} needs ${promo.minCases}+ eligible cases; your cart has ${eligibleCases}.`);
  }
  if (promo.type === 'single-brand') {
    const eligibleTotal = eligible.reduce((sum, l) => sum + l.lineTotal, 0);
    return { code: promo.code, name: promo.name, savings: roundCurrency((eligibleTotal * promo.percentOff) / 100), funding: [] };
  }
  const brandsInCart = new Set(eligible.map((l) => l.brand));
  const missing = promo.eligibleBrands.filter((b) => !brandsInCart.has(b));
  if (missing.length) throw invalidOrder(`${promo.name} needs at least one case from each brand: Pepsi, Gatorade and Lipton.`);

  const savings = roundCurrency(eligibleCases * promo.perCaseAllowance);
  const owners = [...new Set(promo.eligibleBrands.map((b) => BRAND_OWNERS[b]))];
  const funding = owners.map((owner) => {
    const { shareBps, fundCode } = BUNDLE_FUNDING[owner];
    return { owner, fundCode, amount: roundCurrency((savings * shareBps) / 10000) };
  });
  return { code: promo.code, name: promo.name, savings, funding };
}

function deliveryDateOrDefault(requested) {
  if (typeof requested === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(requested)) return requested;
  const d = new Date();
  do d.setDate(d.getDate() + 1); while (![2, 5].includes(d.getDay()));
  return d.toISOString().slice(0, 10);
}

function getCatalog() {
  return {
    account: ACCOUNT,
    categories: CATEGORIES,
    products: PRODUCTS,
    promotions: Object.values(PROMOTIONS).map(({ code, name, description, type }) => ({ code, name, description, type })),
    lastInvoice: {
      ...LAST_INVOICE,
      lines: LAST_INVOICE.lines.map(([sku, cases]) => {
        const p = PRODUCTS_BY_SKU.get(sku);
        return { sku, name: p.name, packSize: p.packSize, caseQty: p.caseQty, cases, casePrice: p.casePrice, lineTotal: roundCurrency(p.casePrice * cases) };
      }),
    },
  };
}

/** Price and submit a B2B order, applying an optional promotion code. */
async function submitOrder({ items, promoCode, deliveryDate, poNumber } = {}) {
  const startTime = Date.now();
  const orderId = `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const code = typeof promoCode === 'string' ? promoCode.trim().toUpperCase() : '';
  const tags = { route: ORDERS_ROUTE, service: SERVICE, promo: PROMOTIONS[code] ? code : (code ? 'invalid' : 'none') };
  incrementMetric('b2bordering.order.attempt', tags);

  try {
    const lines = buildLines(items);
    const promo = code ? PROMOTIONS[code] : null;
    if (code && !promo) throw invalidOrder(`Promo code ${code} is not valid for your account.`);
    await delay(SUBMIT_LATENCY_MS);
    const promotion = promo ? applyPromotion(promo, lines) : null;
    const subtotal = roundCurrency(lines.reduce((sum, l) => sum + l.lineTotal, 0));
    const savings = promotion ? promotion.savings : 0;
    const total = roundCurrency(subtotal - savings);
    const durationMs = Date.now() - startTime;

    incrementMetric('b2bordering.order.success', tags);
    recordTiming('b2bordering.order.latency', durationMs, tags);
    logger.info('B2B order submitted', {
      orderId, lines: lines.length, cases: lines.reduce((s, l) => s + l.cases, 0), promo: code || null, total, durationMs, service: SERVICE, route: ORDERS_ROUTE, release: RELEASE,
    });
    return {
      success: true,
      orderId,
      account: { number: ACCOUNT.number, outlet: ACCOUNT.outlet },
      poNumber: typeof poNumber === 'string' ? poNumber.slice(0, 40) : '',
      deliveryDate: deliveryDateOrDefault(deliveryDate),
      lines: lines.map(({ sku, name, cases, casePrice, lineTotal }) => ({ sku, name, cases, casePrice, lineTotal })),
      promotion,
      subtotal,
      savings,
      total,
      paymentTerms: ACCOUNT.paymentTerms,
    };
  } catch (error) {
    const durationMs = Date.now() - startTime;
    recordTiming('b2bordering.order.latency', durationMs, { ...tags, error: 'true' });
    if (error.code === 'INVALID_ORDER') {
      incrementMetric('b2bordering.order.rejected', tags);
      throw error;
    }
    error.orderId = orderId;
    incrementMetric('b2bordering.order.failure', { ...tags, errorClass: error.name });
    logger.error('B2B order submit failed', {
      orderId, error: error.message, errorClass: error.name, promo: code || null, durationMs, service: DISPLAY_SERVICE, route: ORDERS_ROUTE, release: RELEASE,
    });
    Sentry.captureException(error, {
      tags: { route: ORDERS_ROUTE, service: DISPLAY_SERVICE, promo: tags.promo, release: RELEASE },
      extra: { orderId, items },
    });
    throw error;
  }
}

module.exports = {
  getCatalog, submitOrder, PRODUCTS, PROMOTIONS, LAST_INVOICE, ORDERS_ROUTE,
};
