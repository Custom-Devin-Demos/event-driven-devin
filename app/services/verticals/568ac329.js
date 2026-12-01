/* global setImmediate */

const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { getCustomerConfig } = require('../../../config/customers');
const { createSessionAndAlert } = require('../devin-session');
const { declareDatadogIncident } = require('../datadog-incidents');
const { createLinearIssue, addLinearComment } = require('../linear');
const { postLinearIssueLink } = require('../slack');
const {
  claimLatencyAlert,
  latencyAlertKey,
  releaseLatencyAlert,
  startedInvestigation,
} = require('../latency-alert-cooldown');

const SLUG = '568ac329';
const SERVICE = `customer-${SLUG}-add-to-bag`;
const ROUTE = `/api/${SLUG}/bag/items`;
const LINEAR_TEAM_ID = process.env.LINEAR_TEAM_ID_568AC329
  || process.env.LINEAR_TEAM_ID_B25C3F24
  || '3c9f0e1e-54da-442d-8949-a62489060822';
const LINEAR_ASSIGNEE_ID = process.env.LINEAR_ASSIGNEE_ID_568AC329
  || process.env.LINEAR_ASSIGNEE_ID_B25C3F24
  || '4d616028-0c12-4ad9-b117-0661170e857e';
const LINEAR_STATE_IN_PROGRESS_ID = process.env.LINEAR_STATE_IN_PROGRESS_568AC329
  || process.env.LINEAR_STATE_IN_PROGRESS_B25C3F24
  || '99c9b96f-39b3-4a09-9112-53c054f3dbab';
const LINEAR_STATE_IN_REVIEW_ID = process.env.LINEAR_STATE_IN_REVIEW_568AC329
  || process.env.LINEAR_STATE_IN_REVIEW_B25C3F24
  || 'd79ea314-a400-4382-9140-d4861fb4e30f';

// Add to Bag latency objective: p95 under 800 ms.
const LATENCY_SLO = { p95BudgetMs: 800, windowSize: 50 };
// Simulated round trip to one fulfillment node's inventory service.
const NODE_LOOKUP_POLICY = { latencyMs: [460, 540] };

const FULFILLMENT_NODES = [
  { id: 'FC-0599', name: 'San Bernardino FC', type: 'fulfillment-center' },
  { id: 'FC-0873', name: 'Elizabeth FC', type: 'fulfillment-center' },
  { id: 'DC-0489', name: 'Dubuque DC', type: 'distribution-center' },
  { id: 'DC-0699', name: 'Ontario DC', type: 'distribution-center' },
  { id: 'ST-0427', name: 'San Francisco Centre', type: 'store' },
  { id: 'ST-0310', name: 'Stanford Shopping Center', type: 'store' },
  { id: 'ST-0328', name: 'Walnut Creek', type: 'store' },
  { id: 'ST-0346', name: 'Valley Fair', type: 'store' },
  { id: 'ST-0373', name: 'Corte Madera', type: 'store' },
  { id: 'LC-1140', name: 'Nordstrom Local Fillmore', type: 'local' },
];

const PRODUCTS = [
  {
    id: '7529532',
    brand: 'The North Face',
    name: "Kids' 1996 Retro Nuptse® Packable 700 Fill Power Down Jacket",
    ageRange: 'Big Kid, Little Kid',
    breadcrumb: ['Home', 'Kids', "Boys' Clothing", 'Coats & Jackets'],
    rating: 4.7,
    reviews: 175,
    priceCents: 18200,
    originalPriceCents: 26000,
    cyberDeal: true,
    art: 'nuptse',
    colors: [
      {
        id: 'cave-blue', label: 'Cave Blue', swatch: '#2b3796', accent: '#2b3796', image: `/verticals/assets/${SLUG}/north-face-hooded-down-jacket-blue.jpg`,
      },
      { id: 'tnf-black', label: 'Tnf Black Tnf Black R', swatch: '#1b1b1d', accent: '#1b1b1d' },
      { id: 'summit-navy', label: 'Summit Navy R', swatch: '#1f2a4a', accent: '#1f2a4a' },
    ],
    sizeTypes: {
      'Little Kid': ['XS'],
      'Big Kid': ['S', 'M', 'L', 'XL'],
    },
    soldOut: ['Big Kid:XL'],
  },
  {
    id: '7612044',
    brand: 'Nike',
    name: 'Sportswear Tech Fleece Windrunner Full Zip Hoodie',
    ageRange: 'Men',
    breadcrumb: ['Home', 'Men', 'Clothing', 'Hoodies & Sweatshirts'],
    rating: 4.8,
    reviews: 412,
    priceCents: 8400,
    originalPriceCents: 12000,
    cyberDeal: true,
    art: 'fleece',
    colors: [
      {
        id: 'light-grey', label: 'Light Grey Heather/Black', swatch: '#e4e4e4', accent: '#1b1b1d', image: `/verticals/assets/${SLUG}/nike-tech-fleece-hoodie.jpg`,
      },
    ],
    sizeTypes: { Regular: ['S', 'M', 'L', 'XL'] },
    soldOut: [],
  },
  {
    id: '7713420',
    brand: 'Burberry',
    name: "Kids' Check Collar Cotton Bomber Jacket",
    ageRange: 'Little Kid, Big Kid',
    breadcrumb: ['Home', 'Kids', "Boys' Clothing", 'Coats & Jackets'],
    rating: 4.7,
    reviews: 23,
    priceCents: 39200,
    originalPriceCents: 49000,
    cyberDeal: true,
    art: 'hooded',
    colors: [
      {
        id: 'navy', label: 'Navy', swatch: '#1c2233', accent: '#c8ad7f', image: `/verticals/assets/${SLUG}/burberry-check-collar-bomber.jpg`,
      },
    ],
    sizeTypes: { 'Little Kid': ['4Y', '6Y'], 'Big Kid': ['8Y', '10Y', '12Y'] },
    soldOut: [],
  },
  {
    id: '7690271',
    brand: 'EDIKTED',
    name: 'Whipstitch Mock Neck Sweater',
    ageRange: 'Women',
    breadcrumb: ['Home', 'Women', 'Clothing', 'Sweaters'],
    rating: 4.2,
    reviews: 18,
    priceCents: 5640,
    originalPriceCents: 7520,
    cyberDeal: true,
    showPrice: true,
    art: 'sweater',
    colors: [{
      id: 'navy', label: 'Navy', swatch: '#1c2140', accent: '#ffffff', image: `/verticals/assets/${SLUG}/edikted-whipstitch-sweater.jpg`,
    }],
    sizeTypes: { Regular: ['XS', 'S', 'M', 'L'] },
    soldOut: [],
  },
  {
    id: '7716604',
    brand: 'Tucker + Tate',
    name: "Kids' Plaid High Pile Fleece Shirt Jacket",
    ageRange: 'Toddler, Little Kid',
    breadcrumb: ['Home', 'Kids', "Boys' Clothing", 'Coats & Jackets'],
    rating: 4.6,
    reviews: 74,
    priceCents: 3375,
    originalPriceCents: 4500,
    cyberDeal: true,
    showPrice: true,
    art: 'quilted',
    colors: [
      {
        id: 'black-plaid', label: 'Black Plaid', swatch: '#1b1b1d', accent: '#e8e4da', image: `/verticals/assets/${SLUG}/plaid-high-pile-shirt-jacket.jpg`,
      },
    ],
    sizeTypes: { Toddler: ['2T', '3T', '4T'], 'Little Kid': ['5', '6'] },
    soldOut: [],
  },
  {
    id: '7655902',
    brand: 'Mini Boden',
    name: 'Kids\' Quilted Colorblock Hooded Jacket',
    ageRange: 'Little Kid, Big Kid',
    breadcrumb: ['Home', 'Kids', "Boys' Clothing", 'Coats & Jackets'],
    rating: 4.5,
    reviews: 31,
    priceCents: 6675,
    originalPriceCents: 8900,
    cyberDeal: true,
    showPrice: true,
    art: 'quilted',
    colors: [{
      id: 'multi', label: 'Green Multi', swatch: '#1f6b4f', accent: '#d9c3a0', image: `/verticals/assets/${SLUG}/mini-boden-quilted-hooded-jacket.jpg`,
    }],
    sizeTypes: { 'Little Kid': ['4-5Y', '5-6Y'], 'Big Kid': ['7-8Y', '9-10Y'] },
    soldOut: [],
  },
  {
    id: '7716611',
    brand: 'Tucker + Tate',
    name: "Kids' Plaid Faux Shearling Lined Shirt Jacket",
    ageRange: 'Toddler, Little Kid',
    breadcrumb: ['Home', 'Kids', "Boys' Clothing", 'Coats & Jackets'],
    rating: 4.4,
    reviews: 41,
    priceCents: 3750,
    originalPriceCents: 5000,
    cyberDeal: true,
    showPrice: true,
    art: 'quilted',
    colors: [
      {
        id: 'ivory-plaid', label: 'Ivory Black Plaid', swatch: '#e8e1d2', accent: '#b89a6a', image: `/verticals/assets/${SLUG}/plaid-shearling-collar-shirt-jacket.jpg`,
      },
    ],
    sizeTypes: { Toddler: ['2T', '3T', '4T'], 'Little Kid': ['5', '6'] },
    soldOut: [],
  },
];

const recentDurations = [];

const REMEDIATION_DIRECTIVE = [
  '!nordstrom_add_to_bag_latency',
  '',
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'Shoppers on the Nordstrom Cyber Sale wait ~5 s for Add to Bag to finish (spinner on the product page) — far over the 800 ms p95 objective.',
  `- Service: \`app/services/verticals/${SLUG}.js\``,
  `- Route: \`app/routes/verticals/${SLUG}.js\``,
  `- Page: \`app/public/verticals/${SLUG}.html\` (served at \`/nordstrom-cyber\`)`,
  '',
  'Before changing code, pull the runtime evidence through your MCP integrations:',
  `- Sentry MCP: find the latest \`AddToBagLatencyBudgetExceeded\` issue for service \`${SERVICE}\` and read its tags (\`product\`, \`nodes_checked\`, \`duration_ms\`, \`p95_ms\`).`,
  '- Datadog MCP: query `demo.nordstrom_bag.add_latency` (p95) and `demo.nordstrom_bag.add_budget_breach`, and the SEV-2 incident "Nordstrom Add to Bag p95 latency over budget".',
  '',
  'Find the root cause in the Add to Bag path (`checkFulfillmentNetwork` / `checkNodeInventory`). Keep the simulated per-node latency, the latency objective and breach alert, the response shape and the order of `sourcing.nodes`.',
  `Add regression coverage in \`tests/${SLUG}-add-to-bag.test.js\` proving Add to Bag finishes well under the 800 ms budget, and resolve the Datadog incident in the PR description.`,
  '',
  'Open a pull request against `main` with the fix. Do not merge it.',
].join('\n');

function buildRemediationDirective(issue) {
  if (!issue) return REMEDIATION_DIRECTIVE;
  return [
    REMEDIATION_DIRECTIVE,
    '',
    `*Linear ticket:* ${issue.identifier} — ${issue.url}`,
    'The ticket is created in In Progress, and the app comments your session link on it and posts the ticket link in the Slack alert thread. If the ticket is not In Progress or your session link is missing, do only that missing update yourself first.',
    `- As soon as your PR is open: comment on the ticket with the PR URL (Linear MCP \`create_comment\` / or the GraphQL API with \`LINEAR_API_KEY\`), add the PR link to the ticket, and move the ticket to the "In Review" state (id '${LINEAR_STATE_IN_REVIEW_ID}').`,
    '- Do NOT move the ticket to Done. The reviewer moves it to Done after approving and merging the PR.',
  ].join('\n');
}

function httpError(name, message, code, statusCode) {
  const error = new Error(message);
  error.name = name;
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function findProduct(productId) {
  return PRODUCTS.find((product) => product.id === productId);
}

function getCatalog() {
  return {
    products: PRODUCTS,
    latency: { p95BudgetMs: LATENCY_SLO.p95BudgetMs },
  };
}

function percentile(values, pct) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((pct / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

function recordDuration(durationMs) {
  recentDurations.push(durationMs);
  if (recentDurations.length > LATENCY_SLO.windowSize) recentDurations.shift();
  return percentile(recentDurations, 95);
}

function resetLatencyWindow() {
  recentDurations.length = 0;
}

async function checkNodeInventory(node, line) {
  const [min, max] = NODE_LOOKUP_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  const soldOut = line.product.soldOut.includes(`${line.sizeType}:${line.size}`);
  const units = soldOut ? 0 : (node.type === 'store' || node.type === 'local' ? 2 : 40);
  return { nodeId: node.id, name: node.name, type: node.type, units };
}

async function checkFulfillmentNetwork(line) {
  const nodes = [];
  for (const node of FULFILLMENT_NODES) {
    nodes.push(await checkNodeInventory(node, line));
  }
  const available = nodes.reduce((sum, node) => sum + node.units, 0);
  const shipFrom = nodes.find((node) => node.units >= line.quantity) || null;
  return { nodes, available, shipFrom, nodesChecked: nodes.length };
}

function validate(data) {
  const product = findProduct(data.productId);
  if (!product) throw httpError('ValidationError', `Unknown product: ${data.productId || '(none)'}`, 'UNKNOWN_PRODUCT', 400);
  const color = product.colors.find((candidate) => candidate.id === data.color) || product.colors[0];
  const sizeTypes = Object.keys(product.sizeTypes);
  const sizeType = sizeTypes.includes(data.sizeType) ? data.sizeType : sizeTypes[0];
  if (!data.size || !product.sizeTypes[sizeType].includes(data.size)) {
    throw httpError('ValidationError', 'Please choose a size.', 'SIZE_REQUIRED', 400);
  }
  const quantity = Math.min(Math.max(parseInt(data.quantity, 10) || 1, 1), 10);
  return { product, color, sizeType, size: data.size, quantity };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, p95Ms, line, sourcing, data,
  } = context;
  const budgetMs = LATENCY_SLO.p95BudgetMs;
  const error = new Error(`POST ${ROUTE} p95 ${p95Ms}ms (budget ${budgetMs}ms); last request ${durationMs}ms`);
  error.name = 'AddToBagLatencyBudgetExceeded';
  const tags = {
    route: ROUTE,
    service: SERVICE,
    product: line.product.id,
    nodes_checked: String(sourcing.nodesChecked),
    duration_ms: String(durationMs),
    p95_ms: String(p95Ms),
  };

  Sentry.captureException(error, {
    level: 'warning',
    tags: { ...tags, alert_path: 'instant' },
    extra: { requestId, durationMs, p95Ms, budgetMs, size: `${line.sizeType} ${line.size}` },
  });

  const alertKey = latencyAlertKey(SLUG, data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('Nordstrom Add to Bag latency alert suppressed by cooldown', { requestId, durationMs, p95Ms });
    return null;
  }

  declareDatadogIncident({
    title: 'Nordstrom Add to Bag p95 latency over budget',
    summary: `Add to Bag p95 is ${p95Ms}ms against an ${budgetMs}ms objective (last request ${durationMs}ms). Shoppers see a spinner for ~5 s on the product page before the item lands in their bag.`,
    runRef: requestId,
    service: SERVICE,
    triggeredBy: data.devinEmail || 'nordstrom-add-to-bag',
    repoUrl: 'https://github.com/COG-GTM/event-driven-devin',
    severity: 'SEV-2',
  }).catch((err) => logger.warn('Failed to declare Datadog incident for Nordstrom Add to Bag', { error: err.message, requestId }));

  return (async () => {
    let issue = null;
    try {
      issue = await createLinearIssue({
        title: `[Nordstrom] Add to Bag p95 ${(p95Ms / 1000).toFixed(1)}s — over the ${budgetMs}ms budget`,
        description: [
          'Cyber Sale shoppers pick a size and press Add to Bag, then wait ~5 s on a spinner before the item shows up in their bag.',
          '',
          `- Service: \`${SERVICE}\``,
          `- Route: \`POST ${ROUTE}\``,
          `- Product: ${line.product.brand} ${line.product.name} (\`${line.product.id}\`), ${line.sizeType} ${line.size}`,
          `- Last request: ${durationMs}ms · p95: ${p95Ms}ms · objective: ${budgetMs}ms`,
          `- Request: \`${requestId}\``,
          '',
          `Repository: https://github.com/COG-GTM/event-driven-devin (\`app/services/verticals/${SLUG}.js\`).`,
          'Sentry has the `AddToBagLatencyBudgetExceeded` event; Datadog has a SEV-2 incident "Nordstrom Add to Bag p95 latency over budget".',
          '',
          'Triage with the `!nordstrom_add_to_bag_latency` playbook.',
        ].join('\n'),
        teamId: LINEAR_TEAM_ID,
        assigneeId: LINEAR_ASSIGNEE_ID,
        priority: 2,
        stateId: LINEAR_STATE_IN_PROGRESS_ID,
      });
    } catch (err) {
      logger.warn('Failed to create Linear issue for Nordstrom Add to Bag', { error: err.message, requestId });
    }

    let outcome = null;
    try {
      outcome = await createSessionAndAlert({
        issueTitle: `${error.name}: ${error.message}`,
        issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
        culprit: `app/services/verticals/${SLUG}.js — checkFulfillmentNetwork`,
        errorType: error.name,
        errorValue: error.message,
        devinUserId: data.devinUserId,
        devinEmail: data.devinEmail,
        devinOrgId: data.devinOrgId,
        service: SERVICE,
        verticalLabel: 'Nordstrom Cyber Sale — Add to Bag',
        promptAppendix: buildRemediationDirective(issue),
        customer: SLUG,
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
        extra: { requestId, durationMs, p95Ms, budgetMs },
        level: 'warning',
        platform: 'node',
        firstSeen: '',
        lastSeen: new Date().toISOString(),
        count: '',
        shortId: '',
        project: 'event-driven-devin',
        release: process.env.SENTRY_RELEASE || `${SERVICE}@1.0.0`,
        environment: process.env.DD_ENV || 'prod',
        triggeredRule: '',
        skipVulnerablePr: true,
      });
    } catch (err) {
      logger.error('Failed to alert and start Devin for Nordstrom Add to Bag latency', { error: err.message, requestId });
    }
    if (!startedInvestigation(outcome)) releaseLatencyAlert(alertKey, claim);

    if (issue && outcome && outcome.threadTs) {
      await postLinearIssueLink(outcome.threadTs, issue, getCustomerConfig(SLUG).slackChannelId || undefined)
        .catch((err) => logger.warn('Failed to post Linear issue link to Slack alert thread', { error: err.message, requestId }));
    }
    if (issue && outcome && outcome.session) {
      await addLinearComment({
        issueId: issue.id,
        body: [
          `Devin picked this up: ${outcome.session.url}`,
          '',
          'The PR link will be posted here and the ticket moved to **In Review** once the fix is ready.',
        ].join('\n'),
      }).catch((err) => logger.warn('Failed to comment Devin session on Linear issue', { error: err.message, requestId }));
    }
    return { issue, outcome };
  })().catch((err) => {
    releaseLatencyAlert(alertKey, claim);
    logger.warn('Nordstrom Add to Bag incident follow-up failed', { error: err.message, requestId });
    return null;
  });
}

async function addToBag(data = {}, { alerts = true } = {}) {
  const startTime = Date.now();
  const requestId = `NS-BAG-${uuidv4().slice(0, 6).toUpperCase()}`;
  const line = validate(data || {});
  const bagId = typeof data.bagId === 'string' && data.bagId ? data.bagId : `bag-${uuidv4()}`;
  const metricTags = { route: ROUTE, product: line.product.id };

  const sourcing = await checkFulfillmentNetwork(line);
  if (!sourcing.shipFrom) {
    incrementMetric('nordstrom_bag.add_unavailable', metricTags);
    throw httpError('ItemUnavailableError', `${line.sizeType} ${line.size} is sold out`, 'SOLD_OUT', 409);
  }

  const durationMs = Date.now() - startTime;
  const p95Ms = recordDuration(durationMs);
  incrementMetric('nordstrom_bag.add_success', metricTags);
  recordTiming('nordstrom_bag.add_latency', durationMs, metricTags);

  const overBudget = p95Ms > LATENCY_SLO.p95BudgetMs;
  if (overBudget) {
    incrementMetric('nordstrom_bag.add_budget_breach', metricTags);
    logger.warn('Nordstrom Add to Bag p95 over latency budget', {
      requestId, durationMs, p95Ms, budgetMs: LATENCY_SLO.p95BudgetMs, nodesChecked: sourcing.nodesChecked, service: SERVICE,
    });
    if (alerts) setImmediate(() => reportLatencyBreach({ requestId, durationMs, p95Ms, line, sourcing, data }));
  }

  return {
    success: true,
    requestId,
    bagId,
    line: {
      productId: line.product.id,
      brand: line.product.brand,
      name: line.product.name,
      art: line.product.art,
      color: line.color,
      sizeType: line.sizeType,
      size: line.size,
      quantity: line.quantity,
      priceCents: line.product.priceCents,
      originalPriceCents: line.product.originalPriceCents,
    },
    sourcing: {
      shipFrom: sourcing.shipFrom,
      nodes: sourcing.nodes,
      nodesChecked: sourcing.nodesChecked,
    },
    timing: { totalMs: durationMs, p95Ms, p95BudgetMs: LATENCY_SLO.p95BudgetMs },
  };
}

module.exports = {
  SLUG,
  SERVICE,
  PRODUCTS,
  FULFILLMENT_NODES,
  LATENCY_SLO,
  NODE_LOOKUP_POLICY,
  REMEDIATION_DIRECTIVE,
  LINEAR_STATE_IN_PROGRESS_ID,
  LINEAR_STATE_IN_REVIEW_ID,
  getCatalog,
  addToBag,
  checkNodeInventory,
  checkFulfillmentNetwork,
  percentile,
  resetLatencyWindow,
  buildRemediationDirective,
  reportLatencyBreach,
};
