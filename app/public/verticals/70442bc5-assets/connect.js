/* global document, window, location, fetch, URLSearchParams */
(function () {
  'use strict';
  var REPORTS_ON = new URLSearchParams(location.search).get('reports') !== 'off';
  var VIEWS = ['home', 'connect'];
  var IMG = '/verticals/70442bc5-assets/img/';
  var state = { catalog: null, typeId: null, recordkeeperId: null, step: 1, busy: false };
  var $ = function (id) { return document.getElementById(id); };

  function usd(n) { return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function type() { return state.catalog.accountTypes.find(function (t) { return t.id === state.typeId; }); }
  function recordkeeper() { return type().recordkeepers.find(function (r) { return r.id === state.recordkeeperId; }); }
  function photo(t) { return IMG + 'acct-' + t.id + '.jpg?v=1'; }

  function route() {
    var view = (location.hash || '#home').slice(1);
    if (VIEWS.indexOf(view) < 0) view = 'home';
    VIEWS.forEach(function (v) { $('view-' + v).hidden = v !== view; });
    window.scrollTo(0, 0);
  }

  function pickType(id) {
    state.typeId = id;
    state.recordkeeperId = type().recordkeepers[0].id;
    $('consent').checked = false; $('submit').disabled = true;
    renderTypes(); renderPreview();
  }

  function renderTypes() {
    $('types').innerHTML = state.catalog.accountTypes.map(function (t) {
      var on = t.id === state.typeId;
      return '<button type="button" role="radio" class="opt' + (on ? ' on' : '') + '" data-type="' + t.id + '" aria-checked="' + on + '" data-testid="type-' + t.id + '">' +
        '<img src="' + photo(t) + '" alt="" width="1200" height="800" loading="lazy"><span><b>' + esc(t.label) + (t.isNew ? '<span class="new">NEW</span>' : '') + '</b><small>' + esc(t.audience) + '</small></span></button>';
    }).join('');
    $('recordkeeper').innerHTML = type().recordkeepers.map(function (r) {
      return '<option value="' + r.id + '"' + (r.id === state.recordkeeperId ? ' selected' : '') + '>' + esc(r.name) + '</option>';
    }).join('');
    $('recordkeeper').disabled = type().recordkeepers.length === 1;
  }

  function renderPreview() {
    var t = type();
    $('preview-pic').innerHTML = '<img src="' + photo(t) + '" alt="' + esc(t.label) + ' saver" width="1200" height="800" data-testid="preview-photo">';
    $('preview-tag').textContent = t.isNew ? 'Newly supported' : 'Supported account';
    $('preview-title').textContent = t.label;
    $('preview-sub').textContent = t.audience + ' · ' + recordkeeper().name;
  }

  function renderAdvisor() {
    var a = state.catalog.advisor;
    $('advisor').innerHTML = '<img src="' + a.photo + '" alt="" width="1024" height="1024"><div><b>' + esc(a.name) + '</b><small>' + esc(a.firm) + ' · CRD #' + esc(a.crd) + '</small></div>';
  }

  function renderRecap() {
    var t = type(); var r = recordkeeper(); var c = state.catalog;
    $('recap').innerHTML = [['Saver', c.saver.name], ['Account', t.label], ['Plan provider', r.name], ['Advisor', c.advisor.name + ', ' + c.advisor.firm]]
      .map(function (p) { return '<dt>' + esc(p[0]) + '</dt><dd>' + esc(p[1]) + '</dd>'; }).join('');
    $('allowed').innerHTML = c.permissions.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('');
    $('blocked').innerHTML = c.blocked.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('');
  }

  function go(step) {
    if (!state.catalog || state.busy) return;
    state.step = step;
    if (step === 2) renderAdvisor();
    if (step === 3) renderRecap();
    document.querySelectorAll('[data-panel]').forEach(function (p) { p.hidden = Number(p.getAttribute('data-panel')) !== step; });
    document.querySelectorAll('.steps li').forEach(function (li) {
      var n = Number(li.getAttribute('data-step'));
      li.className = n === step ? 'on' : (n < step ? 'done' : '');
    });
    $('result').hidden = true;
  }

  function showSuccess(c) {
    var p = c.tradingPolicy;
    var limit = p.maxTradesPerMonth ? p.maxTradesPerMonth + ' interfund transfers per calendar month' + (p.afterLimit ? '; then ' + p.afterLimit.toLowerCase() : '') : 'No monthly trade limit';
    $('result').className = 'result ok';
    $('result').innerHTML = '<span class="tag">Connected</span><h2>Your ' + esc(c.accountType) + ' is connected</h2>' +
      '<p class="ref">Connection ' + esc(c.connectionId) + ' · ' + esc(c.recordkeeper) + ' · managed by ' + esc(c.advisor) + '</p>' +
      '<div class="bal" data-testid="balance">' + usd(c.balance) + '</div><p class="ref">Current balance</p>' +
      '<div class="alloc">' + c.allocation.map(function (a) { return '<p><span>' + esc(a.label) + '</span><i style="width:' + a.pct + '%"></i><span>' + a.pct + '%</span></p>'; }).join('') + '</div>' +
      '<div class="policy" data-testid="trading-policy"><b>Trading rules for your advisor</b><br>' + esc(limit) + '<br>Daily cutoff ' + esc(p.cutoff) + ' · settles in ' + p.settlementDays + ' business day</div>' +
      '<a class="btn ghost" href="#connect" id="again">Connect another account</a>';
  }

  function showError(body) {
    $('result').className = 'result err';
    $('result').innerHTML = '<h2>We couldn\u2019t connect your account</h2><p>Something went wrong on our side while setting up your advisor\u2019s access. Nothing was changed in your account. Please try again later.</p>' +
      '<span class="code" data-testid="error-code">' + esc(body.code || 'ERROR') + '</span>' + (body.reference ? '<p class="ref">Reference ' + esc(body.reference) + '</p>' : '') +
      '<button class="btn ghost" type="button" data-next="3">Back to review</button>';
  }

  function submit() {
    if (state.busy || !$('consent').checked) return;
    state.busy = true;
    $('submit').disabled = true; $('submit').textContent = 'Connecting\u2026';
    var payload = { accountTypeId: state.typeId, recordkeeperId: state.recordkeeperId, inviteCode: $('invite').value, consent: true };
    if (!REPORTS_ON) payload.reports = 'off';
    fetch('/api/70442bc5/connections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (res) { return res.json().then(function (body) { return { ok: res.ok, body: body }; }); })
      .then(function (r) {
        document.querySelectorAll('[data-panel]').forEach(function (p) { p.hidden = true; });
        $('result').hidden = false;
        if (r.ok) showSuccess(r.body); else showError(r.body);
      })
      .catch(function () { $('result').hidden = false; showError({ code: 'NETWORK_ERROR' }); })
      .then(function () { state.busy = false; $('submit').textContent = 'Authorize connection'; $('submit').disabled = !$('consent').checked; });
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-type],[data-next],[data-pick],#again');
    if (!t) return;
    if (t.hasAttribute('data-type')) pickType(t.getAttribute('data-type'));
    else if (t.hasAttribute('data-next')) go(Number(t.getAttribute('data-next')));
    else if (t.hasAttribute('data-pick') && state.catalog) { pickType(t.getAttribute('data-pick')); go(1); }
    else if (t.id === 'again') { $('consent').checked = false; $('submit').disabled = true; go(1); }
  });
  $('recordkeeper').addEventListener('change', function (e) {
    state.recordkeeperId = e.target.value;
    $('consent').checked = false; $('submit').disabled = true;
    renderPreview();
  });
  $('consent').addEventListener('change', function (e) { $('submit').disabled = !e.target.checked || state.busy; });
  $('submit').addEventListener('click', submit);
  $('burger').addEventListener('click', function () { location.hash = '#connect'; });
  window.addEventListener('hashchange', route);
  route();

  fetch('/api/70442bc5/catalog').then(function (r) {
    if (!r.ok) throw new Error('catalog ' + r.status);
    return r.json();
  }).then(function (catalog) {
    state.catalog = catalog;
    pickType(catalog.accountTypes[0].id);
    go(1);
    $('continue-1').disabled = false;
  }).catch(function () {
    $('types').innerHTML = '<p role="alert">We couldn\u2019t load your plan options. Please refresh the page.</p>';
  });
})();
