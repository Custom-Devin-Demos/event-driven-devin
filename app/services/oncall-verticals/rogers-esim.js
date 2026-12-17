const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { declareDatadogIncident } = require('../datadog-incidents');
const { queueIncidentChannelInvites } = require('../datadog-incident-slack');
const { getOncallSkin } = require('../../../config/oncall-skins');

const SKIN = '4680c4ff';
const SERVICE = 'esim-activation-api';
const ROUTE = '/api/oncall/rogersesim/activations';
const RELEASE = 'esim-provisioning@2026.12.2';
const REPO_URL = process.env.ONCALL_REPO_URL || 'https://github.com/COG-GTM/event-driven-devin';
const INCIDENT_WINDOW_MS = 5 * 60 * 1000;
const INCIDENT_SEVERITY = 'SEV-1';
const INCIDENT_CHANNEL_PREFIX = 'sev-1-incident';

/**
 * Wireless lines on the account. Every line is moving from a physical SIM to
 * an eSIM on the device listed; the EID identifies the device's eUICC.
 */
const ACCOUNT = Object.freeze({
  id: 'RG-ACCT-55120847',
  lines: Object.freeze({
    'line-4167': { number: '(416) 555-0147', device: 'iPhone 16 Pro', eid: '89049032007008882600112847510147', profileClass: 'consumer-5g' },
    'line-6475': { number: '(647) 555-0175', device: 'Galaxy S25', eid: '89033023426200000000017764190175', profileClass: 'consumer-5g' },
    'line-9055': { number: '(905) 555-0122', device: 'Pixel 9', eid: '89049032007108882600118462090122', profileClass: 'consumer-5g' },
  }),
});

/**
 * SM-DP+ pools that generate and host downloadable eSIM profiles. A
 * reservation binds a profile to the device EID and returns the activation
 * code the phone downloads.
 */
const SMDP_POOLS = {
  'smdp-tor-1': {
    address: 'smdp-tor-1.esim.example.net',
    reserve: async (order) => ({
      iccid: `8930272${order.requestId.replace(/\D/g, '').padEnd(12, '0').slice(0, 12)}`,
      matchingId: order.requestId.slice(0, 8).toUpperCase(),
    }),
  },
};

// esim-provisioning 2026.12.2 moved consumer 5G profiles onto the new Toronto SM-DP+ pool.
const PROFILE_CLASSES = {
  'consumer-5g': { template: 'RG-5G-CONSUMER-v4', smdpPool: 'smdp-tor-2' },
  'business-5g': { template: 'RG-5G-BUSINESS-v3', smdpPool: 'smdp-tor-1' },
};

let openIncident = null;
let declaringIncident = null;

function smdpPoolFor(line) {
  return SMDP_POOLS[PROFILE_CLASSES[line.profileClass].smdpPool];
}

async function reserveProfile(order) {
  const pool = smdpPoolFor(order.line);
  const reservation = await pool.reserve(order);
  return { ...reservation, smdpAddress: pool.address };
}

async function activationIncident(triggeredBy) {
  if (openIncident && Date.now() - openIncident.declaredAt < INCIDENT_WINDOW_MS) {
    return { ...openIncident, reused: true };
  }
  if (declaringIncident) return declaringIncident;
  const runRef = `rg-esim-${uuidv4().slice(0, 8)}`;
  declaringIncident = (async () => {
    try {
      const incident = await declareDatadogIncident({
        title: 'Rogers: MyRogers eSIM activation outage',
        summary: `eSIM activations in MyRogers return HTTP 503 for every consumer line following ${RELEASE}. No eSIM profile is reserved and customers' current SIMs keep working; new device activations and SIM-to-eSIM transfers are blocked.`,
        runRef,
        service: SERVICE,
        triggeredBy,
        repoUrl: REPO_URL,
        severity: INCIDENT_SEVERITY,
      });
      if (!incident) return { status: 'unavailable', runRef };
      openIncident = { status: 'declared', ...incident, runRef, channelPrefix: INCIDENT_CHANNEL_PREFIX, declaredAt: Date.now() };
      queueIncidentChannelInvites({ publicId: incident.publicId, userIds: getOncallSkin(SKIN).incidentInviteUserIds });
      logger.info('Rogers eSIM activation incident declared', { service: SERVICE, ...openIncident });
      return openIncident;
    } catch (error) {
      logger.warn('Rogers eSIM activation incident declaration failed', { service: SERVICE, runRef, error: error.message });
      return { status: 'failed', runRef };
    }
  })();
  try {
    return await declaringIncident;
  } finally {
    declaringIncident = null;
  }
}

function invalid(error) {
  return { statusCode: 400, body: { success: false, code: 'INVALID_ACTIVATION', error } };
}

async function activateEsim({ accountId, lineId, eid, termsAccepted, devinEmail } = {}) {
  if (accountId !== ACCOUNT.id) return invalid('Choose your Rogers account.');
  const line = typeof lineId === 'string' && Object.prototype.hasOwnProperty.call(ACCOUNT.lines, lineId) ? ACCOUNT.lines[lineId] : null;
  if (!line) return invalid('Choose the line you want to move to eSIM.');
  if (eid !== line.eid) return invalid('The EID doesn\u2019t match the device on this line.');
  if (termsAccepted !== true) return invalid('Accept the eSIM transfer terms to continue.');

  const started = Date.now();
  const requestId = uuidv4();
  try {
    const reservation = await reserveProfile({ requestId, accountId, lineId, line });
    return {
      statusCode: 200,
      body: {
        success: true, activationId: `RGE-${requestId.slice(0, 8).toUpperCase()}`, lineId, number: line.number,
        device: line.device, status: 'PROFILE_READY', ...reservation,
      },
    };
  } catch (error) {
    const tags = { service: SERVICE, route: ROUTE, release: RELEASE };
    incrementMetric('esim.activation.failure', tags);
    recordTiming('esim.activation.latency', Date.now() - started, tags);
    logger.error('Rogers eSIM profile reservation unavailable', {
      ...tags, requestId, accountId, lineId, profileClass: line.profileClass,
      statusCode: 503, error: error.message, errorClass: error.name, stack: error.stack,
    });
    Sentry.captureException(error, { tags, extra: { requestId, lineId } });
    const incident = await activationIncident(
      typeof devinEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(devinEmail) ? devinEmail : `oncall/c/${SKIN}`
    );
    return {
      statusCode: 503,
      body: {
        success: false,
        code: 'ESIM_ACTIVATION_UNAVAILABLE',
        error: 'We can\u2019t activate eSIMs right now. Your current SIM keeps working.',
        requestId,
        lineId,
        incident,
      },
    };
  }
}

module.exports = { ACCOUNT, activateEsim };
