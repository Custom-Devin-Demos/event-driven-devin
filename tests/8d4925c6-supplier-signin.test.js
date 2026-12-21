jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn().mockResolvedValue({}),
}));

const {
  startSignIn,
  verifySignIn,
  getTenant,
  demoUsers,
  TENANTS,
  COHORT_SIGNING_KEY,
} = require('../app/services/verticals/8d4925c6');
const { createSessionAndAlert } = require('../app/services/devin-session');

const PASSWORD = 'Demo@1234';

async function challengeFor(tenant, userId) {
  const { challenge } = await startSignIn({ tenant, userId, password: PASSWORD });
  return challenge.token;
}

describe('Aramco supplier portal sign-in', () => {
  beforeEach(() => {
    createSessionAndAlert.mockClear();
  });

  it('signs in the shared supplier on every tenant', async () => {
    for (const slug of Object.keys(TENANTS)) {
      const token = await challengeFor(slug, 'vendor.10048213');
      const result = await verifySignIn({ tenant: slug, token, code: '482913' });
      expect(result.session).toMatchObject({ vendorId: '10048213', signingKeyId: 'sp-sign-2025-11' });
    }
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  // Demo regression: the rotated signing key is intentionally not trusted yet.
  it('fails with HTTP 500 and alerts for the tenant user on the rotated signing key', async () => {
    const token = await challengeFor('nouf', 'vendor.10071946');
    await expect(verifySignIn({ tenant: 'nouf', token, code: '482913' }))
      .rejects.toThrow(/reading 'algorithm'/);

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    const alert = createSessionAndAlert.mock.calls[0][0];
    expect(alert.customer).toBe('8d4925c6');
    expect(alert.service).toBe('aramco-identity-gateway');
    expect(alert.verticalLabel).toBe(TENANTS.nouf.label);
    expect(alert.tags).toContainEqual({ key: 'signing_key_id', value: 'sp-sign-2026-12-nouf' });
    expect(alert.tags).toContainEqual({ key: 'route', value: '/api/8d4925c6/nouf/verify' });
  });

  it('rejects a tampered token and a bad code as handled errors without alerting', async () => {
    const token = await challengeFor('nouf', 'vendor.10048213');
    const tampered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;

    await expect(verifySignIn({ tenant: 'nouf', token: tampered, code: '482913' }))
      .rejects.toMatchObject({ name: 'AuthenticationError', statusCode: 401 });
    await expect(verifySignIn({ tenant: 'nouf', token: 'not-a-token', code: '482913' }))
      .rejects.toMatchObject({ statusCode: 401 });
    const forgedHeader = Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'attacker-chosen-key' })).toString('base64url');
    await expect(verifySignIn({ tenant: 'nouf', token: [forgedHeader, ...token.split('.').slice(1)].join('.'), code: '482913' }))
      .rejects.toMatchObject({ name: 'AuthenticationError', statusCode: 401 });
    await expect(verifySignIn({ tenant: 'nouf', token, code: '12' }))
      .rejects.toMatchObject({ name: 'ValidationError', code: 'INVALID_CODE', statusCode: 400 });
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  it('rejects wrong credentials and unknown tenants as 400s', async () => {
    await expect(startSignIn({ tenant: 'nouf', userId: 'vendor.10071946', password: 'nope' }))
      .rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', statusCode: 400 });
    await expect(startSignIn({ tenant: 'nope', userId: 'vendor.10048213', password: PASSWORD }))
      .rejects.toMatchObject({ code: 'UNKNOWN_TENANT', statusCode: 400 });
    expect(getTenant('')).toBeUndefined();
    expect(getTenant('NOUF')).toBe(TENANTS.nouf);
    expect(demoUsers('nope')).toBeUndefined();
  });

  it('gives every tenant its own signing key and never exposes passwords', () => {
    const keyIds = Object.values(TENANTS).map((tenant) => COHORT_SIGNING_KEY[tenant.user.signingCohort]);
    expect(new Set(keyIds).size).toBe(keyIds.length);
    expect(keyIds.every(Boolean)).toBe(true);
    expect(JSON.stringify(demoUsers('nouf'))).not.toContain(PASSWORD);
  });
});
