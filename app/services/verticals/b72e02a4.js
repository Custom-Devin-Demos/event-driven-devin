const { createHash } = require('crypto');
const Sentry = require('@sentry/node');
const { createSessionAndAlert } = require('../devin-session');
const logger = require('../../telemetry/logger');

const CUSTOMER = 'b72e02a4';
const SERVICE = 'customer-b72e02a4-sut-returns';
const ROUTE = 'POST /api/b72e02a4/returns/file';
const CULPRIT = 'app/services/verticals/b72e02a4.js — buildFilingSchedule';
const ALERT_COOLDOWN_MS = Number(process.env.SOVOS_SUT_ALERT_COOLDOWN_MS) || 60 * 1000;
const lastAlertAt = new Map();

// Synthetic seller. No real taxpayer data.
const COMPANY = { name: 'Larkspur Outdoor Co.', fein: '00-0000417' };

const JURISDICTIONS = {
  CA: { name: 'California', agency: 'CDTFA' },
  TX: { name: 'Texas', agency: 'Texas Comptroller' },
  FL: { name: 'Florida', agency: 'Florida DOR' },
  NY: { name: 'New York', agency: 'NYS DTF' },
  WA: { name: 'Washington', agency: 'Washington DOR' },
  IL: { name: 'Illinois', agency: 'Illinois DOR' },
  CO: { name: 'Colorado', agency: 'Colorado DOR' },
  'LA-RSC': { name: 'Louisiana (remote sellers)', agency: 'LA Sales & Use Tax Commission for Remote Sellers' },
};

// Amounts in cents. LA-RSC was registered on 2026-11-01 after Larkspur crossed Louisiana's remote-seller threshold.
const PERIODS = {
  '2026-10': {
    label: 'October 2026',
    liabilities: {
      CA: { taxableSales: 41268000, taxCollected: 3559365 }, TX: { taxableSales: 28844000, taxCollected: 2379630 },
      FL: { taxableSales: 19212000, taxCollected: 1344840 }, NY: { taxableSales: 22476000, taxCollected: 1994745 },
      WA: { taxableSales: 13390000, taxCollected: 1372475 }, IL: { taxableSales: 11804000, taxCollected: 1010998 },
      CO: { taxableSales: 8952000, taxCollected: 694676 },
    },
  },
  '2026-11': {
    label: 'November 2026',
    liabilities: {
      CA: { taxableSales: 52931000, taxCollected: 4565299 }, TX: { taxableSales: 36120000, taxCollected: 2979900 },
      FL: { taxableSales: 24688000, taxCollected: 1728160 }, NY: { taxableSales: 29740000, taxCollected: 2639425 },
      WA: { taxableSales: 17025000, taxCollected: 1745063 }, IL: { taxableSales: 15362000, taxCollected: 1315755 },
      CO: { taxableSales: 11410000, taxCollected: 885416 }, 'LA-RSC': { taxableSales: 10845000, taxCollected: 1030275, newRegistration: true },
    },
  },
};

// Monthly filing calendar per registration: return form, due day of the following month, and timely-filing discount.
const FILING_CALENDAR = {
  CA: { form: 'CDTFA-401', dueDay: 20, discountBps: 0 },
  TX: { form: '01-114', dueDay: 20, discountBps: 50 },
  FL: { form: 'DR-15', dueDay: 20, discountBps: 250, discountCapCents: 3000 },
  NY: { form: 'ST-809', dueDay: 20, discountBps: 0 },
  WA: { form: 'Combined Excise Tax Return', dueDay: 25, discountBps: 0 },
  IL: { form: 'ST-1', dueDay: 20, discountBps: 175, discountMinCents: 500 },
  CO: { form: 'DR 0100', dueDay: 20, discountBps: 0 },
};

const REMEDIATION_DIRECTIVE = [
  'Investigate and fix COG-GTM/event-driven-devin. Open a pull request against main; do not merge or deploy.',
  'Sovos-styled Sales & Use Tax returns demo (/sovos-demo or /b72e02a4): Prepare & file returns fails with HTTP 500 for the November 2026 period.',
  'Reproduce: open /sovos-demo, keep November 2026 with all jurisdictions selected and choose Prepare & file returns. October 2026 files successfully, and so does November with Louisiana (remote sellers) unselected.',
  'Inspect app/services/verticals/b72e02a4.js (buildFilingSchedule, FILING_CALENDAR, PERIODS) and app/routes/verticals/b72e02a4.js.',
  'Establish the root cause from the stack trace and the filing data, and state which registrations are affected.',
  'Louisiana remote-seller returns are filed monthly with the Louisiana Sales and Use Tax Commission for Remote Sellers, due the 20th of the following month, with no timely-filing discount.',
  'Fail closed with a clear error for any registration that has no filing calendar entry; never file a return with a guessed due date or discount.',
  'Keep every other jurisdiction, amount and discount rule unchanged; amounts stay integer cents and server-authoritative.',
  'Add regression coverage in tests/b72e02a4-sut-returns.test.js and update the planted-failure expectation after the fix.',
  'Do not disable Sentry/alerts, swallow errors, drop Louisiana from the period, or fake a successful filing in the browser.',
].join('\n');

const invalid = (message, status = 400, code = 'INVALID_FILING') => Object.assign(new Error(message), { name: 'ValidationError', status, code });
const has = (obj, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key);

function dueDate(period, day) {
  const [y, m] = period.split('-').map(Number);
  const next = new Date(Date.UTC(y, m, day));
  return next.toISOString().slice(0, 10);
}

function timelyDiscount(taxCollected, rule) {
  let discount = Math.floor(taxCollected * rule.discountBps / 10000);
  if (rule.discountCapCents !== undefined) discount = Math.min(discount, rule.discountCapCents);
  if (rule.discountMinCents !== undefined && rule.discountBps) discount = Math.max(discount, rule.discountMinCents);
  return discount;
}

function buildFilingSchedule(period, codes) {
  const { liabilities } = PERIODS[period];
  return codes.map(code => {
    const calendar = FILING_CALENDAR[code];
    const due = dueDate(period, calendar.dueDay);
    const { taxableSales, taxCollected } = liabilities[code];
    const discount = timelyDiscount(taxCollected, calendar);
    return { jurisdiction: code, ...JURISDICTIONS[code], form: calendar.form, dueDate: due, taxableSales, taxCollected, discount, amountDue: taxCollected - discount };
  });
}

function listReturns(period = '2026-11') {
  if (!has(PERIODS, period)) return null;
  const { label, liabilities } = PERIODS[period];
  return {
    company: COMPANY, period, periodLabel: label,
    periods: Object.entries(PERIODS).map(([id, p]) => ({ id, label: p.label })),
    returns: Object.entries(liabilities).map(([code, l]) => ({ jurisdiction: code, ...JURISDICTIONS[code], frequency: 'Monthly', taxableSales: l.taxableSales, taxCollected: l.taxCollected, newRegistration: Boolean(l.newRegistration) })),
  };
}

function validate(data) {
  if (!has(PERIODS, data.period)) throw invalid('Filing period not found.', 404, 'PERIOD_NOT_FOUND');
  const { liabilities } = PERIODS[data.period];
  const codes = data.jurisdictions;
  if (!Array.isArray(codes) || !codes.length) throw invalid('Select at least one return to file.');
  if (new Set(codes).size !== codes.length || codes.some(c => !has(liabilities, c))) throw invalid('Select returns registered for this filing period.');
  return codes;
}

async function fileReturns(data = {}) {
  const codes = validate(data);
  const filingId = `FIL-${data.period.replace('-', '')}-${createHash('sha256').update(`${data.period}:${codes.join(',')}:${Date.now()}`).digest('hex').slice(0, 8).toUpperCase()}`;
  try {
    const returns = buildFilingSchedule(data.period, codes).map(r => ({
      ...r, status: 'filed', confirmation: `SOV-${createHash('sha256').update(`${filingId}:${r.jurisdiction}`).digest('hex').slice(0, 10).toUpperCase()}`,
    }));
    const totalDue = returns.reduce((sum, r) => sum + r.amountDue, 0);
    logger.info('Sovos sales & use tax returns filed', { service: SERVICE, filingId, period: data.period, count: returns.length });
    return { success: true, filingId, period: data.period, returns, totalDue, filedAt: new Date().toISOString() };
  } catch (error) {
    const context = { filingId, period: data.period, jurisdictions: codes, newRegistrations: codes.filter(c => PERIODS[data.period].liabilities[c].newRegistration) };
    const tags = { route: ROUTE, service: SERVICE, customer: CUSTOMER, alert_path: 'instant' };
    Sentry.captureException(error, { tags, extra: context });
    logger.error('Sovos sales & use tax filing failed', { ...context, service: SERVICE, error: error.message });
    const presenter = data.devinUserId || data.devinEmail || 'shared';
    if (Date.now() - (lastAlertAt.get(presenter) || 0) < ALERT_COOLDOWN_MS) {
      logger.info('Sovos sales & use tax alert suppressed by cooldown', { service: SERVICE, filingId, cooldownMs: ALERT_COOLDOWN_MS });
    } else {
      for (const [key, at] of lastAlertAt) if (Date.now() - at >= ALERT_COOLDOWN_MS) lastAlertAt.delete(key);
      const alertedAt = Date.now();
      lastAlertAt.set(presenter, alertedAt);
      logger.info('Posting alert and triggering Devin', { service: SERVICE, filingId });
      createSessionAndAlert({
        issueTitle: `${error.name}: ${error.message}`,
        issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
        culprit: CULPRIT, errorType: error.name, errorValue: error.message,
        customer: CUSTOMER, service: SERVICE, verticalLabel: 'Sovos — Sales & Use Tax returns',
        level: 'error', platform: 'node',
        devinUserId: data.devinUserId, devinOrgId: data.devinOrgId, devinEmail: data.devinEmail,
        promptAppendix: REMEDIATION_DIRECTIVE, skipVulnerablePr: true,
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })), extra: context,
      }).then(result => { if (!result && lastAlertAt.get(presenter) === alertedAt) lastAlertAt.delete(presenter); })
        .catch(err => { if (lastAlertAt.get(presenter) === alertedAt) lastAlertAt.delete(presenter); logger.error('Failed to create Devin session for Sovos sales & use tax demo', { error: err.message, filingId }); });
    }
    throw Object.assign(error, { status: 500, code: 'RETURN_FILING_FAILED' });
  }
}

const resetAlertCooldown = () => lastAlertAt.clear();

module.exports = {
  CUSTOMER, SERVICE, ROUTE, CULPRIT, COMPANY, JURISDICTIONS, PERIODS, FILING_CALENDAR, REMEDIATION_DIRECTIVE,
  dueDate, timelyDiscount, buildFilingSchedule, listReturns, fileReturns, resetAlertCooldown,
};
