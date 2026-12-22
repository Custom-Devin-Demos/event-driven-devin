const express = require('express');
const logger = require('../telemetry/logger');
const { createSessionAndAlert } = require('../services/devin-session');
const { verifySentrySignature } = require('../middleware/verify-session-secret');
const { PORTAL_REMEDIATION_DIRECTIVE } = require('../services/verticals/5b992ae7');
const { APP_REMEDIATION_DIRECTIVE } = require('../services/verticals/3aa9fa04');
const { APP_REMEDIATION_DIRECTIVE: CITI_MOBILE_REMEDIATION_DIRECTIVE } = require('../services/verticals/67f2a7ba');
const { APP_REMEDIATION_DIRECTIVE: NORDSTROM_REMEDIATION_DIRECTIVE } = require('../services/verticals/5b7227b4');
const { APP_REMEDIATION_DIRECTIVE: COMED_REMEDIATION_DIRECTIVE } = require('../services/verticals/d08b052d');
const { APP_REMEDIATION_DIRECTIVE: FPL_REMEDIATION_DIRECTIVE } = require('../services/verticals/b425648c');
const {
  APP_REMEDIATION_DIRECTIVE: NEXEN_REMEDIATION_DIRECTIVE,
  SCENARIO: NEXEN_SCENARIO,
} = require('../services/verticals/9bfabd45');
const {
  APP_REMEDIATION_DIRECTIVE: PLAN_PRICING_REMEDIATION_DIRECTIVE,
  SCENARIO: PLAN_PRICING_SCENARIO,
} = require('../services/verticals/a75ccde9');
const { APP_REMEDIATION_DIRECTIVE: NVIDIA_REMEDIATION_DIRECTIVE } = require('../services/verticals/315f52fe');
const { APP_REMEDIATION_DIRECTIVE: WESTPAC_IOS_REMEDIATION_DIRECTIVE, APP_SCENARIO: WESTPAC_IOS_SCENARIO } = require('../services/verticals/westpac');
const { APP_REMEDIATION_DIRECTIVE: CBA_IOS_REMEDIATION_DIRECTIVE, APP_SCENARIO: CBA_IOS_SCENARIO } = require('../services/verticals/cba-ios');
const { APP_REMEDIATION_DIRECTIVE: COMMBIZ_IOS_REMEDIATION_DIRECTIVE, APP_SCENARIO: COMMBIZ_IOS_SCENARIO } = require('../services/verticals/commbiz-ios');
const { APP_REMEDIATION_DIRECTIVE: VERIZON_IOS_REMEDIATION_DIRECTIVE, APP_SCENARIO: VERIZON_IOS_SCENARIO } = require('../services/verticals/verizon-ios');
const { APP_REMEDIATION_DIRECTIVE: MACTOOLS_IOS_REMEDIATION_DIRECTIVE, APP_SCENARIO: MACTOOLS_IOS_SCENARIO } = require('../services/verticals/mactools-ios');
const { APP_REMEDIATION_DIRECTIVE: CHAPTER_IOS_REMEDIATION_DIRECTIVE, APP_SCENARIO: CHAPTER_IOS_SCENARIO } = require('../services/verticals/chapter-ios');
const { APP_REMEDIATION_DIRECTIVE: DOCKWA_IOS_REMEDIATION_DIRECTIVE, APP_SCENARIO: DOCKWA_IOS_SCENARIO } = require('../services/verticals/dockwa-ios');
const { WEBHOOK_REMEDIATION_DIRECTIVE: IOS_DEMOS_REMEDIATION_DIRECTIVE } = require('../services/verticals/ios-demos');

const router = express.Router();

/**
 * Extract issue details from various Sentry webhook payload formats.
 *
 * Sentry sends different shapes depending on the source:
 *   1. Issue Alert webhooks (Sentry-Hook-Resource: event_alert)
 *      - action: "triggered", data.event, data.event.issue_url, data.triggered_rule
 *   2. Issue webhooks (Sentry-Hook-Resource: issue)
 *      - action: "created"/"resolved"/etc, data.issue with url, web_url, title, metadata
 *   3. Metric Alert webhooks
 *      - data.metric_alert
 *   4. Legacy webhook plugin (top-level fields)
 */
function extractAlertData(payload) {
  // 1. Issue Alert (action = "triggered", data.event present)
  if (payload.action === 'triggered' && payload.data && payload.data.event) {
    const event = payload.data.event;
    const issueId = event.issue_id || '';
    const tags = event.tags || [];

    return {
      issueTitle: event.title || 'Unknown error',
      issueUrl: event.web_url || event.url || (issueId ? `https://sentry.io/issues/${issueId}/` : ''),
      culprit: event.culprit || '',
      errorType: event.type || '',
      errorValue: event.metadata?.value || event.message || '',
      tags: Array.isArray(tags) ? tags : [],
      extra: event.extra || event.contexts || {},
      level: event.level || '',
      platform: event.platform || '',
      firstSeen: '',
      lastSeen: event.datetime || '',
      count: '',
      shortId: '',
      project: event.project || '',
      release: event.release?.version || event.release || '',
      environment: event.environment || '',
      triggeredRule: payload.data.triggered_rule || '',
    };
  }

  // 2. Issue webhook (data.issue present — from "issue" checkbox in integration)
  if (payload.data && payload.data.issue) {
    const issue = payload.data.issue;
    const event = payload.data.event || {};
    const tags = event.tags || issue.tags || [];

    return {
      issueTitle: issue.title || event.title || 'Unknown error',
      issueUrl: issue.web_url || issue.permalink || `https://sentry.io/issues/${issue.id}/`,
      culprit: issue.culprit || event.culprit || '',
      errorType: issue.type || issue.metadata?.type || event.type || '',
      errorValue: issue.metadata?.value || event.message || '',
      tags: Array.isArray(tags) ? tags : [],
      extra: event.extra || event.contexts || {},
      level: issue.level || event.level || '',
      platform: issue.platform || event.platform || '',
      firstSeen: issue.firstSeen || '',
      lastSeen: issue.lastSeen || '',
      count: issue.count || '',
      shortId: issue.shortId || '',
      project: issue.project?.slug || issue.project?.name || '',
      release: event.release?.version || (typeof event.release === 'string' ? event.release : ''),
      environment: event.environment || '',
      triggeredRule: '',
    };
  }

  // 3. Metric Alert (payload.data.metric_alert)
  if (payload.data && payload.data.metric_alert) {
    const alert = payload.data.metric_alert;
    return {
      issueTitle: alert.title || alert.alert_rule?.name || 'Metric alert triggered',
      issueUrl: '',
      culprit: '',
      errorType: 'MetricAlert',
      errorValue: `${alert.title} — status: ${alert.status}`,
      tags: [],
      extra: { description: alert.description || '' },
      level: 'error',
      platform: '',
      firstSeen: '',
      lastSeen: alert.date_triggered || '',
      count: '',
      shortId: '',
      project: '',
      release: '',
      environment: '',
      triggeredRule: alert.alert_rule?.name || '',
    };
  }

  // 4. Fallback: try to extract whatever is available
  return {
    issueTitle: payload.message || payload.title || payload.culprit || 'Sentry alert',
    issueUrl: payload.url || '',
    culprit: payload.culprit || '',
    errorType: payload.event?.type || payload.type || '',
    errorValue: payload.event?.message || payload.message || '',
    tags: payload.event?.tags || payload.tags || [],
    extra: payload.event?.extra || payload.event?.contexts || {},
    level: payload.level || payload.event?.level || '',
    platform: payload.platform || payload.event?.platform || '',
    firstSeen: '',
    lastSeen: payload.datetime || '',
    count: '',
    shortId: '',
    project: payload.project || payload.project_slug || '',
    release: payload.release || '',
    environment: payload.environment || '',
    triggeredRule: '',
  };
}

/**
 * SEV-1 synthetic probes tag the Sentry events they generate with
 * `synthetic_probe`. Those events are demo evidence for the incident-agent
 * flow, not new production errors, so they never spawn a Devin session.
 */
function isSyntheticProbeEvent(alertData) {
  return (alertData.tags || []).some((tag) => {
    if (Array.isArray(tag)) return tag[0] === 'synthetic_probe';
    if (tag && typeof tag === 'object') {
      return tag.key === 'synthetic_probe' || 'synthetic_probe' in tag;
    }
    return false;
  });
}

/**
 * Verticals that alert directly tag their Sentry events so the webhook
 * fallback does not raise a second alert or Devin session.
 */
// Verticals whose instant path already alerts; issue webhooks carry no event tags, so match on the culprit's module path.
const INSTANT_PATH_SLUGS = ['d44fc556', '291b5b4e', 'b539e9d4', 'gap/pdp', 'gap/web', 'gap/ios', 'gap/android', 'gapcore/', '1c2b9bcc', 'nordstrom-holiday/', 'nordstromholidaycore/', 'df12bf22', '99fb2e83', 'axa/car-quote', 'axa-car/', 'c4a1e9b7', 'bankmillennium/login', 'bank-millennium/', 'bf98154e', 'piba/passport', 'piba-passport/', 'b09e76ca', 'a4c19e72', 'acee28a2', 'e8947398', 'a7fb8819', '1d54e3b4', 'fe64010d', '02a5e918', '72e71918', 'f8555891', '5b7227b4', '315f52fe', 'westpac/ios', 'cba/ios', 'commbankcore', 'commbankapp/', 'nppaddressingregistry', 'commbiz/ios', 'commbizapp/', 'authoriserentitlementregistry', 'verizon/ios', 'mactools/ios', 'mactools-amp/', 'amdocs/nwm', 'amdocs-nwm/', 'amadeus/cytric', 'amadeus-cytric/', 'lloyds/wealth', 'lloyds-wealth/', 'chapter/ios', 'chapter-otc/', 'ios-demos/', 'gift-finder/ios', 'lpl/clientworks', '35c30158', '4da81799', 'statestreet-mch', 'ce04d113', 'e4282626', '5275ac3e', 'a693dab5', '9bfabd45', 'c28a3fe9', 'a75ccde9', 'b4c3a7fc', '0eda990f', '2eb494c7', '77560b41', 'a1066f3a', 'fe0957f8', '6f38d771', '64e85fcf', 'cb48a22d', 'eda0e2e5', 'e33c0578', '2589dca4', '1d7f8961', '50753c43', '7c6a6ef9/coverage', 'buildcoveragesummary', 'verticals/bac', 'verticals/banamex', 'verticals/d7c4a1b9', 'verticals.d7c4a1b9', '4157609f', 'e57f4315', 'bd631c20', '1182181f', '26af2083', '246706c4', '8c0320af', '0a6f5e56', 'a70e8270', 'adbe35bc', '4e150e99', '9fdcf315', '513ad458', '8d3527ab', '0b0875b5', '631ad31e', 'b2085c10', 'd21dc676', 'd3e3804d', 'b6f570dc', '918bb443', 'b19cd3b6', 'fd043af6', '37b90289', 'verticals/t1.js', 'verticals/bccr', '/api/bccr/', '311c628f', 'cd608144', 'ed1d21a0', '95d1a7d1', 'dc2379a5', 'f687d492', '2cd6eb18', 'd3827a8c', '7d5b6457', 'a5bf9cf3', '4875267e', 'd11df5bf', '50a88f70', '735e828f', '059b9215', 'f2f7c956', '096058b1', '8f970d35', '924f5ec9', '3c9e1f7a', '5ac6319f', 'f0c109ee', 'ceb3f931', '2ecabf0c', 'aa46c0f9', 'a1eccdb6', '29f8340a', 'ebde8c43', 'b1e1bd35', 'c45a2e16', '485ddc93', 'verticals/mms', '/api/mms/', 'b66a0397', 'd60dcff1', 'f6f7a1d9', '1b17e823', '4e90bb44', 'e1aeb83c', '532a696f', 'ralphlauren', '44169cd7', '62b9367b', 'verticals/webster', 'f7eb28ad', '3503d9e5', '3584cb79', '917c583a', 'f4af1ebf', '1bc0c714', '90ccfbb2', '2b43150a', 'f86cc1c6', 'af1dce4f', 'verticals/ratingsdirect', 'verticals.ratingsdirect', 'f2f40117', '87575bac', 'footlocker', '7eleven', 'ddb178db', '4dd0a997', '75d1ea37', '0875ddd9', '74f7816c', '78161f67', '19381609', 'e9838029', '947c7934', 'bce3b3d2', '03832d06', 'afd8d03a', '98cd161c', '85bedc75', '5d0fd49b', 'b17bf9db', '844f1b1f', '12ee3c2d', '7cef5900', 'a1c50ac4', '0f066b5c', '7019ea46', 'ea2d0dbc', '4ff94526', '7c9d826f', '6566fc71', '8d8c2937', 'ea99f141', '683629b3', 'cbe0ee4c', '4491bcfa', '0166f378', '128703d6', '53cfb2d5', 'e63d468c', 'c5d1587d', '1fc7edc2', '9dc8b009', '68fa505d', '4ea2d7f6', 'f3e617ec', '188f0cf2', '65ee9e8f', '2717ffdc', '954aa69c', '5e2f9a41', '73575564', '66fbd019', 'd0c97c25'];
INSTANT_PATH_SLUGS.push('70442bc5');
INSTANT_PATH_SLUGS.push('nourish/mobile', 'nourish-mobile');
INSTANT_PATH_SLUGS.push('c03fbe3d');
INSTANT_PATH_SLUGS.push('cfe13c8b');
INSTANT_PATH_SLUGS.push('6d7f6f98');
INSTANT_PATH_SLUGS.push('7c3e9a52');
INSTANT_PATH_SLUGS.push('59688140');
INSTANT_PATH_SLUGS.push('7137d615');
INSTANT_PATH_SLUGS.push('ea983805');
INSTANT_PATH_SLUGS.push('dockwa/ios', 'dockwa-boater/', 'dockwacore/');
INSTANT_PATH_SLUGS.push('43e4e1fb');
INSTANT_PATH_SLUGS.push('d9b0b2a0');
INSTANT_PATH_SLUGS.push('6f1c41ee');
INSTANT_PATH_SLUGS.push('a3c4e037');
INSTANT_PATH_SLUGS.push('725fa70a');
INSTANT_PATH_SLUGS.push('e3b71c5a');
INSTANT_PATH_SLUGS.push('4c0bd211');
INSTANT_PATH_SLUGS.push('a137e241');
INSTANT_PATH_SLUGS.push('568ac329');
INSTANT_PATH_SLUGS.push('cb10db31');
INSTANT_PATH_SLUGS.push('b1052435');
INSTANT_PATH_SLUGS.push('5e1aac13');
INSTANT_PATH_SLUGS.push('d31cb88e');
INSTANT_PATH_SLUGS.push('b4da80fe');
INSTANT_PATH_SLUGS.push('407cccea');
INSTANT_PATH_SLUGS.push('ea7a3763');
INSTANT_PATH_SLUGS.push('b72e02a4');
INSTANT_PATH_SLUGS.push('05567b1c');
INSTANT_PATH_SLUGS.push('184e6dd9');
INSTANT_PATH_SLUGS.push('8d4925c6');
INSTANT_PATH_SLUGS.push('282b829f');
// 6568bdd6 is latency-only: LATENCY_DIRECT_ALERT_ROUTES covers its breach titles,
// so it stays out of INSTANT_PATH_SLUGS to avoid suppressing non-latency errors.
// Verticals where only one code path alerts directly: every term must appear in the culprit.
const INSTANT_PATH_CULPRIT_SIGNATURES = [['86a0a4f9', 'buildactivation'], ['/api/86a0a4f9/savings-card'], ['4d820a2b'], ['nordstrom-gift-finder', 'reservationservice.reserve'], ['20c2fe38'], ['22ab3789'], ['verticals/2fbca1a9', 'reportlatencybreach']];

// Alert paths where the service already alerts directly (instant errors and
// latency-budget breaches); the webhook must not raise a second alert.
const DIRECT_ALERT_PATHS = ['instant', 'latency'];

// Latency-budget breaches alert directly; their issue webhooks carry no event
// tags, so match the LatencyBudgetExceeded title/type against these routes.
const LATENCY_DIRECT_ALERT_ROUTES = ['/api/d44fc556/', '/api/fd043af6/', '/api/37b90289/', '/api/8f970d35/', '/api/924f5ec9/', '/api/2ecabf0c/', '/api/b1e1bd35/', '/api/f6f7a1d9/', '/api/532a696f/', '/api/3c9e1f7a/', '/api/5ac6319f/', '/api/e9838029/', '/api/947c7934/', '/api/98cd161c/', '/api/85bedc75/', '/api/5d0fd49b/', '/api/0166f378/', '/api/53cfb2d5/', '/api/4ea2d7f6/', '/api/f3e617ec/', '/api/2fbca1a9/', '/api/65ee9e8f/', '/api/2717ffdc/', '/api/d0c97c25/'];
LATENCY_DIRECT_ALERT_ROUTES.push('/api/7c3e9a52/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/c1836281/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/7137d615/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/ea983805/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/02549888/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/6f1c41ee/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/568ac329/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/cb10db31/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/b4da80fe/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/4a59074c/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/6568bdd6/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/59688140/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/407cccea/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/074f3a26/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/24a0ff67/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/5d5c409f/');
// 53e94a18 is latency-only: LATENCY_DIRECT_ALERT_ROUTES covers its breach titles,
// so it stays out of INSTANT_PATH_SLUGS to avoid suppressing non-latency errors.
LATENCY_DIRECT_ALERT_ROUTES.push('/api/53e94a18/');
INSTANT_PATH_SLUGS.push('074f3a26');
INSTANT_PATH_SLUGS.push('24a0ff67');
INSTANT_PATH_SLUGS.push('5d5c409f');
INSTANT_PATH_SLUGS.push('198526c6');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/198526c6/');
INSTANT_PATH_SLUGS.push('c03f9a72');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/c03f9a72/');
INSTANT_PATH_SLUGS.push('9f10bf41');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/9f10bf41/');
INSTANT_PATH_SLUGS.push('f308f1c7');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/f308f1c7/');
INSTANT_PATH_SLUGS.push('a987117d');
INSTANT_PATH_SLUGS.push('32aec7cc');
INSTANT_PATH_SLUGS.push('eaee7436');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/a987117d/');
INSTANT_PATH_SLUGS.push('72c7e203');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/72c7e203/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/ralphlauren/');
LATENCY_DIRECT_ALERT_ROUTES.push('/api/e42aa844/');
INSTANT_PATH_SLUGS.push('e42aa844');

function isInstantPathEvent(alertData) {
  const isDirectAlertError = typeof alertData.issueTitle === 'string'
    && (/^\w*LatencyBudgetExceeded\b/.test(alertData.issueTitle)
      || /LatencyBudgetExceeded$/.test(alertData.errorType || ''))
    && LATENCY_DIRECT_ALERT_ROUTES.some((route) => alertData.issueTitle.includes(route));
  if (isDirectAlertError) return true;

  const hasInstantTag = (alertData.tags || []).some((tag) => {
    if (Array.isArray(tag)) return tag[0] === 'alert_path' && DIRECT_ALERT_PATHS.includes(tag[1]);
    if (tag && typeof tag === 'object') {
      return (tag.key === 'alert_path' && DIRECT_ALERT_PATHS.includes(tag.value))
        || ('alert_path' in tag && DIRECT_ALERT_PATHS.includes(tag.alert_path));
    }
    return false;
  });

  if (hasInstantTag) return true;
  if (typeof alertData.culprit !== 'string') return false;
  const culprit = alertData.culprit.toLowerCase();
  return INSTANT_PATH_SLUGS.some((slug) => culprit.includes(slug))
    || INSTANT_PATH_CULPRIT_SIGNATURES.some((terms) => terms.every((term) => culprit.includes(term)));
}

/**
 * Errors raised on the on-call demo slice (`/api/oncall/...` routes) belong to
 * the on-call incident flow — the responders are driven by the alert cards
 * posted to the on-call channels, never by the legacy Slack-alert/Devin
 * pipeline. The legacy verticals are untouched: their errors carry
 * `/api/<vertical>/...` routes and still flow through.
 */
function isOncallSliceEvent(alertData) {
  const tagValues = (alertData.tags || []).flatMap((tag) => {
    if (Array.isArray(tag)) return tag;
    if (tag && typeof tag === 'object') return Object.values(tag);
    return [tag];
  });
  // Payload shapes vary: the route tag is the primary signal, but issue-shaped
  // payloads may carry no event tags, leaving only culprit/title/url — those
  // reference the service module (oncall-verticals) rather than the route.
  return [alertData.culprit, alertData.issueTitle, alertData.issueUrl, ...tagValues].some(
    (value) => typeof value === 'string'
      && (value.toLowerCase().includes('/api/oncall/') || value.toLowerCase().includes('oncall-verticals')),
  );
}

function alertSearchableText(alertData) {
  const tagValues = (alertData.tags || []).flatMap((tag) => {
    if (Array.isArray(tag)) return tag;
    if (tag && typeof tag === 'object') return Object.values(tag);
    return [tag];
  });
  return [alertData.culprit, ...tagValues]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function applyUnicajaBranding(alertData) {
  const searchableText = alertSearchableText(alertData);

  if (
    searchableText.includes('customer-unicaja-digital-access')
    || searchableText.includes('unicaja')
  ) {
    return {
      ...alertData,
      customer: 'unicaja',
      verticalLabel: 'Unicaja Banca Digital',
      devinEmail: alertData.devinEmail,
      release: 'unicaja-banca-digital@1.0.0',
    };
  }

  return alertData;
}

// Sentry stamps every event with the deployment-wide identity of this app
// (`beforeSend` in app/telemetry/sentry.js, plus SENTRY_RELEASE / DD_SERVICE on
// the host). Customer-specific verticals send their own identity on the event,
// so overwrite the deployment-wide values with the vertical's own before the
// alert reaches the investigation prompt.
const CUSTOMER_ALERT_IDENTITY = {
  '4f645972': {
    customer: '4f645972',
    verticalLabel: 'Claims Estimate',
    service: 'customer-4f645972-claims',
    project: 'claims-portal',
    release: 'claims-portal@1.0.0',
    tagOverrides: {
      customer: 'claims-portal',
      service: 'customer-4f645972-claims',
      tenant: 'claims',
      scenario: 'claim-estimate',
    },
  },
  '6f43e66c': {
    customer: '6f43e66c',
    verticalLabel: 'Consumer Zelle Send',
    service: 'customer-6f43e66c-zelle-send',
    project: 'event-driven-devin',
    release: 'customer-6f43e66c-zelle-send@1.0.0',
    tagOverrides: {
      customer: '6f43e66c',
      service: 'customer-6f43e66c-zelle-send',
      route: '/api/6f43e66c/send',
      scenario: 'zelle-send',
    },
  },
  // Flutter customer portal (github.com/Custom-Devin-Demos/ge-customer-portal).
  // Its events arrive from the app's own Sentry project, not from this host,
  // and remediation lands in the Flutter repo — the directive names it.
  '5b992ae7': {
    customer: '5b992ae7',
    verticalLabel: 'GE Aerospace Customer Portal',
    service: 'customer-5b992ae7-portal',
    project: 'ge-customer-portal',
    release: 'ge-customer-portal@1.0.0',
    promptAppendix: PORTAL_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-5b992ae7-portal',
      service: 'customer-5b992ae7-portal',
      scenario: 'technical-inquiry',
    },
  },
  // Splash Sports Expo app (github.com/COG-GTM/splash-sports-mobile). Reports
  // arrive via /api/3aa9fa04/app/error; remediation lands in the mobile repo.
  '3aa9fa04': {
    customer: '3aa9fa04',
    verticalLabel: 'Splash Sports Mobile',
    service: 'customer-3aa9fa04-mobile',
    project: 'splash-sports-mobile',
    release: 'splash-sports-mobile@1.0.0',
    promptAppendix: APP_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-3aa9fa04-mobile',
      service: 'customer-3aa9fa04-mobile',
      scenario: 'nfl-primetime-entry',
    },
  },
  // Citi consumer banking Flutter app (github.com/Custom-Devin-Demos/
  // citi-banking-demo-app): Citi Online on desktop web, Citi Mobile on
  // Android/iOS. Reports arrive via /api/67f2a7ba/mobile/error; remediation
  // lands in the Flutter repo and is verified on all three surfaces.
  '67f2a7ba': {
    customer: '67f2a7ba',
    verticalLabel: 'Citi Mobile',
    service: 'customer-67f2a7ba-mobile',
    project: 'citi-mobile',
    release: 'citi-mobile@1.0.0',
    promptAppendix: CITI_MOBILE_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-67f2a7ba-mobile',
      service: 'customer-67f2a7ba-mobile',
      scenario: 'pay-citi-card',
    },
  },
  // Nordstrom shopping Flutter app (github.com/Custom-Devin-Demos/
  // nordstrom-shopping-demo-app): nordstrom.com on desktop web, the Nordstrom
  // app on Android/iOS. Reports arrive via /api/5b7227b4/mobile/error;
  // remediation lands in the Flutter repo and is verified on all three surfaces.
  '5b7227b4': {
    customer: '5b7227b4',
    verticalLabel: 'Nordstrom',
    service: 'customer-5b7227b4-mobile',
    project: 'nordstrom-shop',
    release: 'nordstrom-shop@1.0.0',
    promptAppendix: NORDSTROM_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-5b7227b4-mobile',
      service: 'customer-5b7227b4-mobile',
      scenario: 'add-to-bag-rewards',
    },
  },
  // ComEd My Account Flutter app (github.com/Custom-Devin-Demos/
  // exelon-utility-demo-app): comed.com My Account on desktop web, the ComEd
  // app on Android/iOS. Reports arrive via /api/d08b052d/mobile/error;
  // remediation lands in the Flutter repo and is verified on all three surfaces.
  'd08b052d': {
    customer: 'd08b052d',
    verticalLabel: 'ComEd',
    service: 'customer-d08b052d-mobile',
    project: 'comed-account',
    release: 'comed-account@1.0.0',
    promptAppendix: COMED_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-d08b052d-mobile',
      service: 'customer-d08b052d-mobile',
      scenario: 'report-outage-dispatch',
    },
  },
  // FPL My Account Flutter app (github.com/Custom-Devin-Demos/
  // fpl-my-account-demo-app): fpl.com My Account on desktop web, the FPL
  // Mobile App on Android/iOS. Reports arrive via /api/b425648c/mobile/error;
  // remediation lands in the Flutter repo and is verified on all three surfaces.
  'b425648c': {
    customer: 'b425648c',
    verticalLabel: 'FPL',
    service: 'customer-b425648c-mobile',
    project: 'fpl-my-account',
    release: 'fpl-my-account@1.0.0',
    promptAppendix: FPL_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-b425648c-mobile',
      service: 'customer-b425648c-mobile',
      scenario: 'outage-report-restoration',
    },
  },
  // BNY NEXEN custody platform (github.com/COG-GTM/bny): a Vite/React SPA
  // hosted at /9bfabd45/app. Reports arrive via /api/9bfabd45/error;
  // remediation lands in the NEXEN repo (frontend and its Java mirror).
  '9bfabd45': {
    customer: '9bfabd45',
    verticalLabel: 'BNY NEXEN',
    service: 'customer-9bfabd45-web',
    project: 'nexen-custody',
    release: 'nexen-custody@1.0.0',
    promptAppendix: NEXEN_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-9bfabd45-web',
      service: 'customer-9bfabd45-web',
      scenario: NEXEN_SCENARIO,
    },
  },
  'a75ccde9': {
    customer: 'a75ccde9',
    verticalLabel: 'FOX One',
    service: 'customer-a75ccde9-web',
    project: 'event-driven-devin',
    release: 'a75ccde9-web@1.0.0',
    promptAppendix: PLAN_PRICING_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'a75ccde9',
      service: 'customer-a75ccde9-web',
      scenario: PLAN_PRICING_SCENARIO,
    },
  },
  '59b1e508': {
    verticalLabel: 'Waste Collection Schedule Lookup',
    service: '59b1e508-api',
    project: 'event-driven-devin',
    release: '59b1e508@1.0.0',
    level: 'fatal',
    slackMemberId: 'U0BDHHQUM24',
    tagOverrides: {
      service: '59b1e508-api',
      scenario: 'schedule-lookup',
      severity: 'sev1',
    },
  },
  // NVIDIA GeForce NOW native SwiftUI app (github.com/Custom-Devin-Demos/
  // nvidia-geforce-now-demo-app), iOS only. Reports arrive via
  // /api/315f52fe/ios/error; remediation lands in the Swift repo and is
  // verified on the iOS simulator from a macOS session.
  '315f52fe': {
    customer: '315f52fe',
    verticalLabel: 'NVIDIA',
    service: 'customer-315f52fe-ios',
    project: 'geforce-now-ios',
    release: 'geforce-now-ios@1.0.0',
    promptAppendix: NVIDIA_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-315f52fe-ios',
      service: 'customer-315f52fe-ios',
      scenario: 'play-ultimate-rig-profile',
    },
  },
  // Westpac Mobile native SwiftUI app (github.com/COG-GTM/event-driven-ios),
  // iOS only. Reports arrive via /api/westpac/ios/error; remediation lands in
  // the Swift repo and is verified on the iOS simulator from a macOS session.
  'westpac-ios': {
    customer: 'westpac',
    verticalLabel: 'Westpac Mobile',
    service: 'customer-westpac-ios',
    project: 'westpac-mobile-ios',
    release: 'westpac-mobile-ios@1.0.0',
    promptAppendix: WESTPAC_IOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-westpac-ios',
      service: 'customer-westpac-ios',
      scenario: WESTPAC_IOS_SCENARIO,
    },
  },
  // CommBank app clients (github.com/COG-GTM/event-driven-ios): the Flutter app
  // (hosted at /commbankapp, also iOS) and the native SwiftUI app. Reports
  // arrive via /api/cba/ios/error; remediation lands in that repo and is
  // verified on the iOS simulator from a macOS session. Routed as customer cba
  // like the NetBank web vertical, with its own service identity.
  'cba-ios': {
    customer: 'cba',
    verticalLabel: 'CommBank app (Flutter web/iOS + native iOS)',
    service: 'customer-cba-ios',
    project: 'commbank-mobile-ios',
    release: 'commbank-mobile-ios@1.0.0',
    // The event's own release tells Flutter (commbank-app-flutter@*) from native
    // Swift apart; only fall back to the native release when Sentry sent none.
    keepEventRelease: true,
    promptAppendix: CBA_IOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-cba-ios',
      service: 'customer-cba-ios',
      scenario: CBA_IOS_SCENARIO,
    },
  },
  // CommBiz app (github.com/COG-GTM/event-driven-ios CommBizApp/): the Flutter
  // business-banking client hosted at /commbizapp, also iOS. Reports arrive via
  // /api/commbiz/ios/error; remediation lands in that repo and is verified on
  // the iOS simulator from a macOS session. Routed as customer cba with its own
  // service identity so it never claims the CommBank app's alerts.
  'commbiz-ios': {
    customer: 'cba',
    verticalLabel: 'CommBiz app (Flutter web/iOS)',
    service: 'customer-commbiz-ios',
    project: 'commbiz-mobile-ios',
    release: 'commbiz-app-flutter@1.0.0',
    keepEventRelease: true,
    promptAppendix: COMMBIZ_IOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-commbiz-ios',
      service: 'customer-commbiz-ios',
      scenario: COMMBIZ_IOS_SCENARIO,
    },
  },
  // My Verizon native SwiftUI app (github.com/COG-GTM/demo-verizon-ios), iOS
  // only. Reports arrive via /api/verizon/ios/error; remediation lands in the
  // Swift repo. Routed as customer 4e150e99 (Verizon) like the web vertical.
  'verizon-ios': {
    customer: '4e150e99',
    verticalLabel: 'My Verizon — iPhone 18 Preorder (iOS)',
    service: 'customer-verizon-ios',
    project: 'my-verizon-ios',
    release: 'my-verizon-ios@12.4.1',
    promptAppendix: VERIZON_IOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-verizon-ios',
      service: 'customer-verizon-ios',
      scenario: VERIZON_IOS_SCENARIO,
    },
  },
  // Mac Tools AMP native SwiftUI app (COG-GTM/event-driven-ios MacToolsCore/ +
  // MacToolsMobile/), iOS only. Reports arrive via /api/mactools/ios/error;
  // remediation lands in the Swift repo.
  'mactools-ios': {
    customer: 'ios-demos',
    verticalLabel: 'Mac Tools AMP — Weekly Payment (iOS)',
    service: 'customer-mactools-ios',
    project: 'mactools-amp-ios',
    release: 'mactools-amp-ios@3.2.0',
    promptAppendix: MACTOOLS_IOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-mactools-ios',
      service: 'customer-mactools-ios',
      scenario: MACTOOLS_IOS_SCENARIO,
    },
  },
  // Chapter OTC native SwiftUI app (COG-GTM/event-driven-ios ChapterCore/ +
  // ChapterMobile/), iOS only. Reports arrive via /api/chapter/ios/error;
  // remediation lands in the Swift repo.
  'chapter-ios': {
    customer: 'ios-demos',
    verticalLabel: 'Chapter OTC — Benefit Checkout (iOS)',
    service: 'customer-chapter-ios',
    project: 'chapter-otc-ios',
    release: 'chapter-otc-ios@2.4.0',
    promptAppendix: CHAPTER_IOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-chapter-ios',
      service: 'customer-chapter-ios',
      scenario: CHAPTER_IOS_SCENARIO,
    },
  },
  // Dockwa boater native SwiftUI app (COG-GTM/event-driven-ios DockwaCore/ +
  // DockwaMobile/), iOS only. Reports arrive via /api/dockwa/ios/error;
  // remediation lands in the Swift repo.
  'dockwa-ios': {
    customer: 'ios-demos',
    verticalLabel: 'Dockwa — Marina Booking (iOS)',
    service: 'customer-dockwa-ios',
    project: 'dockwa-boater-ios',
    release: 'dockwa-boater-ios@7.18.0',
    promptAppendix: DOCKWA_IOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-dockwa-ios',
      service: 'customer-dockwa-ios',
      scenario: DOCKWA_IOS_SCENARIO,
    },
  },
  'ios-demos': {
    customer: 'ios-demos',
    verticalLabel: 'iOS event-driven demos',
    service: 'customer-ios-demo',
    project: 'ios-event-demos',
    release: 'ios-demo@1.0.0',
    keepEventRelease: true,
    promptAppendix: IOS_DEMOS_REMEDIATION_DIRECTIVE,
    tagOverrides: {
      customer: 'customer-ios-demo',
      service: 'customer-ios-demo',
    },
  },
};

function tagKey(tag) {
  if (Array.isArray(tag)) return tag[0];
  if (tag && typeof tag === 'object') return tag.key;
  return undefined;
}

function applyCustomerIdentity(alertData) {
  const searchableText = alertSearchableText(alertData);
  // Match on the entry's full service identity (emitted in the service tag,
  // e.g. `customer-4f645972-claims`) so a bare or word-like slug can never
  // rewrite the identity of an unrelated customer's alert, and so two surfaces
  // of the same customer (e.g. `customer-5b992ae7-inquiry` on this host vs
  // `customer-5b992ae7-portal` in the Flutter app) never claim each other.
  const slug = Object.keys(CUSTOMER_ALERT_IDENTITY)
    .find((id) => searchableText.includes(CUSTOMER_ALERT_IDENTITY[id].service));

  if (!slug) return alertData;

  const { tagOverrides, keepEventRelease, ...fields } = CUSTOMER_ALERT_IDENTITY[slug];
  if (keepEventRelease && alertData.release) fields.release = alertData.release;
  const overridden = new Set(Object.keys(tagOverrides));
  // Sentry issue-alert webhooks deliver tags as [key, value] arrays while the
  // instant path uses { key, value } objects; normalize so overridden tags are
  // replaced (not duplicated) regardless of shape.
  const tags = (alertData.tags || [])
    .filter((tag) => !overridden.has(tagKey(tag)))
    .concat(Object.entries(tagOverrides).map(([key, value]) => ({ key, value })));

  return { ...alertData, ...fields, tags };
}

/**
 * POST /webhooks/sentry — Receive Sentry alert webhooks and create
 * a Devin session to investigate the error automatically.
 */
router.post('/webhooks/sentry', verifySentrySignature, async (req, res) => {
  const payload = req.body;

  // Sentry sends a POST with action: "verification" when first setting up.
  if (payload.action === 'verification') {
    logger.info('Sentry webhook verification request received');
    return res.json({ received: true, verification: true });
  }

  const action = payload.action || '';
  const hookResource = req.headers['sentry-hook-resource'] || 'unknown';

  logger.info('Sentry webhook received', {
    action,
    actor: payload.actor?.name || 'system',
    hookResource,
  });

  // Only create Devin sessions for actionable alert events.
  // Skip resolved/ignored/assigned/etc — those are status changes, not new errors.
  const actionableActions = ['triggered', 'created', 'critical', 'warning'];
  if (!actionableActions.includes(action)) {
    logger.info('Sentry webhook skipped — non-actionable action', { action, hookResource });
    return res.json({ received: true, skipped: true, reason: `action_${action}_not_actionable` });
  }

  try {
    const alertData = applyCustomerIdentity(applyUnicajaBranding(extractAlertData(payload)));

    if (isSyntheticProbeEvent(alertData)) {
      logger.info('Sentry webhook skipped — synthetic probe event', {
        issueTitle: alertData.issueTitle,
      });
      return res.json({ received: true, skipped: true, reason: 'synthetic_probe' });
    }

    if (isInstantPathEvent(alertData)) {
      logger.info('Sentry webhook skipped — already alerted by instant path', {
        issueTitle: alertData.issueTitle,
      });
      return res.json({ received: true, skipped: true, reason: 'instant_path' });
    }

    if (isOncallSliceEvent(alertData)) {
      logger.info('Sentry webhook skipped — on-call slice event', {
        issueTitle: alertData.issueTitle,
      });
      return res.json({ received: true, skipped: true, reason: 'oncall_slice' });
    }

    // If a devinUserId/devinOrgId was forwarded via query param (e.g. from the instant path),
    // attach it so the Devin session is created under the correct user/org.
    if (req.query.devinUserId) {
      alertData.devinUserId = req.query.devinUserId;
    }
    if (req.query.devinOrgId) {
      alertData.devinOrgId = req.query.devinOrgId;
    }
    if (req.query.devinEmail) {
      alertData.devinEmail = req.query.devinEmail;
    }

    const result = await createSessionAndAlert(alertData);

    if (!result) {
      return res.json({ received: true, skipped: true, reason: 'error' });
    }

    return res.json({
      received: true,
      devinSession: result,
    });
  } catch (error) {
    logger.error('Sentry webhook processing failed', {
      error: error.message,
    });

    return res.status(502).json({
      received: true,
      error: 'Failed to process webhook',
      details: error.message,
    });
  }
});

module.exports = router;
module.exports.applyCustomerIdentity = applyCustomerIdentity;
module.exports.isInstantPathEvent = isInstantPathEvent;
module.exports.extractAlertData = extractAlertData;
