/* global describe, expect, test */
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/245a3003.html'), 'utf8');

function searchHarness() {
  const functions = ['statementOnNavigate', 'statementNormalize', 'statementAmount', 'statementTransactions', 'statementHighlight', 'statementCount', 'statementRow', 'statementResults', 'statementUpdate', 'statementFilter', 'txRow']
    .map((name) => html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}\\n`))[0]).join('\n');
  const constants = ['STATE', 'STATEMENT_TEXTS'].map((name) => html.match(new RegExp(`const ${name} = \\{[\\s\\S]*?\\n\\};`))[0]).join('\n');
  const escape = html.match(/const esc = .*;/)[0];
  return new Function('money', 'icon', 'dayLabel', `${constants}
    const nodes = { 'statement-count': { textContent: '' }, 'statement-results': { innerHTML: '' } };
    const document = { getElementById: (id) => nodes[id], querySelectorAll: () => [] };
    const location = { hash: '#extrato' };
    ${escape}
    const STATEMENT_SEARCH = { query: '' };
    ${functions}
    return { STATE, STATEMENT_SEARCH, location, nodes, statementOnNavigate, statementTransactions, statementHighlight, statementAmount, statementResults, statementUpdate, statementFilter };
  `)((value) => `R$ ${value.toFixed(2)}`, () => '', (day) => `Dia ${day}`);
}

describe('Busca no extrato (COG-1696)', () => {
  test('updates the persistent live count node instead of replacing it while typing', () => {
    const h = searchHarness();
    const countNode = h.nodes['statement-count'];
    h.STATEMENT_SEARCH.query = 'Ana';
    h.statementUpdate();
    expect(countNode.textContent).toBe('1 lançamento encontrado');
    h.STATEMENT_SEARCH.query = '';
    h.statementUpdate();
    expect(h.nodes['statement-count']).toBe(countNode);
    expect(countNode.textContent).toBe('8 lançamentos encontrados');
    h.statementFilter('in');
    expect(h.nodes['statement-count']).toBe(countNode);
    expect(countNode.textContent).toBe('2 lançamentos encontrados');
    expect(h.nodes['statement-results'].innerHTML).not.toContain('id="statement-count"');
  });

  test('clears an old search when leaving Extrato so a new Pix is not hidden on return', () => {
    const h = searchHarness();
    h.STATEMENT_SEARCH.query = 'Ana';
    h.location.hash = '#pix-enviar';
    h.statementOnNavigate();
    h.STATE.tx.unshift({ id: 'new-pix', title: 'Pix enviado · Contato Fictício', amount: -10, kind: 'pix', day: 0 });
    h.location.hash = '#extrato';
    h.statementOnNavigate();
    expect(h.STATEMENT_SEARCH.query).toBe('');
    expect(h.statementTransactions()[0].id).toBe('new-pix');
  });

  test('finds partial names without case or accent sensitivity and preserves category filters', () => {
    const h = searchHarness();
    h.STATEMENT_SEARCH.query = '  aNA  ';
    expect(h.statementTransactions().map((tx) => tx.id)).toEqual(['t7']);
    expect(h.statementHighlight('Pix enviado · Ana Souza')).toBe('Pix enviado · <mark class="statement-match">Ana</mark> Souza');
    h.STATE.filter = 'in';
    expect(h.statementTransactions()).toEqual([]);
    h.STATE.filter = 'all';
    h.STATEMENT_SEARCH.query = 'FARMACIA';
    expect(h.statementTransactions().map((tx) => tx.id)).toEqual(['t6']);
    expect(h.statementHighlight('Farmácia Saúde Já')).toContain('>Farmácia</mark>');
  });

  test('matches exact currency values, not substrings or rounded whole amounts', () => {
    const h = searchHarness();
    for (const query of ['50', 'R$ 50,00', '50.00', '50,0', '-50,00', '- R$ 50,00', '+ R$ 50,00']) {
      h.STATEMENT_SEARCH.query = query;
      expect(h.statementTransactions().map((tx) => tx.id)).toEqual(['t8']);
      expect(h.statementResults()).toContain('<mark class="statement-match">R$ 50.00</mark>');
    }
    h.STATEMENT_SEARCH.query = '150';
    expect(h.statementTransactions().map((tx) => tx.id)).toEqual(['t1']);
    h.STATEMENT_SEARCH.query = '47,90';
    expect(h.statementTransactions().map((tx) => tx.id)).toEqual(['t6']);
    expect(h.statementAmount('R$ 6.850,00')).toBe(685000);
    expect(h.statementAmount('1.234')).toBe(123400);
    expect(h.statementAmount('50,001')).toBeNull();
    expect(h.statementAmount('50abc')).toBeNull();
  });

  test('shows the empty state with a clear action and restores the list after clearing', () => {
    const h = searchHarness();
    const all = h.statementTransactions().length;
    h.STATEMENT_SEARCH.query = 'Sem correspondência';
    expect(h.statementResults()).toContain('Nenhum lançamento encontrado');
    expect(h.statementResults()).toContain('data-statement-clear');
    expect(h.statementResults()).not.toContain('row-item');
    h.STATEMENT_SEARCH.query = '';
    expect(h.statementTransactions()).toHaveLength(all);
    expect(h.statementResults()).not.toContain('Nenhum lançamento encontrado');
  });

  test('escapes names and treats markup and regex characters as literal search text', () => {
    const h = searchHarness();
    h.STATEMENT_SEARCH.query = '\u0301';
    expect(h.statementHighlight('Ana')).toBe('Ana');
    h.STATEMENT_SEARCH.query = '<img';
    expect(h.statementHighlight('<img src=x>')).toBe('<mark class="statement-match">&lt;img</mark> src=x&gt;');
    h.STATEMENT_SEARCH.query = '[';
    expect(h.statementHighlight('Loja [demo]')).toContain('>[</mark>');
    h.STATEMENT_SEARCH.query = 'ana';
    expect(h.statementHighlight('Ana e Ana').match(/<mark/g)).toHaveLength(2);
  });
});
