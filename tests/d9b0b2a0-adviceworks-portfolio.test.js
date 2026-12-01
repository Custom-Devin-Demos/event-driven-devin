/* global beforeEach, describe, expect, jest, test */

const { setImmediate } = require('timers');

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/services/datadog-incidents', () => ({
  declareDatadogIncident: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/services/linear', () => ({
  createLinearIssue: jest.fn().mockResolvedValue(null),
  addLinearComment: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/services/slack', () => ({
  postLinearIssueLink: jest.fn().mockResolvedValue(null),
}));

jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
}));

delete process.env.SLACK_CHANNEL_ID_D9B0B2A0;
delete process.env.SLACK_CHANNEL_ID_B25C3F24;
delete process.env.ALERT_COOLDOWN_MS_D9B0B2A0;

const express = require('express');
const http = require('http');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { createLinearIssue, addLinearComment } = require('../app/services/linear');
const { postLinearIssueLink } = require('../app/services/slack');
const { Sentry } = require('../app/telemetry/sentry');
const { getCustomerConfig, listAliases } = require('../config/customers');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const {
  listBook,
  loadPortfolio,
  convertSummitRidgeHouseholds,
  resetAlertCooldown,
  LINEAR_STATE_IN_PROGRESS_ID,
  LINEAR_STATE_IN_REVIEW_ID,
} = require('../app/services/verticals/d9b0b2a0');
const router = require('../app/routes/verticals/d9b0b2a0');

const SLUG = 'd9b0b2a0';

async function flushAsyncWork() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function call(method, path, body, headers = {}) {
  const app = express();
  app.use(express.json());
  app.use(router);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body ? JSON.stringify(body) : '';
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path,
          method,
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...headers },
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => { raw += chunk; });
          res.on('end', () => server.close(() => resolve({ status: res.statusCode, body: JSON.parse(raw) })));
        },
      );
      req.on('error', (error) => server.close(() => reject(error)));
      req.end(payload);
    });
  });
}

describe('Cetera AdviceWorks portfolio (d9b0b2a0)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetAlertCooldown();
    createLinearIssue.mockResolvedValue(null);
    createSessionAndAlert.mockResolvedValue(null);
  });

  test('registers the cetera and adviceworks aliases', () => {
    expect(listAliases().cetera).toBe(SLUG);
    expect(listAliases().adviceworks).toBe(SLUG);
    expect(getCustomerConfig(SLUG).triggerMode).toBe('api');
  });

  test('book lists native and converted Summit Ridge households', () => {
    const { households, conversion } = listBook();
    expect(conversion.name).toBe('Summit Ridge Advisors');
    expect(households.map((h) => h.id)).toEqual(['hh-harper', 'hh-nguyen', 'hh-sra-00918', 'hh-sra-01207']);
    expect(households.filter((h) => h.sourceFirm).map((h) => h.name)).toEqual(['Delgado Household', 'Okafor Retirement']);
  });

  test('conversion mapping keeps positions that arrived without cost basis', () => {
    const delgado = convertSummitRidgeHouseholds().find((h) => h.name === 'Delgado Household');
    expect(delgado.holdings).toHaveLength(5);
    expect(delgado.holdings.filter((h) => h.costBasis === null).map((h) => h.symbol)).toEqual(['KO', 'NEE']);
  });

  test('native household portfolio loads with totals', () => {
    const portfolio = loadPortfolio({ householdId: 'hh-harper' });
    expect(portfolio.success).toBe(true);
    expect(portfolio.positions).toHaveLength(6);
    expect(portfolio.totals.totalValue).toBeCloseTo(portfolio.totals.marketValue + portfolio.totals.cash, 2);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('converted household with full cost basis loads', () => {
    const portfolio = loadPortfolio({ householdId: 'hh-sra-01207' });
    expect(portfolio.household.sourceFirm).toBe('Summit Ridge Advisors');
    expect(portfolio.totals.costBasis).toBe(90140);
  });

  test('rejects unknown households without alerting', async () => {
    const res = await call('POST', `/api/${SLUG}/portfolio`, { householdId: 'nope' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNKNOWN_HOUSEHOLD');
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('converted household missing cost basis fails and raises the incident', async () => {
    const issue = { id: 'issue-1', identifier: 'GTM-9', url: 'https://linear.app/cog-gtm/issue/GTM-9' };
    createLinearIssue.mockResolvedValue(issue);
    createSessionAndAlert.mockResolvedValue({ threadTs: '123.456', session: { sessionId: 's1', url: 'https://app.devin.ai/sessions/s1' } });

    const res = await call('POST', `/api/${SLUG}/portfolio`, { householdId: 'hh-sra-00918', devinEmail: 'vanessa.salas@cognition.ai' });
    await flushAsyncWork();

    expect(res.status).toBe(500);
    expect(res.body.errorClass).toBe('TypeError');
    expect(res.body.reference).toMatch(/^AW-[0-9A-F]{8}$/);
    expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({
      tags: expect.objectContaining({ alert_path: 'instant', source_firm: 'Summit Ridge Advisors', household: 'hh-sra-00918' }),
    }));
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({ severity: 'SEV-2' }));
    expect(createLinearIssue).toHaveBeenCalledWith(expect.objectContaining({
      stateId: LINEAR_STATE_IN_PROGRESS_ID,
      title: expect.stringContaining('[Cetera AdviceWorks] TypeError'),
    }));
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.customer).toBe(SLUG);
    expect(alert.devinEmail).toBe('vanessa.salas@cognition.ai');
    expect(isInstantPathEvent({ culprit: alert.culprit, tags: [] })).toBe(true);
    expect(alert.promptAppendix).toContain('GTM-9');
    expect(alert.promptAppendix).toContain(LINEAR_STATE_IN_REVIEW_ID);
    expect(alert.promptAppendix).toContain('Never invent a basis');
    expect(postLinearIssueLink).toHaveBeenCalledWith('123.456', issue, undefined);
    expect(addLinearComment).toHaveBeenCalledWith(expect.objectContaining({
      issueId: 'issue-1',
      body: expect.stringContaining('https://app.devin.ai/sessions/s1'),
    }));
  });

  test('repeat failures inside the cooldown do not raise a second incident', async () => {
    await call('POST', `/api/${SLUG}/portfolio`, { householdId: 'hh-sra-00918' });
    const second = await call('POST', `/api/${SLUG}/portfolio`, { householdId: 'hh-sra-00918' });
    await flushAsyncWork();
    expect(second.status).toBe(500);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('X-Demo-Alerts: off rehearses the failure without alerting', async () => {
    const res = await call('POST', `/api/${SLUG}/portfolio`, { householdId: 'hh-sra-00918' }, { 'X-Demo-Alerts': 'off' });
    await flushAsyncWork();
    expect(res.status).toBe(500);
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('GET /book serves the advisor book', async () => {
    const res = await call('GET', `/api/${SLUG}/book`);
    expect(res.status).toBe(200);
    expect(res.body.households).toHaveLength(4);
  });
});
