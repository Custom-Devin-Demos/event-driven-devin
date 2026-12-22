/* global describe, expect, test */

const {
  applyCustomerIdentity,
  extractAlertData,
  isInstantPathEvent,
} = require('../app/routes/sentry-webhook');

describe('Sentry customer identity mapping', () => {
  test.each([
    { tags: [['alert_path', 'instant']] },
    { tags: [{ key: 'alert_path', value: 'instant' }] },
    { tags: [{ alert_path: 'instant' }] },
  ])('recognizes instant-path tag shape %p', (alertData) => {
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test('recognizes Misfits Market events tagged as instant-path alerts', () => {
    expect(isInstantPathEvent({
      tags: [['alert_path', 'instant'], ['service', 'customer-77560b41-checkout']],
      culprit: 'app/services/verticals/77560b41.js — applySubstitutions',
    })).toBe(true);
  });

  test('recognizes fleet health events tagged as instant-path alerts', () => {
    expect(isInstantPathEvent({
      tags: [['alert_path', 'instant'], ['service', '9663ef9a-api']],
      culprit: 'app/services/verticals/9663ef9a.js — runRollout',
    })).toBe(true);
  });

  test('recognizes a tagless Coppertrail issue webhook by its journal culprit', () => {
    const alert = extractAlertData({
      action: 'created',
      data: { issue: { culprit: 'verifyJournalEntry(app/services/verticals/d31cb88e-journal)' } },
    });
    expect(alert.tags).toEqual([]);
    expect(isInstantPathEvent(alert)).toBe(true);
  });

  test('recognizes a tagless distributor pricing issue to avoid a second alert', () => {
    const alert = extractAlertData({
      action: 'created',
      data: { issue: { culprit: 'quotePricing(app/services/verticals/282b829f)' } },
    });
    expect(alert.tags).toEqual([]);
    expect(isInstantPathEvent(alert)).toBe(true);
  });

  test('recognizes tagless Applied Epic attachment search issue webhooks by culprit module path', () => {
    expect(isInstantPathEvent({
      issueTitle: "TypeError: Cannot read properties of undefined (reading 'description')",
      culprit: 'app/services/verticals/19381609.js — describeAttachedTo',
      tags: [],
    })).toBe(true);
  });

  test('recognizes tagless Misfits Market issue webhooks by culprit module path', () => {
    expect(isInstantPathEvent({
      issueTitle: "TypeError: Cannot read properties of undefined (reading 'sku')",
      culprit: 'app/services/verticals/77560b41.js — applySubstitutions',
      tags: [],
    })).toBe(true);
  });

  test.each([
    { tags: [['alert_path', 'instant'], ['service', 'bce3b3d2-lab-pipeline']], culprit: 'normalize(app/services/verticals/bce3b3d2)' },
    { issueTitle: "TypeError: Cannot read properties of undefined (reading 'factor')", culprit: 'app/services/verticals/bce3b3d2.js — ingestBatch', tags: [] },
    { tags: [['alert_path', 'instant'], ['service', 'afd8d03a-lab-pipeline']], culprit: 'normalize(app/services/verticals/afd8d03a)' },
    { issueTitle: "TypeError: Cannot read properties of undefined (reading 'factor')", culprit: 'app/services/verticals/afd8d03a.js — ingestBatch', tags: [] },
  ])('recognizes Thermo Fisher (PPD) and Medtronic central lab failures as instant-path alerts %#', (alertData) => {
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test.each([
    { tags: [['alert_path', 'instant'], ['service', '1d54e3b4-copay-api']], culprit: 'applyCard(app/services/verticals/1d54e3b4)' },
    { issueTitle: "TypeError: Cannot read properties of undefined (reading 'cardMax')", culprit: 'app/services/verticals/1d54e3b4.js — calculateCopayBenefit', tags: [] },
  ])('recognizes CVS Pharmacy copay savings card failures as instant-path alerts %#', (alertData) => {
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test.each([
    { tags: [['alert_path', 'instant'], ['service', 'fe64010d-prior-auth-api']], culprit: 'criteriaFor(app/services/verticals/fe64010d)' },
    { issueTitle: "TypeError: Cannot read properties of undefined (reading 'requiredDocs')", culprit: 'app/services/verticals/fe64010d.js — submitPriorAuth', tags: [] },
  ])('recognizes Highmark prior authorization failures as instant-path alerts %#', (alertData) => {
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test.each([
    { tags: [['alert_path', 'latency']] },
    { tags: [{ key: 'alert_path', value: 'latency' }] },
    { tags: [{ alert_path: 'latency' }] },
  ])('recognizes latency-path tag shape %p', (alertData) => {
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test('does not recognize a different alert path', () => {
    expect(isInstantPathEvent({ tags: [['alert_path', 'webhook']] })).toBe(false);
  });

  test.each([
    'reportLatencyBreach(app/services/verticals/fd043af6)',
    'reportLatencyBreach(app/services/verticals/37b90289)',
    'reportLatencyBreach(app/services/verticals/8f970d35)',
    'reportLatencyBreach(app/services/verticals/924f5ec9)',
    'reportLatencyBreach(app/services/verticals/3c9e1f7a)',
    'reportLatencyBreach(app/services/verticals/5ac6319f)',
    'reportLatencyBreach(app/services/verticals/2ecabf0c)',
    'reportLatencyBreach(app/services/verticals/b1e1bd35)',
    'reportLatencyBreach(app/services/verticals/f6f7a1d9)',
    'reportLatencyBreach(app/services/verticals/532a696f)',
    'reportLatencyBreach(app/services/verticals/e9838029)',
    'reportLatencyBreach(app/services/verticals/947c7934)',
    'reportLatencyBreach(app/services/verticals/98cd161c)',
    'reportLatencyBreach(app/services/verticals/85bedc75)',
    'reportLatencyBreach(app/services/verticals/5d0fd49b)',
    'reportLatencyBreach(app/services/verticals/53cfb2d5)',
    'reportLatencyBreach(app/services/verticals/f3e617ec)',
    'reportLatencyBreach(app/services/verticals/4ea2d7f6)',
    'reportLatencyBreach(app/services/verticals/2fbca1a9)',
    'reportLatencyBreach(app/services/verticals/65ee9e8f)',
    'reportLatencyBreach(app/services/verticals/2717ffdc)',
    'reportLatencyBreach(app/services/verticals/d0c97c25)',
    'reportLatencyBreach(app/services/verticals/d44fc556)',
    'reportLatencyBreach(app/services/verticals/7c3e9a52)',
    'reportLatencyBreach(app/services/verticals/59688140)',
    'reportLatencyBreach(app/services/verticals/7137d615)',
    'reportLatencyBreach(app/services/verticals/ea983805)',
    'reportLatencyBreach(app/services/verticals/6f1c41ee)',
    'reportLatencyBreach(app/services/verticals/b4da80fe)',
    'reportLatencyBreach(app/services/verticals/407cccea)',
    'reportLatencyBreach(app/services/verticals/074f3a26)',
    'reportLatencyBreach(app/services/verticals/c03f9a72)',
    'reportLatencyBreach(app/services/verticals/9f10bf41)',
    'reportLatencyBreach(app/services/verticals/f308f1c7)',
    'reportLatencyBreach(app/services/verticals/24a0ff67)',
    'reportLatencyBreach(app/services/verticals/5d5c409f)',
    'reportLatencyBreach(app/services/verticals/198526c6)',
    'reportLatencyBreach(app/services/verticals/a987117d)',
    'reportLatencyBreach(app/services/verticals/72c7e203)',
    'reportLatencyBreach(app/services/verticals/e42aa844)',
    'loadPortfolioSummary(app/services/verticals/0166f378)',
  ])('recognizes a tagless latency-breach issue webhook by culprit %p', (culprit) => {
    expect(isInstantPathEvent({ culprit, tags: [] })).toBe(true);
  });

  test('does not treat a non-latency Definity culprit as direct-alerted', () => {
    expect(isInstantPathEvent({
      culprit: 'quoteCoverage(app/services/verticals/2fbca1a9)',
      tags: [],
    })).toBe(false);
  });

  test('does not suppress non-latency Red Rover errors by culprit', () => {
    expect(isInstantPathEvent({
      culprit: 'submitDemoRequest(app/services/verticals/4a59074c)',
      tags: [],
    })).toBe(false);
  });

  test('does not suppress non-latency Asset Beacon errors by culprit', () => {
    expect(isInstantPathEvent({
      culprit: 'generateReport(app/services/verticals/6568bdd6)',
      tags: [],
    })).toBe(false);
  });

  test('does not suppress non-latency VIP errors by culprit', () => {
    expect(isInstantPathEvent({
      culprit: 'submitDemoRequest(app/services/verticals/53e94a18)',
      tags: [],
    })).toBe(false);
  });

  test('does not treat an unrelated culprit with another alert path as direct-alerted', () => {
    expect(isInstantPathEvent({
      culprit: 'verifyIdentity(app.services.verticals.b25c3f24)',
      tags: [['alert_path', 'other']],
    })).toBe(false);
  });

  test.each([
    'LatencyBudgetExceeded: POST /api/2fbca1a9/coverage-quote took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/6f1c41ee/passport-share took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/fd043af6/program-match took 7120ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/37b90289/case-search took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/8f970d35/compliance-check took 7010ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/924f5ec9/member-lookup took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/3c9e1f7a/audit-readiness took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/5ac6319f/tax-authority-status took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/2ecabf0c/specialist-match took 7020ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/b1e1bd35/pay-run-preview took 7030ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/f6f7a1d9/audience-reach took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/532a696f/expert-availability took 7210ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/e9838029/accounting-sync took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/947c7934/payments took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/98cd161c/source-order took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/85bedc75/ar-assessment took 7030ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/53cfb2d5/coverage-check took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/4ea2d7f6/surveillance-sweep took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/5d0fd49b/sweep-quote took 7020ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/f3e617ec/availability-check took 7030ms (budget 3000ms)',
    'LatencyBudgetExceeded: GET /api/0166f378/portfolio-summary took 3421ms (budget 1500ms)',
    'LatencyBudgetExceeded: POST /api/65ee9e8f/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/2717ffdc/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/d0c97c25/consultation-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/d44fc556/enquiries took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/7c3e9a52/contact-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/59688140/sales-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/7137d615/contact-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/ea983805/search took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/b4da80fe/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/407cccea/estore/catalog took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/074f3a26/pricing-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/c03f9a72/inquiries took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/9f10bf41/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/f308f1c7/contact-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/24a0ff67/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/5d5c409f/partnership-inquiries took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/198526c6/partnership-inquiries took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/a987117d/business-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/72c7e203/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/4a59074c/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/6568bdd6/reports took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/53e94a18/demo-requests took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/ralphlauren/checkout took 7040ms (budget 3000ms)',
    'LatencyBudgetExceeded: POST /api/e42aa844/checkout took 7040ms (budget 3000ms)',
  ])('recognizes a latency-breach issue webhook by error type regardless of culprit %p', (title) => {
    const alertData = extractAlertData({
      action: 'created',
      data: {
        issue: {
          id: '1',
          title,
          culprit: 'processImmediate(node:internal/timers)',
          metadata: { type: 'LatencyBudgetExceeded' },
        },
      },
    });
    expect(alertData.errorType).toBe('LatencyBudgetExceeded');
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test('does not skip a LatencyBudgetExceeded issue from an unrelated route', () => {
    const alertData = extractAlertData({
      action: 'created',
      data: {
        issue: {
          id: '3',
          title: 'LatencyBudgetExceeded: GET /api/other/report took 5000ms',
          culprit: 'processImmediate(node:internal/timers)',
          metadata: { type: 'LatencyBudgetExceeded' },
        },
      },
    });
    expect(isInstantPathEvent(alertData)).toBe(false);
  });

  test('recognizes a latency-breach event_alert webhook by its tags', () => {
    const alertData = extractAlertData({
      action: 'triggered',
      data: {
        event: {
          title: 'LatencyBudgetExceeded: POST /api/4ea2d7f6/surveillance-sweep took 7040ms (budget 3000ms)',
          culprit: 'x',
          tags: [['alert_path', 'latency'], ['service', 'customer-4ea2d7f6-surveillance-sweep']],
        },
      },
    });
    expect(isInstantPathEvent(alertData)).toBe(true);
  });

  test('does not treat a regular vertical TypeError issue webhook as direct-alerted', () => {
    const alertData = extractAlertData({
      action: 'created',
      data: {
        issue: {
          id: '2',
          title: "TypeError: Cannot read properties of undefined (reading 'x')",
          culprit: 'fn(app/services/verticals/b25c3f24)',
          metadata: { type: 'TypeError' },
        },
      },
    });
    expect(isInstantPathEvent(alertData)).toBe(false);
  });

  test('recognizes a tagless Rippling issue webhook by its culprit module path', () => {
    expect(isInstantPathEvent({
      issueTitle: "TypeError: Cannot read properties of undefined (reading 'withholdingRate')",
      culprit: 'computeWithholding(app.services.verticals.a7fb8819)',
      tags: [],
    })).toBe(true);
  });

  test('recognizes a tagless Gusto issue webhook by its culprit module path', () => {
    expect(isInstantPathEvent({
      issueTitle: "TypeError: Cannot read properties of undefined (reading 'employerRate')",
      culprit: 'computeCompanyDebit(app.services.verticals.f8555891)',
      tags: [],
    })).toBe(true);
  });

  test('recognizes a tagless athletic retail issue webhook by its culprit module path', () => {
    expect(isInstantPathEvent({
      issueTitle: "TypeError: Cannot read properties of undefined (reading 'pointsMultiplier')",
      culprit: 'applyMemberBenefits(app.services.verticals.5275ac3e)',
      tags: [],
    })).toBe(true);
  });

  test('recognizes a tagless fleet health issue webhook by its culprit module path', () => {
    expect(isInstantPathEvent({
      culprit: 'app/services/verticals/a693dab5.js — normalizeSnapshots',
      tags: [],
    })).toBe(true);
  });

  test('recognizes a tagless critical fault sweep issue webhook by its culprit module path', () => {
    expect(isInstantPathEvent({
      culprit: 'app/services/verticals/0eda990f.js — runFaultSweep',
      tags: [],
    })).toBe(true);
  });

  test.each([
    'buildCoverageSummary(app.services.verticals.7c6a6ef9)',
    'POST /api/7c6a6ef9/coverage',
  ])('recognizes a tagless enGen coverage issue webhook by culprit %p', (culprit) => {
    expect(isInstantPathEvent({ culprit, tags: [] })).toBe(true);
  });

  test.each([
    'estimateVisitCost(app.services.verticals.7c6a6ef9)',
    'POST /api/7c6a6ef9/cost-estimate',
  ])('does not treat a tagless enGen cost-estimate issue webhook as instant path %p', (culprit) => {
    expect(isInstantPathEvent({ culprit, tags: [] })).toBe(false);
  });

  test('recognizes a tagless NPP payments issue webhook by its culprit module path', () => {
    expect(isInstantPathEvent({
      culprit: 'app/services/verticals/4157609f.js — initiatePayment',
      tags: [],
    })).toBe(true);
  });

  test.each([
    'app/services/verticals/1182181f.js — decodeSamples',
    'app/services/verticals/26af2083.js — decodeJ1939',
  ])('recognizes a tagless Talon ingest issue webhook by culprit %p', (culprit) => {
    expect(isInstantPathEvent({ culprit, tags: [] })).toBe(true);
  });

  test('does not recognize a tagless issue webhook from another vertical', () => {
    expect(isInstantPathEvent({
      culprit: 'verifyIdentity(app.services.verticals.b25c3f24)',
      tags: [],
    })).toBe(false);
  });

  test('maps Zelle service tags to the Bank of America customer identity', () => {
    const alertData = applyCustomerIdentity({
      issueTitle: 'LimitExceededError: Amount exceeds daily limit',
      service: 'customer-6f43e66c-zelle-send',
      project: 'event-driven-devin',
      release: 'acme-checkout@1.0.2',
      tags: [
        ['service', 'customer-6f43e66c-zelle-send'],
        ['route', '/api/6f43e66c/send'],
      ],
    });

    expect(alertData).toMatchObject({
      customer: '6f43e66c',
      verticalLabel: 'Consumer Zelle Send',
      service: 'customer-6f43e66c-zelle-send',
      project: 'event-driven-devin',
      release: 'customer-6f43e66c-zelle-send@1.0.0',
    });
    expect(alertData.tags).toEqual(expect.arrayContaining([
      { key: 'customer', value: '6f43e66c' },
      { key: 'service', value: 'customer-6f43e66c-zelle-send' },
      { key: 'route', value: '/api/6f43e66c/send' },
      { key: 'scenario', value: 'zelle-send' },
    ]));
  });

  test('maps Flutter portal service tags to the GE customer identity and Flutter directive', () => {
    const alertData = applyCustomerIdentity({
      issueTitle: 'Null check operator used on a null value',
      culprit: 'buildEngineCoverage',
      project: 'ge-customer-portal',
      release: 'ge-customer-portal@1.0.0',
      tags: [
        ['service', 'customer-5b992ae7-portal'],
        ['platform', 'linux'],
        ['screen', 'inquiry'],
      ],
    });

    expect(alertData).toMatchObject({
      customer: '5b992ae7',
      verticalLabel: 'GE Aerospace Customer Portal',
      service: 'customer-5b992ae7-portal',
      project: 'ge-customer-portal',
      release: 'ge-customer-portal@1.0.0',
    });
    expect(alertData.promptAppendix).toContain('github.com/Custom-Devin-Demos/ge-customer-portal');
    expect(alertData.promptAppendix).toContain('flutter test');
    expect(alertData.promptAppendix).toMatch(/Linux, Windows and macOS/);
    expect(alertData.tags).toEqual(expect.arrayContaining([
      { key: 'customer', value: 'customer-5b992ae7-portal' },
      { key: 'service', value: 'customer-5b992ae7-portal' },
      { key: 'scenario', value: 'technical-inquiry' },
      ['platform', 'linux'],
    ]));
  });

  test('maps Splash mobile service tags to the Splash customer identity and mobile-repo directive', () => {
    const alertData = applyCustomerIdentity({
      issueTitle: "TypeError: Cannot read properties of undefined (reading 'multiplier')",
      culprit: 'submitSlip',
      tags: [
        ['service', 'customer-3aa9fa04-mobile'],
        ['platform', 'android'],
        ['slate', 'MNF'],
      ],
    });

    expect(alertData).toMatchObject({
      customer: '3aa9fa04',
      verticalLabel: 'Splash Sports Mobile',
      service: 'customer-3aa9fa04-mobile',
      project: 'splash-sports-mobile',
      release: 'splash-sports-mobile@1.0.0',
    });
    expect(alertData.promptAppendix).toContain('github.com/COG-GTM/splash-sports-mobile');
    expect(alertData.tags).toEqual(expect.arrayContaining([
      { key: 'customer', value: 'customer-3aa9fa04-mobile' },
      { key: 'service', value: 'customer-3aa9fa04-mobile' },
      { key: 'scenario', value: 'nfl-primetime-entry' },
      ['slate', 'MNF'],
    ]));
  });

  test('leaves the server-side GE inquiry alert on the Node directive', () => {
    const alertData = applyCustomerIdentity({
      issueTitle: 'TypeError: Cannot read properties of undefined',
      service: 'customer-5b992ae7-inquiry',
      tags: [['service', 'customer-5b992ae7-inquiry']],
    });

    expect(alertData.promptAppendix).toBeUndefined();
    expect(alertData.verticalLabel).toBeUndefined();
  });
});
