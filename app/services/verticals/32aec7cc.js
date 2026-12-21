const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

/**
 * Hosted copy of COG-GTM/bloomberg-term (Auction System look-alike), page
 * app/public/verticals/32aec7cc.html. Submit bid carries the same planted
 * bid-limits-v2 defect as that repo's src/auctions.js; a failure is logged,
 * captured to Sentry and raises an alert + Devin session that fixes the
 * defect in COG-GTM/bloomberg-term.
 */
const CUSTOMER = '32aec7cc';
const API_BASE = `/api/${CUSTOMER}`;
const ROUTE = `${API_BASE}/bids`;
const SERVICE = 'auction-gateway';
const SCENARIO = 'auction-bid-limits-v2';
const FLAG = 'auctions.bid-limits-v2';
const RELEASE = 'auction-gateway@2026.11.3';
const FIX_REPO = 'COG-GTM/bloomberg-term';
const BID_ERROR = 'Bid not accepted. Request could not be processed.';
const BID_HOLD_MS = 500;
const INCIDENT_WINDOW_MS = 10 * 60 * 1000;
const BID_WINDOW_MINUTES = 12;
const MIN_BID_MN = 1;
const SUPPORT_CATEGORIES = ['Bid submission', 'Auction calendar', 'Results and allocations', 'Access and entitlements', 'Other'];
const DISCLAIMER = 'This is not a Bloomberg product. Internal demonstration only; no real auctions, bids or market data.';
const ref = (prefix) => `${prefix}-${uuidv4().slice(0, 8).toUpperCase()}`;

const REMEDIATION_DIRECTIVE = `*Repository:* \`github.com/${FIX_REPO}\` (Express + static HTML/CSS/JS, no build step)

This alert came from the Bloomberg Auction System look-alike (synthetic UK DMO gilt auctions; not a Bloomberg product).
A gilt-edged market maker pressed *Submit bid* on the open auction UKT 4 1/4 07/31/34 (UKT-4Q34) and got HTTP 503 \`BID_UNAVAILABLE\`; no bid was placed.
The hosted page that raised this alert is a copy of \`${FIX_REPO}\`; the defect to fix lives in \`${FIX_REPO}\` \`src/auctions.js\` (\`submitBid\` -> \`limitsFor\`, flag \`${FLAG}\`).
1. Work only in \`${FIX_REPO}\`. Read \`AGENTS.md\` and \`README.md\` first, then reproduce with \`npm install && npm test\` (the failing test is the regression) and with \`npm start\` + POST /api/bids.
2. Find the root cause, post a short RCA (3 sentences) to the alert thread, fix it at the source (keep the v2 limits and the flag on; do not just turn the flag off), keep or extend the tests so \`npm test\` is green, and verify the UI bid is accepted.
3. Open a PR against \`${FIX_REPO}\` \`main\` with before/after evidence, then stop. Never merge.
Do not clone, change or open PRs in \`COG-GTM/event-driven-devin\`: the hosted page keeps the planted defect so the demo can be re-run.`;

const DEALER = { name: 'Meridian Capital Markets', role: 'Gilt-edged Market Maker', user: 'AMORGAN', firmId: 'MCMK' };

const DMO = 'UK Debt Management Office';
/** ISO date `offset` business days from today (weekends skipped; today counts if it is a weekday). */
function day(offset) {
  const date = new Date();
  const step = offset < 0 ? -1 : 1;
  const weekend = () => date.getUTCDay() === 0 || date.getUTCDay() === 6;
  while (weekend()) date.setUTCDate(date.getUTCDate() + step);
  for (let left = Math.abs(offset); left > 0;) {
    date.setUTCDate(date.getUTCDate() + step);
    if (!weekend()) left -= 1;
  }
  return date.toISOString().slice(0, 10);
}

/** Today's auction is open for bidding; the rest of the calendar is announced but not yet open. */
const AUCTIONS = [
  { auctionId: 'UKT-4Q34', status: 'OPEN', issuer: 'UKT', issuerName: DMO, security: 'UKT 4 1/4 07/31/34', name: '4\u00bc% Treasury Gilt 2034', isin: 'GB00BPCJD880', coupon: 4.25, maturity: '2034-07-31', sizeMn: 4000, currency: 'GBP', indicativeYield: 4.412, wiBid: 4.417, wiAsk: 4.407, auctionDate: day(0), settlement: day(1), format: 'Competitive, multiple price', previous: { date: day(-35), cover: 3.04, avgYield: 4.386, tailBp: 0.4 } },
  { auctionId: 'UKT-4H30', status: 'ANNOUNCED', issuer: 'UKT', issuerName: DMO, security: 'UKT 4 3/8 03/07/30', name: '4\u215c% Treasury Gilt 2030', isin: 'GB00BQC82C90', coupon: 4.375, maturity: '2030-03-07', sizeMn: 4500, currency: 'GBP', indicativeYield: 3.941, wiBid: 3.946, wiAsk: 3.936, auctionDate: day(2), settlement: day(3), format: 'Competitive, multiple price', previous: { date: day(-28), cover: 3.31, avgYield: 3.902, tailBp: 0.2 } },
  { auctionId: 'UKT-1Q54', status: 'ANNOUNCED', issuer: 'UKT', issuerName: DMO, security: 'UKT 4 3/8 07/31/54', name: '4\u215c% Treasury Gilt 2054', isin: 'GB00BPSNBB36', coupon: 4.375, maturity: '2054-07-31', sizeMn: 2250, currency: 'GBP', indicativeYield: 4.957, wiBid: 4.963, wiAsk: 4.951, auctionDate: day(7), settlement: day(8), format: 'Competitive, multiple price', previous: { date: day(-49), cover: 2.87, avgYield: 4.921, tailBp: 0.9 } },
];

/** Recently closed auctions, shown on the calendar with their published results. */
const RESULTS = [
  { auctionId: 'UKT-3T28', security: 'UKT 3 3/4 03/07/28', date: day(-2), sizeMn: 4750, cover: 3.18, avgYield: 3.702, tailBp: 0.3, allocatedMn: 212.5 },
  { auctionId: 'UKTI-1Q36', security: 'UKTI 1 1/8 09/22/36', date: day(-7), sizeMn: 1600, cover: 3.42, avgYield: 1.214, tailBp: 0.6, allocatedMn: 64 },
  { auctionId: 'UKT-4H44', security: 'UKT 4 1/2 12/07/44', date: day(-9), sizeMn: 2750, cover: 2.94, avgYield: 4.873, tailBp: 1.1, allocatedMn: 118 },
];

const openAuctions = () => AUCTIONS.filter((auction) => auction.status === 'OPEN');
const sizeOf = (list) => list.reduce((sum, auction) => sum + auction.sizeMn, 0);

/** v1 limits: per-ISIN dealer bid limits (nominal, millions). */
const BID_LIMITS = {
  GB00BPCJD880: { maxBidMn: 1000, minYield: 3.5, maxYield: 5.5 },
  GB00BQC82C90: { maxBidMn: 1100, minYield: 3.0, maxYield: 5.0 },
  GB00BPSNBB36: { maxBidMn: 560, minYield: 4.0, maxYield: 6.0 },
};

/** Release flags as rolled out to prod by the auction-gateway release pipeline. */
const FLAGS = { [FLAG]: true };

/** v2 limits: per issuer and maturity bucket (auction-gateway 2026.11.3). */
const BID_LIMITS_V2 = {
  'UKT:10Y': { maxBidMn: 1000, yieldBand: { min: 3.5, max: 5.5 } },
  'UKT:5Y': { maxBidMn: 1100, yieldBand: { min: 3.0, max: 5.0 } },
  'UKT:30Y': { maxBidMn: 560, yieldBand: { min: 4.0, max: 6.0 } },
};

function maturityBucket(auction) {
  const years = Math.round((new Date(auction.maturity) - Date.now()) / (365.25 * 24 * 3600 * 1000));
  return `${years}Y`;
}

function limitsFor(auction) {
  if (FLAGS[FLAG]) {
    const limits = BID_LIMITS_V2[`${auction.issuer}:${maturityBucket(auction)}`];
    return { maxBidMn: limits.maxBidMn, minYield: limits.yieldBand.min, maxYield: limits.yieldBand.max };
  }
  return BID_LIMITS[auction.isin];
}

const openedAt = Date.now();
let bids = [];
let lastIncidentAt = 0;
function resetBids() { bids = []; }
function resetIncidentWindow() { lastIncidentAt = 0; }

function validationError(message, code) {
  const error = new Error(message);
  error.name = 'ValidationError';
  error.code = code;
  error.statusCode = 400;
  return error;
}

/** The demo window always has BID_WINDOW_MINUTES left on a rolling clock. */
function cutoffFor(now = Date.now()) {
  const windowMs = BID_WINDOW_MINUTES * 60 * 1000;
  return new Date(openedAt + (Math.floor((now - openedAt) / windowMs) + 1) * windowMs).toISOString();
}

function getAuctions() {
  const cutoff = cutoffFor();
  return {
    dealer: { ...DEALER },
    auctions: AUCTIONS.map((auction) => ({ ...auction, cutoff: auction.status === 'OPEN' ? cutoff : null, maxBidMn: BID_LIMITS[auction.isin].maxBidMn })),
    results: RESULTS.map((result) => ({ ...result })),
    bids: bids.map((bid) => ({ ...bid })),
    summary: { open: openAuctions().length, totalSizeMn: sizeOf(openAuctions()), bidsAccepted: bids.length },
  };
}

const optional = (value, max) => (typeof value === 'string' ? value.slice(0, max) : undefined);

/** Sentry + alert card + Devin session (fix in COG-GTM/bloomberg-term); one per INCIDENT_WINDOW_MS. */
function raiseIncident(error, auction, input, requestId) {
  const now = Date.now();
  if (now - lastIncidentAt < INCIDENT_WINDOW_MS) {
    logger.info('Auction bid failure joined the open incident', { requestId, scenario: SCENARIO, service: SERVICE });
    return Promise.resolve(null);
  }
  lastIncidentAt = now;
  const tags = { route: ROUTE, service: SERVICE, step: 'bid-limits', scenario: SCENARIO, issuer: auction.issuer, flag: FLAG, fix_repo: FIX_REPO };
  const extra = {
    requestId, auctionId: auction.auctionId, security: auction.security, bidNominalMn: input.nominalMn, currency: auction.currency,
    auctionSizeAtRiskMn: sizeOf(openAuctions()), cutoff: cutoffFor(now),
  };
  Sentry.captureException(error, { tags: { ...tags, alert_path: 'instant' }, extra });

  return Promise.resolve(createSessionAndAlert({
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: `${FIX_REPO} src/auctions.js \u2014 limitsFor`,
    errorType: error.name || 'Error',
    errorValue: error.message,
    devinUserId: optional(input.devinUserId, 128),
    devinOrgId: optional(input.devinOrgId, 128),
    devinEmail: optional(input.devinEmail, 254),
    service: SERVICE,
    verticalLabel: 'Bloomberg Auction System \u2014 bid submission',
    customer: CUSTOMER,
    title: `[Auction System] Submit bid 503 BID_UNAVAILABLE \u2014 ${auction.security}`,
    repos: [FIX_REPO],
    promptAppendix: REMEDIATION_DIRECTIVE,
    skipVulnerablePr: true,
    tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
    extra,
    level: 'error',
    platform: 'node',
    firstSeen: '',
    lastSeen: new Date().toISOString(),
    count: '',
    shortId: '',
    project: 'bloomberg-term',
    release: process.env.SENTRY_RELEASE || RELEASE,
    environment: process.env.DD_ENV || 'prod',
    triggeredRule: '',
  })).then((result) => {
    if (!result && lastIncidentAt === now) lastIncidentAt = 0;
    return result;
  }).catch((alertError) => {
    logger.error('Failed to raise auction bid incident', { error: alertError.message, requestId });
    if (lastIncidentAt === now) lastIncidentAt = 0;
    return null;
  });
}

/**
 * Submit a competitive bid. Validation matches COG-GTM/bloomberg-term; the
 * limits lookup is the planted defect. With `alerts: false` the failure is
 * still logged and returned, but no Sentry event, alert or session is raised.
 */
async function submitBid(data, { hold = BID_HOLD_MS, alerts = true } = {}) {
  const startTime = Date.now();
  const requestId = ref('AUC');
  const input = data || {};
  const auction = AUCTIONS.find((item) => item.auctionId === String(input.auctionId || '').toUpperCase());
  if (!auction) throw validationError('Unknown auction', 'UNKNOWN_AUCTION');
  if (auction.status !== 'OPEN') throw validationError('Bidding is not open for this auction', 'AUCTION_NOT_OPEN');
  const { nominalMn, yieldPct } = input;
  if (!(Number.isFinite(nominalMn) && nominalMn >= MIN_BID_MN)) throw validationError(`Nominal must be at least ${MIN_BID_MN}mn`, 'INVALID_NOMINAL');
  if (!(Number.isFinite(yieldPct) && yieldPct > 0)) throw validationError('Enter a bid yield', 'INVALID_YIELD');
  if (!Number.isInteger(nominalMn)) throw validationError('Nominal must be in whole millions', 'INVALID_INCREMENT');
  if (Math.abs(yieldPct * 1000 - Math.round(yieldPct * 1000)) > 1e-6) throw validationError('Yield must be in increments of 0.001%', 'INVALID_INCREMENT');

  logger.info('Auction bid request', { requestId, auctionId: auction.auctionId, nominalMn, service: SERVICE, route: ROUTE });
  await new Promise((resolve) => setTimeout(resolve, hold));
  let limits;
  try {
    limits = limitsFor(auction);
  } catch (error) {
    incrementMetric('auctions.bid.failure', { route: ROUTE, customer: CUSTOMER, errorClass: error.name });
    recordTiming('auctions.bid.latency', Date.now() - startTime, { route: ROUTE, error: 'true' });
    logger.error('Auction bid failed', {
      requestId, route: ROUTE, auctionId: auction.auctionId, nominalMn, flag: FLAG, errorClass: error.name, error: error.message, stack: error.stack, service: SERVICE, fixRepo: FIX_REPO,
    });
    error.alertPromise = alerts ? raiseIncident(error, auction, input, requestId) : Promise.resolve(null);
    error.requestId = requestId;
    error.code = 'BID_UNAVAILABLE';
    error.statusCode = 503;
    error.publicMessage = BID_ERROR;
    throw error;
  }
  const used = bids.filter((item) => item.auctionId === auction.auctionId).reduce((sum, item) => sum + item.nominalMn, 0);
  if (used + nominalMn > limits.maxBidMn) throw validationError(`Bid exceeds your limit of ${limits.maxBidMn}mn (${limits.maxBidMn - used}mn remaining)`, 'OVER_LIMIT');
  if (yieldPct < limits.minYield || yieldPct > limits.maxYield) throw validationError(`Yield must be between ${limits.minYield}% and ${limits.maxYield}%`, 'YIELD_OUT_OF_BAND');

  const accepted = { bidId: ref('BID'), auctionId: auction.auctionId, security: auction.security, nominalMn, yieldPct, currency: auction.currency, status: 'ACCEPTED', user: DEALER.user, at: new Date().toISOString() };
  bids.push(accepted);
  incrementMetric('auctions.bid.success', { route: ROUTE, customer: CUSTOMER });
  recordTiming('auctions.bid.latency', Date.now() - startTime, { route: ROUTE });
  return { ...accepted, requestId, demo: true };
}

const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** Contact Support: validates and acknowledges a ticket. Nothing is sent anywhere. */
function submitSupportTicket(input = {}) {
  const title = clip(input.title, 200);
  const description = clip(input.description, 4000);
  if (!SUPPORT_CATEGORIES.includes(input.category)) throw validationError('Choose a category.', 'TICKET_REJECTED');
  if (title.length < 3 || title.length > 120) throw validationError('Enter a summary between 3 and 120 characters.', 'TICKET_REJECTED');
  if (description.length < 10 || description.length > 2000) throw validationError('Describe the problem in 10 to 2,000 characters.', 'TICKET_REJECTED');
  return { status: 'recorded', ticketId: ref('SUP') };
}

function publicConfig() {
  return { disclaimer: DISCLAIMER, feedbackCategories: SUPPORT_CATEGORIES };
}

module.exports = {
  CUSTOMER, API_BASE, ROUTE, SERVICE, SCENARIO, FLAG, FIX_REPO, BID_ERROR, REMEDIATION_DIRECTIVE,
  FLAGS, AUCTIONS, RESULTS, BID_LIMITS, BID_LIMITS_V2,
  getAuctions, limitsFor, submitBid, submitSupportTicket, publicConfig, resetBids, resetIncidentWindow,
};
