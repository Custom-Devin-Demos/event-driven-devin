process.env.NODE_ENV = 'test';

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve()),
}));

const { createSessionAndAlert } = require('../app/services/devin-session');
const { changePlan, validatePlanChange, getAccount } = require('../app/services/verticals/725fa70a');

const BELLA = 'SVC-0412-MOB';
const PETE = 'SVC-0498-MOB';

describe('My Telstra plan change (725fa70a)', () => {
  beforeEach(() => createSessionAndAlert.mockClear());

  test('moving Basic to Essential is submitted and applies straight away', async () => {
    const result = await changePlan({ serviceId: BELLA, targetPlanCode: 'UPM-ESSENTIAL-180GB' });
    expect(result).toMatchObject({
      success: true,
      previousPlan: 'Basic',
      newPlan: 'Essential',
      direction: 'upgrade',
      effective: 'immediately',
      extraDataGB: 130,
      monthlyDifference: 10,
    });
    expect(result.orderNumber).toMatch(/^TEL-[0-9A-F]{8}$/);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('moving Essential to Basic waits for the next payment date', async () => {
    const result = await changePlan({ serviceId: PETE, targetPlanCode: 'UPM-BASIC-50GB' });
    expect(result).toMatchObject({ direction: 'downgrade', effective: 'next-payment-date', monthlyDifference: -10 });
  });

  // Demo regression: the default selection (Premium) must keep failing so the incident flow fires.
  test('moving to Premium fails and raises the alert', async () => {
    await expect(changePlan({ serviceId: BELLA, targetPlanCode: 'UPM-PREMIUM-300GB-SAT' })).rejects.toThrow(TypeError);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0]).toMatchObject({ customer: '725fa70a', errorType: 'TypeError' });
  });

  test('rejects unknown services, unknown plans and the current plan', () => {
    expect(validatePlanChange({ serviceId: 'nope', targetPlanCode: 'UPM-BASIC-50GB' })).toMatchObject({ code: 'UNKNOWN_SERVICE' });
    expect(validatePlanChange({ serviceId: 'SVC-7731-NBN', targetPlanCode: 'UPM-BASIC-50GB' })).toMatchObject({ code: 'UNKNOWN_SERVICE' });
    expect(validatePlanChange({ serviceId: BELLA, targetPlanCode: 'UPM-MEGA-1GB' })).toMatchObject({ code: 'UNKNOWN_PLAN' });
    expect(validatePlanChange({ serviceId: BELLA, targetPlanCode: 'UPM-BASIC-50GB' })).toMatchObject({ code: 'SAME_PLAN' });
    expect(validatePlanChange({ serviceId: BELLA, targetPlanCode: 'UPM-PREMIUM-300GB-SAT' })).toBeNull();
  });

  test('account view joins each mobile service to its plan', () => {
    const bella = getAccount().services.find((s) => s.id === BELLA);
    expect(bella.plan).toMatchObject({ name: 'Basic', monthlyPrice: 64, dataGB: 50 });
  });
});
