/* global setImmediate */

const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const {
  claimLatencyAlert,
  latencyAlertKey,
  releaseLatencyAlert,
  startedInvestigation,
} = require('../latency-alert-cooldown');

const SLACK_MEMBER_ID = process.env.FNB_SLACK_MEMBER_ID || '';

const SERVICE = 'customer-407cccea-estore';
const ROUTE = '/api/407cccea/estore/catalog';

const LATENCY_SLO = { budgetMs: 3000 };
const SHELF_FETCH_POLICY = { latencyMs: [450, 550] };
const IMG = 'https://www.fnb-online.com/-/media/fnbonline/images/feature/product/solutions-center/';

const PRODUCT_SHELVES = [
  {
    id: 'featured',
    label: 'Featured',
    products: [
      {
        id: 'common-app',
        name: 'eStore Common App',
        tagline: 'Apply for multiple products simultaneously with our eStore Common app.',
        image: `${IMG}estore-common-app-estore-box.png`,
      },
      {
        id: 'cd-specials',
        name: 'CD Specials',
        tagline: 'Lock in a great rate.',
        image: `${IMG}hang-cd-specials.jpg`,
      },
      {
        id: 'estyle-checking',
        name: 'eStyle Checking',
        tagline: 'Online banking made simple.',
        image: `${IMG}hang-estyle-account.png`,
      },
      {
        id: 'freestyle-checking',
        name: 'Freestyle Checking',
        tagline: 'Simple checking with no monthly service charge.',
        image: `${IMG}hang-freestyle_checking.jpg`,
      },
      {
        id: 'lifestyle-checking',
        name: 'Lifestyle Checking',
        tagline: 'Checking that earns interest.',
        image: `${IMG}hang-lifestyle_checking.jpg`,
      },
    ],
  },
  {
    id: 'personal-checking',
    label: 'Personal Checking',
    products: [
      {
        id: 'premierstyle-checking',
        name: 'Premierstyle Checking',
        tagline: 'Exclusive benefits for a deeper relationship.',
        image: `${IMG}hang-premierstyle_checking.jpg`,
      },
      {
        id: 'student-checking',
        name: 'Student Checking',
        tagline: "FNB's student checking makes banking easy.",
        image: `${IMG}student-checkin-hanging-box.png`,
      },
      {
        id: 'workplace-first-checking',
        name: 'Workplace First Checking',
        tagline: 'World-class banking for world-class employees.',
        image: `${IMG}workplace-first-checking-estore.png`,
      },
      {
        id: 'penguins-power-play',
        name: 'Penguins Power Play Package',
        tagline: 'Bank like a champion.',
        image: `${IMG}hang-penguins_power_play.png`,
      },
      {
        id: 'online-mobile',
        name: 'Online & Mobile Options',
        tagline: 'Digital tools to make banking easy on the go.',
        image: `${IMG}estore---olb-mob.png`,
      },
    ],
  },
  {
    id: 'physicians',
    label: 'Physicians First',
    products: [
      {
        id: 'physicians-first',
        name: 'Physicians First™',
        tagline: 'Comprehensive Financial Resources.',
        image: `${IMG}hang-physicianfirst/hang-physicians-first.jpg`,
      },
    ],
  },
  {
    id: 'savings',
    label: 'Savings',
    products: [
      {
        id: 'savings-accounts',
        name: 'Savings Accounts',
        tagline: 'Prepare for the future with Savings, Money Market, CD and HSA options.',
        image: `${IMG}hang-savings_accounts.jpg`,
      },
    ],
  },
  {
    id: 'personal-loans',
    label: 'Personal Loans',
    products: [
      {
        id: 'vehicle-loans',
        name: 'Vehicle Loans',
        tagline: 'The perfect borrowing vehicle.',
        image: `${IMG}hang-vehicleloans.jpg`,
      },
      {
        id: 'personal-loans',
        name: 'Personal Loans',
        tagline: 'For the things you want. And the things you need.',
        image: `${IMG}hang-personalloans.jpg`,
      },
      {
        id: 'home-equity',
        name: 'Home Equity Loan or Line of Credit',
        tagline: 'Unlock the value in your home.',
        image: `${IMG}hang-homeequityloans.jpg`,
      },
    ],
  },
  {
    id: 'credit-cards',
    label: 'Credit Cards',
    products: [
      {
        id: 'personal-credit-cards',
        name: 'Personal Credit Cards',
        tagline: 'Enjoy the convenience and perks.',
        image: `${IMG}hang-credit_cards_3.jpg`,
      },
    ],
  },
  {
    id: 'mortgages',
    label: 'Mortgages',
    products: [
      {
        id: 'mortgages',
        name: 'Mortgages',
        tagline: 'Buy, build, renovate, refinance.',
        image: `${IMG}hang-mortgage.jpg`,
      },
      {
        id: 'home-ownership-rehab',
        name: 'Home Ownership Program / Home Rehabilitation Program',
        tagline: 'Home ownership is within reach.',
        image: `${IMG}hang-homeownrehabilitation.jpg`,
      },
      {
        id: 'home-equity-plus',
        name: 'Home Ownership and Home Equity Plus Programs',
        tagline: 'Expanding access to credit for our majority-minority neighborhoods.',
        image: `${IMG}hang-homeownhomeeq/hang-homeownershiprehabilitation.jpg`,
      },
    ],
  },
  {
    id: 'insurance',
    label: 'Insurance',
    products: [
      {
        id: 'life-home-vehicle',
        name: 'Life, Home and Vehicle Insurance',
        tagline: 'Coverage built around you and your needs.',
        image: `${IMG}hang-home_life_car.jpg`,
      },
    ],
  },
  {
    id: 'wealth',
    label: 'Wealth Management',
    products: [
      {
        id: 'private-banking',
        name: 'Private Banking',
        tagline: 'Financial guidance for every phase of your life.',
        image: `${IMG}hang-investment_retirement/hang_view_private-banking.png`,
      },
      {
        id: 'investment-services',
        name: 'Investment Services',
        tagline: 'Personalized guidance and solutions to help grow, manage and protect your wealth.',
        image: `${IMG}investment-services-estore-box.png`,
      },
    ],
  },
  {
    id: 'business-checking',
    label: 'Business Checking',
    products: [
      {
        id: 'business-first-checking',
        name: 'Business First Checking',
        tagline: 'A bundled solution designed to enhance your business cash flow.',
        image: `${IMG}hang-busi-first-check.jpg`,
      },
    ],
  },
  {
    id: 'business-solutions',
    label: 'Business Solutions',
    products: [
      {
        id: 'business-insurance',
        name: 'Business Insurance Solutions',
        tagline: "You grow your company. We'll protect it with My Risk Manager.",
        image: `${IMG}hang-business_insurance.jpg`,
      },
      {
        id: 'solutions-for-employers',
        name: 'Solutions for Employers',
        tagline: 'A comprehensive suite of Employee Benefits.',
        image: `${IMG}hang-employee_benefits/hang_view_solutions-for-employers.png`,
      },
      {
        id: 'treasury-management',
        name: 'Treasury Management',
        tagline: 'A comprehensive suite of Payment and Collection Services.',
        image: `${IMG}hang_view_treasury_management.png`,
      },
      {
        id: 'workplace-banking-solutions',
        name: 'Workplace Banking Solutions',
        tagline: 'A unique checking package offered exclusively to employers for their employees.',
        image: `${IMG}hang-employer-workplacebanking.jpg`,
      },
    ],
  },
  {
    id: 'business-lending',
    label: 'Business Lending',
    products: [
      {
        id: 'small-business',
        name: 'Small Business Solutions',
        tagline: 'Our business is helping yours grow.',
        image: `${IMG}hang-small_business.jpg`,
      },
      {
        id: 'sba-loans',
        name: 'SBA Loans',
        tagline: 'All we do is help businesses grow.',
        image: `${IMG}hang-sba_lending.jpg`,
      },
    ],
  },
  {
    id: 'financial-insights',
    label: 'Financial Insights',
    products: [
      {
        id: 'managing-checking',
        name: 'Financial Insights',
        tagline: 'Managing your checking account.',
        image: `${IMG}estore---managing-your-checking-account.png`,
      },
      {
        id: 'insights-borrowing',
        name: 'Financial Insights',
        tagline: 'Car loans, buying a home and credit cards.',
        image: `${IMG}hang_car-loans-buying-a-home-credit-cards.png`,
      },
      {
        id: 'insights-budgeting',
        name: 'Financial Insights',
        tagline: 'Credit scores, creating a budget and identity protection.',
        image: `${IMG}hang_credit-scores-creating-a-budget-and-identity-protection.png`,
      },
      {
        id: 'insights-education',
        name: 'Financial Insights',
        tagline: 'Resources for educators and students.',
        image: `${IMG}hang_resources-for-educators-and-students.png`,
      },
    ],
  },
  {
    id: 'careers',
    label: 'Careers',
    products: [
      {
        id: 'careers',
        name: 'Careers',
        tagline: 'Learn about current job openings and internships at FNB.',
        image: `${IMG}estore---careers-box.png`,
      },
    ],
  },
];

const SHELF_OPTIONS = [
  { id: 'all', label: 'All products' },
  ...PRODUCT_SHELVES.map(({ id, label }) => ({ id, label })),
];

const REMEDIATION_DIRECTIVE = [
  '*Repository to investigate and fix:* `COG-GTM/event-driven-devin`',
  '',
  'The slow code path is the First National Bank eStore product catalog:',
  '- Service: `app/services/verticals/407cccea.js`',
  '- Route: `app/routes/verticals/407cccea.js`',
  '- Page: `app/public/verticals/407cccea.html` (served at `/fnb` and `/fnb/estore`)',
  '- Test: `tests/407cccea-estore-catalog.test.js`',
  '',
  'The default "All products" eStore page load succeeds but takes ~7s, breaching the 3000ms latency budget and triggering a Devin session.',
  'Find the root cause in `loadEstoreCatalog` and `fetchProductShelf`. Preserve the latency budget, breach alert, simulated per-shelf latency, response shape, and shelf order.',
  'Fix the sequential shelf fetches with `Promise.all` while preserving result order.',
  'Run `npx jest tests/407cccea-estore-catalog.test.js --runInBand` and `npm run lint`.',
  'Verify the default catalog returns in under 3 seconds.',
  'Open a fix pull request against `main`.',
].join('\n');

function createValidationError(message, code, requestId) {
  const error = new Error(message);
  error.name = 'ValidationError';
  error.code = code;
  error.statusCode = 400;
  error.requestId = requestId;
  return error;
}

async function fetchProductShelf(shelf) {
  const [min, max] = SHELF_FETCH_POLICY.latencyMs;
  await new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
  return shelf.products.map((product) => ({ ...product }));
}

async function loadEstoreCatalog(shelfId) {
  if (shelfId !== 'all') {
    const shelf = PRODUCT_SHELVES.find(({ id }) => id === shelfId);
    return {
      shelves: [{ ...shelf, products: await fetchProductShelf(shelf) }],
      shelvesLoaded: 1,
    };
  }

  const shelves = [];
  for (const shelf of PRODUCT_SHELVES) {
    shelves.push({
      id: shelf.id,
      label: shelf.label,
      products: await fetchProductShelf(shelf),
    });
  }
  return { shelves, shelvesLoaded: 14 };
}

function reportLatencyBreach(context) {
  const {
    requestId, durationMs, budgetMs, shelf, data,
  } = context;
  const error = new Error(`POST ${ROUTE} took ${durationMs}ms (budget ${budgetMs}ms)`);
  error.name = 'LatencyBudgetExceeded';

  Sentry.captureException(error, {
    level: 'warning',
    tags: {
      route: ROUTE,
      service: SERVICE,
      alert_path: 'latency',
      shelf,
    },
    extra: {
      requestId,
      durationMs,
      budgetMs,
      shelf,
    },
  });

  const alertKey = latencyAlertKey('407cccea', data.devinOrgId);
  const claim = claimLatencyAlert(alertKey);
  if (!claim) {
    logger.info('FNB eStore catalog latency breach alert suppressed by cooldown', { requestId, durationMs });
    return;
  }

  Promise.resolve(createSessionAndAlert({
    issueTitle: `LatencyBudgetExceeded: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/verticals/407cccea.js — loadEstoreCatalog',
    errorType: 'LatencyBudgetExceeded',
    errorValue: error.message,
    devinUserId: data.devinUserId,
    devinEmail: data.devinEmail,
    devinOrgId: data.devinOrgId,
    service: SERVICE,
    verticalLabel: 'First National Bank eStore',
    promptAppendix: REMEDIATION_DIRECTIVE,
    customer: '407cccea',
    slackMemberId: data.devinEmail ? '' : SLACK_MEMBER_ID,
    slackMemberIdFallback: SLACK_MEMBER_ID,
    tags: [
      { key: 'route', value: ROUTE },
      { key: 'service', value: SERVICE },
      { key: 'shelf', value: shelf },
      { key: 'duration_ms', value: String(durationMs) },
    ],
    extra: {
      requestId,
      durationMs,
      budgetMs,
      shelf,
    },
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
  })).then((result) => {
    if (!startedInvestigation(result)) releaseLatencyAlert(alertKey, claim);
  }).catch((alertError) => {
    releaseLatencyAlert(alertKey, claim);
    logger.error('Failed to create Devin session for FNB eStore catalog latency breach', {
      error: alertError.message,
      requestId,
    });
  });
}

async function loadCatalog(data = {}) {
  const startTime = Date.now();
  const requestId = `FNB-EST-${uuidv4().slice(0, 6).toUpperCase()}`;
  const shelf = data.shelf === undefined ? 'all' : data.shelf;

  if (typeof shelf !== 'string' || !SHELF_OPTIONS.some(({ id }) => id === shelf)) {
    throw createValidationError('Please choose a valid eStore product shelf.', 'INVALID_SHELF', requestId);
  }

  const result = await loadEstoreCatalog(shelf);
  const durationMs = Date.now() - startTime;

  incrementMetric('estore_catalog.success', { route: ROUTE, shelf });
  recordTiming('estore_catalog.latency', durationMs, { route: ROUTE, shelf });

  if (durationMs > LATENCY_SLO.budgetMs) {
    incrementMetric('estore_catalog.latency_budget_breach', { route: ROUTE, shelf });
    logger.warn('FNB eStore catalog exceeded latency budget — triggering Devin', {
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      shelf,
      shelvesLoaded: result.shelvesLoaded,
      service: SERVICE,
    });
    setImmediate(() => reportLatencyBreach({
      requestId,
      durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      shelf,
      data,
    }));
  }

  const shelfLabel = SHELF_OPTIONS.find(({ id }) => id === shelf).label;
  const productCount = result.shelves.reduce((count, loadedShelf) => count + loadedShelf.products.length, 0);

  return {
    success: true,
    requestId,
    catalog: {
      shelf,
      shelfLabel,
      shelves: result.shelves,
      productCount,
    },
    timing: {
      totalMs: durationMs,
      budgetMs: LATENCY_SLO.budgetMs,
      shelvesLoaded: result.shelvesLoaded,
    },
  };
}

module.exports = {
  loadCatalog,
  loadEstoreCatalog,
  fetchProductShelf,
  reportLatencyBreach,
  SERVICE,
  ROUTE,
  LATENCY_SLO,
  SHELF_FETCH_POLICY,
  PRODUCT_SHELVES,
  SHELF_OPTIONS,
  REMEDIATION_DIRECTIVE,
};
