/* global describe, expect, test */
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

  describe('Remember me (MBA-4059)', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const signIn = (deviceId, rememberMe = true) => login({ userId: 'sidney.morgan', password: 'x', rememberMe, deviceId });

    test('reopening the app with Remember me lands signed in', () => {
      const { rememberToken } = signIn('ios-reopen');
      const { sessionToken, name } = resumeSession({ token: rememberToken, deviceId: 'ios-reopen' });
      expect(name).toBe('Sidney');
      expect(getAccount(sessionToken).bill.balanceCents).toBe(14237);
    });

    test('without Remember me there is nothing to resume', () => {
      expect(signIn('ios-no-remember', false).rememberToken).toBeUndefined();
      expect(() => resumeSession({ token: undefined, deviceId: 'ios-no-remember' })).toThrow(/expired/);
    });

    test('signing in without Remember me revokes the device\'s earlier token', () => {
      const { rememberToken } = signIn('ios-opt-out');
      signIn('ios-opt-out', false);
      expect(() => resumeSession({ token: rememberToken, deviceId: 'ios-opt-out' })).toThrow(/expired/);
    });

    test('sign out forgets the device', () => {
      const { sessionToken, rememberToken } = signIn('ios-signout');
      logout({ sessionToken, token: rememberToken });
      expect(() => resumeSession({ token: rememberToken, deviceId: 'ios-signout' })).toThrow(/expired/);
    });

    test('a token from another device is rejected', () => {
      const { rememberToken } = signIn('ios-owner');
      expect(() => resumeSession({ token: rememberToken, deviceId: 'android-other' })).toThrow(/expired/);
    });

    test('each device keeps its own token', () => {
      const a = signIn('ios-a');
      const b = signIn('android-b');
      expect(resumeSession({ token: a.rememberToken, deviceId: 'ios-a' }).name).toBe('Sidney');
      expect(resumeSession({ token: b.rememberToken, deviceId: 'android-b' }).name).toBe('Sidney');
    });

    test(`a token older than ${REMEMBER_ME_DAYS} days asks to sign in`, () => {
      const realNow = Date.now;
      try {
        const { rememberToken } = signIn('ios-old');
        const signedInAt = realNow();
        Date.now = () => signedInAt + (REMEMBER_ME_DAYS - 1) * DAY_MS;
        expect(resumeSession({ token: rememberToken, deviceId: 'ios-old' }).name).toBe('Sidney');
        Date.now = () => signedInAt + (REMEMBER_ME_DAYS + 1) * DAY_MS;
        expect(() => resumeSession({ token: rememberToken, deviceId: 'ios-old' })).toThrow(/expired/);
      } finally {
        Date.now = realNow;
      }
    });
  });

  test('page is in English and shows no demo notice', () => {
    const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/66c8f8fc.html'), 'utf8');
    expect(html).toContain('<html lang="en">');
    for (const id of ['loginForm', 'rememberMe', 'tabbar']) expect(html).toContain(`id="${id}"`);
    expect(html).not.toMatch(/demo|synthetic|NOT ACTUALLY/i);
  });
});
