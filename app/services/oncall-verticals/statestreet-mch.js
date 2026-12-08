const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { declareDatadogIncident } = require('../datadog-incidents');
const { queueIncidentChannelInvites } = require('../datadog-incident-slack');
const { getOncallSkin } = require('../../../config/oncall-skins');

const SERVICE = 'statestreet-mch-nav-strike-api';
const RELEASE = 'ehorizon-nav@2026.12.1';
const ROUTE = '/api/oncall/statestreet-mch/nav/strike';
const RELEASE_ROUTE = '/api/oncall/statestreet-mch/nav/release';
const DISTRIBUTION_SERVICE = 'statestreet-mch-nav-distribution';
const DISTRIBUTION_RELEASE = 'ehorizon-nav-distribution@2026.12.1';
const INCIDENT_WINDOW_MS = 5 * 60 * 1000;
const SKIN_SLUG = 'c80a3b7f';
const DISTRIBUTION_CHANNELS = new Map([['TA.NAV.OUT.V1', { status: 'ACTIVE' }]]);
const FUND_DISTRIBUTION_CHANNELS = new Map([['SSGA-EQ-0042', 'TA.NAV.OUT.V2']]);

let releaseIncidentOpenedAt = null;
let releaseIncidentInFlight = null;

/**
 * WM/Reuters 16:00 London closing spot, quoted as units of currency per 1 USD.
 * Loaded by the MCH FX async from the WMR subscription at 16:15 London.
 */
const FX_SNAPSHOT = {
  source: 'WMR_1600_LDN',
  label: 'WM/Reuters 16:00 London close',
  baseCcy: 'USD',
  rates: {
    USD: { mid: 1, bid: 1, ask: 1 },
    EUR: { mid: 0.9183, bid: 0.9182, ask: 0.9184 },
    GBP: { mid: 0.7641, bid: 0.764, ask: 0.7642 },
    JPY: { mid: 147.62, bid: 147.6, ask: 147.64 },
    HKD: { mid: 7.8012, bid: 7.801, ask: 7.8014 },
    KRW: { mid: 1387.4, bid: 1387.1, ask: 1387.7 },
    CNY: { mid: 7.1248, bid: 7.1245, ask: 7.1251 },
    TWD: { mid: 32.18, bid: 32.17, ask: 32.19 },
    INR: { mid: 83.94, bid: 83.93, ask: 83.95 },
  },
};

/**
 * Funds in today's MCH NAV cycle. Positions are carried as currency buckets
 * (aggregated local market value per currency) as delivered by the MCH
 * valuation async; accruals and liabilities are already in base currency.
 *
 * SSGA-EM-0219 onboarded its Stock Connect China A-share sleeve in the
 * September wave; those lines settle offshore in CNH.
 */
const FUNDS = {
  'SSGA-EM-0219': {
    fundId: 'SSGA-EM-0219',
    name: 'SSGA Emerging Markets Equity Index Fund',
    baseCcy: 'USD',
    region: 'MCHPROD1',
    fxPolicy: 'WMR_1600_LDN',
    sharesOutstanding: 48215330.112,
    priorNavPerShare: 25.779,
    toleranceBps: 150,
    accruedIncomeBase: 1842210.55,
    liabilitiesBase: 612904.18,
    initialStatus: 'PRICED',
    positions: [
      { ccy: 'USD', lines: 41, localMv: 118402331.2 },
      { ccy: 'HKD', lines: 112, localMv: 2481204410.0 },
      { ccy: 'KRW', lines: 96, localMv: 312845100000 },
      { ccy: 'TWD', lines: 88, localMv: 6820455300 },
      { ccy: 'INR', lines: 131, localMv: 15612480000 },
      { ccy: 'CNY', lines: 23, localMv: 402115800 },
      { ccy: 'CNH', lines: 64, localMv: 913420600 },
    ],
  },
  'SSGA-EQ-0042': {
    fundId: 'SSGA-EQ-0042',
    name: 'SSGA Global Equity ex-US Fund',
    baseCcy: 'USD',
    region: 'MCHPROD1',
    fxPolicy: 'WMR_1600_LDN',
    sharesOutstanding: 92140877.5,
    priorNavPerShare: 35.4102,
    toleranceBps: 150,
    accruedIncomeBase: 4128800.12,
    liabilitiesBase: 1904211.6,
    initialStatus: 'PRICED',
    positions: [
      { ccy: 'USD', lines: 58, localMv: 214880125.4 },
      { ccy: 'EUR', lines: 214, localMv: 1184220930.5 },
      { ccy: 'GBP', lines: 97, localMv: 512904377.25 },
      { ccy: 'JPY', lines: 186, localMv: 159204887000 },
    ],
  },
  'SSGA-FI-0118': {
    fundId: 'SSGA-FI-0118',
    name: 'SSGA Global Aggregate Bond Fund',
    baseCcy: 'USD',
    region: 'MCHPROD1',
    fxPolicy: 'WMR_1600_LDN',
    sharesOutstanding: 155320410.0,
    priorNavPerShare: 10.1318,
    toleranceBps: 50,
    accruedIncomeBase: 12402119.8,
    liabilitiesBase: 2210344.05,
    initialStatus: 'RELEASED',
    positions: [
      { ccy: 'USD', lines: 412, localMv: 812450330.1 },
      { ccy: 'EUR', lines: 233, localMv: 401887215.9 },
      { ccy: 'GBP', lines: 81, localMv: 128440190.0 },
      { ccy: 'JPY', lines: 44, localMv: 21480220000 },
    ],
  },
  'SSGA-GL-0007': {
    fundId: 'SSGA-GL-0007',
    name: 'SSGA Global Allocation Fund',
    baseCcy: 'USD',
    region: 'MCHPROD1',
    fxPolicy: 'WMR_1600_LDN',
    sharesOutstanding: 38402115.0,
    priorNavPerShare: 16.6511,
    toleranceBps: 100,
    accruedIncomeBase: 2201845.4,
    liabilitiesBase: 804512.9,
    initialStatus: 'PRICED',
    positions: [
      { ccy: 'USD', lines: 127, localMv: 402118440.0 },
      { ccy: 'EUR', lines: 66, localMv: 141205880.0 },
      { ccy: 'JPY', lines: 38, localMv: 6402118000 },
      { ccy: 'HKD', lines: 21, localMv: 312004500.0 },
    ],
  },
  'SSGA-US-0311': {
    fundId: 'SSGA-US-0311',
    name: 'SSGA US Large Cap Index Fund',
    baseCcy: 'USD',
    region: 'MCHPROD1',
    fxPolicy: 'WMR_1600_LDN',
    sharesOutstanding: 210448312.0,
    priorNavPerShare: 42.0388,
    toleranceBps: 150,
    accruedIncomeBase: 6340218.0,
    liabilitiesBase: 2402119.75,
    initialStatus: 'RELEASED',
    positions: [
      { ccy: 'USD', lines: 503, localMv: 8871204330.0 },
    ],
  },
};

const DEFAULT_FUND = 'SSGA-EM-0219';

const strikes = {};
const statuses = {};
// `reset` drops the seeded RELEASED sample after SOD reset; `generation`
// invalidates strikes that were in flight when the cycle rolled or reset.
const cycleState = { date: null, generation: 0, reset: false };

class ValidationError extends Error {
  constructor(message, code, statusCode = 400) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = statusCode;
    this.code = code || 'INVALID_NAV_REQUEST';
  }
}

function round(value, places) {
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

function valuationDate(now = new Date()) {
  const d = new Date(now.getTime());
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function clearCycle() {
  for (const key of Object.keys(strikes)) delete strikes[key];
  for (const key of Object.keys(statuses)) delete statuses[key];
  cycleState.generation += 1;
}

/** Roll the in-memory cycle when the valuation date advances. */
function ensureCycle() {
  const date = valuationDate();
  if (cycleState.date !== date) {
    clearCycle();
    cycleState.date = date;
    cycleState.reset = false;
  }
  return cycleState;
}

/**
 * Translate one currency bucket into base currency at the snapshot mid.
 */
function valuePosition(position, snapshot) {
  const rate = snapshot.rates[position.ccy];
  const baseMv = position.localMv / rate.mid;
  return {
    ccy: position.ccy,
    lines: position.lines,
    localMv: round(position.localMv, 2),
    fxRate: rate.mid,
    baseMv: round(baseMv, 2),
  };
}

/**
 * Compute the NAV for a fund against the snapshot and run the day-on-day
 * tolerance check.
 */
function computeNav(fund, snapshot = FX_SNAPSHOT) {
  const valued = fund.positions.map((position) => valuePosition(position, snapshot));
  const investmentsBase = valued.reduce((sum, p) => sum + p.baseMv, 0);
  const netAssets = investmentsBase + fund.accruedIncomeBase - fund.liabilitiesBase;
  const navPerShare = round(netAssets / fund.sharesOutstanding, 4);
  const dayMoveBps = round(((navPerShare - fund.priorNavPerShare) / fund.priorNavPerShare) * 10000, 1);

  return {
    fundId: fund.fundId,
    baseCcy: fund.baseCcy,
    fxSource: snapshot.source,
    currencies: valued,
    positionsValued: valued.reduce((sum, p) => sum + p.lines, 0),
    investmentsBase: round(investmentsBase, 2),
    accruedIncomeBase: fund.accruedIncomeBase,
    liabilitiesBase: fund.liabilitiesBase,
    netAssetsBase: round(netAssets, 2),
    sharesOutstanding: fund.sharesOutstanding,
    navPerShare,
    priorNavPerShare: fund.priorNavPerShare,
    dayMoveBps,
    toleranceBps: fund.toleranceBps,
    withinTolerance: Math.abs(dayMoveBps) <= fund.toleranceBps,
  };
}

function resolveFund(fundId) {
  const fund = Object.prototype.hasOwnProperty.call(FUNDS, fundId) ? FUNDS[fundId] : null;
  if (!fund) {
    throw new ValidationError(`Fund ${fundId} is not in today's NAV cycle`, 'FUND_NOT_IN_CYCLE', 404);
  }
  return fund;
}

function statusOf(fundId) {
  if (statuses[fundId]) return statuses[fundId];
  return cycleState.reset ? 'PRICED' : FUNDS[fundId].initialStatus;
}

function seedReleasedStrikes() {
  if (cycleState.reset) return;
  for (const fund of Object.values(FUNDS)) {
    if (fund.initialStatus === 'RELEASED' && !strikes[fund.fundId]) {
      const date = valuationDate();
      strikes[fund.fundId] = {
        ...computeNav(fund),
        strikeId: `NAV-${fund.fundId.slice(5)}-SOD`,
        valuationDate: date,
        struckAt: `${date}T20:42:00.000Z`,
        struckBy: 'mch-nav-batch',
      };
    }
  }
}

/** Fund list + reference data the NAV Oversight screen renders. */
function getCycle() {
  ensureCycle();
  seedReleasedStrikes();
  return {
    valuationDate: valuationDate(),
    region: 'MCHPROD1 · LPAR A',
    releaseCutoff: '18:00 America/New_York',
    defaultFund: DEFAULT_FUND,
    fxSnapshot: {
      source: FX_SNAPSHOT.source,
      label: FX_SNAPSHOT.label,
      baseCcy: FX_SNAPSHOT.baseCcy,
      rates: Object.entries(FX_SNAPSHOT.rates)
        .filter(([ccy]) => ccy !== 'USD')
        .map(([ccy, r]) => ({ ccy, mid: r.mid, bid: r.bid, ask: r.ask })),
    },
    funds: Object.values(FUNDS).map((fund) => ({
      fundId: fund.fundId,
      name: fund.name,
      baseCcy: fund.baseCcy,
      fxPolicy: fund.fxPolicy,
      priorNavPerShare: fund.priorNavPerShare,
      toleranceBps: fund.toleranceBps,
      sharesOutstanding: fund.sharesOutstanding,
      accruedIncomeBase: fund.accruedIncomeBase,
      liabilitiesBase: fund.liabilitiesBase,
      positions: fund.positions.map(({ ccy, lines, localMv }) => ({ ccy, lines, localMv })),
      status: statusOf(fund.fundId),
      strike: strikes[fund.fundId] || null,
    })),
  };
}

/**
 * Strike the NAV for a fund: value every position in base currency, roll up
 * net assets, compute NAV per share and run the tolerance check.
 */
async function strikeNav(data) {
  const startTime = Date.now();
  const requestId = uuidv4();
  const fundId = data.fundId || DEFAULT_FUND;

  logger.info('Striking fund NAV', {
    requestId, fundId, service: SERVICE, route: ROUTE,
  });

  const generation = ensureCycle().generation;
  try {
    await new Promise((resolve) => setTimeout(resolve, 600 + Math.random() * 400));

    const fund = resolveFund(fundId);
    if (ensureCycle().generation !== generation) {
      throw new ValidationError(`NAV cycle was reset while ${fundId} was striking — strike discarded`, 'CYCLE_RESET', 409);
    }
    if (statusOf(fundId) === 'RELEASED') {
      throw new ValidationError(`NAV for ${fundId} is already released to the transfer agent`, 'NAV_ALREADY_RELEASED', 409);
    }

    const nav = computeNav(fund);
    const strike = {
      ...nav,
      strikeId: `NAV-${fundId.slice(5)}-${requestId.slice(0, 6).toUpperCase()}`,
      valuationDate: cycleState.date,
      struckAt: new Date().toISOString(),
      struckBy: 'nav-operator',
    };
    strikes[fundId] = strike;
    statuses[fundId] = nav.withinTolerance ? 'STRUCK' : 'TOLERANCE_BREACH';

    const duration = Date.now() - startTime;
    incrementMetric('nav_strike.success', { route: ROUTE, fundId });
    incrementMetric('nav_strike.completed', { service: SERVICE });
    recordTiming('nav_strike.latency', duration, { route: ROUTE });
    logger.info('Fund NAV struck', {
      requestId,
      fundId,
      strikeId: strike.strikeId,
      navPerShare: strike.navPerShare,
      dayMoveBps: strike.dayMoveBps,
      durationMs: duration,
      service: SERVICE,
    });

    return {
      success: true, requestId, status: statuses[fundId], strike,
    };
  } catch (error) {
    const duration = Date.now() - startTime;

    if (error instanceof ValidationError) {
      incrementMetric('nav_strike.rejected', { route: ROUTE, code: error.code });
      logger.warn('Fund NAV strike rejected', {
        requestId, fundId, code: error.code, error: error.message, service: SERVICE,
      });
      error.requestId = requestId;
      throw error;
    }

    if (cycleState.generation === generation && Object.prototype.hasOwnProperty.call(FUNDS, fundId)) {
      delete strikes[fundId];
      statuses[fundId] = 'FAILED';
    }

    incrementMetric('nav_strike.failure', { route: ROUTE, service: SERVICE, errorClass: error.name });
    incrementMetric('nav_strike.completed', { service: SERVICE });
    recordTiming('nav_strike.latency', duration, { route: ROUTE, error: 'true' });
    logger.error('Fund NAV strike failed', {
      requestId,
      fundId,
      fxSource: FX_SNAPSHOT.source,
      error: error.message,
      errorClass: error.name,
      durationMs: duration,
      service: SERVICE,
    });

    Sentry.captureException(error, {
      tags: {
        route: ROUTE, service: SERVICE, fundId, fxSource: FX_SNAPSHOT.source, release: RELEASE,
      },
      extra: { requestId },
    });

    error.requestId = requestId;
    throw error;
  }
}

async function declareReleaseIncident() {
  if (releaseIncidentOpenedAt !== null && Date.now() - releaseIncidentOpenedAt < INCIDENT_WINDOW_MS) return;
  if (releaseIncidentInFlight) return releaseIncidentInFlight;
  const skin = getOncallSkin(SKIN_SLUG);
  const { title, promptAppendix } = skin.navReleaseIncident;
  const runRef = `mch-nav-release-${uuidv4().slice(0, 8)}`;
  releaseIncidentInFlight = (async () => {
    try {
      const incident = await declareDatadogIncident({
        title,
        summary: `Transfer-agent NAV release returns HTTP 503 following ${DISTRIBUTION_RELEASE}. The affected NAV is struck but unpublished; the 18:00 ET distribution cutoff is at risk. ${promptAppendix}`,
        runRef,
        service: DISTRIBUTION_SERVICE,
        triggeredBy: `oncall/c/${SKIN_SLUG}`,
        repoUrl: process.env.ONCALL_REPO_URL || 'https://github.com/COG-GTM/event-driven-devin',
        severity: 'SEV-1',
      });
      if (!incident) return;
      releaseIncidentOpenedAt = Date.now();
      queueIncidentChannelInvites({ publicId: incident.publicId, userIds: skin.incidentInviteUserIds });
      logger.info('NAV distribution incident declared', { service: DISTRIBUTION_SERVICE, runRef, ...incident });
    } catch (error) {
      logger.warn('Unable to declare NAV distribution incident', { service: DISTRIBUTION_SERVICE, runRef, error: error.message });
    }
  })();
  try {
    await releaseIncidentInFlight;
  } finally {
    releaseIncidentInFlight = null;
  }
}

/** Release a struck NAV to the transfer agent. */
async function releaseNav(data, { suppressIncident = false } = {}) {
  const fundId = data.fundId || DEFAULT_FUND;
  const { date } = ensureCycle();
  resolveFund(fundId);
  const status = statusOf(fundId);
  if (status !== 'STRUCK' || !strikes[fundId] || strikes[fundId].valuationDate !== date) {
    throw new ValidationError(
      status === 'RELEASED'
        ? `NAV for ${fundId} is already released`
        : `NAV for ${fundId} must be struck within tolerance before release`,
      'NAV_NOT_RELEASABLE',
      409,
    );
  }
  const channelId = FUND_DISTRIBUTION_CHANNELS.get(fundId) || 'TA.NAV.OUT.V1';
  const channel = DISTRIBUTION_CHANNELS.get(channelId);
  if (channel?.status !== 'ACTIVE') {
    const requestId = uuidv4();
    const error = new Error('Transfer-agent distribution channel is not active');
    const tags = { service: DISTRIBUTION_SERVICE, route: RELEASE_ROUTE, release: DISTRIBUTION_RELEASE };
    incrementMetric('nav_release.failure', tags);
    logger.error('Transfer-agent NAV distribution unavailable', {
      ...tags, requestId, fundId, channelId, strikeId: strikes[fundId].strikeId, statusCode: 503,
    });
    Sentry.captureException(error, { tags, extra: { requestId, fundId, channelId } });
    if (!suppressIncident) await declareReleaseIncident();
    return {
      statusCode: 503,
      body: {
        success: false,
        code: 'NAV_DISTRIBUTION_UNAVAILABLE',
        error: 'Transfer-agent distribution is unavailable. The NAV remains struck and was not published.',
        requestId,
      },
    };
  }
  statuses[fundId] = 'RELEASED';
  logger.info('Fund NAV released to transfer agent', { fundId, strikeId: strikes[fundId].strikeId, service: DISTRIBUTION_SERVICE });
  return { statusCode: 200, body: { success: true, fundId, status: 'RELEASED', strike: strikes[fundId] } };
}

/** Start-of-day reset: clear today's strikes and statuses. */
function resetCycle() {
  clearCycle();
  cycleState.date = valuationDate();
  cycleState.reset = true;
}

module.exports = {
  SERVICE,
  RELEASE,
  ROUTE,
  RELEASE_ROUTE,
  strikeNav,
  releaseNav,
  resetCycle,
  getCycle,
  ValidationError,
};
