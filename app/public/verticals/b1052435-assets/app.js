/* global document, window, localStorage, fetch */
(() => {
  const API = '/api/b1052435';
  const $ = id => document.getElementById(id);
  const money = value => `$${Number(value).toFixed(2)}`;
  const date = iso => { const [y, m, d] = iso.split('-'); return `${m}/${d}/${y}`; };
  const identity = key => { try { return localStorage.getItem(key) || undefined; } catch (_e) { return undefined; } };
  const el = (tag, props = {}, children = []) => {
    const node = Object.assign(document.createElement(tag), props);
    for (const child of [].concat(children)) node.append(child);
    return node;
  };

  let practice = {};
  let worklist = [];
  let filter = 'ALL';
  let current = null;
  let loadToken = 0;
  const results = {}; // claim id -> { state, rules, charges, expectedAllowed, notice }

  function renderWorklist() {
    const shown = worklist.filter(claim => filter === 'ALL' || claim.status === filter);
    $('worklist-count').textContent = `${shown.length} of ${worklist.length} claims`;
    $('worklist').replaceChildren(...(shown.length ? shown.map(claim => {
      const button = el('button', { type: 'button', className: claim.status === 'SUBMITTED' ? 'submitted' : '' }, [
        el('span', { className: 'row' }, [el('span', { textContent: date(claim.dateOfService) }), el('span', { textContent: `#${claim.id}` })]),
        el('span', { className: 'who', textContent: claim.patient }),
        el('span', { className: 'row' }, [el('span', { textContent: claim.payer }), el('span', { textContent: claim.status === 'SUBMITTED' ? 'Submitted' : 'Hold' })]),
      ]);
      if (current && current.id === claim.id) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', () => openClaim(claim.id));
      return el('li', {}, button);
    }) : [el('li', { className: 'empty', textContent: 'No claims in this view.' })]));
    renderFinancials();
  }

  const pairs = (target, rows) => target.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));

  function renderClaim() {
    const claim = current;
    const result = results[claim.id] || {};
    const status = worklist.find(item => item.id === claim.id).status;
    const p = claim.patient;
    $('avatar').textContent = p.name.split(' ').map(part => part[0]).join('');
    $('patient-name').textContent = p.name;
    $('patient-meta').textContent = `${p.age}yo ${p.sex} | ${p.dob} | #${p.id}`;
    $('patient-phone').textContent = p.phone;
    $('claim-number').textContent = `Claim #${claim.id}`;
    const badge = $('claim-status');
    badge.textContent = result.state === 'ERROR' ? 'HOLD — SCRUB ERROR' : status;
    badge.className = `status ${result.state === 'ERROR' ? 'ERROR' : status}`;
    pairs($('service'), [['Patient', `${p.name} #${p.id}`], ['Date of service', date(claim.dateOfService)], ['Rendering provider', claim.provider], ['Visit', claim.visitType]]);
    pairs($('insurance'), [['Primary payer', claim.plan], ['Member ID', claim.memberId], ['Place of service', `${claim.placeOfService} — ${claim.placeOfServiceLabel}`]]);
    pairs($('rail-info'), [['Place of service', `${claim.placeOfService} — ${claim.placeOfServiceLabel}`], ['Payer type', claim.payer], ['Charge lines', String(claim.charges.length)], ['Department', practice.department || '']]);

    const lines = result.charges || claim.charges;
    $('charges').replaceChildren(...lines.map((line, i) => {
      const original = claim.charges[i];
      const mods = el('span', { className: 'field' }, [line.cpt]);
      for (const mod of line.modifiers) mods.append(', ', original.modifiers.includes(mod) ? mod : el('span', { className: 'mod-new', textContent: mod, title: 'Added by the rules engine' }));
      const dx = line.diagnosisCodes.length
        ? line.diagnosisCodes.map(code => el('span', { className: 'field', textContent: code }))
        : [el('span', { className: 'field missing', textContent: 'No diagnosis selected' })];
      const amount = el('div', { className: 'amount' }, ['Billed ', el('b', { textContent: money(line.billed * line.units) })]);
      if (line.expectedAllowed !== undefined) amount.append(' · Allowed ', el('b', { textContent: money(line.expectedAllowed) }));
      return el('div', { className: 'charge' }, [
        el('div', {}, [el('label', { textContent: 'Procedure, modifiers' }), mods, el('small', {}, [el('b', { textContent: `${line.cpt}: ` }), original.description])]),
        el('div', {}, [el('label', { textContent: 'Units' }), el('span', { className: 'field', textContent: String(line.units) })]),
        el('div', {}, [el('label', { textContent: 'Diagnosis codes' }), ...dx]),
        el('div', {}, [el('label', { textContent: 'Billing status' }), el('span', { className: 'pill', textContent: 'BILLABLE' }), amount]),
      ]);
    }));
    $('total-charges').textContent = money(claim.totalCharges);
    $('expected-allowed').textContent = result.expectedAllowed !== undefined ? money(result.expectedAllowed) : '—';

    const rules = result.rules || [];
    $('rules').replaceChildren(...(rules.length ? rules.map(rule => el('li', { className: rule.outcome }, [el('b', { textContent: rule.title }), rule.message]))
      : [el('li', { className: 'muted', textContent: 'Not scrubbed yet.' })]));

    const notice = $('notice');
    notice.hidden = !result.notice;
    if (result.notice) {
      notice.className = `notice ${result.notice.kind}`;
      notice.replaceChildren(el('b', { textContent: result.notice.title }), result.notice.text);
    }
    const scrub = $('scrub');
    scrub.disabled = status === 'SUBMITTED' || result.state === 'RUNNING';
    scrub.querySelector('span').textContent = status === 'SUBMITTED' ? 'Claim Submitted' : result.state === 'RUNNING' ? 'Scrubbing…' : 'Scrub & Submit Claim';
    $('progress').hidden = result.state !== 'RUNNING';

    const history = [[date(claim.dateOfService), practice.user, 'CREATE', 'HOLD', 'Claim created from signed encounter; awaiting billing review.']].concat(result.history || []);
    $('history').replaceChildren(...history.map(row => el('tr', {}, row.map(cell => el('td', { textContent: cell })))));
  }

  async function openClaim(id) {
    const token = ++loadToken;
    try {
      const response = await fetch(`${API}/claims/${id}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const claim = await response.json();
      if (token !== loadToken) return;
      current = claim;
      renderWorklist();
      renderClaim();
    } catch (_e) {
      if (token !== loadToken) return;
      showLoadError(`Claim #${id} could not be loaded. Select it again to retry.`);
    }
  }

  function showLoadError(text) {
    const notice = $('notice');
    notice.hidden = false;
    notice.className = 'notice error';
    notice.replaceChildren(el('b', { textContent: 'Something went wrong' }), text);
  }

  const today = () => new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  const rerender = id => { renderWorklist(); if (current && current.id === id) renderClaim(); };

  async function scrubClaim() {
    const claim = current;
    if (!claim || (results[claim.id] || {}).state === 'RUNNING') return;
    const prior = (results[claim.id] || {}).history || [];
    results[claim.id] = { state: 'RUNNING', history: prior };
    rerender(claim.id);
    const started = Date.now();
    let outcome;
    try {
      const response = await fetch(`${API}/claims/${claim.id}/scrub`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devinUserId: identity('devinUserId'), devinOrgId: identity('devinOrgId'), devinEmail: identity('devinEmail') }),
      });
      const body = await response.json().catch(() => ({}));
      outcome = { ok: response.ok, status: response.status, body };
    } catch (_e) {
      outcome = { ok: false, status: 0, body: {} };
    }
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 900 - (Date.now() - started))));
    const item = worklist.find(entry => entry.id === claim.id);
    if (outcome.ok) {
      const { body } = outcome;
      const rules = body.rules.map(rule => ({ ...rule, title: `Rule ${rule.id} — ${{ pass: 'Passed', fix: 'Claim updated', hold: 'Hold' }[rule.outcome]}` }));
      const submitted = body.status === 'SUBMITTED';
      item.status = body.status;
      results[claim.id] = {
        state: 'DONE', rules, charges: body.charges, expectedAllowed: body.expectedAllowed,
        notice: submitted
          ? { kind: 'ok', title: 'Claim submitted to payer', text: `Claim #${claim.id} passed the rules engine and was sent to ${claim.payer} in batch ${body.batchId}.` }
          : { kind: 'hold', title: 'Claim held by the rules engine', text: rules.filter(rule => rule.outcome === 'hold').map(rule => rule.message).join(' ') },
        history: prior.concat([[today(), 'ATHENA', 'SCRUB', body.status, submitted ? `Submitted in batch ${body.batchId}.` : 'Rule hold applied.']]),
      };
    } else {
      const detail = outcome.status ? `${outcome.body.errorClass || 'Error'}: ${outcome.body.error || `HTTP ${outcome.status}`}` : 'The rules engine could not be reached.';
      results[claim.id] = {
        state: 'ERROR',
        rules: [{ outcome: 'error', title: 'Rules engine error', message: detail }],
        notice: { kind: 'error', title: 'Claim could not be scrubbed', text: `Claim #${claim.id} was not sent to ${claim.payer} and remains in Hold. ${outcome.status >= 500 ? 'The error was reported to engineering.' : 'Try again.'} (${outcome.status ? `HTTP ${outcome.status}` : 'Network error'})` },
        history: prior.concat([[today(), 'ATHENA', 'SCRUB', 'ERROR', detail]]),
      };
    }
    rerender(claim.id);
  }

  function renderFinancials() {
    const total = worklist.reduce((sum, claim) => sum + claim.totalCharges, 0);
    const held = worklist.filter(claim => claim.status === 'HOLD');
    const kpi = (label, value) => el('div', { className: 'kpi' }, [el('span', { textContent: label }), el('b', { textContent: value })]);
    $('kpis').replaceChildren(
      kpi('Claims in worklist', String(worklist.length)), kpi('Total charges', money(total)),
      kpi('Claims in hold', String(held.length)), kpi('Charges in hold', money(held.reduce((sum, claim) => sum + claim.totalCharges, 0))),
      kpi('Submitted to payer', String(worklist.length - held.length)),
    );
    const byPayer = {};
    for (const claim of worklist) {
      const row = byPayer[claim.payer] = byPayer[claim.payer] || { claims: 0, charges: 0, hold: 0 };
      row.claims += 1; row.charges += claim.totalCharges; if (claim.status === 'HOLD') row.hold += 1;
    }
    $('payers').replaceChildren(...Object.entries(byPayer).map(([payer, row]) =>
      el('tr', {}, [payer, row.claims, money(row.charges), row.hold, row.claims - row.hold].map(cell => el('td', { textContent: String(cell) })))));
  }

  function showView() {
    const view = window.location.hash === '#financials' ? 'financials' : 'claims';
    $('view-claims').hidden = view !== 'claims';
    $('view-financials').hidden = view !== 'financials';
    for (const link of document.querySelectorAll('.appbar nav a')) {
      if (link.dataset.view === view) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    }
  }

  function selectTab(name) {
    for (const key of ['charges', 'history']) {
      const selected = key === name;
      $(`tab-${key}`).setAttribute('aria-selected', String(selected));
      $(`tab-${key}`).tabIndex = selected ? 0 : -1;
      $(`panel-${key}`).hidden = !selected;
    }
  }

  async function init() {
    window.addEventListener('hashchange', showView);
    showView();
    $('scrub').addEventListener('click', scrubClaim);
    for (const key of ['charges', 'history']) {
      $(`tab-${key}`).addEventListener('click', () => selectTab(key));
      $(`tab-${key}`).addEventListener('keydown', event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const other = key === 'charges' ? 'history' : 'charges';
        selectTab(other); $(`tab-${other}`).focus();
      });
    }
    for (const button of document.querySelectorAll('.worklist-filter button')) {
      button.addEventListener('click', () => {
        filter = button.dataset.filter;
        for (const other of document.querySelectorAll('.worklist-filter button')) other.setAttribute('aria-pressed', String(other === button));
        const shown = worklist.filter(claim => filter === 'ALL' || claim.status === filter);
        document.querySelector('.claim').hidden = !shown.length;
        if (shown.length && !(current && shown.some(claim => claim.id === current.id))) openClaim(shown[0].id);
        renderWorklist();
      });
    }
    $('scrub').disabled = true;
    try {
      const response = await fetch(`${API}/worklist`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      practice = data.practice; worklist = data.claims;
      $('department').textContent = practice.department;
      $('fin-department').textContent = practice.department;
      $('user').textContent = practice.user;
      renderWorklist();
      if (worklist.length) await openClaim(worklist[0].id);
    } catch (_e) {
      showLoadError('The claim worklist could not be loaded. Reload the page to try again.');
      $('kpis').replaceChildren(el('p', { className: 'sub', textContent: 'Financials could not be loaded. Reload the page to try again.' }));
    }
  }

  init();
})();
