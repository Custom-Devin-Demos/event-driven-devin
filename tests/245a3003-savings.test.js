/* global describe, expect, test, jest */
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/245a3003.html'), 'utf8');

function savingsHarness() {
  const STATE = { balance: 8432.17, hideBalance: false, tx: [] };
  const SAVINGS = new Function(`${html.match(/const SAVINGS = .*;\n/)[0]}; return SAVINGS;`)();
  SAVINGS.editing = true;
  const input = { value: '', focus: jest.fn(), setAttribute: jest.fn() };
  const elements = {
    'savings-amount': input, 'savings-error': { textContent: '' },
    screen: { scrollTop: 180 }, 'savings-title': { setAttribute: jest.fn(), focus: jest.fn() },
  };
  const document = { getElementById: (id) => elements[id] };
  const render = jest.fn();
  const toast = jest.fn();
  const funcs = ['parseAmount', 'savingsPercent', 'savingsAmount', 'savingsBlock', 'savingsCard', 'saveToGoal', 'onSavingsInput']
    .map((name) => html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`))[0]).join('\n');
  const dict = new Function(`${html.match(/const TEXTS = \{[\s\S]*?\n\};\n/)[0]}; return TEXTS['pt-BR'];`)();
  const t = (key, vars = {}) => dict[key].replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
  const api = new Function('STATE', 'SAVINGS', 'document', 'render', 'toast', 't', 'money', 'esc',
    `${funcs}; return { savingsPercent, savingsAmount, savingsBlock, savingsCard, saveToGoal, onSavingsInput };`)(
    STATE, SAVINGS, document, render, toast, t,
    (value) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }), (s) => s);
  const submit = (value) => {
    input.value = value;
    const event = { target: { id: 'savings-form' }, preventDefault: jest.fn() };
    api.saveToGoal(event);
    return event;
  };
  return { ...api, STATE, SAVINGS, elements, input, render, toast, submit };
}

describe('Metas de economia — COG-1697', () => {
  test('Início shows Viagem with saved/target values and an accessible percentage', () => {
    const app = savingsHarness();
    const card = app.savingsCard().replace(/\s/g, ' ');
    expect(card).toContain('Viagem');
    expect(card).toContain('R$ 3.250,00');
    expect(card).toContain('R$ 5.000,00');
    expect(card).toContain('aria-valuenow="65"');
    expect(card).toContain('width:65%');
    expect(card).toContain('65%');
    expect(card).toContain('Faltam R$ 1.750,00 para sua viagem');
    expect(html.match(/inicio\(\) \{[\s\S]*?\n  \},/)[0]).toContain('${savingsCard()}');
    app.STATE.hideBalance = true;
    expect(app.savingsCard()).not.toContain('3.250');
    expect(app.savingsCard()).not.toContain('5.000');
  });

  test('Guardar updates immediately, debits the demo balance and records the transfer once', () => {
    const app = savingsHarness();
    expect(app.submit('250,50').preventDefault).toHaveBeenCalled();
    expect(app.SAVINGS.saved).toBe(3500.5);
    expect(app.savingsPercent()).toBe(70);
    expect(app.STATE.balance).toBe(8181.67);
    expect(app.STATE.tx).toEqual([expect.objectContaining({ amount: -250.5, kind: 'savings' })]);
    expect(app.render).toHaveBeenCalledTimes(1);
    expect(app.SAVINGS.editing).toBe(false);
    expect(app.elements.screen.scrollTop).toBe(180);
    app.submit('250,50');
    expect(app.STATE.tx).toHaveLength(1);
  });

  test('completion appears only at the exact target, with Guardar disabled', () => {
    const app = savingsHarness();
    app.submit('1.749,99');
    expect(app.savingsPercent()).toBe(99);
    expect(app.savingsCard()).not.toContain('Meta concluída!');
    app.SAVINGS.editing = true;
    app.submit('0,01');
    expect(app.SAVINGS.saved).toBe(5000);
    expect(app.savingsPercent()).toBe(100);
    expect(app.savingsCard()).toContain('Meta concluída!');
    expect(app.savingsCard()).toMatch(/data-action="savings-open"[^>]*disabled/);
    expect(app.toast).toHaveBeenLastCalledWith('Meta concluída!');
  });

  test.each(['', '0', '-10', 'abc', 'abc100', '1,234', '0,001', '0.500', 'Infinity', '1e3', '1.750,01'])
  ('rejects invalid or above-target input %p without moving money', (value) => {
    const app = savingsHarness();
    app.submit(value);
    expect(app.SAVINGS.saved).toBe(3250);
    expect(app.STATE.balance).toBe(8432.17);
    expect(app.STATE.tx).toHaveLength(0);
    expect(app.elements['savings-error'].textContent).not.toBe('');
    expect(app.input.setAttribute).toHaveBeenCalledWith('aria-invalid', 'true');
  });

  test('rejects insufficient balance and accepts supported currency formats', () => {
    const app = savingsHarness();
    app.STATE.balance = 1;
    app.submit('1,01');
    expect(app.elements['savings-error'].textContent).toBe('Saldo insuficiente');
    expect(app.SAVINGS.saved).toBe(3250);
    expect(app.savingsAmount('R$ 1.234,56')).toBe(1234.56);
    expect(app.savingsAmount('20.50')).toBe(20.5);
    expect(app.savingsAmount('1.234')).toBe(1234);
  });

  test('preserves the savings draft when the card redraws', () => {
    const app = savingsHarness();
    app.onSavingsInput({ target: { id: 'savings-amount', value: '123,45' } });
    app.STATE.hideBalance = true;
    expect(app.savingsCard()).toContain('value="123,45"');
    app.submit('123,45');
    expect(app.SAVINGS.amountInput).toBe('');
  });

  test('does not disclose a hidden remainder through validation', () => {
    const app = savingsHarness();
    app.STATE.hideBalance = true;
    app.submit('3000');
    expect(app.elements['savings-error'].textContent).toBe('O valor ultrapassa o que falta para concluir a meta.');
  });
});
