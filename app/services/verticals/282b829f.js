const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { PRODUCT, toBulkPricingRequest } = require('./282b829f-catalog-feed');
const { BULK_PATH, requestBulkPricing } = require('./282b829f-pricing-aggregator');

const SERVICE = '282b829f-api';
const QUOTE_PATH = '/api/282b829f/pricing';
const BULK_MINIMUM = 10;
const BULK_ERROR = 'Unable to calculate bulk distributor pricing';
const QUANTITIES = [1, 5, 10, 25, 50, 100];
let failure = null;

function formatQuote({ quantity, casePriceCents, unitsPerCase }) {
  return { quantity, unitsPerCase, casePriceCents, totalCents: quantity * casePriceCents, currency: PRODUCT.currency };
}

function getStandardQuote(quantity) {
  return formatQuote({ quantity, casePriceCents: PRODUCT.unitPriceCents * PRODUCT.unitsPerCase, unitsPerCase: PRODUCT.unitsPerCase });
}

function getCatalog() {
  return { product: PRODUCT, quantities: QUANTITIES, openingQuote: getStandardQuote(1), failure };
}

function resetPricing() {
  failure = null;
  logger.info('Distributor pricing reset', { service: SERVICE });
  incrementMetric('282b829f.pricing.reset', { service: SERVICE });
  return { success: true, ...getCatalog() };
}

function getBulkResponse(quantity) {
  return requestBulkPricing(toBulkPricingRequest(quantity));
}

function reportPricingFailure(error, { requestId, quantity, upstreamStatus, identity }) {
  const cause = { name: error.cause.name, message: error.cause.message, stack: error.cause.stack };
  const extra = {
    requestId, quantity, upstreamStatus, upstreamService: 'pricing-aggregator', upstreamPath: BULK_PATH,
    feedService: 'catalog-feed', feedRelease: 'Yesterday’s catalog-feed deploy', cause,
  };
  Sentry.captureException(error, { tags: { service: SERVICE, alert_path: 'instant' }, extra });
  logger.info('Invoking createSessionAndAlert', { service: SERVICE, requestId });
  createSessionAndAlert({
    issueTitle: 'Distributor pricing returned 502 for bulk orders',
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/`,
    culprit: 'app/services/verticals/282b829f.js — quotePricing',
    errorType: cause.name,
    errorValue: `${error.message}\npricing-aggregator returned ${upstreamStatus} on ${BULK_PATH}\n${cause.stack}`,
    devinUserId: identity.devinUserId,
    devinOrgId: identity.devinOrgId,
    devinEmail: identity.devinEmail,
    service: SERVICE,
    verticalLabel: 'Bulk distributor pricing',
    slackMemberId: 'U0BDHHQUM24',
    promptAppendix: 'Investigate and open a fix PR with regression tests for standard and bulk quantities. Preserve the current catalog feed format. Verify distributor pricing at /282b829f. Do not deploy.',
    tags: [{ key: 'route', value: QUOTE_PATH }, { key: 'service', value: SERVICE }],
    extra, level: 'error', platform: 'node', project: 'event-driven-devin',
    release: process.env.SENTRY_RELEASE || '282b829f@1.0.0',
    environment: process.env.DD_ENV || 'prod',
    lastSeen: new Date().toISOString(),
  }).catch(err => logger.error('Session dispatch failed', { service: SERVICE, requestId, error: err.message }));
}

async function quotePricing(data, { reports = true } = {}) {
  const { quantity } = data;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) {
    throw Object.assign(new Error('Enter a whole number of cases from 1 to 100.'), { statusCode: 400 });
  }
  const requestId = uuidv4();
  const started = Date.now();
  const bulk = quantity >= BULK_MINIMUM;
  const metrics = { service: SERVICE, tier: bulk ? 'bulk' : 'standard' };
  logger.info('Requesting distributor pricing', { ...metrics, requestId, quantity });
  try {
    await new Promise(resolve => setTimeout(resolve, 70 + Math.random() * 110));
    if (!bulk) {
      incrementMetric('282b829f.pricing.success', metrics);
      return getStandardQuote(quantity);
    }
    const upstream = getBulkResponse(quantity);
    if (upstream.status === 200) {
      incrementMetric('282b829f.pricing.success', metrics);
      return formatQuote(upstream.quote);
    }
    const error = new Error(BULK_ERROR, { cause: upstream.error });
    error.statusCode = 502;
    failure = { quantity, statusCode: error.statusCode, error: error.message };
    incrementMetric('282b829f.pricing.failure', metrics);
    logger.error('Bulk distributor pricing failed', {
      ...metrics, requestId, quantity, upstreamStatus: upstream.status,
      upstreamPath: BULK_PATH, upstreamService: 'pricing-aggregator', cause: upstream.error.stack,
    });
    if (reports) reportPricingFailure(error, { requestId, quantity, upstreamStatus: upstream.status, identity: data });
    throw error;
  } finally {
    recordTiming('282b829f.pricing.latency', Date.now() - started, metrics);
  }
}

module.exports = { getCatalog, getBulkResponse, quotePricing, resetPricing, BULK_MINIMUM, QUOTE_PATH };
