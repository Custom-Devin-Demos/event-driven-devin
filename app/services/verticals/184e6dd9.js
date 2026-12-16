const { v4: uuidv4, validate } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const CUSTOMER = '184e6dd9';
const SERVICE = 'stay-search';
const ROUTE = `/api/${CUSTOMER}/search`;
const STAYS = [
  {
    id: 'WA-201', title: 'Treehouse in Ashford', cleaningCents: 6400,
    rates: { '2027-12': { 30: 29000, 31: 37500 }, '2028-01': { 1: 32500, 2: 29500 } },
  },
  {
    id: 'WA-305', title: 'Tiny home in Marblemount', cleaningCents: 3800,
    rates: { '2027-12': { 30: 16000, 31: 21000 }, '2028-01': { 1: 17000, 2: 15500 } },
  },
];
const MARKET_FEES = {
  '2027-12': { guestFeeBps: 1100, currency: 'USD' },
  '2028-01': { guestFeeBps: 1200, currency: 'USD' },
};
const FEATURED_TRIP = { checkIn: '2027-12-31', nights: 2 };

function nightlyRates(stay, trip) {
  const date = new Date(trip.checkIn);
  const calendar = stay.rates[trip.checkIn.slice(0, 7)];
  return Array.from({ length: trip.nights }, () => {
    const night = date.toISOString().slice(0, 10);
    const cents = calendar[date.getUTCDate()];
    date.setUTCDate(date.getUTCDate() + 1);
    return { night, cents };
  });
}

function guestFees(trip, rates) {
  const year = trip.checkIn.slice(0, 4);
  return rates.map(({ night, cents }) => {
    const period = `${year}-${night.slice(5, 7)}`;
    const { guestFeeBps, currency } = MARKET_FEES[period];
    return { currency, cents: Math.round(cents * guestFeeBps / 10000) };
  });
}

function quoteStay(stay, trip) {
  const rates = nightlyRates(stay, trip);
  const fees = guestFees(trip, rates);
  const totalCents = rates.reduce((sum, rate, index) => sum + rate.cents + fees[index].cents, stay.cleaningCents);
  if (!Number.isSafeInteger(totalCents)) throw new RangeError('Invalid stay total');
  return { id: stay.id, title: stay.title, totalCents, currency: fees[0].currency };
}

let nextAlertAt = 0;

async function searchStays({ reports, requestId: incomingId }) {
  const requestId = validate(incomingId) || /^[0-9a-f]{32}$/i.test(incomingId) ? incomingId : uuidv4();
  const start = Date.now();
  const tags = { route: ROUTE, service: SERVICE, customer: CUSTOMER };
  try {
    const results = STAYS.map((stay) => quoteStay(stay, FEATURED_TRIP));
    if (reports) incrementMetric('stay_search.success', tags);
    return results;
  } catch (error) {
    error.requestId = requestId;
    if (!reports) throw error;
    const context = { requestId, ...FEATURED_TRIP };
    incrementMetric('stay_search.failure', { ...tags, errorClass: error.name });
    logger.error('Stay search failed', { ...tags, ...context, error: error.message });
    if (Date.now() >= nextAlertAt) {
      nextAlertAt = Date.now() + 60000;
      const eventId = Sentry.captureException(error, { tags: { ...tags, alert_path: 'instant' }, extra: context });
      createSessionAndAlert({
        customer: CUSTOMER,
        service: SERVICE,
        verticalLabel: 'Airbnb — Stay search',
        devinUserId: process.env.DEVIN_USER_ID_184E6DD9 || 'user-decef9f31e1f4ef7918e9927e3a1d95c',
        devinOrgId: process.env.DEVIN_ORG_ID_184E6DD9 || 'org_69IXJFLrljx8zSAw',
        slackMemberId: process.env.C184E6DD9_SLACK_MEMBER_ID || 'U0BL94AFWM7',
        issueTitle: `${error.name}: ${error.message}`,
        issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?query=${eventId || requestId}`,
        culprit: 'app/services/verticals/184e6dd9.js — searchStays',
        errorType: error.name,
        errorValue: error.message,
        level: 'error',
        platform: 'node',
        project: 'event-driven-devin',
        release: process.env.SENTRY_RELEASE || `acme-checkout@${process.env.APP_VERSION || '1.0.0'}`,
        environment: process.env.SENTRY_ENVIRONMENT || process.env.DD_ENV || 'prod',
        lastSeen: new Date().toISOString(),
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
        extra: { ...context, promptContext: 'Homepage Search fails before guests can compare all-in prices for the featured trip.' },
        promptAppendix: 'Verify the all-in total for each stay, including nightly guest fees and one cleaning fee. Reproduce locally at /184e6dd9?reports=off. Open a fix PR, do not merge.',
        skipVulnerablePr: true,
      }).catch((err) => logger.error('Stay search alert failed', { requestId, error: err.message }));
    }
    throw error;
  } finally {
    if (reports) recordTiming('stay_search.latency', Date.now() - start, tags);
  }
}

module.exports = { STAYS, ROUTE, searchStays, quoteStay };
