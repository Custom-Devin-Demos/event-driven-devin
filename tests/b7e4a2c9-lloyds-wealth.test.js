/* global describe, expect, test, jest, beforeAll, afterAll, beforeEach */
jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ triggered: false })),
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

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');
const {
  LLOYDS_SESSION_PLATFORM,
  APP_REMEDIATION_DIRECTIVE,
  APP_SERVICE,
  ERROR_CODE,
  ERROR_PATH,
  isAppReport,
} = require('../app/services/verticals/lloyds-wealth');
const router = require('../app/routes/verticals/lloyds-wealth');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const customer = require('../config/customers/b7e4a2c9');

const PAGE = fs.readFileSync(path.join(__dirname, '..', 'app', 'public', 'verticals', 'b7e4a2c9.html'), 'utf8');
const REPOS = ['akshaygalaiya-cmd/demo_web_app', 'akshaygalaiya-cmd/demo_android', 'akshaygalaiya-cmd/demo_ios'];

const WEB_REPORT = {
  source: 'lloyds-wealth/web',
  service: APP_SERVICE,
  platform: 'web',
  screen: 'review_order',
  action: 'confirm_order',
  errorType: 'OrderRejected',
  errorMessage: 'LWM-ORD-4031: wealth order rejected (KID_ACKNOWLEDGEMENT_REQUIRED)',
  errorCode: 'LWM-ORD-4031',
  backendCode: 'KID_ACKNOWLEDGEMENT_REQUIRED',
  backendStatus: 403,
  backendRequestId: '0c6f6c1e-2c44-4b6e-9d0b-4c1f1b8f7a10',
  accountId: 'BIA-20417',
  isin: 'GB00LW000207',
  amountPence: 2500000,
  appVersion: '26.12.1',
  devinUserId: '',
  devinEmail: '',
  devinOrgId: '',
};

/** Evaluates the page's orders API stub (no DOM) so the planted client behaviour is tested as code. */
function loadOrdersApi() {
  const script = PAGE.match(/<script>([\s\S]*?)<\/script>/)[1];
  const data = script.slice(script.indexOf('var ACCOUNTS'), script.indexOf('var READY'));
  const api = script.slice(script.indexOf('var ORDERS_API'), script.indexOf('/* end orders api */'));
  const sandbox = { crypto: require('crypto') };
  vm.runInNewContext(`function uuid() { return crypto.randomUUID(); }\n${data}\n${api}\nthis.ORDERS_API = ORDERS_API;`, sandbox);
  return sandbox.ORDERS_API;
}

async function postJson(server, body) {
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}${ERROR_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

describe('Lloyds Wealth web replica (/lloyds)', () => {
  test('is reachable at the friendly aliases', () => {
    expect(customer.aliases).toEqual(expect.arrayContaining(['lloyds', 'lloyds-wealth']));
  });

  test('reports with the Lloyds Wealth client identity and supports ?reports=off', () => {
    expect(PAGE).toContain("var REPORT_PATH = '/api/lloyds/wealth/error';");
    expect(PAGE).toContain("source: 'lloyds-wealth/web'");
    expect(PAGE).toContain("service: 'customer-lloyds-wealth'");
    expect(PAGE).toContain("get('reports') !== 'off'");
    expect(PAGE).not.toMatch(/@cognition\.ai|org_[A-Za-z0-9]{8,}/);
  });

  test('matches the shared UI spec and shows the red order error card', () => {
    expect(PAGE).toMatch(/--brand:#006A4D/);
    expect(PAGE).toMatch(/--red:#C8102E/);
    ['log-on', 'total-wealth', 'review-order', 'confirm-order', 'order-error', 'order-error-ref', 'order-placed', 'tab-'].forEach((id) => {
      expect(PAGE).toContain(`data-testid="${id}`);
    });
    expect(PAGE).toContain("We couldn\\'t place your order");
    expect(PAGE).toContain("var CLIENT_ERROR_CODE = 'LWM-ORD-4031';");
  });

  test('keeps the planted client behaviour: an order without KID acknowledgement is refused by CTL-WM-207', () => {
    const api = loadOrdersApi();
    const order = { accountId: 'BIA-20417', isin: 'GB00LW000207', side: 'BUY', amountPence: 2500000, channel: 'lloyds-wealth-web' };
    const first = api.place(order);
    expect(first.status).toBe(403);
    expect(first.body).toMatchObject({ success: false, code: 'KID_ACKNOWLEDGEMENT_REQUIRED', requestId: expect.any(String) });
    expect(first.body.disclosure).toMatchObject({ isin: 'GB00LW000207', kidVersion: '2026-11', acknowledgementField: 'kidAcknowledgement', token: expect.any(String) });
    expect(JSON.stringify(first.body)).not.toMatch(/Okafor|Hartwell/);
    expect(api.place({ ...order, amountPence: 0 }).status).toBe(400);
    expect(api.place({ ...order, amountPence: 99999999 }).status).toBe(422);
  });
});

describe('Lloyds Wealth failure report bridge', () => {
  let server;

  beforeAll((done) => {
    const app = express();
    app.use(express.json());
    app.use(router);
    server = app.listen(0, done);
  });

  afterAll((done) => { server.close(done); });

  beforeEach(() => {
    createSessionAndAlert.mockClear();
    Sentry.captureException.mockClear();
  });

  test('accepts web, ios and android sources with the KID disclosure backend code only', () => {
    expect(isAppReport(WEB_REPORT)).toBe(true);
    expect(isAppReport({ ...WEB_REPORT, source: 'lloyds-wealth/ios' })).toBe(true);
    expect(isAppReport({ ...WEB_REPORT, source: 'lloyds-wealth/android' })).toBe(true);
    expect(isAppReport({ ...WEB_REPORT, source: 'lloyds-wealth/watch' })).toBe(false);
    expect(isAppReport({ ...WEB_REPORT, service: 'customer-amadeus-cytric' })).toBe(false);
    expect(isAppReport({ ...WEB_REPORT, backendCode: 'INSUFFICIENT_CASH' })).toBe(false);
  });

  test('rejects reports with the wrong identity', async () => {
    const { status } = await postJson(server, { ...WEB_REPORT, source: 'amadeus-cytric/web' });
    expect(status).toBe(400);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('raises one Slack alert that starts a Linux lead scoped to the three demo repos', async () => {
    const { status, body } = await postJson(server, WEB_REPORT);
    expect(status).toBe(202);
    expect(body).toMatchObject({ received: true, service: APP_SERVICE, sessionRequested: true });

    await new Promise((resolve) => { setImmediate(resolve); });
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alertData = createSessionAndAlert.mock.calls[0][0];
    expect(alertData).toMatchObject({
      service: APP_SERVICE,
      customer: 'b7e4a2c9',
      sessionPlatform: 'linux',
      promptAppendix: APP_REMEDIATION_DIRECTIVE,
      skipVulnerablePr: true,
      title: `[Lloyds Wealth] ${ERROR_CODE} Confirm order failed: orders API KID_ACKNOWLEDGEMENT_REQUIRED (web)`,
      repos: REPOS,
    });
    expect(alertData.verticalLabel).toBe('Lloyds Wealth — Review order / KID disclosure (web)');
    expect(alertData.extra).toMatchObject({
      backendRequestId: WEB_REPORT.backendRequestId, accountId: 'BIA-20417', isin: 'GB00LW000207', amountPence: 2500000, platform: 'web',
    });
    expect(JSON.stringify(alertData.extra)).not.toMatch(/Okafor/);
    expect(isInstantPathEvent(alertData)).toBe(true);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  });

  test('labels native reports by platform', async () => {
    await postJson(server, { ...WEB_REPORT, source: 'lloyds-wealth/android', platform: 'android' });
    await postJson(server, { ...WEB_REPORT, source: 'lloyds-wealth/ios', platform: 'ios' });
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(createSessionAndAlert.mock.calls.map((call) => call[0].verticalLabel)).toEqual([
      'Lloyds Wealth — Review order / KID disclosure (Android)',
      'Lloyds Wealth — Review order / KID disclosure (iOS)',
    ]);
  });

  test('the lead prompt routes the fix to the three demo repos via the incident skill and never to the hosted repos', () => {
    expect(LLOYDS_SESSION_PLATFORM).toBe('linux');
    expect(APP_REMEDIATION_DIRECTIVE).toMatch(/\*macOS\* child for `akshaygalaiya-cmd\/demo_ios`/);
    expect(APP_REMEDIATION_DIRECTIVE).toMatch(/\*Linux\* child for `akshaygalaiya-cmd\/demo_android`/);
    expect(APP_REMEDIATION_DIRECTIVE).toMatch(/\*Linux\* child for `akshaygalaiya-cmd\/demo_web_app`/);
    expect(APP_REMEDIATION_DIRECTIVE).toMatch(/THREE child Devin sessions IN PARALLEL/);
    expect(APP_REMEDIATION_DIRECTIVE).toContain('lloyds-wealth-incident-fix');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('CTL-WM-207');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('PARITY REPORT');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('Do not clone, change or open PRs in `COG-GTM/event-driven-devin`');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('?reports=off');
    expect(APP_REMEDIATION_DIRECTIVE).toContain('Never merge');
  });
});
