jest.mock('../app/telemetry/logger', () => ({ info: jest.fn(), error: jest.fn() }));
jest.mock('../app/telemetry/datadog', () => ({ incrementMetric: jest.fn(), recordTiming: jest.fn() }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(async () => jest.requireActual('../app/services/alert-destination').currentAlertDestination()),
}));

const service = require('../app/services/verticals/d31cb88e');
const { Sentry } = require('../app/telemetry/sentry');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { runWithLegacyAlertsSuppressed } = require('../app/services/oncall-suppression');
const { assessAdjustment } = require('../app/services/verticals/d31cb88e-adjustment');
const input = { hours: 5.5, reason: 'corrected-time' };

beforeEach(() => { service.resetAdjustments(); jest.clearAllMocks(); });

test('opening and browsing six seeded claims are read-only', () => {
  expect(service.getWorklist()).toMatchObject({ status: 'Ready', incident: null, postedCount: 0 });
  expect(service.getWorklist().claims).toHaveLength(6);
  expect(service.readClaim('H-202')).toMatchObject({ creditCents: 75000, posted: false });
  expect(() => service.readClaim('unknown')).toThrow('Claim not found.');
  expect(createSessionAndAlert).not.toHaveBeenCalled();
});

test('Harbor estimate preserves quarter-hour input and whole-dollar rounding', () => {
  expect(assessAdjustment(service.readClaim('H-202'), 22)).toEqual({ creditCents: 69500, queue: 'Ready to pay' });
});

test('one imported failure is atomic, sends one Teams alert, and reset re-arms it', async () => {
  const initial = service.getWorklist();
  await expect(service.postAdjustment('H-202', input)).rejects.toThrow('Adjustment journal rejected: audit reason and credit in minor units');
  const { incident } = service.getWorklist();
  expect(service.readClaim('H-202')).toEqual(initial.claims.find(claim => claim.id === 'H-202'));
  expect(incident).toMatchObject({ claimId: 'H-202', requestId: expect.any(String) });
  expect(Sentry.captureException).toHaveBeenCalledWith(expect.any(TypeError), expect.objectContaining({
    tags: expect.objectContaining({ alert_path: 'instant' }),
    extra: expect.objectContaining(incident),
  }));
  await expect(createSessionAndAlert.mock.results[0].value).resolves.toBe('teams');
  expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({
    errorType: 'TypeError', service: 'd31cb88e-api', skipVulnerablePr: true,
    runEvidence: { requestId: incident.requestId },
    extra: expect.objectContaining({ ...incident, hours: 5.5, reason: 'corrected-time' }),
    promptAppendix: expect.stringContaining('Work in the terminal'),
  }));
  await expect(service.postAdjustment('H-202', input)).rejects.toMatchObject({ requestId: incident.requestId });
  expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
  expect(service.resetAdjustments()).toMatchObject({ success: true, cleared: 1 });
  expect(service.getWorklist()).toEqual(initial);
  await expect(service.postAdjustment('H-202', input)).rejects.toBeInstanceOf(TypeError);
  expect(service.getWorklist().incident.requestId).not.toBe(incident.requestId);
  expect(createSessionAndAlert).toHaveBeenCalledTimes(2);
});

test('a suppressed failure keeps its request reference without blocking the next alert', async () => {
  await expect(runWithLegacyAlertsSuppressed(() => service.postAdjustment('H-202', input)))
    .rejects.toMatchObject({ name: 'TypeError', requestId: expect.any(String) });
  expect(Sentry.captureException).toHaveBeenCalledTimes(1);
  expect(service.getWorklist().incident).toBeNull();
  expect(createSessionAndAlert).not.toHaveBeenCalled();

  await expect(service.postAdjustment('H-202', input)).rejects.toBeInstanceOf(TypeError);
  expect(service.getWorklist().incident).toMatchObject({ claimId: 'H-202', requestId: expect.any(String) });
  expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
});

test('current Harbor claim posts once with the expected audit reason and reset clears it', async () => {
  const initial = service.getWorklist();
  const result = await service.postAdjustment('H-204', { ...input, hours: 4 });
  expect(result.claim).toMatchObject({ creditCents: 60600, reason: 'corrected-time', posted: true });
  await expect(service.postAdjustment('H-204', input)).rejects.toMatchObject({ statusCode: 409 });
  expect(service.getWorklist().postedCount).toBe(1);
  expect(createSessionAndAlert).not.toHaveBeenCalled();
  service.resetAdjustments();
  expect(service.getWorklist()).toEqual(initial);
});

test.each([{ hours: '5.5' }, { hours: 5.4 }, { hours: 0 }, { hours: 5.5, reason: 'other' }])(
  'invalid input %p has no side effects', async data => {
    await expect(service.postAdjustment('H-202', { ...input, ...data })).rejects.toMatchObject({ statusCode: 400 });
    expect(service.getWorklist().incident).toBeNull();
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  },
);
