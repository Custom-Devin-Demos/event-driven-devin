const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const CUSTOMER = 'b7e4a2c9';
const APP_SERVICE = 'customer-lloyds-wealth';
const APP_PROJECT = 'lloyds-wealth';
const APP_VERSION = '26.12.1';
const APP_SOURCE_PREFIX = 'lloyds-wealth/';
const APP_PLATFORMS = ['web', 'ios', 'android'];
const PLATFORM_LABELS = { web: 'web', ios: 'iOS', android: 'Android' };
const ERROR_PATH = '/api/lloyds/wealth/error';
const APP_SCENARIO = 'wealth-order-kid-disclosure';
const ERROR_CODE = 'LWM-ORD-4031';
const BACKEND_CODE = 'KID_ACKNOWLEDGEMENT_REQUIRED';
// Where the fix lands: the three akshaygalaiya-cmd demo repos (shared orders API + web, Android, iOS).
// The lead follows the lloyds-wealth-incident-fix skill kept in the backend repo.
const BACKEND_REPO = 'akshaygalaiya-cmd/demo_web_app';
const WEB_REPO = 'akshaygalaiya-cmd/demo_web_app';
const ANDROID_REPO = 'akshaygalaiya-cmd/demo_android';
const IOS_REPO = 'akshaygalaiya-cmd/demo_ios';
const SKILL_PATH = '.agents/skills/lloyds-wealth-incident-fix/SKILL.md';
const APP_CULPRIT = 'backend/kid-disclosure.js — check (403 KID_ACKNOWLEDGEMENT_REQUIRED not handled by the Lloyds Wealth clients)';
// The lead only diagnoses and delegates: the iOS child needs Xcode + the iOS Simulator (macOS),
// the Android child needs the Android SDK + emulator (Linux) and the web child needs Node + a browser (Linux).
const LLOYDS_SESSION_PLATFORM = process.env.LLOYDS_SESSION_PLATFORM === undefined
  ? 'linux'
  : process.env.LLOYDS_SESSION_PLATFORM;
const LLOYDS_SLACK_MEMBER_ID = process.env.LLOYDS_SLACK_MEMBER_ID || '';

const APP_REMEDIATION_DIRECTIVE = `*Repositories:* \`github.com/${BACKEND_REPO}\` (Node shared orders API + Lloyds Wealth mobile web, React/Vite), \`github.com/${ANDROID_REPO}\` (Kotlin / Jetpack Compose, \`LloydsWealthApp/\`) and \`github.com/${IOS_REPO}\` (Swift / SwiftUI, \`LloydsWealthApp/\` + \`LloydsWealthKit/\`)

This alert came from Lloyds Wealth, the business wealth app (synthetic demo estate, not Lloyds Banking Group or client data).
A company director opened *Home -> Ready to invest £25,000 -> Review order -> Confirm order* (LW Sustainable Global Equity Fund,
GB00LW000207, from BIA-20417) and saw "We couldn't place your order" with \`${ERROR_CODE}\`. The client posted a BUY order to the
shared orders API and received \`403 ${BACKEND_CODE}\` (backend request ID in this report).

You are the LEAD Devin. Run the skill *lloyds-wealth-incident-fix* (\`${SKILL_PATH}\` in \`${BACKEND_REPO}\`) end to end; it
overrides this session's playbook. Read \`AGENTS.md\`, \`docs/SHARED-BACKEND-DEMO.md\`, \`docs/UI-SPEC.md\` and
\`docs/QA-HANDOFF.md\` in that repo first. Do not clone, change or open PRs in \`COG-GTM/event-driven-devin\`,
\`COG-GTM/event-driven-ios\` or \`COG-GTM/android-demos\`, even though this hosted page lives there.
1. ROOT CAUSE IN THE BACKEND (\`${BACKEND_REPO}\`, isolated run, web opened with \`?reports=off\`): reproduce the order, find the
   release that introduced \`403 ${BACKEND_CODE}\` (orders API 26.12, \`backend/kid-disclosure.js\`, control CTL-WM-207 pre-trade KID
   disclosure: a KID-required fund may only be dealt after the client was shown the current KID version), capture the contract with
   \`npm run parity:contract\`. The control is right. Never roll it back, weaken it, lengthen token lifetimes or acknowledge server-side.
2. SHORT RCA to the user (3 sentences + the BEFORE/AFTER diagram), then
3. THREE child Devin sessions IN PARALLEL, one per client, each on its own machine, all pinned to the same backend SHA:
   - a *macOS* child for \`${IOS_REPO}\`: Xcode + iOS Simulator, \`swift test --package-path LloydsWealthKit\`, \`make test\`,
     \`make run\` (LLOYDS_API_BASE_URL=http://127.0.0.1:4010, LLOYDS_DISABLE_FAILURE_REPORTS=1).
   - a *Linux* child for \`${ANDROID_REPO}\`: Android SDK + emulator, \`./gradlew testDebugUnitTest assembleDebug\` (JDK 17),
     \`scripts/qa-android.sh\` then \`EXPECT=success scripts/qa-android.sh\` (API http://10.0.2.2:4010, reports disabled).
   - a *Linux* child for \`${WEB_REPO}\` (\`web/\` only, never \`backend/\`): \`npm test\`, \`npm run build:web\`,
     \`npm run qa:web -- --expect failure|success\`.
   Each child adds the *Before you invest* step (fund, KID document title and version, risk indicator, costs, an acknowledgement checkbox,
   *Confirm and invest* resubmitting the identical order with kidAcknowledgement { kidVersion, disclosureToken }, *Cancel* placing nothing,
   DISCLOSURE_TOKEN_INVALID shown inline with the fresh disclosure), renders *Order placed*, adds tests, keeps the client identity
   (\`${APP_SERVICE}\`, \`${APP_SOURCE_PREFIX}<web|ios|android>\`, \`POST ${ERROR_PATH}\`) unchanged, records BASE (red) then FIX (green)
   on its real browser / emulator / simulator and returns parity rows P1-P5.
4. PARITY REPORT (scenario x surface, SHAs, evidence) posted on all three PRs, then the clean HTML fix report (\`npm run report\`);
   Devin Review on each PR, owning child fixes findings. Then request human review and stop.
Never merge, deploy, fire incidents or post to Slack/Teams. The hosted page keeps the planted client behaviour so the demo can be re-run.

Reproduction safety: every failure report raises a real Slack alert and Devin session. Always open the hosted page and the web client
with \`?reports=off\` and run the native apps with reports disabled during QA.`;

function clip(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).slice(0, max);
}

function platformOf(body) {
  const source = body && typeof body.source === 'string' ? body.source : '';
  if (!source.startsWith(APP_SOURCE_PREFIX)) return '';
  const platform = source.slice(APP_SOURCE_PREFIX.length);
  return APP_PLATFORMS.includes(platform) ? platform : '';
}

// Only the KID disclosure rejection from the orders API is an incident entry point; other order
// failures are not part of this scenario.
function isAppReport(body) {
  return Boolean(platformOf(body)) && body.service === APP_SERVICE && body.backendCode === BACKEND_CODE;
}

function reportAppFailure(report) {
  const reference = uuidv4();
  const platform = platformOf(report) || 'unknown';
  const screen = clip(report.screen || 'review_order', 64);
  const action = clip(report.action || 'confirm_order', 64);
  const backendCode = clip(report.backendCode || BACKEND_CODE, 64);
  const backendRequestId = clip(report.backendRequestId || 'unknown', 64);
  const accountId = clip(report.accountId || 'unknown', 16);
  const isin = clip(report.isin || 'unknown', 12);
  const amountPence = Number.isInteger(report.amountPence) ? report.amountPence : null;
  const errorCode = clip(report.errorCode || ERROR_CODE, 32);
  const device = clip(report.device || (platform === 'web' ? 'web' : platform === 'ios' ? 'iPhone' : 'Android'), 64);
  const osVersion = clip(report.osVersion, 64);
  const appVersion = clip(report.appVersion || APP_VERSION, 32);
  const errorType = clip(report.errorType || 'OrderRejected', 128);
  const errorMessage = clip(report.errorMessage || `${ERROR_CODE}: wealth order rejected (${backendCode})`, 512);
  const stackTrace = clip(report.stackTrace, 4000);
  const release = clip(report.release || `lloyds-wealth-${platform}@${APP_VERSION}`, 64);
  const environment = clip(report.environment || process.env.DD_ENV || 'prod', 32);
  // Client names never leave the device; only account, fund and request identifiers are kept.
  const details = {
    platform, screen, action, backendCode, backendRequestId, accountId, isin, amountPence, errorCode, device, osVersion, appVersion,
    control: 'CTL-WM-207 pre-trade KID disclosure',
  };
  const tags = {
    route: ERROR_PATH,
    service: APP_SERVICE,
    customer: APP_SERVICE,
    platform,
    screen,
    action,
    backend_code: backendCode,
    error_code: errorCode,
    scenario: APP_SCENARIO,
    alert_path: 'instant',
  };

  incrementMetric('lloyds_wealth.order.failure', {
    route: ERROR_PATH, errorClass: errorType, platform, screen, action, backendCode,
  });

  logger.error('Lloyds Wealth client reported an order failure', {
    reference, service: APP_SERVICE, ...details, errorClass: errorType, error: errorMessage,
  });

  const error = new Error(errorMessage);
  error.name = errorType;
  error.stack = `${errorType}: ${errorMessage}\n    at OrderService.placeOrder (${APP_SOURCE_PREFIX}${platform}/${screen}/${action}:1:1)`;

  Sentry.withScope((scope) => {
    scope.setTransactionName(`${APP_SOURCE_PREFIX}${platform} ${screen} ${action}`);
    scope.addEventProcessor((event) => ({ ...event, release, environment }));
    Sentry.captureException(error, {
      tags,
      extra: {
        reference, release, environment, ...details, errorType, errorMessage, stackTrace,
      },
    });
  });

  const sessionPromise = Promise.resolve(createSessionAndAlert({
    issueTitle: `${errorType}: ${errorMessage} [backend requestId ${backendRequestId}]`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=${encodeURIComponent(`is:unresolved error_code:${errorCode}`)}`,
    culprit: APP_CULPRIT,
    errorType,
    errorValue: errorMessage,
    devinUserId: report.devinUserId || undefined,
    devinEmail: report.devinEmail,
    devinOrgId: report.devinOrgId || undefined,
    slackMemberId: report.devinEmail ? '' : LLOYDS_SLACK_MEMBER_ID,
    slackMemberIdFallback: LLOYDS_SLACK_MEMBER_ID,
    service: APP_SERVICE,
    verticalLabel: `Lloyds Wealth — Review order / KID disclosure (${PLATFORM_LABELS[platform] || 'web'})`,
    customer: CUSTOMER,
    project: APP_PROJECT,
    release,
    title: `[Lloyds Wealth] ${errorCode} Confirm order failed: orders API ${backendCode} (${platform})`,
    sessionPlatform: LLOYDS_SESSION_PLATFORM || undefined,
    repos: [BACKEND_REPO, ANDROID_REPO, IOS_REPO],
    promptAppendix: APP_REMEDIATION_DIRECTIVE,
    skipVulnerablePr: true,
    tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
    extra: {
      reference, ...details, stackTrace, reporterEmail: clip(report.devinEmail, 128),
    },
    level: 'error',
    firstSeen: '',
    lastSeen: new Date().toISOString(),
    count: '',
    shortId: '',
    environment,
    triggeredRule: '',
  })).catch((alertError) => {
    logger.error('Failed to create Devin session for Lloyds Wealth failure report', {
      error: alertError.message,
      reference,
    });
  });

  return { reference, sessionPromise };
}

module.exports = {
  CUSTOMER,
  APP_SERVICE,
  APP_PROJECT,
  APP_VERSION,
  APP_SOURCE_PREFIX,
  ERROR_PATH,
  APP_SCENARIO,
  APP_CULPRIT,
  ERROR_CODE,
  BACKEND_CODE,
  BACKEND_REPO,
  IOS_REPO,
  ANDROID_REPO,
  WEB_REPO,
  SKILL_PATH,
  LLOYDS_SESSION_PLATFORM,
  APP_REMEDIATION_DIRECTIVE,
  platformOf,
  isAppReport,
  reportAppFailure,
};
