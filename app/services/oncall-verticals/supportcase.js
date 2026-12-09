const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ROUTE = '/api/oncall/supportcase/cases';

/** Games and services players can open a case for on the Help contact page. */
const GAMES = {
  'rayman-legends-retold': { name: 'Rayman Legends Retold', platforms: ['pc', 'ps5', 'xbox-series', 'switch-2'] },
  'rainbow-six-siege': { name: "Tom Clancy's Rainbow Six Siege", platforms: ['pc', 'ps5', 'xbox-series'] },
  'the-division-2': { name: "Tom Clancy's The Division 2", platforms: ['pc', 'ps5', 'xbox-series'] },
  'for-honor': { name: 'For Honor', platforms: ['pc', 'ps5', 'xbox-series'] },
};

const PLATFORMS = {
  pc: 'PC (Ubisoft Connect)',
  ps5: 'PlayStation 5',
  'xbox-series': 'Xbox Series X|S',
  'switch-2': 'Nintendo Switch 2',
};

const CATEGORIES = {
  account: { name: 'Account Management and Security', subcategories: ['account-recovery', 'account-linking', 'account-security'] },
  reporting: { name: 'Player Reporting and Sanctions', subcategories: ['ban-appeal', 'report-player'] },
  troubleshooting: { name: 'Information and Troubleshooting', subcategories: ['crash-performance', 'connectivity', 'progression'] },
  purchases: { name: 'Purchases and Subscriptions', subcategories: ['missing-content', 'refund', 'activation'] },
};

const SUBCATEGORIES = {
  'account-recovery': 'Account recovery',
  'account-linking': 'Account linking',
  'account-security': 'Account security',
  'ban-appeal': 'Ban appeal',
  'report-player': 'Report a player',
  'crash-performance': 'Crash or performance issue',
  connectivity: 'Connectivity issue',
  progression: 'Save or progression issue',
  'missing-content': 'Missing content or bonus items',
  refund: 'Refund request',
  activation: 'Game key or activation',
};

/**
 * Case routing per game and category: the support queue that receives the case
 * and its first-reply target. Synced from helpdesk-routing@2026.12.02.
 */
const CASE_ROUTING = {
  'rayman-legends-retold': {
    account: { queue: 'ACCT-GLOBAL', slaHours: 24 },
    reporting: { queue: 'TRUST-SAFETY', slaHours: 72 },
    troubleshooting: { queue: 'RLR-TECH', slaHours: 48 },
    purchase: { queue: 'RLR-COMMERCE', slaHours: 24 },
  },
  'rainbow-six-siege': {
    account: { queue: 'ACCT-GLOBAL', slaHours: 24 },
    reporting: { queue: 'R6-TRUST-SAFETY', slaHours: 48 },
    troubleshooting: { queue: 'R6-TECH', slaHours: 48 },
    purchases: { queue: 'R6-COMMERCE', slaHours: 24 },
  },
  'the-division-2': {
    account: { queue: 'ACCT-GLOBAL', slaHours: 24 },
    reporting: { queue: 'TRUST-SAFETY', slaHours: 72 },
    troubleshooting: { queue: 'TD2-TECH', slaHours: 48 },
    purchases: { queue: 'TD2-COMMERCE', slaHours: 24 },
  },
  'for-honor': {
    account: { queue: 'ACCT-GLOBAL', slaHours: 24 },
    reporting: { queue: 'TRUST-SAFETY', slaHours: 72 },
    troubleshooting: { queue: 'FH-TECH', slaHours: 48 },
    purchases: { queue: 'FH-COMMERCE', slaHours: 24 },
  },
};

function requestError(message, field) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  err.status = 400;
  err.field = field;
  return err;
}

const text = (value, max) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

function normalizeRequest(body) {
  const gameId = text(body.gameId, 60).toLowerCase();
  if (!Object.hasOwn(GAMES, gameId)) throw requestError('Select a game or service.', 'gameId');
  const category = text(body.category, 40).toLowerCase();
  if (!Object.hasOwn(CATEGORIES, category)) throw requestError('Select a category.', 'category');
  const subcategory = text(body.subcategory, 40).toLowerCase();
  if (!CATEGORIES[category].subcategories.includes(subcategory)) throw requestError('Select a subcategory.', 'subcategory');
  const platform = text(body.platform, 40).toLowerCase();
  if (!GAMES[gameId].platforms.includes(platform)) throw requestError('Select the platform you play on.', 'platform');
  const subject = text(body.subject, 120);
  if (subject.length < 5) throw requestError('Add a short subject for your request.', 'subject');
  const description = String(body.description == null ? '' : body.description).trim().slice(0, 2000);
  if (description.length < 20) throw requestError('Tell us a bit more about the issue (at least 20 characters).', 'description');
  return { gameId, category, subcategory, platform, subject, description };
}

async function createCase(body = {}) {
  const started = Date.now();
  const request = normalizeRequest(body);
  const tags = [`route:${ROUTE}`, `game:${request.gameId}`, `category:${request.category}`, `platform:${request.platform}`];
  try {
    const route = CASE_ROUTING[request.gameId][request.category];
    const firstReplyBy = new Date(started + route.slaHours * 3600 * 1000).toISOString();
    const caseNumber = String(crypto.randomInt(10000000, 100000000));
    incrementMetric('supportcase.case.created', tags);
    logger.info('Support case opened', { route: ROUTE, caseNumber, gameId: request.gameId, category: request.category, queue: route.queue });
    return {
      success: true,
      caseNumber,
      status: 'Open',
      game: GAMES[request.gameId].name,
      category: CATEGORIES[request.category].name,
      subcategory: SUBCATEGORIES[request.subcategory],
      platform: PLATFORMS[request.platform],
      subject: request.subject,
      queue: route.queue,
      firstReplyHours: route.slaHours,
      firstReplyBy,
    };
  } catch (error) {
    incrementMetric('supportcase.case.error', tags);
    logger.error('Support case creation failed', { route: ROUTE, gameId: request.gameId, category: request.category, platform: request.platform, error: error.message });
    Sentry.captureException(error, { tags: { vertical: 'supportcase', route: ROUTE }, extra: { gameId: request.gameId, category: request.category, subcategory: request.subcategory, platform: request.platform } });
    throw error;
  } finally {
    recordTiming('supportcase.case.duration', Date.now() - started, tags);
  }
}

module.exports = { createCase, GAMES, CATEGORIES };
