/* global describe, expect, test */

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/245a3003.html'), 'utf8');

describe('banking app replica', () => {
  test('keeps the planted defect: the Pix receipt has no share action', () => {
    expect(html).toContain('data-testid="pix-receipt"');
    expect(html).not.toMatch(/compartilhar comprovante/i);
  });

  test('links the BIA shortcut and supports the five-iPhone view', () => {
    expect(html).toContain("biaUrl: '/bradesco/bia'");
    expect(html).toContain('5-iphones');
    expect(html.match(/name: 'iPhone [^']+'/g)).toHaveLength(5);
  });

  test('parses pt-BR and dot-decimal amounts', () => {
    const parseAmount = new Function(`${html.match(/function parseAmount[\s\S]*?\n}\n/)[0]}; return parseAmount;`)();
    expect(parseAmount('20,50')).toBe(20.5);
    expect(parseAmount('20.50')).toBe(20.5);
    expect(parseAmount('1.234,56')).toBe(1234.56);
    expect(parseAmount('1.234')).toBe(1234);
    expect(parseAmount('abc')).toBe(0);
    expect(parseAmount('- R$ 23,50')).toBe(0);
  });

  test('blocks amounts above the balance or the remaining Pix limit', () => {
    const amountBlock = new Function('STATE', `${html.match(/function amountBlock[\s\S]*?\n}\n/)[0]}; return amountBlock;`);
    const check = amountBlock({ balance: 8000, pixLimit: { total: 5000, used: 350 } });
    expect(check(100)).toBeNull();
    expect(check(4700)).toBe('overLimit');
    expect(check(9000)).toBe('insufficient');
    expect(amountBlock({ balance: 8000, pixLimit: { total: 5000, used: 512.19 } })(4487.81)).toBeNull();
  });
});
