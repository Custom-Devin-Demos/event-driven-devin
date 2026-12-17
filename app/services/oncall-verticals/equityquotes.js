const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ROUTE = '/api/oncall/equityquotes/watchlist';
const SERVICE = 'market-data-api';

const LATENCY_BUDGET_MS = 2000;
const QUOTE_STORE_READ_MS = 540;
const QUOTE_STORE_BATCH_MS = 260;
const INTRADAY_POINTS = 24;
const TICK_MS = 5000;

const WATCHLISTS = {
  'core-holdings': { name: 'Core Holdings', tickers: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'AVGO', 'TSLA', 'JPM', 'LLY', 'V', 'XOM'] },
  'us-banks': { name: 'US Banks', tickers: ['JPM', 'BAC', 'WFC'] },
  payments: { name: 'Payments', tickers: ['V', 'MA', 'PYPL'] },
};

/** Reference data and prior close per security. */
const SECURITIES = {
  AAPL: { name: 'Apple Inc.', exchange: 'NasdaqGS', prevClose: 248.13, avgVolume: 52_400_000, sharesOut: 14_840_000_000 },
  MSFT: { name: 'Microsoft Corporation', exchange: 'NasdaqGS', prevClose: 447.27, avgVolume: 21_300_000, sharesOut: 7_434_000_000 },
  NVDA: { name: 'NVIDIA Corporation', exchange: 'NasdaqGS', prevClose: 132.80, avgVolume: 248_000_000, sharesOut: 24_490_000_000 },
  AMZN: { name: 'Amazon.com, Inc.', exchange: 'NasdaqGS', prevClose: 227.46, avgVolume: 41_900_000, sharesOut: 10_510_000_000 },
  GOOGL: { name: 'Alphabet Inc.', exchange: 'NasdaqGS', prevClose: 194.63, avgVolume: 27_800_000, sharesOut: 12_210_000_000 },
  META: { name: 'Meta Platforms, Inc.', exchange: 'NasdaqGS', prevClose: 617.12, avgVolume: 12_600_000, sharesOut: 2_524_000_000 },
  AVGO: { name: 'Broadcom Inc.', exchange: 'NasdaqGS', prevClose: 224.81, avgVolume: 31_200_000, sharesOut: 4_690_000_000 },
  TSLA: { name: 'Tesla, Inc.', exchange: 'NasdaqGS', prevClose: 463.02, avgVolume: 96_700_000, sharesOut: 3_210_000_000 },
  JPM: { name: 'JPMorgan Chase & Co.', exchange: 'NYSE', prevClose: 241.55, avgVolume: 9_100_000, sharesOut: 2_800_000_000 },
  LLY: { name: 'Eli Lilly and Company', exchange: 'NYSE', prevClose: 781.40, avgVolume: 3_400_000, sharesOut: 898_000_000 },
  V: { name: 'Visa Inc.', exchange: 'NYSE', prevClose: 316.27, avgVolume: 6_800_000, sharesOut: 1_950_000_000 },
  XOM: { name: 'Exxon Mobil Corporation', exchange: 'NYSE', prevClose: 108.94, avgVolume: 15_200_000, sharesOut: 4_390_000_000 },
  BAC: { name: 'Bank of America Corporation', exchange: 'NYSE', prevClose: 45.62, avgVolume: 36_500_000, sharesOut: 7_670_000_000 },
  WFC: { name: 'Wells Fargo & Company', exchange: 'NYSE', prevClose: 71.18, avgVolume: 15_900_000, sharesOut: 3_330_000_000 },
  MA: { name: 'Mastercard Incorporated', exchange: 'NYSE', prevClose: 527.35, avgVolume: 2_700_000, sharesOut: 918_000_000 },
  PYPL: { name: 'PayPal Holdings, Inc.', exchange: 'NasdaqGS', prevClose: 87.64, avgVolume: 9_800_000, sharesOut: 1_000_000_000 },
};

class QuoteLatencyBudgetExceeded extends Error {
  constructor(durationMs, list, tickers) {
    super(`Watch list quotes for ${list} took ${durationMs}ms (budget ${LATENCY_BUDGET_MS}ms, ${tickers} tickers)`);
    this.name = 'QuoteLatencyBudgetExceeded';
  }
}

function seedFor(ticker) {
  return ticker.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
}

function priceAt(ticker, tick) {
  const s = seedFor(ticker);
  const drift = 0.009 * Math.sin(s + tick / 41) + 0.004 * Math.sin(s * 3 + tick / 9) + 0.0015 * Math.sin(s * 7 + tick / 2);
  return Math.round(SECURITIES[ticker].prevClose * (1 + drift) * 100) / 100;
}

function etTime(now) {
  return new Date(now).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false });
}

/** Quote-store read of one ticker's latest trade and intraday series. */
function snapshotFor(ticker, now) {
  const tick = Math.floor(now / TICK_MS);
  const intraday = Array.from({ length: INTRADAY_POINTS }, (_, i) => priceAt(ticker, tick - (INTRADAY_POINTS - 1 - i) * 12));
  const sec = SECURITIES[ticker];
  const dayFraction = 0.35 + 0.5 * ((tick % 720) / 720);
  return {
    ticker,
    last: intraday[intraday.length - 1],
    lastTime: etTime(now),
    high: Math.max(...intraday),
    low: Math.min(...intraday),
    volume: Math.round(sec.avgVolume * dayFraction * (0.9 + 0.2 * Math.abs(Math.sin(seedFor(ticker) + tick / 30)))),
    intraday,
  };
}

/** Quote-store read of one ticker. */
function readQuoteSnapshot(ticker) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(snapshotFor(ticker, Date.now())), QUOTE_STORE_READ_MS);
  });
}

/** Quote-store read of several tickers in one round trip. */
function readQuoteSnapshots(tickers) {
  return new Promise((resolve) => {
    setTimeout(() => {
      const now = Date.now();
      resolve(tickers.map((ticker) => snapshotFor(ticker, now)));
    }, QUOTE_STORE_BATCH_MS);
  });
}

async function loadSnapshots(tickers) {
  const snapshots = [];
  for (const ticker of tickers) {
    snapshots.push(await readQuoteSnapshot(ticker));
  }
  return snapshots;
}

function toRow(snapshot) {
  const sec = SECURITIES[snapshot.ticker];
  const change = Math.round((snapshot.last - sec.prevClose) * 100) / 100;
  return {
    ticker: snapshot.ticker,
    name: sec.name,
    exchange: sec.exchange,
    last: snapshot.last,
    lastTime: snapshot.lastTime,
    change,
    changePct: Math.round((change / sec.prevClose) * 10000) / 100,
    prevClose: sec.prevClose,
    high: snapshot.high,
    low: snapshot.low,
    volume: snapshot.volume,
    marketCapMM: Math.round((snapshot.last * sec.sharesOut) / 1e6),
    intraday: snapshot.intraday,
  };
}

function normalizeList(value) {
  const key = String(value || '').trim().toLowerCase() || 'core-holdings';
  if (!Object.hasOwn(WATCHLISTS, key)) {
    const error = new Error(`Unknown watch list: ${key}`);
    error.code = 'INVALID_WATCHLIST';
    throw error;
  }
  return key;
}

/**
 * Refresh the latest quotes for every security on a watch list.
 */
async function refreshWatchlist(request, options = {}) {
  const startTime = Date.now();
  const requestId = `wlq_${uuidv4().replace(/-/g, '').slice(0, 16)}`;
  let list = null;

  try {
    list = normalizeList(request && request.list);
    const { tickers } = WATCHLISTS[list];
    logger.info('Watch list quote refresh request', {
      requestId, list, tickers: tickers.length, service: SERVICE, route: ROUTE,
    });

    const snapshots = await loadSnapshots(tickers);
    const quotes = snapshots.map(toRow);
    const duration = Date.now() - startTime;

    incrementMetric('equityquotes.refresh.success', { route: ROUTE, list });
    recordTiming('equityquotes.refresh.latency', duration, { route: ROUTE, list });
    logger.info('Watch list quote refresh completed', { requestId, list, durationMs: duration, tickers: tickers.length });

    if (duration > LATENCY_BUDGET_MS) {
      logger.warn('Watch list quote refresh exceeded latency budget', {
        requestId, list, durationMs: duration, budgetMs: LATENCY_BUDGET_MS, tickers: tickers.length, service: SERVICE, route: ROUTE,
      });
      Sentry.captureException(new QuoteLatencyBudgetExceeded(duration, list, tickers.length), {
        level: 'warning',
        tags: { route: ROUTE, service: SERVICE, list, ...(options.synthetic ? { synthetic_probe: 'true' } : {}) },
        extra: { requestId, durationMs: duration, budgetMs: LATENCY_BUDGET_MS, tickers: tickers.length },
      });
    }

    return {
      success: true,
      requestId,
      list: WATCHLISTS[list].name,
      asOf: new Date().toISOString(),
      quotes,
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    incrementMetric('equityquotes.refresh.failure', { route: ROUTE, errorClass: error.name });
    recordTiming('equityquotes.refresh.latency', duration, { route: ROUTE, error: 'true' });
    logger.error('Watch list quote refresh failed', {
      requestId, error: error.message, errorClass: error.name, code: error.code, durationMs: duration, list,
    });
    if (error.code !== 'INVALID_WATCHLIST') {
      Sentry.captureException(error, {
        tags: { route: ROUTE, service: SERVICE, ...(options.synthetic ? { synthetic_probe: 'true' } : {}) },
        extra: { requestId, list },
      });
    }
    throw error;
  }
}

module.exports = {
  refreshWatchlist,
  readQuoteSnapshots,
  WATCHLISTS,
  SECURITIES,
  LATENCY_BUDGET_MS,
  QUOTE_STORE_READ_MS,
};
