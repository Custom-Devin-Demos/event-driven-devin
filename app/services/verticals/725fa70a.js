const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const ROUTE = '/api/725fa70a/plan-change';
const SERVICE = 'my-telstra-plan-change';

/**
 * Upfront Mobile Plan catalogue shown in My Telstra > Services > Change your plan.
 * `code` is the product offering code from the plan catalogue and is what the
 * app posts back when a customer picks a plan.
 */
const PLANS = [
  { code: 'UPM-BASIC-50GB', name: 'Basic', monthlyPrice: 64, dataGB: 50, speed: 'Capped at 250Mbps', network: '4G & 5G' },
  { code: 'UPM-ESSENTIAL-180GB', name: 'Essential', monthlyPrice: 74, dataGB: 180, speed: 'Uncapped 5G speeds', network: '4G & 5G' },
  { code: 'UPM-PREMIUM-300GB-SAT', name: 'Premium', monthlyPrice: 89, dataGB: 300, speed: 'Uncapped 5G speeds', network: '4G, 5G & Telstra Satellite Messaging' },
];

const ACCOUNT = {
  accountNumber: '2000 4418 7730',
  holder: 'Isabella',
  paymentDay: 28,
  services: [
    { id: 'SVC-0412-MOB', type: 'mobile', nickname: 'Bella', number: '0400 000 000', planCode: 'UPM-BASIC-50GB', dataUsedGB: 30, daysLeft: 11 },
    { id: 'SVC-0498-MOB', type: 'mobile', nickname: 'Pete', number: '0405 000 000', planCode: 'UPM-ESSENTIAL-180GB', dataUsedGB: 62.4, daysLeft: 11 },
    { id: 'SVC-7731-NBN', type: 'internet', nickname: 'Home internet', number: 'nbn 100/20', planCode: null, dataUsedGB: 412, daysLeft: 11 },
  ],
};

const round2 = (value) => Math.round(value * 100) / 100;

/**
 * Returns the account with each mobile service joined to its current plan.
 */
function getAccount() {
  return {
    ...ACCOUNT,
    services: ACCOUNT.services.map((service) => ({
      ...service,
      plan: PLANS.find((p) => p.code === service.planCode) || null,
    })),
  };
}

/**
 * Returns a validation problem for the posted plan change, or null when it is usable.
 */
function validatePlanChange(body) {
  const service = ACCOUNT.services.find((s) => s.id === body.serviceId);
  if (!service || service.type !== 'mobile') {
    return { code: 'UNKNOWN_SERVICE', message: `Unknown mobile service: ${body.serviceId}` };
  }
  if (!PLANS.some((p) => p.code === body.targetPlanCode)) {
    return { code: 'UNKNOWN_PLAN', message: `Unknown plan: ${body.targetPlanCode}` };
  }
  if (service.planCode === body.targetPlanCode) {
    return { code: 'SAME_PLAN', message: 'This service is already on that plan' };
  }
  return null;
}

/**
 * Splits a product offering code into its family, tier and monthly data allowance.
 * Offering codes look like FAMILY-TIER-<n>GB, e.g. "UPM-ESSENTIAL-180GB".
 */
function parsePlanCode(planCode) {
  const match = planCode.match(/^([A-Z]+)-([A-Z]+)-(\d+)GB$/);
  return { family: match[1], tier: match[2], dataGB: Number(match[3]) };
}

/**
 * Works out what the customer pays today and when the change takes effect.
 * Moving up applies straight away and the higher price starts at the next
 * payment date; moving down takes effect on the next payment date.
 */
function quotePlanChange(currentPlan, targetPlan, daysLeft) {
  const current = parsePlanCode(currentPlan.code);
  const target = parsePlanCode(targetPlan.code);
  const isUpgrade = target.dataGB > current.dataGB;
  return {
    direction: isUpgrade ? 'upgrade' : 'downgrade',
    effective: isUpgrade ? 'immediately' : 'next-payment-date',
    extraDataGB: isUpgrade ? target.dataGB - current.dataGB : 0,
    dueToday: 0,
    monthlyDifference: round2(targetPlan.monthlyPrice - currentPlan.monthlyPrice),
    daysUntilNewPrice: daysLeft,
  };
}

/**
 * Changes the Upfront Mobile Plan on one of the account's mobile services.
 */
async function changePlan(data) {
  const startTime = Date.now();
  const changeId = uuidv4();
  const service = ACCOUNT.services.find((s) => s.id === data.serviceId);

  logger.info('Processing My Telstra plan change', {
    changeId,
    serviceId: data.serviceId,
    currentPlanCode: service.planCode,
    targetPlanCode: data.targetPlanCode,
    service: SERVICE,
    route: ROUTE,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 80 + Math.random() * 120));

    const currentPlan = PLANS.find((p) => p.code === service.planCode);
    const targetPlan = PLANS.find((p) => p.code === data.targetPlanCode);
    const quote = quotePlanChange(currentPlan, targetPlan, service.daysLeft);

    const duration = Date.now() - startTime;
    incrementMetric('plan_change.success', { route: ROUTE, targetPlan: targetPlan.code });
    recordTiming('plan_change.latency', duration, { route: ROUTE });

    return {
      success: true,
      changeId,
      orderNumber: `TEL-${changeId.slice(0, 8).toUpperCase()}`,
      status: 'submitted',
      serviceId: service.id,
      previousPlan: currentPlan.name,
      newPlan: targetPlan.name,
      newMonthlyPrice: targetPlan.monthlyPrice,
      newDataGB: targetPlan.dataGB,
      currency: 'AUD',
      ...quote,
      processedAt: new Date().toISOString(),
    };
  } catch (error) {
    const duration = Date.now() - startTime;

    incrementMetric('plan_change.failure', { route: ROUTE, errorClass: error.name, targetPlan: data.targetPlanCode });
    recordTiming('plan_change.latency', duration, { route: ROUTE, error: 'true' });

    logger.error('My Telstra plan change failed', {
      changeId,
      serviceId: data.serviceId,
      targetPlanCode: data.targetPlanCode,
      error: error.message,
      errorClass: error.name,
      durationMs: duration,
      service: SERVICE,
    });

    Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, source: 'my-telstra-web', alert_path: 'instant' },
      extra: { changeId, serviceId: data.serviceId, targetPlanCode: data.targetPlanCode },
    });

    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      customer: '725fa70a',
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: 'app/services/verticals/725fa70a.js \u2014 parsePlanCode',
      errorType: error.name || 'Error',
      errorValue: error.message,
      devinUserId: data.devinUserId,
      devinEmail: data.devinEmail,
      devinOrgId: data.devinOrgId,
      service: SERVICE,
      verticalLabel: 'My Telstra Plan Change',
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'journey', value: 'services-change-your-plan' },
      ],
      extra: { changeId, serviceId: data.serviceId, targetPlanCode: data.targetPlanCode },
      level: 'error',
      platform: 'node',
      firstSeen: '',
      lastSeen: new Date().toISOString(),
      count: '',
      shortId: '',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || 'my-telstra-plan-change@2026.51.0',
      environment: process.env.DD_ENV || 'prod',
      triggeredRule: '',
    }).catch((err) => {
      logger.error('Failed to trigger Devin session from My Telstra plan change error', { error: err.message });
    });

    throw error;
  }
}

module.exports = { changePlan, validatePlanChange, getAccount, parsePlanCode, PLANS };
