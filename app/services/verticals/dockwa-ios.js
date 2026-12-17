const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { listOrgUsers, listEnterpriseAdmins } = require('../devin-api');
const { getCustomerConfig } = require('../../../config/customers');

const DOCKWA_SLACK_MEMBER_ID = process.env.DOCKWA_SLACK_MEMBER_ID || '';
const CUSTOMER = 'ios-demos';
const APP_SERVICE = 'customer-dockwa-ios';
const APP_PROJECT = 'dockwa-boater-ios';
const APP_RELEASE = 'dockwa-boater-ios@7.18.0';
const APP_SOURCE_PREFIX = 'dockwa-boater/';
const APP_REPO = 'github.com/COG-GTM/event-driven-ios';
const IOS_ERROR_PATH = '/api/dockwa/ios/error';
const APP_SCENARIO = 'labor-day-stay-season-last-night-unpriced';
const APP_CULPRIT = 'DockwaCore/Sources/DockwaCore/Booking.swift — BookingService.invoice(_:)';
const APP_SENTRY_ISSUE_QUERY = 'is:unresolved BookingError.noRateForNight';
const VERTICAL_LABEL = 'Dockwa — Marina Booking (iOS)';
const BOT_NAME = 'Dockwa Marina Uptime';
const DEFAULT_RESPONDER_BOT_ID = 'bot-8956e127a17c4ce6ac1cd3174fad7182';
const DEFAULT_RESPONDER_BOT_URL = 'https://devin-gtm.devinenterprise.com/org/devin-gtm/bots/8956e127a17c4ce6ac1cd3174fad7182';
// Fix sessions must drive the iOS Simulator, so place them on a macOS VM.
// Set DOCKWA_IOS_SESSION_PLATFORM to the org's macOS platform label (or '' for the org default).
const DOCKWA_IOS_SESSION_PLATFORM = process.env.DOCKWA_IOS_SESSION_PLATFORM === undefined
  ? 'macos'
  : process.env.DOCKWA_IOS_SESSION_PLATFORM;

const APP_REMEDIATION_DIRECTIVE = `*Repository to investigate and fix:* \`${APP_REPO}\` (Swift / SwiftUI, native iOS)

This is the Dockwa boater iOS app (dockwa.com marina reservations) in \`COG-GTM/event-driven-ios\`,
folders \`DockwaCore/\` and \`DockwaMobile/\`. Investigate and fix that Swift repository only: not this Node
repository, and not the other apps in it. Read its \`AGENTS.md\` and \`DockwaMobile/README.md\` first.

The failing path is the marina booking checkout (Explore -> Newport -> Brenton Cove Marina -> Book Now -> Confirm and pay):
- Client identity: \`${APP_SERVICE}\`, source prefix \`${APP_SOURCE_PREFIX}\`, report endpoint \`${IOS_ERROR_PATH}\`
- Crash site: \`${APP_CULPRIT}\` throws \`BookingError.noRateForNight\` (\`DW-RES-5021\`) while itemizing each night
- Rate lookup: \`RateSheet.season(for:)\` in \`DockwaCore/Sources/DockwaCore/Models.swift\` matches a night to a published season
- Seed: \`DockwaCore/Sources/DockwaCore/SeedData.swift\` — Brenton Cove Marina rate sheet \`BCM-2027\` publishes Peak as
  Jun 15 – Sep 5; boat Second Wind (43 ft, 50A) books Labor Day weekend, Fri Sep 3 – Mon Sep 6, 2027

Steps:
1. Confirm with \`uname -s\` and \`xcodebuild -version\`: on macOS, do all the work here and do not create child sessions; only if this session is not on macOS (for example a responder Bot), create one macOS child session for the simulator work. Reproduce on the iOS simulator with
   \`make run-dockwa\` (sets \`DOCKWA_DISABLE_FAILURE_REPORTS=1\` by default): Home -> Labor Day weekend in Newport -> Book Now ->
   Confirm and pay, and confirm \`DW-RES-5021\` for the night of 2027-09-05 on rate sheet \`BCM-2027\`. Record it.
2. Fix the root cause so every night the marina publishes in a season is priced at that season's rate; do not swallow the
   error, fall back to another season's rate, or change the seeded rates or dates.
3. Remove the \`XCTExpectFailure\` / skip wrapper from \`testSeededLaborDayStayConfirms\` in
   \`DockwaCore/Tests/DockwaCoreTests/BookingTests.swift\`, add a regression test for season boundaries, and verify with
   \`swift test --package-path DockwaCore\` and \`make test-dockwa\` / \`make ui-test-dockwa\`.
4. Keep the client identity (\`${APP_SERVICE}\`, \`${APP_SOURCE_PREFIX}ios\`, \`POST ${IOS_ERROR_PATH}\`)
   and the report payload shape unchanged. Re-run and record the simulator flow on the fix commit: the stay confirms at $799.50.
5. Open a **draft** PR against \`main\` of \`COG-GTM/event-driven-ios\` titled with a \`[DEMO — DO NOT MERGE]\` prefix, request Devin Review, post findings and the before/after recordings back to the Slack thread, and never merge it: the planted defect on \`main\` is kept for future demos.

Reproduction safety: every platform failure report raises a real Slack alert and pages the Dockwa responder Bot. Always
run the app with \`DOCKWA_DISABLE_FAILURE_REPORTS=1\` (\`make run-dockwa\` and the UI tests set it) unless the
alert chain is intentionally being exercised.`;

function responderBot() {
  const configured = process.env.DOCKWA_RESPONDER_BOT_ID;
  const id = configured === undefined ? DEFAULT_RESPONDER_BOT_ID : configured.trim();
  if (!/^bot-[0-9a-f]{32}$/.test(id)) return null;
  return {
    id,
    url: process.env.DOCKWA_RESPONDER_BOT_URL || (id === DEFAULT_RESPONDER_BOT_ID ? DEFAULT_RESPONDER_BOT_URL : null),
    intro: `:rotating_light: On-call page for the ${BOT_NAME} Bot. Boaters can't confirm marina reservations in the Dockwa iOS app, and this incident is yours. Post severity in the Slack thread, run the work described below (one macOS child session for the iOS Simulator), track it to the end, and reject incomplete evidence. If the same incident pages you again it joins this response; do not dispatch a second child.`,
  };
}

function clip(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).slice(0, max);
}

function isAppSource(body) {
  const source = body && typeof body.source === 'string' ? body.source : '';
  return source.startsWith(APP_SOURCE_PREFIX);
}

function isAppReport(body) {
  return isAppSource(body) && body.service === APP_SERVICE;
}

async function resolveUserIdByEmail(email, orgId) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized || !orgId) return '';
  try {
    const { apiKey } = getCustomerConfig(CUSTOMER);
    const auth = apiKey ? { apiKey } : {};
    const members = await listOrgUsers(orgId, auth);
    const member = members.find((user) => (user.email || '').toLowerCase() === normalized);
    if (member) return member.user_id;
    const admins = await listEnterpriseAdmins(auth);
    const admin = admins.find((user) => (user.email || '').toLowerCase() === normalized);
    if (admin) return admin.user_id;
    logger.warn('Dockwa iOS reporter email not found in org', { orgId });
  } catch (error) {
    logger.warn('Dockwa iOS reporter lookup failed', { error: error.message, orgId });
  }
  return '';
}

function reportAppFailure(report) {
  const reference = uuidv4();
  const platform = clip(report.platform || 'ios', 32);
  const screen = clip(report.screen || 'booking_review', 64);
  const action = clip(report.action || 'confirm_and_pay', 64);
  const boaterId = clip(report.boaterId || 'unknown', 32);
  const marinaId = clip(report.marinaId || 'unknown', 64);
  const marinaName = clip(report.marinaName || 'unknown', 128);
  const regionId = clip(report.regionId, 64);
  const spaceType = clip(report.spaceType || 'unknown', 16);
  const arrival = clip(report.arrival || 'unknown', 10);
  const departure = clip(report.departure || 'unknown', 10);
  const nights = clip(report.nights || 'unknown', 4);
  const boatLength = clip(report.boatLength || 'unknown', 8);
  const shorePower = clip(report.shorePower, 8);
  const rateSheetId = clip(report.rateSheetId || 'unknown', 32);
  const failedNight = clip(report.failedNight, 10);
  const estimatedTotal = clip(report.estimatedTotal || 'unknown', 32);
  const errorCode = clip(report.errorCode || 'unknown', 32);
  const device = clip(report.device || 'iPhone', 64);
  const osVersion = clip(report.osVersion, 64);
  const appVersion = clip(report.appVersion, 32);
  const errorType = clip(report.errorType || 'Error', 128);
  const errorMessage = clip(report.errorMessage || 'Marina booking failed', 512);
  const stackTrace = clip(report.stackTrace, 4000);
  const release = clip(report.release || APP_RELEASE, 64);
  const environment = clip(report.environment || process.env.DD_ENV || 'prod', 32);
  const details = {
    platform,
    screen,
    action,
    boaterId,
    marinaId,
    marinaName,
    regionId,
    spaceType,
    arrival,
    departure,
    nights,
    boatLength,
    shorePower,
    rateSheetId,
    failedNight,
    estimatedTotal,
    errorCode,
    device,
    osVersion,
    appVersion,
  };
  const tags = {
    route: IOS_ERROR_PATH,
    service: APP_SERVICE,
    customer: APP_SERVICE,
    platform,
    screen,
    action,
    marina_id: marinaId,
    rate_sheet_id: rateSheetId,
    failed_night: failedNight,
    error_code: errorCode,
    scenario: APP_SCENARIO,
    alert_path: 'instant',
  };

  incrementMetric('booking.ios.failure', {
    route: IOS_ERROR_PATH,
    errorClass: errorType,
    platform,
    screen,
    action,
    marinaId,
  });

  logger.error('Dockwa iOS app reported a failure', {
    reference,
    service: APP_SERVICE,
    ...details,
    errorClass: errorType,
    error: errorMessage,
  });

  const error = new Error(errorMessage);
  error.name = errorType;
  if (stackTrace) error.stack = `${errorType}: ${errorMessage}\n${stackTrace}`;

  Sentry.withScope((scope) => {
    scope.setTransactionName(`POST ${IOS_ERROR_PATH}`);
    // Label the event with the native app's release/environment rather than this host's.
    scope.addEventProcessor((event) => ({ ...event, release, environment }));
    Sentry.captureException(error, {
      tags,
      extra: { reference, release, environment, ...details },
    });
  });

  const lookupOrgId = report.devinOrgId || getCustomerConfig(CUSTOMER).devinOrgId || process.env.DEVIN_ORG_ID || '';
  const raiseAlert = (devinUserId) => createSessionAndAlert({
    issueTitle: `${errorType}: ${errorMessage}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${APP_PROJECT}&query=${encodeURIComponent(APP_SENTRY_ISSUE_QUERY)}`,
    culprit: `${APP_SOURCE_PREFIX}${platform} ${screen} ${action}`,
    errorType,
    errorValue: errorMessage,
    devinUserId,
    devinEmail: report.devinEmail,
    devinOrgId: lookupOrgId || undefined,
    slackMemberId: report.devinEmail ? '' : DOCKWA_SLACK_MEMBER_ID,
    slackMemberIdFallback: DOCKWA_SLACK_MEMBER_ID,
    service: APP_SERVICE,
    title: `[${BOT_NAME}] Dockwa iOS booking failed at ${marinaName}`,
    verticalLabel: VERTICAL_LABEL,
    customer: CUSTOMER,
    project: APP_PROJECT,
    release,
    sessionPlatform: DOCKWA_IOS_SESSION_PLATFORM || undefined,
    responderBot: responderBot(),
    skipVulnerablePr: true,
    promptAppendix: APP_REMEDIATION_DIRECTIVE,
    tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
    extra: {
      reference,
      ...details,
      stackTrace,
      reporterEmail: clip(report.devinEmail, 128),
    },
    level: 'error',
    firstSeen: '',
    lastSeen: new Date().toISOString(),
    count: '',
    shortId: '',
    environment,
    triggeredRule: '',
  });

  const needsLookup = !report.devinUserId && report.devinEmail && lookupOrgId;
  const sessionPromise = (needsLookup
    ? resolveUserIdByEmail(report.devinEmail, lookupOrgId)
      .then((userId) => raiseAlert(userId || undefined))
    : raiseAlert(report.devinUserId)
  ).catch((alertError) => {
    logger.error('Failed to create Devin session for Dockwa iOS failure report', {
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
  APP_RELEASE,
  APP_SOURCE_PREFIX,
  APP_REPO,
  IOS_ERROR_PATH,
  APP_SCENARIO,
  APP_CULPRIT,
  VERTICAL_LABEL,
  BOT_NAME,
  DEFAULT_RESPONDER_BOT_ID,
  DOCKWA_IOS_SESSION_PLATFORM,
  APP_REMEDIATION_DIRECTIVE,
  responderBot,
  isAppSource,
  isAppReport,
  reportAppFailure,
  resolveUserIdByEmail,
};
