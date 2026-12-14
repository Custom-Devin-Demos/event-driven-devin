/* global document, localStorage, fetch */
(() => {
  const $ = id => document.getElementById(id);
  const identity = key => { try { return localStorage.getItem(key) || undefined; } catch { return undefined; } };
  const usd = cents => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  const date = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  const LABEL = { ready: 'Ready to file', filing: 'Filing…', filed: 'Filed', failed: 'Not filed' };
  let state = null, busy = false;

  const selected = () => state.returns.filter(r => r.selected && r.status !== 'filed');

  function render() {
    $('company').textContent = state.company.name;
    $('sum-count').textContent = state.returns.length;
    $('sum-sales').textContent = usd(state.returns.reduce((s, r) => s + r.taxableSales, 0));
    $('sum-tax').textContent = usd(state.returns.reduce((s, r) => s + r.taxCollected, 0));
    $('rows').replaceChildren(...state.returns.map(r => {
      const tr = el('tr');
      const check = el('td', undefined, 'check'); const box = el('input'); box.type = 'checkbox';
      box.checked = r.selected; box.disabled = busy || r.status === 'filed'; box.setAttribute('aria-label', `Select ${r.name}`);
      box.addEventListener('change', () => { r.selected = box.checked; render(); });
      check.append(box);
      const name = el('td'); name.append(el('span', r.jurisdiction, 'code'), document.createTextNode(` ${r.name}`)); if (r.newRegistration) name.append(el('span', 'New registration', 'new'));
      const status = el('td'); status.append(el('span', LABEL[r.status], `badge ${r.status}`));
      tr.append(check, name, el('td', r.agency), el('td', r.frequency), el('td', usd(r.taxableSales), 'num'), el('td', usd(r.taxCollected), 'num'),
        el('td', r.dueDate ? date(r.dueDate) : '–', 'mono'), status, el('td', r.confirmation || '–', 'mono'));
      return tr;
    }));
    const open = state.returns.filter(r => r.status !== 'filed');
    $('all').checked = open.length > 0 && open.every(r => r.selected); $('all').disabled = busy || !open.length;
    const n = selected().length;
    $('selection').textContent = `${n} return${n === 1 ? '' : 's'} selected · ${state.periodLabel}`;
    $('file').disabled = busy || !n;
    $('file').textContent = busy ? 'Filing returns…' : `Prepare & file ${n || ''} return${n === 1 ? '' : 's'}`.replace('  ', ' ');
    $('period').disabled = busy;
  }

  function banner(kind, title, text, detail) {
    const b = $('banner'); b.hidden = false; b.className = `banner${kind === 'ok' ? ' ok' : ''}`;
    b.replaceChildren(el('strong', title), document.createTextNode(text));
    if (detail) { b.append(document.createTextNode(' ')); b.append(el('code', detail)); }
  }

  async function file() {
    const batch = selected(); if (busy || !batch.length) return;
    busy = true; $('banner').hidden = true; batch.forEach(r => { r.status = 'filing'; }); render();
    try {
      const res = await fetch('/api/b72e02a4/returns/file', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ period: state.period, jurisdictions: batch.map(r => r.jurisdiction), devinUserId: identity('devinUserId'), devinOrgId: identity('devinOrgId'), devinEmail: identity('devinEmail') }),
      });
      const body = await res.json();
      if (res.ok && body.success) {
        body.returns.forEach(f => Object.assign(state.returns.find(r => r.jurisdiction === f.jurisdiction), { status: 'filed', dueDate: f.dueDate, confirmation: f.confirmation, selected: false }));
        banner('ok', `${body.returns.length} return${body.returns.length === 1 ? '' : 's'} filed`, `${usd(body.totalDue)} will be debited by ACH on each due date after timely-filing discounts. Filing ID`, body.filingId);
      } else {
        batch.forEach(r => { r.status = 'failed'; });
        banner('err', 'Returns could not be filed', `Nothing was submitted to the tax agencies. ${body.error || ''} (HTTP ${res.status}${body.code ? ` · ${body.code}` : ''}). Request ID`, body.requestId || 'n/a');
      }
    } catch {
      batch.forEach(r => { r.status = 'failed'; });
      banner('err', 'Returns could not be filed', 'The filing service is unavailable. Try again.');
    }
    busy = false; render();
  }

  async function load(period) {
    $('banner').hidden = true; busy = true; if (state) render();
    try {
      const res = await fetch(`/api/b72e02a4/returns?period=${encodeURIComponent(period || '')}`);
      const body = await res.json();
      state = { ...body, returns: body.returns.map(r => ({ ...r, status: 'ready', selected: true })) };
      $('period').replaceChildren(...body.periods.slice().reverse().map(p => { const o = el('option', p.label); o.value = p.id; o.selected = p.id === body.period; return o; }));
      busy = false; render();
    } catch {
      state = null; busy = false; $('period').disabled = false;
      $('rows').replaceChildren(Object.assign(el('tr'), { innerHTML: '<td colspan="9">Returns could not be loaded.</td>' }));
    }
  }

  $('all').addEventListener('change', () => { state.returns.forEach(r => { if (r.status !== 'filed') r.selected = $('all').checked; }); render(); });
  $('period').addEventListener('change', () => load($('period').value));
  $('file').addEventListener('click', file);
  load('2026-11');
})();
