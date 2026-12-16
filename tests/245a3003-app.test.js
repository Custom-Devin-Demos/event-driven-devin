/* global describe, expect, test */

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/245a3003.html'), 'utf8');

describe('banking app replica', () => {
  test('the Pix receipt offers a Compartilhar comprovante action', () => {
    expect(html).toContain('data-testid="pix-receipt"');
    expect(html).toContain("shareReceipt: 'Compartilhar comprovante'");
    expect(html).toContain("receiptFooter: 'Comprovante gerado no app Bradesco · dados fictícios'");
    const receipt = html.match(/\n  comprovante\(\) \{[\s\S]*?\n  \},\n/)[0];
    expect(receipt).toContain('data-action="share-receipt"');
    expect(receipt).toContain("t('shareReceipt')");
    expect(html).toContain("case 'share-receipt': shareReceipt(el.dataset.id); break;");
  });

  test('shares the opened Pix receipt, falling back to the clipboard', async () => {
    const src = ['receiptText', 'shareReceipt'].map((n) => html.match(new RegExp(`function ${n}\\([\\s\\S]*?\\n}\\n`))[0]).join('\n');
    const texts = { 'pt-BR': {} };
    Object.assign(texts['pt-BR'], { receiptShareTitle: 'Comprovante Pix', sentTitle: 'Pix enviado!', value: 'Valor', payee: 'Recebedor', key: 'Chave', payer: 'Pagador', dateTime: 'Data e hora', description: 'Mensagem', txId: 'ID da transação', receiptFooter: 'Comprovante gerado no app Bradesco · dados fictícios', receiptCopied: 'copiado', receiptCopyFailed: 'falhou' });
    const run = (navigator) => {
      const toasts = [];
      const STATE = { receipts: [
        { id: 'r1', name: 'Ana Souza', bank: 'Banco Exemplo S.A.', key: 'ana@exemplo.com.br', amount: 20, when: '02/12/2026', txId: 'E1DEMO', message: '' },
        { id: 'r2', name: 'Lucas Martins', bank: 'Banco Exemplo S.A.', key: 'lucas@exemplo.com.br', amount: 35, when: '01/12/2026', txId: 'E2DEMO', message: 'almoço' },
      ] };
      const share = new Function('STATE', 'navigator', 't', 'money', 'CUSTOMER', 'toast', `${src}; return shareReceipt;`)(
        STATE, navigator, (k) => texts['pt-BR'][k], (v) => `R$ ${v}`, { fullName: 'Mariana A. Alves' }, (m) => toasts.push(m));
      return { share, toasts };
    };

    const shared = [];
    let r = run({ share: (d) => { shared.push(d); return Promise.resolve(); } });
    r.share('r2');
    expect(shared).toHaveLength(1);
    expect(shared[0].text).toContain('Lucas Martins');
    expect(shared[0].text).toContain('E2DEMO');
    expect(shared[0].text).not.toContain('E1DEMO');
    expect(shared[0].text.split('\n').pop()).toBe('Comprovante gerado no app Bradesco · dados fictícios');

    const copied = [];
    r = run({ clipboard: { writeText: (txt) => { copied.push(txt); return Promise.resolve(); } } });
    r.share('r1');
    await new Promise((res) => setTimeout(res, 0));
    expect(copied[0]).toContain('E1DEMO');
    expect(r.toasts).toEqual(['copiado']);

    r = run({ clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    r.share('r1');
    await new Promise((res) => setTimeout(res, 0));
    expect(r.toasts).toEqual(['falhou']);

    r = run({});
    r.share('r1');
    expect(r.toasts).toEqual(['falhou']);

    const afterShare = [];
    const clipboard = { writeText: (txt) => { afterShare.push(txt); return Promise.resolve(); } };
    r = run({ share: () => Promise.reject(Object.assign(new Error('cancel'), { name: 'AbortError' })), clipboard });
    r.share('r1');
    await new Promise((res) => setTimeout(res, 0));
    expect(afterShare).toHaveLength(0);
    expect(r.toasts).toEqual([]);

    r = run({ share: () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' })), clipboard });
    r.share('r1');
    await new Promise((res) => setTimeout(res, 0));
    expect(afterShare[0]).toContain('E1DEMO');
    expect(r.toasts).toEqual(['copiado']);
  });

  test('links the BIA shortcut and supports the five-iPhone view', () => {
    expect(html).toContain("biaUrl: '/bradesco/bia'");
    expect(html).toContain('5-iphones');
    expect(html.match(/name: 'iPhone [^']+'/g)).toHaveLength(5);
  });

  test('ships a dark theme by default with the same tokens as the light one', () => {
    const themes = new Function(`${html.match(/const THEMES = \{[\s\S]*?\n\};\n/)[0]}; return THEMES;`)();
    expect(Object.keys(themes.dark).sort()).toEqual(Object.keys(themes.light).sort());
    expect(themes.dark['color-scheme']).toBe('dark');
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const theme of [themes.light, themes.dark]) {
    for (const bg of ['--bg', '--surface', '--surface-2', '--brand-soft']) {
      expect(contrast(theme['--brand-text'], theme[bg])).toBeGreaterThanOrEqual(4.5);
    }
  }
    expect(html).toContain("theme: 'dark'");
    expect(html).toContain('data-action="toggle-theme"');
    expect(html).toContain("params.get('theme')");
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
