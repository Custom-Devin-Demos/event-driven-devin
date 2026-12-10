/* global afterEach, describe, expect, jest, test */
const fs = require('fs');
const path = require('path');
const { login, resumeSession, getAccount, logout, REMEMBER_ME_DAYS } = require('../app/services/verticals/66c8f8fc');

describe('My Verizon (66c8f8fc)', () => {
  test('login opens a session that can read the account', () => {
    const { sessionToken, name } = login({ userId: 'sidney.morgan', password: 'x', deviceId: 'd1' });
    expect(name).toBe('Sidney');
    expect(getAccount(sessionToken).bill.balanceCents).toBe(14237);
  });

  test('bill lines add up to the balance', () => {
    const { sessionToken } = login({ userId: 'sidney.morgan', password: 'x' });
    const { bill } = getAccount(sessionToken);
    expect(bill.lines.reduce((s, l) => s + l.amountCents, 0)).toBe(bill.balanceCents);
  });

  test('rejects unknown users and missing passwords', () => {
    expect(() => login({ userId: 'nobody', password: 'x' })).toThrow(/incorrect/);
    expect(() => login({ userId: 'sidney.morgan' })).toThrow(/password/);
  });

  test('account requires a session and logout closes it', () => {
    expect(() => getAccount('nope')).toThrow(/Sign in/);
    const { sessionToken } = login({ userId: 'sidney.morgan', password: 'x' });
    logout({ sessionToken });
    expect(() => getAccount(sessionToken)).toThrow(/Sign in/);
  });

  test('page is in English and shows no demo notice', () => {
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/66c8f8fc.html'), 'utf8');
    expect(html).toContain('<html lang="en">');
    for (const id of ['loginForm', 'rememberMe', 'tabbar']) expect(html).toContain(`id="${id}"`);
    expect(html).not.toMatch(/demo|synthetic|NOT ACTUALLY/i);
  });
  describe('Remember me on reopen (MBA-4058)', () => {
    const signIn = (rememberMe, deviceId = 'iphone-1') =>
      login({ userId: 'sidney.morgan', password: 'x', rememberMe, deviceId });

    afterEach(() => jest.useRealTimers());

    test('reopening with the remember token lands signed in on the account', () => {
      const { rememberToken } = signIn(true);
      const { sessionToken, name } = resumeSession({ token: rememberToken, deviceId: 'iphone-1' });
      expect(name).toBe('Sidney');
      expect(getAccount(sessionToken).bill.balanceCents).toBe(14237);
    });

    test('without Remember me no token is issued and reopening asks to sign in', () => {
      const res = signIn(false);
      expect(res.rememberToken).toBeUndefined();
      expect(() => resumeSession({ token: undefined, deviceId: 'iphone-1' })).toThrow(/sign in again/);
    });

    test('sign out still forgets the device', () => {
      const { sessionToken, rememberToken } = signIn(true);
      logout({ sessionToken, token: rememberToken });
      expect(() => resumeSession({ token: rememberToken, deviceId: 'iphone-1' })).toThrow(/sign in again/);
    });

    test(`a token older than ${REMEMBER_ME_DAYS} days asks to sign in`, () => {
      jest.useFakeTimers({ now: Date.now() });
      const { rememberToken } = signIn(true);
      jest.setSystemTime(Date.now() + (REMEMBER_ME_DAYS - 1) * 86400000);
      expect(resumeSession({ token: rememberToken, deviceId: 'iphone-1' }).name).toBe('Sidney');
      jest.setSystemTime(Date.now() + 2 * 86400000);
      expect(() => resumeSession({ token: rememberToken, deviceId: 'iphone-1' })).toThrow(/sign in again/);
    });

    test('a token is only valid on the device it was issued to', () => {
      const { rememberToken } = signIn(true, 'iphone-1');
      expect(() => resumeSession({ token: rememberToken, deviceId: 'android-1' })).toThrow(/sign in again/);
    });

    test('signing in again without Remember me forgets the device', () => {
      const { rememberToken } = signIn(true);
      signIn(false);
      expect(() => resumeSession({ token: rememberToken, deviceId: 'iphone-1' })).toThrow(/sign in again/);
    });

    test('remembering a second device keeps the first one signed in', () => {
      const first = signIn(true, 'iphone-1');
      signIn(true, 'pixel-1');
      expect(resumeSession({ token: first.rememberToken, deviceId: 'iphone-1' }).name).toBe('Sidney');
    });
  });
});
