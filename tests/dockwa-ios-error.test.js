jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ triggered: false })),
}));

jest.mock('../app/services/devin-api', () => ({
  listOrgUsers: jest.fn(() => Promise.resolve([])),
  listEnterpriseAdmins: jest.fn(() => Promise.resolve([])),
}));

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: {
    captureException: jest.fn(),
    withScope: jest.fn((callback) => {
      const scope = { setTransactionName: jest.fn(), addEventProcessor: jest.fn() };
      callback(scope);
      return scope;
    }),
  },
  initSentry: jest.fn(),
}));

jest.mock('../app/telemetry/datadog', () => ({
  incrementMetric: jest.fn(),
  recordTiming: jest.fn(),
}));

const express = require('express');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { listOrgUsers, listEnterpriseAdmins } = require('../app/services/devin-api');
const { Sentry } = require('../app/telemetry/sentry');
const { incrementMetric } = require('../app/telemetry/datadog');
const {
  APP_CULPRIT,
  APP_PROJECT,
  APP_REMEDIATION_DIRECTIVE,
  APP_RELEASE,
  APP_REPO,
  APP_SCENARIO,
  APP_SERVICE,
  APP_SOURCE_PREFIX,
  IOS_ERROR_PATH,
  DOCKWA_IOS_SESSION_PLATFORM,
  DEFAULT_RESPONDER_BOT_ID,
  VERTICAL_LABEL,
  isAppReport,
  responderBot,
  reportAppFailure,
  resolveUserIdByEmail,
} = require('../app/services/verticals/dockwa-ios');
const router = require('../app/routes/verticals/dockwa-ios');
const {
  applyCustomerIdentity,
  extractAlertData,
  isInstantPathEvent,
} = require('../app/routes/sentry-webhook');

const ORG_ID = 'org_69IXJFLrljx8zSAw';

const APP_REPORT = {
  source: `${APP_SOURCE_PREFIX}ios`,
  service: APP_SERVICE,
  release: APP_RELEASE,
  environment: 'prod',
  platform: 'ios',
  screen: 'booking_review',
  action: 'confirm_and_pay',
  boaterId: 'BTR-208114',
  marinaId: 'brenton-cove-marina',
  marinaName: 'Brenton Cove Marina',
  regionId: 'newport',
  spaceType: 'dock',
  arrival: '2027-09-03',
  departure: '2027-09-06',
  nights: '3',
  boatLength: '43',
  shorePower: '50A',
  rateSheetId: 'BCM-2027',
  failedNight: '2027-09-05',
  estimatedTotal: '799.5',
  device: 'iPhone 17 (Simulator)',
  osVersion: 'iOS 26.0',
  appVersion: '7.18.0',
  errorType: 'BookingError.noRateForNight',
  errorCode: 'DW-RES-5021',
  errorMessage: 'No dockage rate for night of 2027-09-05 at brenton-cove-marina (rate sheet BCM-2027)',
  stackTrace: [
    'BookingService.invoice(_:) (DockwaCore/Sources/DockwaCore/Booking.swift:118)',
    'DWAppModel.confirmAndPay() (DockwaMobile/DockwaMobileApp.swift:171)',
  ].join('\n'),
  devinUserId: '',
  devinEmail: 'ian.hodge@cognition.ai',
  devinOrgId: ORG_ID,
};

async function postJson(server, path, body) {
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers.entries()),
    body: await response.json(),
  };
}

describe('Dockwa iOS booking failure report', () => {
  let server;

  beforeAll((done) => {
    const app = express();
    app.use(express.json());
    app.use(router);
    server = app.listen(0, done);
  });

  afterAll((done) => {
    server.close(done);
  });

  beforeEach(() => {
    createSessionAndAlert.mockClear();
    Sentry.captureException.mockClear();
    Sentry.withScope.mockClear();
    incrementMetric.mockClear();
    listOrgUsers.mockReset();
    listOrgUsers.mockResolvedValue([]);
    listEnterpriseAdmins.mockReset();
    listEnterpriseAdmins.mockResolvedValue([]);
  });

  test('accepts a valid app report with client-forwarded identity', async () => {
    const { status, body } = await postJson(server, IOS_ERROR_PATH, APP_REPORT);

    expect(status).toBe(202);
    expect(body).toMatchObject({
      received: true,
      status: 'accepted',
      service: APP_SERVICE,
      sessionRequested: true,
    });
    expect(body.reference).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.receivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    await new Promise((resolve) => { setImmediate(resolve); });
    const alertData = createSessionAndAlert.mock.calls[0][0];
    expect(alertData).toMatchObject({
      customer: 'ios-demos',
      service: APP_SERVICE,
      verticalLabel: VERTICAL_LABEL,
      project: APP_PROJECT,
      release: APP_RELEASE,
      issueTitle: `${APP_REPORT.errorType}: ${APP_REPORT.errorMessage}`,
      culprit: 'dockwa-boater/ios booking_review confirm_and_pay',
      devinOrgId: ORG_ID,
      devinEmail: APP_REPORT.devinEmail,
      slackMemberId: '',
      sessionPlatform: DOCKWA_IOS_SESSION_PLATFORM || undefined,
      promptAppendix: APP_REMEDIATION_DIRECTIVE,
    });
    expect(alertData.slackChannelId).toBeUndefined();
    expect(alertData.tags).toEqual(expect.arrayContaining([
      { key: 'route', value: IOS_ERROR_PATH },
      { key: 'service', value: APP_SERVICE },
      { key: 'customer', value: APP_SERVICE },
      { key: 'marina_id', value: 'brenton-cove-marina' },
      { key: 'rate_sheet_id', value: 'BCM-2027' },
      { key: 'failed_night', value: '2027-09-05' },
      { key: 'error_code', value: 'DW-RES-5021' },
      { key: 'scenario', value: APP_SCENARIO },
      { key: 'alert_path', value: 'instant' },
    ]));
    expect(alertData.extra).toMatchObject({
      boaterId: 'BTR-208114',
      marinaId: 'brenton-cove-marina',
      marinaName: 'Brenton Cove Marina',
      arrival: '2027-09-03',
      departure: '2027-09-06',
      nights: '3',
      rateSheetId: 'BCM-2027',
      failedNight: '2027-09-05',
      estimatedTotal: '799.5',
      errorCode: 'DW-RES-5021',
      reporterEmail: APP_REPORT.devinEmail,
    });
    expect(incrementMetric).toHaveBeenCalledWith('booking.ios.failure', expect.objectContaining({
      route: IOS_ERROR_PATH,
      errorClass: APP_REPORT.errorType,
      marinaId: 'brenton-cove-marina',
    }));
  });

  test('captures the app error with the instant-path transaction and tags', () => {
    reportAppFailure(APP_REPORT);

    expect(Sentry.withScope).toHaveBeenCalledTimes(1);
    const scope = Sentry.withScope.mock.results[0].value;
    expect(scope.setTransactionName).toHaveBeenCalledWith(`POST ${IOS_ERROR_PATH}`);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    const [error, context] = Sentry.captureException.mock.calls[0];

    expect(error.name).toBe(APP_REPORT.errorType);
    expect(error.message).toBe(APP_REPORT.errorMessage);
    expect(context.tags).toMatchObject({
      route: IOS_ERROR_PATH,
      service: APP_SERVICE,
      customer: APP_SERVICE,
      marina_id: 'brenton-cove-marina',
      scenario: APP_SCENARIO,
      alert_path: 'instant',
    });
    const processor = scope.addEventProcessor.mock.calls[0][0];
    expect(processor({ release: 'host@1.0.0', environment: 'staging', message: 'x' })).toEqual({
      release: APP_RELEASE,
      environment: 'prod',
      message: 'x',
    });
    expect(context.extra).toMatchObject({
      marinaId: 'brenton-cove-marina',
      failedNight: '2027-09-05',
    });
  });

  test('clips oversized strings before they reach Sentry and the alert', async () => {
    await reportAppFailure({
      ...APP_REPORT,
      errorMessage: 'x'.repeat(600),
      stackTrace: 'y'.repeat(5000),
      marinaName: 'z'.repeat(600),
    }).sessionPromise;

    const alertData = createSessionAndAlert.mock.calls[0][0];
    expect(alertData.sessionPlatform).toBe(DOCKWA_IOS_SESSION_PLATFORM || undefined);
    expect(alertData.errorValue).toHaveLength(512);
    expect(alertData.extra.stackTrace).toHaveLength(4000);
    expect(alertData.extra.marinaName).toHaveLength(128);
  });

  test('falls back to the configured Slack member when no email is forwarded', async () => {
    const report = { ...APP_REPORT };
    delete report.devinEmail;

    await reportAppFailure(report).sessionPromise;

    const alertData = createSessionAndAlert.mock.calls[0][0];
    expect(alertData.sessionPlatform).toBe(DOCKWA_IOS_SESSION_PLATFORM || undefined);
    expect(alertData.devinUserId).toBe(report.devinUserId);
    expect(alertData.devinOrgId).toBe(report.devinOrgId);
    expect(alertData.devinEmail).toBeUndefined();
    expect(alertData.slackMemberId).toBe(process.env.DOCKWA_SLACK_MEMBER_ID || '');
    expect(alertData.slackMemberIdFallback).toBe(process.env.DOCKWA_SLACK_MEMBER_ID || '');
  });

  test('creates the session as the reporter resolved from devinEmail', async () => {
    listOrgUsers.mockResolvedValue([
      { user_id: 'user-other', email: 'someone@cognition.ai' },
      { user_id: 'user-ian', email: 'Ian.Hodge@cognition.ai' },
    ]);

    await reportAppFailure(APP_REPORT).sessionPromise;

    expect(listOrgUsers).toHaveBeenCalledWith(ORG_ID, expect.any(Object));
    expect(createSessionAndAlert.mock.calls[0][0].devinUserId).toBe('user-ian');
    expect(createSessionAndAlert.mock.calls[0][0].sessionPlatform).toBe(DOCKWA_IOS_SESSION_PLATFORM || undefined);
  });

  test('falls back to enterprise admins, then to the customer default user', async () => {
    listEnterpriseAdmins.mockResolvedValueOnce([{ user_id: 'user-admin', email: APP_REPORT.devinEmail }]);
    await reportAppFailure(APP_REPORT).sessionPromise;
    expect(createSessionAndAlert.mock.calls[0][0].devinUserId).toBe('user-admin');
    expect(createSessionAndAlert.mock.calls[0][0].sessionPlatform).toBe(DOCKWA_IOS_SESSION_PLATFORM || undefined);

    await reportAppFailure(APP_REPORT).sessionPromise;
    expect(createSessionAndAlert.mock.calls[1][0].devinUserId).toBeUndefined();
    expect(createSessionAndAlert.mock.calls[1][0].sessionPlatform).toBe(DOCKWA_IOS_SESSION_PLATFORM || undefined);
  });

  test('uses a forwarded devinUserId without looking up the email', async () => {
    await reportAppFailure({ ...APP_REPORT, devinUserId: 'user-explicit' }).sessionPromise;

    expect(listOrgUsers).not.toHaveBeenCalled();
    expect(createSessionAndAlert.mock.calls[0][0].devinUserId).toBe('user-explicit');
    expect(createSessionAndAlert.mock.calls[0][0].sessionPlatform).toBe(DOCKWA_IOS_SESSION_PLATFORM || undefined);
  });

  test('resolveUserIdByEmail returns empty on missing input or lookup failure', async () => {
    expect(await resolveUserIdByEmail('', ORG_ID)).toBe('');
    expect(await resolveUserIdByEmail(APP_REPORT.devinEmail, '')).toBe('');
    listOrgUsers.mockRejectedValueOnce(new Error('boom'));
    expect(await resolveUserIdByEmail(APP_REPORT.devinEmail, ORG_ID)).toBe('');
  });

  test('isAppReport requires both the Dockwa source prefix and service', () => {
    expect(isAppReport(APP_REPORT)).toBe(true);
    expect(isAppReport({ ...APP_REPORT, source: 'dockwa-boater/android' })).toBe(true);
    expect(isAppReport({ ...APP_REPORT, source: 'westpac-mobile/ios' })).toBe(false);
    expect(isAppReport({ ...APP_REPORT, service: 'customer-dockwa-web' })).toBe(false);
    expect(isAppReport({})).toBe(false);
    expect(isAppReport(null)).toBe(false);
  });

  test('rejects foreign, missing, and wrong-service reports without alerting', async () => {
    for (const report of [
      { ...APP_REPORT, source: 'other-app/ios' },
      { ...APP_REPORT, service: 'customer-dockwa-web' },
      {},
    ]) {
      const { status, body } = await postJson(server, IOS_ERROR_PATH, report);
      expect(status).toBe(400);
      expect(body).toMatchObject({ received: false, status: 'rejected' });
    }
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('sends no CORS headers, so browsers on other origins cannot post reports', async () => {
    const { port } = server.address();
    const preflight = await fetch(`http://127.0.0.1:${port}${IOS_ERROR_PATH}`, {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();

    const { status, headers } = await postJson(server, IOS_ERROR_PATH, {});
    expect(status).toBe(400);
    expect(headers['access-control-allow-origin']).toBeUndefined();
  });

  test('throttles accepted reports after the per-route cap', async () => {
    const { reserveReportSlot } = require('../app/routes/verticals/dockwa-ios');
    const now = Date.now();
    while (reserveReportSlot(now)) { /* fill the window */ }

    const { status, headers, body } = await postJson(server, IOS_ERROR_PATH, APP_REPORT);
    expect(status).toBe(429);
    expect(Number(headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(headers['retry-after'])).toBeLessThanOrEqual(600);
    expect(body).toMatchObject({ received: false, status: 'throttled' });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(reserveReportSlot(now + 11 * 60 * 1000)).toBe(true);
  });

  test('Retry-After counts down to when the oldest slot frees', () => {
    const { reserveReportSlot, retryAfterSeconds } = require('../app/routes/verticals/dockwa-ios');
    const start = Date.now() + 60 * 60 * 1000;
    while (reserveReportSlot(start)) { /* fill a fresh window */ }
    expect(retryAfterSeconds(start)).toBe(600);
    expect(retryAfterSeconds(start + 599 * 1000)).toBe(1);
    expect(retryAfterSeconds(start + 599.5 * 1000)).toBe(1);
  });

  test('applies the dockwa-ios identity to webhook alerts carrying the iOS service', () => {
    const appAlert = applyCustomerIdentity({
      issueTitle: APP_REPORT.errorMessage,
      culprit: `POST ${IOS_ERROR_PATH}`,
      tags: [['service', APP_SERVICE]],
    });
    expect(appAlert).toMatchObject({
      customer: 'ios-demos',
      verticalLabel: VERTICAL_LABEL,
      service: APP_SERVICE,
      project: APP_PROJECT,
      release: APP_RELEASE,
      promptAppendix: APP_REMEDIATION_DIRECTIVE,
    });
    expect(appAlert.slackChannelId).toBeUndefined();
    expect(appAlert.tags).toEqual(expect.arrayContaining([
      { key: 'customer', value: APP_SERVICE },
      { key: 'service', value: APP_SERVICE },
      { key: 'scenario', value: APP_SCENARIO },
    ]));

    const webAlert = applyCustomerIdentity({
      issueTitle: 'TypeError: renderCart',
      culprit: 'app/services/verticals/4e150e99.js — renderCart',
      tags: [['service', 'customer-dockwa-web']],
    });
    expect(webAlert.service).toBeUndefined();
    expect(webAlert.promptAppendix).toBeUndefined();
  });

  test('recognizes the iOS instant path from transaction culprit and tag', () => {
    expect(isInstantPathEvent({
      issueTitle: APP_REPORT.errorMessage,
      culprit: `POST ${IOS_ERROR_PATH}`,
      tags: [],
    })).toBe(true);
    expect(isInstantPathEvent({
      issueTitle: APP_REPORT.errorMessage,
      culprit: APP_CULPRIT,
      tags: [['service', APP_SERVICE], ['alert_path', 'instant']],
    })).toBe(true);

    const alertData = extractAlertData({
      action: 'created',
      data: {
        issue: {
          id: 'dockwa-ios-1',
          title: APP_REPORT.errorMessage,
          culprit: `POST ${IOS_ERROR_PATH}`,
          metadata: {
            type: APP_REPORT.errorType,
            value: APP_REPORT.errorMessage,
          },
        },
      },
      expect(isInstantPathEvent({ issueTitle: APP_REPORT.errorMessage, culprit: 'DockwaCore/Sources/DockwaCore/Booking.swift in BookingService.invoice(_:)', tags: [] })).toBe(true);
  });
    expect(alertData.tags).toEqual([]);
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test('directive names the external Swift repo and reporting-off reproduction', () => {
    expect(APP_REPO).toBe('github.com/COG-GTM/event-driven-ios');
    expect(APP_REMEDIATION_DIRECTIVE).toContain(APP_REPO);
    expect(APP_REMEDIATION_DIRECTIVE).toContain('Booking.swift');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('RateSheet.season(for:)');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('SeedData.swift');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('BCM-2027');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('BookingError.noRateForNight');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('DW-RES-5021');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('swift test --package-path DockwaCore');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('DOCKWA_DISABLE_FAILURE_REPORTS=1');
    expect(APP_REMEDIATION_DIRECTIVE).not.toContain('4e150e99.js —');
  });

  test('directive keeps the work on macOS and never merges the demo fix PR', () => {
    expect(APP_REMEDIATION_DIRECTIVE).toContain('do not create child sessions');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('uname -s');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('only if this session is not on macOS');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('DO NOT MERGE');
  });

  test('DOCKWA_IOS_SESSION_PLATFORM defaults to macos when unset', () => {
    const original = process.env.DOCKWA_IOS_SESSION_PLATFORM;
    let value;
    try {
      delete process.env.DOCKWA_IOS_SESSION_PLATFORM;
      jest.isolateModules(() => {
        ({ DOCKWA_IOS_SESSION_PLATFORM: value } = require('../app/services/verticals/dockwa-ios'));
      });
      expect(value).toBe('macos');
    } finally {
      if (original === undefined) delete process.env.DOCKWA_IOS_SESSION_PLATFORM;
      else process.env.DOCKWA_IOS_SESSION_PLATFORM = original;
    }
  });

  test('uses the org default when DOCKWA_IOS_SESSION_PLATFORM is empty', async () => {
    const original = process.env.DOCKWA_IOS_SESSION_PLATFORM;
    let isolatedReportAppFailure;
    let isolatedCreateSessionAndAlert;
    try {
      process.env.DOCKWA_IOS_SESSION_PLATFORM = '';
      jest.isolateModules(() => {
        ({ createSessionAndAlert: isolatedCreateSessionAndAlert } = require('../app/services/devin-session'));
        ({ reportAppFailure: isolatedReportAppFailure } = require('../app/services/verticals/dockwa-ios'));
      });

      await isolatedReportAppFailure(APP_REPORT).sessionPromise;
      expect(isolatedCreateSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({
        sessionPlatform: undefined,
      }));
    } finally {
      if (original === undefined) delete process.env.DOCKWA_IOS_SESSION_PLATFORM;
      else process.env.DOCKWA_IOS_SESSION_PLATFORM = original;
    }
  });

  test('pages the Dockwa Marina Uptime Bot with a titled alert by default', async () => {
    await reportAppFailure(APP_REPORT).sessionPromise;

    const alertData = createSessionAndAlert.mock.calls[0][0];
    expect(alertData.title).toBe('[Dockwa Marina Uptime] Dockwa iOS booking failed at Brenton Cove Marina');
    expect(alertData.responderBot).toMatchObject({
      id: DEFAULT_RESPONDER_BOT_ID,
      url: 'https://devin-gtm.devinenterprise.com/org/devin-gtm/bots/8956e127a17c4ce6ac1cd3174fad7182',
    });
    expect(alertData.responderBot.intro).toContain('do not dispatch a second child');
    expect(alertData.skipVulnerablePr).toBe(true);
  });

  test('DOCKWA_RESPONDER_BOT_ID overrides or disables the Bot page', () => {
    const original = process.env.DOCKWA_RESPONDER_BOT_ID;
    const originalUrl = process.env.DOCKWA_RESPONDER_BOT_URL;
    try {
      process.env.DOCKWA_RESPONDER_BOT_ID = `bot-${'a'.repeat(32)}`;
      delete process.env.DOCKWA_RESPONDER_BOT_URL;
      expect(responderBot()).toMatchObject({ id: `bot-${'a'.repeat(32)}`, url: null });
      process.env.DOCKWA_RESPONDER_BOT_ID = 'off';
      expect(responderBot()).toBeNull();
      process.env.DOCKWA_RESPONDER_BOT_ID = '';
      expect(responderBot()).toBeNull();
    } finally {
      if (original === undefined) delete process.env.DOCKWA_RESPONDER_BOT_ID;
      else process.env.DOCKWA_RESPONDER_BOT_ID = original;
      if (originalUrl === undefined) delete process.env.DOCKWA_RESPONDER_BOT_URL;
      else process.env.DOCKWA_RESPONDER_BOT_URL = originalUrl;
    }
  });
});
