/* global describe, expect, jest, test, beforeEach */

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn().mockResolvedValue(undefined),
}));

const { createSessionAndAlert } = require('../app/services/devin-session');
const {
  submitAccessRequest, retrievePassword, checkInRequest, getWorkspace, resetDemo,
} = require('../app/services/verticals/a137e241');

const valid = { reason: 'Investigate failed nightly load', durationMinutes: 60 };

describe('BeyondTrust Password Safe access request (a137e241)', () => {
  beforeEach(() => createSessionAndAlert.mockClear());

  test('requesting the Snowflake service account crashes the release and alerts', async () => {
    await expect(submitAccessRequest({ accountId: 'svc-snowflake-etl', ...valid, devinOrgId: 'org_x' })).rejects.toThrow(TypeError);
    expect(createSessionAndAlert).toHaveBeenCalledWith(expect.objectContaining({ customer: 'a137e241', devinOrgId: 'org_x' }));
  });

  test('reports off keeps the failure but skips the alert', async () => {
    await expect(submitAccessRequest({ accountId: 'svc-snowflake-etl', ...valid, alertsSuppressed: true })).rejects.toThrow(TypeError);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('a Windows password request is auto-approved, retrievable and can be checked in, per demo browser', async () => {
    const { success, request } = await submitAccessRequest({ accountId: 'ehr-administrator', ...valid, demoId: 't1' });
    expect(success).toBe(true);
    expect(request).toMatchObject({ status: 'Approved', type: 'Password', platform: 'Windows', rotateOnCheckin: true });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
    const password = retrievePassword('t1', request.requestId);
    expect(password).toMatch(/^\S{10,}$/);
    expect(retrievePassword('t1', request.requestId)).toBe(password);
    expect(JSON.stringify(getWorkspace('t1'))).not.toContain(password);
    expect(getWorkspace('other').requests.some((r) => r.requestId === request.requestId)).toBe(false);
    expect(checkInRequest('t1', request.requestId).status).toBe('Checked in');
    expect(() => retrievePassword('t1', request.requestId)).toThrow('no active password release');
    resetDemo('t1');
    expect(getWorkspace('t1').requests.some((r) => r.requestId === request.requestId)).toBe(false);
  });

  test('a Linux session request uses SSH', async () => {
    const { request } = await submitAccessRequest({ accountId: 'epic-root', ...valid, accessType: 'session', demoId: 't2' });
    expect(request.type).toBe('SSH Session');
  });

  test('policy violations are validation errors, not incidents', async () => {
    await expect(submitAccessRequest({ accountId: 'svc-snowflake-etl', durationMinutes: 60, reason: '' })).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(submitAccessRequest({ accountId: 'claims-sa', ...valid, durationMinutes: 600 })).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(submitAccessRequest({ accountId: 'claims-sa', ...valid, ticketSystem: 'ServiceNow' })).rejects.toMatchObject({ name: 'ValidationError' });
    await expect(submitAccessRequest({ accountId: 'aws-breakglass', ...valid, accessType: 'session' })).rejects.toMatchObject({ name: 'ValidationError' });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('workspace exposes accounts, approvals, sessions with command logs, and brokers', () => {
    const ws = getWorkspace('fresh');
    expect(ws.accounts.find((a) => a.id === 'svc-snowflake-etl')).toMatchObject({ platform: 'Snowflake', status: 'Available' });
    expect(ws.approvals.every((a) => a.status === 'Pending')).toBe(true);
    expect(ws.sessions.completed[0].commandLog.length).toBeGreaterThan(0);
    expect(ws.resourceBrokers).toHaveLength(3);
  });
});
