/* global afterEach, beforeEach, describe, expect, jest, test */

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

const express = require('express');
const http = require('http');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { declareDatadogIncident } = require('../app/services/datadog-incidents');
const { createLinearIssue, addLinearComment } = require('../app/services/linear');
const { postLinearIssueLink } = require('../app/services/slack');
const { Sentry } = require('../app/telemetry/sentry');
const { getCustomerConfig, listAliases } = require('../config/customers');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const { resetLatencyAlertCooldowns } = require('../app/services/latency-alert-cooldown');
const service = require('../app/services/verticals/cb10db31');
const router = require('../app/routes/verticals/cb10db31');

const SLUG = 'cb10db31';
const ORIGINAL_LATENCY = [...service.GUIDELINE_LOOKUP_POLICY.latencyMs];
const ORIGINAL_BUDGET = service.LATENCY_SLO.p95BudgetMs;
const BUY_ANSWERS = {
  goal: 'buy', propertyType: 'single-family', state: 'Ohio', occupancy: 'primary',
};

async function flushAsyncWork() {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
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

describe('Union Home Mortgage Buy a Home application (cb10db31)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetLatencyAlertCooldowns();
    service.resetLatencyWindow();
    service.GUIDELINE_LOOKUP_POLICY.latencyMs = [1, 2];
    service.LATENCY_SLO.p95BudgetMs = ORIGINAL_BUDGET;
  });

  afterEach(() => {
    service.GUIDELINE_LOOKUP_POLICY.latencyMs = ORIGINAL_LATENCY;
    service.LATENCY_SLO.p95BudgetMs = ORIGINAL_BUDGET;
  });

  test('registers the unionhome aliases and the shared Affirm Slack channel fallback', () => {
    const config = getCustomerConfig(SLUG);
    expect(config.label).toContain('Union Home Mortgage');
    const aliases = listAliases();
    expect(aliases.unionhome).toBe(SLUG);
    expect(aliases['union-home-mortgage']).toBe(SLUG);
  });

  test('the planted guideline lookup costs ~3 s per step at the default latency', () => {
    const [min, max] = ORIGINAL_LATENCY;
    expect(service.LOAN_PROGRAMS.length * min).toBeGreaterThanOrEqual(2800);
    expect(service.LOAN_PROGRAMS.length * max).toBeLessThanOrEqual(3200);
    expect(ORIGINAL_BUDGET).toBe(1000);
  });

  test('each step returns the screenshot questions in order', async () => {
    const step1 = await service.loadStep({ step: 1 }, { alerts: false });
    expect(step1.questions[0].title).toBe('Welcome, how can we assist you on your journey?');
    expect(step1.questions[0].options.map((o) => o.label)).toEqual(['Buy a Home', 'Refinance', 'Get Cash Out Of My Home', 'Contact Me']);
    expect(step1.applicationId).toMatch(/^app-/);

    const step2 = await service.loadStep({ step: 2, answers: { goal: 'buy' } }, { alerts: false });
    expect(step2.questions.map((q) => q.title)).toEqual(['What type of property is it?', 'Which state is the property located in?']);
    expect(step2.next).toBe(true);

    const step3 = await service.loadStep({ step: 3, answers: BUY_ANSWERS }, { alerts: false });
    expect(step3.questions[0].options.map((o) => o.label)).toEqual(['Primary Residence', 'Second Home', 'Investment Property']);

    const step4 = await service.loadStep({ step: 4, answers: BUY_ANSWERS }, { alerts: false });
    expect(step4.questions[0].title).toBe('Where are you in your home buying journey?');
    expect(step4.questions[0].options).toHaveLength(5);

    const step5 = await service.loadStep({ step: 5, answers: BUY_ANSWERS }, { alerts: false });
    expect(step5.submit).toBe(true);
    expect(step5.programs.checked.map((p) => p.programId)).toEqual(service.LOAN_PROGRAMS.map((p) => p.id));
    expect(step5.programs.eligible).toContain('1% Down Payment Program');
  });

  test('investment properties are not eligible for the 1% Down Payment Program', async () => {
    const page = await service.loadStep({ step: 5, answers: { ...BUY_ANSWERS, occupancy: 'investment' } }, { alerts: false });
    expect(page.programs.eligible).toEqual(['Conventional']);
  });

  test('rejects an unknown step', async () => {
    await expect(service.loadStep({ step: 9 }, { alerts: false })).rejects.toMatchObject({ code: 'UNKNOWN_STEP', statusCode: 400 });
  });

  test('submit validates contact details', () => {
    const ok = service.submitApplication({
      answers: BUY_ANSWERS,
      contact: {
        firstName: 'Ana', lastName: 'Rivera', email: 'ana@example.com', phone: '(614) 555-0100',
      },
    });
    expect(ok.success).toBe(true);
    expect(ok.referenceId).toMatch(/^UHM-/);
    expect(() => service.submitApplication({ contact: { firstName: 'Ana', lastName: 'Rivera', email: 'bad' } })).toThrow(/email/);
  });

  test('an over-budget step load opens a Sentry warning, Datadog incident, Linear ticket and Devin session once', async () => {
    service.LATENCY_SLO.p95BudgetMs = 0;
    const issue = { id: 'issue-1', identifier: 'GTM-9', url: 'https://linear.app/x/issue/GTM-9' };
    createLinearIssue.mockResolvedValueOnce(issue);
    createSessionAndAlert.mockResolvedValueOnce({ threadTs: '123.456', session: { url: 'https://app.devin.ai/sessions/s1' } });

    await service.loadStep({ step: 1, devinOrgId: 'org-1' });
    await flushAsyncWork();

    expect(Sentry.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'ApplicationStepLatencyBudgetExceeded' }),
      expect.objectContaining({ level: 'warning', tags: expect.objectContaining({ alert_path: 'instant', step: '1' }) }),
    );
    expect(declareDatadogIncident).toHaveBeenCalledWith(expect.objectContaining({ severity: 'SEV-2' }));
    expect(createLinearIssue).toHaveBeenCalledWith(expect.objectContaining({ stateId: service.LINEAR_STATE_IN_PROGRESS_ID }));
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.customer).toBe(SLUG);
    expect(alert.errorType).toBe('ApplicationStepLatencyBudgetExceeded');
    expect(isInstantPathEvent({ culprit: alert.culprit, tags: [] })).toBe(true);
    expect(isInstantPathEvent({
      issueTitle: alert.issueTitle, errorType: alert.errorType, culprit: 'processImmediate(node:internal/timers)', tags: [],
    })).toBe(true);
    expect(alert.skipVulnerablePr).toBe(true);
    expect(alert.promptAppendix).toContain('GTM-9');
    expect(alert.promptAppendix).toContain(service.LINEAR_STATE_IN_REVIEW_ID);
    expect(postLinearIssueLink).toHaveBeenCalledWith('123.456', issue, getCustomerConfig(SLUG).slackChannelId || undefined);
    expect(addLinearComment).toHaveBeenCalledWith(expect.objectContaining({ issueId: 'issue-1' }));

    await service.loadStep({ step: 2, devinOrgId: 'org-1' });
    await flushAsyncWork();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('a failed alert releases the cooldown so the next breach can retry', async () => {
    service.LATENCY_SLO.p95BudgetMs = 0;
    await service.loadStep({ step: 1 });
    await flushAsyncWork();
    await service.loadStep({ step: 2 });
    await flushAsyncWork();
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('alerts are suppressed when disabled', async () => {
    service.LATENCY_SLO.p95BudgetMs = 0;
    await service.loadStep({ step: 1 }, { alerts: false });
    await flushAsyncWork();
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  describe('routes', () => {
    test('GET config, POST steps and POST submit', async () => {
      const config = await call('GET', `/api/${SLUG}/config`);
      expect(config.status).toBe(200);
      expect(config.body.totalSteps).toBe(5);

      const step = await call('POST', `/api/${SLUG}/application/steps`, { step: 3, answers: BUY_ANSWERS }, { 'X-Demo-Alerts': 'off' });
      expect(step.status).toBe(200);
      expect(step.body.step).toBe(3);

      const bad = await call('POST', `/api/${SLUG}/application/steps`, { step: 0 }, { 'X-Demo-Alerts': 'off' });
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('UNKNOWN_STEP');

      const submitted = await call('POST', `/api/${SLUG}/application/submit`, { answers: BUY_ANSWERS, contact: { firstName: 'Ana', lastName: 'Rivera', email: 'ana@example.com' } });
      expect(submitted.status).toBe(400);
      expect(submitted.body.code).toBe('PHONE_INVALID');
    });

    test('X-Demo-Alerts: off keeps an over-budget step load from paging', async () => {
      service.LATENCY_SLO.p95BudgetMs = 0;
      await call('POST', `/api/${SLUG}/application/steps`, { step: 1 }, { 'X-Demo-Alerts': 'off' });
      await flushAsyncWork();
      expect(createSessionAndAlert).not.toHaveBeenCalled();
    });
  });
});
