let mockAlertDestination;
jest.mock('@sentry/node', () => ({ captureException: jest.fn() }));
jest.mock('../app/services/devin-session', () => ({
  ...jest.requireActual('../app/services/devin-session'),
  createSessionAndAlert: jest.fn(() => { mockAlertDestination = require('../app/services/alert-destination').currentAlertDestination(); return Promise.resolve({ sessionId: 'devin-test' }); }),
}));
jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const Sentry = require('@sentry/node');
const { createSessionAndAlert, buildPrompt } = require('../app/services/devin-session');
const { isInstantPathEvent } = require('../app/routes/sentry-webhook');
const svc = require('../app/services/verticals/68fa505d');
const router = require('../app/routes/verticals/68fa505d');
const { getCustomerConfig, listAliases } = require('../config/customers');

const ASSETS = path.join(__dirname, '../app/public/verticals/68fa505d-assets');
const ANNECY = 'annecy-siege';
const EVOLUTION = 'evolution-platform';
beforeEach(() => { jest.clearAllMocks(); svc.resetAlertCooldown(); });

describe('registration and assets', () => {
  test('registers the slug, aliases and Slack routing without operator identity', () => {
    expect(getCustomerConfig(svc.CUSTOMER)).toMatchObject({ triggerMode: 'api', githubOrg: 'COG-GTM', slackChannelId: process.env.SLACK_CHANNEL_ID_68FA505D || 'C0BNWUGCWBS' });
    for (const alias of ['orange-business', 'orange-business-eligibilite']) expect(listAliases()[alias]).toBe('68fa505d');
    const config = require('../config/customers/68fa505d');
    expect(config.devinUserId).toBeUndefined(); expect(config.devinOrgId).toBeUndefined();
  });

  test('page is French, carries the mock banner and serves local, versioned assets only', () => {
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/68fa505d.html'), 'utf8');
    expect(html).toMatch(/<html lang="fr-FR">/);
    expect(html).toContain('THIS IS A MOCK');
    expect(html).toContain('data-pick="evolution-platform" data-testid="hero-eligibility"');
    expect(html).not.toMatch(/src="https?:/);
    for (const ref of html.match(/\/verticals\/68fa505d-assets\/[^"]+/g)) {
      expect(ref).toMatch(/\?v=\d+$/);
      expect(fs.existsSync(path.join(ASSETS, ref.replace('/verticals/68fa505d-assets/', '').replace(/\?.*$/, '')))).toBe(true);
    }
    const js = fs.readFileSync(path.join(ASSETS, 'eligibilite.js'), 'utf8');
    for (const key of ['devinUserId', 'devinOrgId', 'devinEmail', 'localStorage']) expect(js).not.toContain(key);
    expect(js).toContain("'/api/68fa505d/quotes'");
    expect(js).toContain("get('reports') !== 'off'");
  });

  test('every offer and site has a generated photo', () => {
    for (const o of svc.OFFERS) expect(fs.statSync(path.join(ASSETS, 'offres', `${o.id}.jpg`)).size).toBeGreaterThan(20000);
    for (const s of svc.SITES) expect(fs.statSync(path.join(ASSETS, 'sites', `${s.id}.jpg`)).size).toBeGreaterThan(20000);
  });

  test('the Annecy head office is the default site and sits in a commune déléguée', () => {
    const catalog = svc.getCatalog();
    expect(catalog.offers[0].id).toBe(EVOLUTION);
    expect(catalog.sites[0]).toMatchObject({ id: ANNECY, isNew: true });
    expect(JSON.stringify(catalog.sites)).not.toMatch(/insee/i);
    const annecy = svc.SITES.find(s => s.id === ANNECY);
    expect(svc.COVERAGE[annecy.inseeCode]).toBeUndefined();
    expect(svc.COMMUNES_DELEGUEES[annecy.inseeCode].parentInsee).toBe('74010');
  });
});

describe('quotes', () => {
  test.each([
    ['grenoble-rd', EVOLUTION, 1000, false, 590, 900, 22140],
    ['saint-ouen-logistique', 'business-internet-fibre', 2000, true, 168, 0, 6048],
    ['grenoble-rd', 'internet-5g', 500, false, 59, 0, 2124],
  ])('%s %s %i Mbit/s (backup %s) gets a quote', async (siteId, offerId, speed, backup, totalMonthly, setupFee, contractValue) => {
    const quote = await svc.requestQuote({ siteId, offerId, speed, backup, suppressAlerts: true });
    expect(quote).toMatchObject({ success: true, status: 'QUOTE_READY', eligible: true, totalMonthly, setupFee, contractValue, commitmentMonths: 36, quoteId: expect.stringMatching(/^OBS-DEV-\d{4}-\d{7}$/) });
    expect(svc.getQuote(quote.quoteId)).toBe(quote);
  });

  test.each([[{}, 'offerId'], [{ offerId: 'vpn' }, 'offerId'], [{ offerId: 'internet-5g', speed: 2000, siteId: ANNECY }, 'speed'], [{ offerId: EVOLUTION, siteId: 'lille' }, 'siteId']])('invalid input %j is a 400', async (input, field) => {
    await expect(svc.requestQuote(input)).rejects.toMatchObject({ status: 400, field });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });
});

describe('Annecy head-office coverage failure', () => {
  test('captures Sentry and fires one instant alert', async () => {
    await expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY, devinUserId: 'user-test', devinOrgId: 'org-test', devinEmail: 'demo@example.com' })).rejects.toMatchObject({
      name: 'TypeError', message: "Cannot read properties of undefined (reading 'technologies')", status: 500, code: 'OBS-ELIG-5021', reference: expect.stringMatching(/^OBS-DEV-/),
    });
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert).toMatchObject({ customer: '68fa505d', service: svc.SERVICE, culprit: svc.CULPRIT, skipVulnerablePr: true, extra: { siteId: ANNECY, inseeCode: '74011' } });
    expect(alert).not.toHaveProperty('devinUserId');
    expect(mockAlertDestination).toBe('slack');
    expect(isInstantPathEvent(alert)).toBe(true);
    expect(isInstantPathEvent({ ...alert, tags: [] })).toBe(true);
    expect(buildPrompt(alert)).toContain('68fa505d');
    expect(alert.promptAppendix).toContain('COG-GTM/event-driven-devin');
    expect(alert.promptAppendix).toContain('never merge or deploy');
    expect(alert.promptAppendix).toContain('request Devin Review');
    for (const env of ['1440x900', '390x844', '412x915']) expect(alert.promptAppendix).toContain(env);
    expect(alert.promptAppendix).toContain('Open the PR only after all three pass on the same final commit');
    expect(alert.promptAppendix).toContain('re-run all three QA children on the new final commit');
  });

  test('every offer fails for the Annecy site', async () => {
    for (const o of svc.OFFERS) await expect(svc.requestQuote({ offerId: o.id, speed: 500, siteId: ANNECY, suppressAlerts: true })).rejects.toBeInstanceOf(TypeError);
  });

  test('alerts stay on Slack when the hub picked Teams', async () => {
    const { runWithAlertDestination } = require('../app/services/alert-destination');
    await runWithAlertDestination('teams', () => expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY })).rejects.toMatchObject({ status: 500 }));
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(mockAlertDestination).toBe('slack');
  });

  test('a second failure inside the cooldown is captured but does not alert again', async () => {
    await expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY })).rejects.toBeInstanceOf(TypeError);
    await expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY, backup: true })).rejects.toBeInstanceOf(TypeError);
    expect(Sentry.captureException).toHaveBeenCalledTimes(2);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  });

  test('suppressed alerts keep the failure but skip alerting', async () => {
    await expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY, suppressAlerts: true })).rejects.toBeInstanceOf(TypeError);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  test('an alert that was not delivered does not start the cooldown', async () => {
    createSessionAndAlert.mockResolvedValueOnce(null);
    await expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY })).rejects.toBeInstanceOf(TypeError);
    await new Promise(setImmediate);
    await expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY })).rejects.toBeInstanceOf(TypeError);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
  });

  test('alert delivery failures never replace the original error', async () => {
    createSessionAndAlert.mockRejectedValueOnce(new Error('notification unavailable'));
    await expect(svc.requestQuote({ offerId: EVOLUTION, siteId: ANNECY })).rejects.toBeInstanceOf(TypeError);
    await new Promise(resolve => setImmediate(resolve));
    expect(require('../app/telemetry/logger').error).toHaveBeenCalledWith('Failed to create Devin session for eligibility quote failure', expect.objectContaining({ error: 'notification unavailable' }));
  });
});

describe('HTTP contract', () => {
  let server; let port;
  beforeAll(done => {
    const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.requestId = 'req-test'; next(); }); app.use(router);
    server = app.listen(0, '127.0.0.1', () => { port = server.address().port; done(); });
  });
  afterAll(done => { server.close(done); });
  const call = (method, url, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method, headers: { 'Content-Type': 'application/json', ...headers } }, res => {
      let data = ''; res.on('data', c => { data += c; }); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });

  test('catalog exposes offers and sites but not the coverage tables', async () => {
    const res = await call('GET', '/api/68fa505d/catalog');
    expect(res.status).toBe(200); expect(res.body.offers).toHaveLength(4); expect(res.body.sites).toHaveLength(3);
    expect(JSON.stringify(res.body)).not.toMatch(/insee|coverage|technologies|Annecy-le-Vieux/i);
  });

  test('500 on Annecy, 200 otherwise, 400 on invalid input, 404 on unknown quotes', async () => {
    expect(await call('POST', '/api/68fa505d/quotes', { offerId: EVOLUTION, siteId: ANNECY, devinUserId: 'route-user', devinOrgId: 'route-org' }))
      .toMatchObject({ status: 500, body: { success: false, code: 'OBS-ELIG-5021', errorClass: 'TypeError', reference: expect.stringMatching(/^OBS-DEV-/) } });
    expect(createSessionAndAlert.mock.calls[0][0]).not.toHaveProperty('devinUserId');
    expect(createSessionAndAlert.mock.calls[0][0]).not.toHaveProperty('devinOrgId');
    jest.clearAllMocks(); svc.resetAlertCooldown();
    expect(await call('POST', '/api/68fa505d/quotes', { offerId: EVOLUTION, siteId: ANNECY, reports: 'off' })).toMatchObject({ status: 500 });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    const ok = await call('POST', '/api/68fa505d/quotes', { offerId: EVOLUTION, siteId: 'grenoble-rd', backup: true });
    expect(ok).toMatchObject({ status: 200, body: { success: true, totalMonthly: 629 } });
    expect(await call('GET', `/api/68fa505d/quotes/${ok.body.quoteId}`)).toMatchObject({ status: 200, body: { quoteId: ok.body.quoteId } });
    expect(await call('GET', '/api/68fa505d/quotes/OBS-DEV-0000-0000000')).toMatchObject({ status: 404, body: { code: 'QUOTE_NOT_FOUND' } });
    expect(await call('POST', '/api/68fa505d/quotes', { offerId: 'vpn' })).toMatchObject({ status: 400, body: { field: 'offerId' } });
    expect(await call('POST', '/api/68fa505d/quotes')).toMatchObject({ status: 400 });
  });
});
