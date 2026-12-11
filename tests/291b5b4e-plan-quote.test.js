/* global describe, expect, test, jest, beforeEach */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve({ session: { url: 'https://app.devin.ai/sessions/abc' } })),
}));

const express = require('express');
const http = require('http');

const { createSessionAndAlert } = require('../app/services/devin-session');
const routes = require('../app/routes/verticals/291b5b4e');
const {
  getQuote, getOptions, serviceAreaForZip, buildPromptAppendix, PROPERTY_TYPES, JIRA_PROJECT_KEY, OWNER,
} = require('../app/services/verticals/291b5b4e');

function request(method, path, body) {
  const app = express();
  app.use(express.json());
  app.use(routes);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        path,
        method,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => server.close(() => resolve({ status: res.statusCode, body: JSON.parse(raw) })));
      });
      req.on('error', (err) => server.close(() => reject(err)));
      req.end(payload);
    });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('options', () => {
  test('lists property types, home sizes, optional coverage and plans', async () => {
    const res = await request('GET', '/api/291b5b4e/options');
    expect(res.status).toBe(200);
    expect(res.body.propertyTypes.map((p) => p.id)).toEqual(PROPERTY_TYPES.map((p) => p.id));
    expect(res.body.plans.map((p) => p.name)).toEqual(['Standard', 'Enhanced', 'Complete']);
    expect(getOptions().homeSizes).toHaveLength(2);
  });

  test('maps ZIP prefixes to service areas', () => {
    expect(serviceAreaForZip('94583').state).toBe('CA');
    expect(serviceAreaForZip('85004').state).toBe('AZ');
    expect(serviceAreaForZip('10001')).toBeNull();
  });
});

describe('healthy quote', () => {
  test('single-family home in San Ramon prices all three plans', async () => {
    const res = await request('POST', '/api/291b5b4e/quote', { zip: '94583', propertyType: 'single-family', homeSize: 'under-5000' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.quoteId).toMatch(/^Q-[0-9A-F]{8}$/);
    expect(res.body.plans.map((p) => [p.planId, p.annual])).toEqual([['standard', 552], ['enhanced', 708], ['complete', 876]]);
    expect(res.body.plans[1].monthly).toBe(59);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('home size, area and optional coverage adjust the price', () => {
    const quote = getQuote({ zip: '85004', propertyType: 'single-family', homeSize: '5000-plus', optionalCoverage: ['pool-spa', 'bogus'] });
    expect(quote.state).toBe('AZ');
    expect(quote.optionalCoverage.map((o) => o.id)).toEqual(['pool-spa']);
    expect(quote.plans[0].annual).toBe(Math.round(552 * 1.25 * 0.97) + 180);
  });
});

describe('validation', () => {
  test.each([
    [{ zip: '9458', propertyType: 'single-family' }, 'ZIP_INVALID'],
    [{ zip: '10001', propertyType: 'single-family' }, 'ZIP_NOT_SERVED'],
    [{ zip: '94583', propertyType: 'castle' }, 'PROPERTY_TYPE_REQUIRED'],
    [{ zip: '94583', propertyType: 'single-family', homeSize: 'huge' }, 'HOME_SIZE_INVALID'],
  ])('%o returns 400 %s without starting a session', async (body, code) => {
    const res = await request('POST', '/api/291b5b4e/quote', body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(res.body.jiraBoard).toBeNull();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});

describe('remediation prompt', () => {
  test('has the session file the DV ticket through the Atlassian MCP as the demo owner', () => {
    const error = new TypeError('boom');
    const prompt = buildPromptAppendix({
      error,
      quoteId: 'Q-1234ABCD',
      request: {
        zip: '94583',
        area: serviceAreaForZip('94583'),
        propertyType: PROPERTY_TYPES[0],
        homeSize: { id: 'under-5000', label: 'Under 5,000 sq ft' },
      },
      sentryEventId: 'evt-1',
      sentryUrl: 'https://sentry.example/evt-1',
    });
    expect(JIRA_PROJECT_KEY).toBe('DV');
    expect(prompt).toContain('Atlassian MCP');
    expect(prompt).toContain('project `DV`');
    expect(prompt).toContain('never use `JIRA_EMAIL`/`JIRA_API_TOKEN`');
    expect(prompt).toContain('[Home Warranty] Plan quote fails with TypeError for Single-Family Home (Q-1234ABCD)');
    expect(prompt).toContain('Devin-Org: engineering');
    expect(OWNER.devinOrgId).toBe('org_69IXJFLrljx8zSAw');
  });
});

describe('remediation dispatch', () => {
  test('skips the vulnerable-PR trigger and frees the dedupe slot when no session starts', async () => {
    const { _recentFailures } = require('../app/services/verticals/291b5b4e');
    createSessionAndAlert.mockResolvedValueOnce(null);
    expect(() => getQuote({ zip: '94583', propertyType: 'condo' })).toThrow(TypeError);
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ skipVulnerablePr: true, customer: '291b5b4e' }));
    expect(_recentFailures.size).toBe(1);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(_recentFailures.size).toBe(0);
  });
});
