const { randomUUID } = require('crypto');
const logger = require('../../telemetry/logger');
const { tracer, incrementMetric } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const SERVICE = 'wm-money-movement-api';
const ROUTE = '/api/oncall/wealthpayments/payments';
const RELEASE = 'wm-money-movement@2026.11.2';
const ACCOUNT = { id: 'WM-CASH-4826', availableCents: 8461250 };
const BENEFICIARY = { id: 'WM-BEN-3117', accountId: ACCOUNT.id, rails: ['fednow', 'ach'] };
const ROUTING_RULES = new Map([
  ['ach:USD', { maxCents: 2500000, destination: 'ach-origination' }],
]);

function invalidPayment(message) {
  return Object.assign(new Error(message), { code: 'INVALID_PAYMENT' });
}

async function submitPayment({ accountId, beneficiaryId, rail, currency, amountCents }) {
  if (accountId !== ACCOUNT.id || beneficiaryId !== BENEFICIARY.id || accountId !== BENEFICIARY.accountId) {
    throw invalidPayment('Choose a verified beneficiary for this funding account.');
  }
  if (!BENEFICIARY.rails.includes(rail) || currency !== 'USD') {
    throw invalidPayment('Choose a supported payment method and currency.');
  }
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > ACCOUNT.availableCents) {
    throw invalidPayment('Enter a positive amount within the available cash balance.');
  }

  const tags = { service: SERVICE, route: ROUTE, release: RELEASE, rail, currency };
  return tracer.trace('wm.money_movement.submit', { service: SERVICE, resource: `POST ${ROUTE}`, tags }, async () => {
    try {
      const rule = ROUTING_RULES.get(`${rail}:${currency}`);
      if (amountCents > rule.maxCents) throw invalidPayment('The amount exceeds the limit for this payment method.');

      const confirmation = `WM-PMT-${randomUUID().slice(0, 8).toUpperCase()}`;
      incrementMetric('wm.money_movement.queued', tags);
      logger.info('Advisor payment queued', { ...tags, confirmation, destination: rule.destination });
      return { success: true, status: 'QUEUED', confirmation, rail, currency, amountCents };
    } catch (error) {
      if (error.code !== 'INVALID_PAYMENT') {
        incrementMetric('wm.money_movement.failure', tags);
        logger.error('Advisor payment routing failed', { ...tags, error: error.message });
        Sentry.captureException(error, { tags });
      }
      throw error;
    }
  });
}

module.exports = { submitPayment };
