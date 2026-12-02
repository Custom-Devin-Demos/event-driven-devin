const crypto = require('crypto');
const Sentry = require('@sentry/node');
const { createSessionAndAlert } = require('../devin-session');
const { runWithAlertDestination } = require('../alert-destination');
const logger = require('../../telemetry/logger');

const CUSTOMER = '68fa505d';
const SERVICE = 'customer-68fa505d-eligibility-quotes';
const ROUTE = 'POST /api/68fa505d/quotes';
const CULPRIT = 'app/services/verticals/68fa505d.js — siteCoverage';
const ERROR_CODE = 'OBS-ELIG-5021';
const VERTICAL_LABEL = 'Orange Business — Test d\'éligibilité et devis Internet & Réseaux';
const ALERT_COOLDOWN_MS = Number(process.env.ORANGE_BUSINESS_ALERT_COOLDOWN_MS || 60000);
const COMMITMENT_MONTHS = 36;

// Internet & Réseaux offers sold online to companies. Prices are € HT per month on a 36-month commitment.
const OFFERS = [
  {
    id: 'evolution-platform', name: 'Evolution Platform', subtitle: 'réseau multisite SD-WAN', technology: 'FTTO',
    description: 'Connectivité, SD-WAN et sécurité réseau pilotés depuis un portail unique.',
    monthly: { 500: 420, 1000: 590, 2000: 820 }, setupFee: 900, sla: 'GTR 4 h, 24/7', leadTimeWeeks: 8,
  },
  {
    id: 'business-internet-fibre', name: 'Business Internet Fibre', subtitle: 'fibre FTTH Pro', technology: 'FTTH',
    description: 'Accès fibre mutualisé avec IP fixe et support entreprise.',
    monthly: { 500: 69, 1000: 89, 2000: 129 }, setupFee: 0, sla: 'GTR 8 h ouvrées', leadTimeWeeks: 3,
  },
  {
    id: 'fibre-entreprise', name: 'Fibre Entreprise dédiée', subtitle: 'fibre FTTO, débit garanti', technology: 'FTTO',
    description: 'Fibre dédiée de bout en bout, débit symétrique garanti.',
    monthly: { 500: 390, 1000: 690, 2000: 990 }, setupFee: 1500, sla: 'GTR 4 h, 24/7', leadTimeWeeks: 10,
  },
  {
    id: 'internet-5g', name: 'Business Internet 5G', subtitle: 'box 5G entreprise', technology: '5G',
    description: 'Accès très haut débit radio, installé en quelques jours.',
    monthly: { 500: 59, 1000: 79 }, setupFee: 0, sla: 'échange sous 24 h', leadTimeWeeks: 1,
  },
];
const BACKUP = { id: 'secours-4g5g', label: 'Secours 4G/5G automatique', monthly: 39 };

// Sites of the signed-in account (fictitious customer). INSEE codes come from the address referential.
const ACCOUNT = { name: 'Alpinéa Composites', segment: 'ETI industrielle', contact: 'Camille Martin, DSI' };
const SITES = [
  { id: 'annecy-siege', label: 'Siège social', address: '9 allée des Sorbiers', postcode: '74940', city: 'Annecy', inseeCode: '74011', commune: 'Annecy-le-Vieux', employees: 180, isNew: true, moveIn: 'Mars 2027' },
  { id: 'grenoble-rd', label: 'Centre R&D', address: '27 avenue des Martyrs', postcode: '38000', city: 'Grenoble', inseeCode: '38185', commune: 'Grenoble', employees: 65 },
  { id: 'saint-ouen-logistique', label: 'Plateforme logistique', address: '4 quai des Docks', postcode: '93400', city: 'Saint-Ouen-sur-Seine', inseeCode: '93070', commune: 'Saint-Ouen-sur-Seine', employees: 40 },
];

// Network coverage by commune (ARCEP refresh of 2026-10-01), keyed by the current INSEE code of each commune.
const COVERAGE = {
  74010: { commune: 'Annecy', technologies: ['FTTH', 'FTTO', '5G'], refreshedAt: '2026-10-01' },
  38185: { commune: 'Grenoble', technologies: ['FTTH', 'FTTO', '5G'], refreshedAt: '2026-10-01' },
  93070: { commune: 'Saint-Ouen-sur-Seine', technologies: ['FTTH', 'FTTO', '5G'], refreshedAt: '2026-10-01' },
};

// Communes déléguées merged into a commune nouvelle; the coverage refresh only lists the commune nouvelle.
const COMMUNES_DELEGUEES = {
  74011: { name: 'Annecy-le-Vieux', parentInsee: '74010' },
  74093: { name: 'Cran-Gevrier', parentInsee: '74010' },
  74182: { name: 'Meythet', parentInsee: '74010' },
  74217: { name: 'Pringy', parentInsee: '74010' },
  74268: { name: 'Seynod', parentInsee: '74010' },
};

const REMEDIATION_DIRECTIVE = [
  'Repository: COG-GTM/event-driven-devin. Open a ready-for-review (not draft) pull request against main with a conventional title (e.g. "fix(eligibility): ..."); never merge or deploy.',
  'FIRST, before reading any code: reply in the alert\'s Slack thread (channel and thread_ts are at the end of this prompt; curl chat.postMessage with $SLACK_BOT_TOKEN) with your Devin session link only, e.g. ":robot_face: Investigating — <your session URL>".',
  'Treat this alert as a new incident even if the same error alerted before: do not look for, wait on, reuse or link earlier alerts, threads, sessions, branches or PRs.',
  'Customer impact: the Orange Business eligibility test and quote request (/orange-business#eligibilite) returns HTTP 500 ' + ERROR_CODE + ' for the customer\'s new head office in Annecy (address in the commune déléguée Annecy-le-Vieux), so no quote is produced and the sales lead is lost. The Grenoble and Saint-Ouen-sur-Seine sites get their quote.',
  'Reproduce: open /orange-business?reports=off#eligibilite, keep the pre-selected Evolution Platform offer, press "continuer", keep 1 Gbit/s and the pre-selected "Siège social – Annecy" site, press "continuer", then press "vérifier l\'éligibilité et recevoir mon devis". Pick the Grenoble site and the same request returns a quote.',
  'Inspect app/services/verticals/68fa505d.js (siteCoverage, COVERAGE, COMMUNES_DELEGUEES, priceQuote, requestQuote), app/routes/verticals/68fa505d.js and app/public/verticals/68fa505d-assets/eligibilite.js. Find and state the root cause before changing code.',
  'Business rule: an address whose INSEE code is a commune déléguée is checked against the coverage of its commune nouvelle (COMMUNES_DELEGUEES), and the quote records which INSEE code was used for the check. An address with no coverage data at all gets a feasibility study (status FEASIBILITY_STUDY, eligible false), never a 500.',
  'Keep every offer, speed, price, the setup fees, the 4G/5G backup option, the 36-month commitment, error reporting and the server-generated quote reference intact.',
  'Add regression coverage in tests/68fa505d-orange-business-eligibility.test.js and update the existing failure expectation after the fix. Run npx jest tests/68fa505d-orange-business-eligibility.test.js and npm run lint.',
  'Do not disable Sentry/alerts, swallow the error, remove the Annecy site, edit its INSEE code, or fake a successful response in the browser.',
  'QA before the PR: once the fix passes tests on your branch, start three child Devin sessions in parallel (one each: desktop browser at 1440x900, iPhone-size viewport 390x844 with touch emulation, Android-size viewport 412x915 with touch emulation). Each child runs the app locally from your branch in its own environment with alerts suppressed (?reports=off), first reproduces the HTTP 500 on main with the Annecy head-office request, then verifies on your branch that the Annecy request returns a quote checked against INSEE 74010 and that a Grenoble request still works, and returns a pass/fail verdict with a screen recording and screenshots. Wait for all three; if any fails, fix it and re-run all three children on the new commit. Open the PR only after all three pass on the same final commit, and put that commit SHA, the three verdicts and recordings in the PR description.',
  'After opening the PR, request Devin Review on it and wait for the Devin Review checks to finish; fix every actionable finding on the same branch and reply to each review comment. If those fixes change the code, re-run all three QA children on the new final commit and update the SHA, verdicts and recordings in the PR description. Then post a short root-cause + PR + Devin Review summary to the Slack thread and stop for human approval.',
].join('\n');

const MAX_STORED_QUOTES = 500;
const quotes = new Map();
let lastAlertAt = 0;
const invalid = (message, field) => Object.assign(new Error(message), { name: 'ValidationError', status: 400, code: 'INVALID_QUOTE_REQUEST', field });

function getCatalog() {
  return {
    account: { ...ACCOUNT },
    offers: OFFERS.map(o => ({ ...o, monthly: { ...o.monthly }, speeds: Object.keys(o.monthly).map(Number) })),
    sites: SITES.map(({ inseeCode, commune, ...site }) => ({ ...site })),
    backup: { ...BACKUP },
    commitmentMonths: COMMITMENT_MONTHS,
  };
}

function validateRequest(input = {}) {
  const offer = OFFERS.find(o => o.id === input.offerId);
  if (!offer) throw invalid('Choisissez une offre.', 'offerId');
  const speed = Number(input.speed || 1000);
  if (!Object.prototype.hasOwnProperty.call(offer.monthly, speed)) throw invalid('Choisissez un débit disponible pour cette offre.', 'speed');
  const site = SITES.find(s => s.id === input.siteId);
  if (!site) throw invalid('Choisissez le site à raccorder.', 'siteId');
  return { offer, speed, site, backup: input.backup === true };
}

// Technologies available at the site's address.
function siteCoverage(site) {
  const coverage = COVERAGE[site.inseeCode];
  return { technologies: coverage.technologies.slice(), inseeCode: site.inseeCode, refreshedAt: coverage.refreshedAt };
}

function priceQuote({ offer, speed, site, backup }) {
  const coverage = siteCoverage(site);
  const eligible = coverage.technologies.includes(offer.technology);
  const monthly = offer.monthly[speed];
  const backupMonthly = backup ? BACKUP.monthly : 0;
  const totalMonthly = monthly + backupMonthly;
  return {
    eligible, technology: offer.technology, coverageInsee: coverage.inseeCode, coverageRefreshedAt: coverage.refreshedAt,
    monthly, backupMonthly, totalMonthly, setupFee: offer.setupFee, commitmentMonths: COMMITMENT_MONTHS,
    contractValue: totalMonthly * COMMITMENT_MONTHS + offer.setupFee,
  };
}

function remember(id, quote) {
  quotes.set(id, quote);
  if (quotes.size > MAX_STORED_QUOTES) quotes.delete(quotes.keys().next().value);
}

function reportFailure(error, context, data) {
  const tags = { route: ROUTE, service: SERVICE, customer: CUSTOMER, error_code: ERROR_CODE, alert_path: 'instant' };
  logger.error('Eligibility quote failed', { ...context, service: SERVICE, error: error.message });
  if (data.suppressAlerts) return;
  Sentry.captureException(error, { tags, extra: context });
  const now = Date.now();
  if (now - lastAlertAt < ALERT_COOLDOWN_MS) {
    logger.info('Eligibility quote alert skipped (cooldown)', { service: SERVICE, quoteId: context.quoteId });
    return;
  }
  lastAlertAt = now;
  logger.info('Posting alert and triggering Devin', { service: SERVICE, quoteId: context.quoteId });
  // Orange Business alerts always go to #oncall-alerts, whatever destination the hub cookie picked.
  runWithAlertDestination('slack', () => createSessionAndAlert({
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: CULPRIT, errorType: error.name, errorValue: error.message,
    customer: CUSTOMER, service: SERVICE, verticalLabel: VERTICAL_LABEL,
    level: 'error', platform: 'node', release: 'eligibility-quotes@2026.11.4', environment: process.env.DD_ENV || 'prod',
    skipVulnerablePr: true,
    promptAppendix: `Incident Ref: ${context.quoteId}\n${REMEDIATION_DIRECTIVE}`,
    tags: Object.entries(tags).map(([key, value]) => ({ key, value })), extra: context,
  })).then((result) => {
    if (!result && lastAlertAt === now) lastAlertAt = 0;
  }).catch((err) => {
    if (lastAlertAt === now) lastAlertAt = 0;
    logger.error('Failed to create Devin session for eligibility quote failure', { error: err.message, quoteId: context.quoteId });
  });
}

async function requestQuote(data = {}, now = new Date()) {
  const selection = validateRequest(data);
  const { offer, speed, site, backup } = selection;
  let quoteId;
  do quoteId = `OBS-DEV-${now.getUTCFullYear()}-${String(crypto.randomInt(0, 1e7)).padStart(7, '0')}`; while (quotes.has(quoteId));
  try {
    const price = priceQuote(selection);
    const quote = {
      success: true, quoteId, status: price.eligible ? 'QUOTE_READY' : 'FEASIBILITY_STUDY',
      offerId: offer.id, offer: offer.name, speed, backup, siteId: site.id, site: site.label,
      address: `${site.address}, ${site.postcode} ${site.city}`, ...price, sla: offer.sla,
      leadTimeWeeks: offer.leadTimeWeeks, account: ACCOUNT.name,
    };
    remember(quoteId, quote);
    logger.info('Eligibility quote ready', { service: SERVICE, quoteId, offerId: offer.id, siteId: site.id, eligible: price.eligible });
    return quote;
  } catch (error) {
    const context = {
      quoteId, offerId: offer.id, speed, backup, siteId: site.id, inseeCode: site.inseeCode, commune: site.commune,
      postcode: site.postcode, errorCode: ERROR_CODE,
    };
    reportFailure(error, context, data);
    throw Object.assign(error, { status: 500, code: ERROR_CODE, reference: quoteId });
  }
}

function getQuote(quoteId) {
  const quote = typeof quoteId === 'string' ? quotes.get(quoteId) : undefined;
  if (!quote) throw Object.assign(new Error('Devis introuvable.'), { name: 'NotFoundError', status: 404, code: 'QUOTE_NOT_FOUND' });
  return quote;
}

function resetAlertCooldown() { lastAlertAt = 0; }

module.exports = {
  CUSTOMER, SERVICE, ROUTE, CULPRIT, ERROR_CODE, OFFERS, BACKUP, SITES, COVERAGE, COMMUNES_DELEGUEES, COMMITMENT_MONTHS,
  REMEDIATION_DIRECTIVE, getCatalog, validateRequest, siteCoverage, priceQuote, requestQuote, getQuote, resetAlertCooldown,
};
