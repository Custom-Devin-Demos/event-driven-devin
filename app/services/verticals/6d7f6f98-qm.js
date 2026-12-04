const CHECKOUT_ID = 'QM-4821';
const CHECKOUT_TITLE = 'Dealer orders fail at Place Order';
const DOMAIN = 'parts.cat.com';
const ROUTE = '/api/6d7f6f98/checkout';
const RANKING = [
  { frictionId: CHECKOUT_ID, headline: CHECKOUT_TITLE, journey: 'Cart → Delivery → Payment → Review & Place Order', revenueAtRiskUSD: 48200, estimatedAffectedSessions: 326, conversionDropPoints: 18.4 },
  { frictionId: 'QM-4822', headline: 'Zero results on common part searches', journey: 'Search → Product', revenueAtRiskUSD: 12400, estimatedAffectedSessions: 208, conversionDropPoints: 6.2 },
  { frictionId: 'QM-4823', headline: 'Dealer selection abandoned on mobile', journey: 'Product → Dealer selection', revenueAtRiskUSD: 5800, estimatedAffectedSessions: 97, conversionDropPoints: 3.1 },
];
const SAMPLE_LIMIT = 20;
const emptyHistory = () => ({ count: 0, firstSeen: null, samples: [] });
const live = emptyHistory();
let rehearsal = emptyHistory();
let observationSequence = 0;

function recordCheckoutFailure({ requestId, message, at, reports, journey = [] }) {
  const history = reports ? live : rehearsal;
  const sessionId = `qm-${encodeURIComponent(requestId)}`;
  history.count += 1;
  history.firstSeen ||= at;
  history.samples.unshift({ sessionId, requestId, message, at, journey, sequence: ++observationSequence });
  if (history.samples.length > SAMPLE_LIMIT) history.samples.pop();
  return sessionId;
}

function resetRehearsalObservation() {
  rehearsal = emptyHistory();
}

const newestFirst = (a, b) => b.sequence - a.sequence;
const getLiveCheckoutFirstSeen = () => live.firstSeen;

function getFrictionRanking() {
  const latest = [live.samples[0], rehearsal.samples[0]].filter(Boolean).sort(newestFirst)[0];
  return {
    synthetic: true,
    domain: DOMAIN,
    window: 'Illustrative 24-hour window',
    frictions: RANKING.map(friction => friction.frictionId === CHECKOUT_ID
      ? { ...friction, observedDemoFailures: live.count + rehearsal.count, runtimeError: latest?.message || null }
      : friction).sort((a, b) => b.revenueAtRiskUSD - a.revenueAtRiskUSD),
  };
}

function getFrictionDetails(frictionId) {
  const friction = getFrictionRanking().frictions.find(item => item.frictionId === frictionId);
  if (!friction) return null;
  if (frictionId !== CHECKOUT_ID) return { synthetic: true, ...friction, sessionIds: [], requestIds: [] };
  const samples = [...live.samples, ...rehearsal.samples].sort(newestFirst);
  return {
    synthetic: true,
    ...friction,
    affectedSessions: friction.estimatedAffectedSessions,
    endpoint: `POST ${ROUTE}`,
    status: samples.length ? 500 : null,
    firstSeen: [live.firstSeen, rehearsal.firstSeen].filter(Boolean).sort()[0] || null,
    lastSeen: samples[0]?.at || null,
    sessionIds: samples.map(s => s.sessionId),
    requestIds: samples.map(s => s.requestId),
  };
}

function getSessionReplay(sessionId) {
  const sample = live.samples.find(item => item.sessionId === sessionId)
    || rehearsal.samples.find(item => item.sessionId === sessionId);
  if (!sample) return null;
  return {
    synthetic: true,
    frictionId: CHECKOUT_ID,
    sessionId,
    requestId: sample.requestId,
    events: [
      { type: 'page', label: 'Opened Shopping Cart with dealer pricing' },
      ...sample.journey,
      { type: 'click', label: 'Place Order', at: sample.at },
      { type: 'network', label: `POST ${ROUTE}`, status: 500, requestId: sample.requestId },
      { type: 'error', label: sample.message },
    ],
  };
}

module.exports = { CHECKOUT_ID, CHECKOUT_TITLE, DOMAIN, ROUTE, recordCheckoutFailure, resetRehearsalObservation, getFrictionRanking, getFrictionDetails, getSessionReplay, getLiveCheckoutFirstSeen };
