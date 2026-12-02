/* global describe, expect, test, beforeEach, afterEach, jest */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/245a3003.html'), 'utf8');
const source = ['nextPixDate', 'validPixDate', 'pixScheduleDateError', 'pixDateLabel', 'orderedScheduledPix', 'schedulePix', 'amountBlock', 'onInput']
  .map((name) => html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`))[0]).join('\n');

function harness() {
  const state = {
    balance: 8432.17, pixLimit: { total: 5000, used: 350 }, tx: [], receipts: [], scheduledPix: [],
    draft: { step: 3, name: 'Pessoa fictícia', key: 'pessoa@exemplo.com.br', bank: 'Banco Exemplo', amount: 50, message: 'Teste' },
  };
  const input = { id: 'pix-schedule-date', value: '', setAttribute(name, value) { this[name] = value; } };
  const message = { value: 'Teste' };
  const error = { textContent: '' };
  const button = { disabled: true };
  const routes = [];
  let renders = 0;
  const api = new Function('STATE', 'document', 't', 'render', 'go', 'pad', 'crypto', `${source}; return { nextPixDate, validPixDate, pixScheduleDateError, pixDateLabel, orderedScheduledPix, schedulePix, onInput };`)(
    state, { getElementById: (id) => id === 'pix-schedule-date' ? input : id === 'pix-msg' ? message : id === 'pix-schedule-error' ? error : null, querySelector: () => button }, (key) => key, () => { renders++; }, (route) => routes.push(route), (n) => String(n).padStart(2, '0'), { getRandomValues: crypto.getRandomValues });
  return { state, input, message, error, button, routes, api, renders: () => renders };
}

describe('COG-1695 — Pix agendado', () => {
  beforeEach(() => { jest.useFakeTimers().setSystemTime(new Date(2026, 11, 2, 12)); });
  afterEach(() => { jest.useRealTimers(); });

  test('validates real future local-calendar dates across month/year and leap-day boundaries', () => {
    const { api } = harness();
    const now = new Date(2026, 11, 31, 23, 59);
    expect(api.nextPixDate(now)).toBe('2027-01-01');
    expect(api.validPixDate('2027-01-01', now)).toBe(true);
    for (const value of ['', '2026-12-30', '2026-12-31', '2027-02-29', '2027-04-31', '2027-13-01', '01/01/2027']) {
      expect(api.validPixDate(value, now)).toBe(false);
    }
    expect(api.validPixDate('2028-02-29', now)).toBe(true);
    expect(api.pixDateLabel('2027-01-01')).toBe('01/01/2027');
    expect(api.pixScheduleDateError('2026-12-31', now)).toBe('scheduleToday');
    expect(api.pixScheduleDateError('2026-12-30', now)).toBe('scheduleInvalid');
    expect(api.pixScheduleDateError('2027-01-01', now)).toBe('');
    expect(api.pixScheduleDateError('', now)).toBe('scheduleHint');
    expect(api.pixScheduleDateError('2027-02-29', now)).toBe('scheduleHint');
  });

  test('blocks empty, today and past dates without creating an appointment', () => {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    for (const [value, error] of [['', ''], ['2000-01-01', 'scheduleInvalid'], [today, 'scheduleToday']]) {
      const h = harness();
      h.input.value = value;
      h.api.schedulePix();
      expect(h.state.scheduledPix).toEqual([]);
      expect(h.state.draft.scheduleError).toBe(error);
      expect(h.state.draft.scheduleDate).toBe(value);
      expect(h.routes).toEqual([]);
      expect(h.renders()).toBe(1);
    }
  });

  test('clearing a date removes its error state but keeps confirmation disabled', () => {
    const h = harness();
    for (const previousDate of [h.api.nextPixDate(), '2000-01-01']) {
      h.input.value = previousDate;
      h.api.onInput({ target: h.input });
      h.input.value = '';
      h.api.onInput({ target: h.input });
      expect(h.input['aria-invalid']).toBe('false');
      expect(h.error.textContent).toBe('');
      expect(h.state.draft.scheduleError).toBe('');
      expect(h.button.disabled).toBe(true);
      h.api.schedulePix();
      expect(h.state.scheduledPix).toEqual([]);
      expect(h.routes).toEqual([]);
      expect(h.state.draft.scheduleError).toBe('');
    }
  });

  test('confirms once, preserving payee, amount and date without debiting or creating a receipt', () => {
    const h = harness();
    const draft = { ...h.state.draft };
    h.input.value = h.api.nextPixDate();
    h.api.schedulePix();
    h.api.schedulePix();
    expect(h.state.scheduledPix).toEqual([{ id: expect.any(String), name: draft.name, key: draft.key, bank: draft.bank, amount: 50, message: 'Teste', date: h.input.value }]);
    expect(h.routes).toEqual([`pix-agendado?id=${h.state.scheduledPix[0].id}`]);
    expect(h.state.draft).toBeNull();
    expect(h.state.balance).toBe(8432.17);
    expect(h.state.pixLimit.used).toBe(350);
    expect(h.state.tx).toEqual([]);
    expect(h.state.receipts).toEqual([]);
  });

  test('orders appointments closest first without altering the stored list', () => {
    const h = harness();
    h.state.scheduledPix = [{ name: 'B', date: '2028-02-01', amount: 10 }, { name: 'A', date: '2027-12-31', amount: 20 }, { name: 'C', date: '2028-01-02', amount: 30 }];
    expect(h.api.orderedScheduledPix().map((p) => p.name)).toEqual(['A', 'C', 'B']);
    expect(h.state.scheduledPix.map((p) => p.name)).toEqual(['B', 'A', 'C']);
  });

  test('rechecks balance and Pix limit before scheduling', () => {
    for (const [amount, error] of [[4700, 'overLimit'], [9000, 'insufficient']]) {
      const h = harness();
      h.state.draft.amount = amount;
      h.input.value = h.api.nextPixDate();
      h.api.schedulePix();
      expect(h.state.scheduledPix).toEqual([]);
      expect(h.state.draft.scheduleError).toBe(error);
    }
  });

  test('cannot schedule a draft while its immediate Pix is being authorized', () => {
    const h = harness();
    h.state.draft.sending = true;
    h.input.value = h.api.nextPixDate();
    h.api.schedulePix();
    expect(h.state.scheduledPix).toEqual([]);
    expect(h.routes).toEqual([]);
  });

  test('restores the matching appointment when an earlier confirmation is revisited', () => {
    const h = harness();
    h.input.value = h.api.nextPixDate();
    h.api.schedulePix();
    h.state.draft = { step: 3, name: 'Outro destinatário fictício', key: 'outro@exemplo.com.br', bank: 'Banco Exemplo', amount: 80, message: '' };
    h.api.schedulePix();
    const [first, second] = h.state.scheduledPix;
    expect(first.id).not.toBe(second.id);
    expect(h.routes).toEqual([`pix-agendado?id=${first.id}`, `pix-agendado?id=${second.id}`]);
    const screens = html.match(/const SCREENS = \{[\s\S]*?\n\};/)[0];
    const confirmation = new Function('STATE', 'location', 'URLSearchParams', 'pageHead', 't', 'esc', 'icon', 'money', 'pixDateLabel', `${screens}; return SCREENS['pix-agendado']();`)(
      h.state, { hash: `#pix-agendado?id=${first.id}` }, URLSearchParams, () => '', (key, vars = {}) => `${key} ${vars.name || vars.date || ''}`, String, () => '', (v) => `R$ ${v}`, h.api.pixDateLabel);
    expect(confirmation).toContain('Pessoa fictícia');
    expect(confirmation).not.toContain('Outro destinatário fictício');
    expect(confirmation).toContain('R$ 50');
  });

  test('does not reuse an expired confirmation link after a page reload', () => {
    const firstPage = harness();
    firstPage.input.value = firstPage.api.nextPixDate();
    firstPage.api.schedulePix();
    const reloadedPage = harness();
    reloadedPage.input.value = reloadedPage.api.nextPixDate();
    reloadedPage.api.schedulePix();
    expect(reloadedPage.state.scheduledPix[0].id).not.toBe(firstPage.state.scheduledPix[0].id);
  });

  test('revalidates a saved date when reopening the scheduling review', () => {
    const h = harness();
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const screens = html.match(/const SCREENS = \{[\s\S]*?\n\};/)[0];
    const review = new Function('STATE', 'CUSTOMER', 'pageHead', 't', 'esc', 'money', 'nextPixDate', 'pixScheduleDateError', 'validPixDate', 'amountBlock', `${screens}; return () => SCREENS['pix-enviar']();`)(
      h.state, {}, () => '', (key) => key, String, String, h.api.nextPixDate, h.api.pixScheduleDateError, h.api.validPixDate, () => null);
    for (const [value, error] of [[today, 'scheduleToday'], ['2000-01-01', 'scheduleInvalid'], [h.api.nextPixDate(), '']]) {
      Object.assign(h.state.draft, { scheduleMode: true, scheduleDate: value, scheduleError: '' });
      const markup = review();
      expect(h.state.draft.scheduleError).toBe(error);
      expect(markup).toContain(`aria-invalid="${!!error}"`);
      const button = markup.match(/<button\b[^>]*data-action="confirm-schedule"[^>]*>/)[0];
      expect(button.includes(' disabled')).toBe(!!error);
    }
  });

  test('keeps message edits if final date revalidation blocks the appointment', () => {
    const h = harness();
    h.input.value = '2000-01-01';
    h.message.value = 'Mensagem fictícia alterada';
    h.api.schedulePix();
    expect(h.state.draft.scheduleError).toBe('scheduleInvalid');
    expect(h.state.draft.message).toBe('Mensagem fictícia alterada');
    expect(h.state.scheduledPix).toEqual([]);
  });
});
