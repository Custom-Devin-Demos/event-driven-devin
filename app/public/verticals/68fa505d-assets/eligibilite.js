/* global document, window, location, fetch, URLSearchParams */
(function () {
  'use strict';
  var REPORTS_ON = new URLSearchParams(location.search).get('reports') !== 'off';
  var VIEWS = ['accueil', 'eligibilite'];
  var ASSETS = '/verticals/68fa505d-assets/';
  var state = { catalog: null, offerId: null, speed: 1000, siteId: null, backup: false, step: 1, busy: false };
  var $ = function (id) { return document.getElementById(id); };

  function eur(n) { return Number(n).toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ') + ' €'; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function speedLabel(n) { return n >= 1000 ? (n / 1000).toLocaleString('fr-FR') + ' Gbit/s' : n + ' Mbit/s'; }
  function offer() { return state.catalog.offers.find(function (o) { return o.id === state.offerId; }); }
  function site() { return state.catalog.sites.find(function (s) { return s.id === state.siteId; }); }
  function bindAll(key, text) { document.querySelectorAll('[data-bind="' + key + '"]').forEach(function (el) { el.textContent = text; }); }

  function route() {
    var view = (location.hash || '#accueil').slice(1);
    if (VIEWS.indexOf(view) < 0) view = 'accueil';
    VIEWS.forEach(function (v) { $('view-' + v).hidden = v !== view; });
    document.body.classList.toggle('home', view === 'accueil');
    window.scrollTo(0, 0);
  }

  function renderStage() {
    var o = offer(); var s = site();
    if (!o) return;
    var photo = state.step >= 2 && s
      ? { src: ASSETS + 'sites/' + s.id + '.jpg?v=1', alt: s.label + ' – ' + s.city, caption: s.label + ' · ' + s.address + ', ' + s.postcode + ' ' + s.city }
      : { src: ASSETS + 'offres/' + o.id + '.jpg?v=1', alt: o.name, caption: o.name + ' · ' + o.subtitle };
    $('stage').innerHTML = '<img src="' + photo.src + '" alt="' + esc(photo.alt) + '" width="1536" height="1024" data-testid="stage-photo">';
    $('caption').textContent = photo.caption;
  }

  function renderOffers() {
    $('offers').innerHTML = state.catalog.offers.map(function (o) {
      var from = Math.min.apply(null, o.speeds.map(function (sp) { return o.monthly[sp]; }));
      return '<button type="button" class="opt' + (o.id === state.offerId ? ' on' : '') + '" data-offer="' + o.id + '" aria-pressed="' + (o.id === state.offerId) + '">' +
        '<img src="' + ASSETS + 'offres/' + o.id + '.jpg?v=1" alt="" width="96" height="64" loading="lazy">' +
        '<span class="otxt"><b>' + esc(o.name) + '</b><small>' + esc(o.subtitle) + ' · ' + esc(o.sla) + '</small></span>' +
        '<span class="from">dès ' + eur(from) + '<small>HT/mois</small></span></button>';
    }).join('');
  }

  function normalizeSpeed() {
    var o = offer();
    if (o && o.speeds.indexOf(state.speed) < 0) state.speed = o.speeds[Math.min(1, o.speeds.length - 1)];
  }

  function renderSpeeds() {
    var o = offer();
    normalizeSpeed();
    $('speeds').innerHTML = o.speeds.map(function (sp) {
      return '<button type="button" class="chip' + (sp === state.speed ? ' on' : '') + '" data-speed="' + sp + '" aria-pressed="' + (sp === state.speed) + '">' + speedLabel(sp) + '<small>' + eur(o.monthly[sp]) + ' HT/mois</small></button>';
    }).join('');
  }

  function renderSites() {
    $('sites').innerHTML = state.catalog.sites.map(function (s) {
      return '<button type="button" class="site' + (s.id === state.siteId ? ' on' : '') + '" data-site="' + s.id + '" aria-pressed="' + (s.id === state.siteId) + '">' +
        '<img src="' + ASSETS + 'sites/' + s.id + '.jpg?v=1" alt="" width="96" height="64" loading="lazy">' +
        '<span><b>' + esc(s.label) + ' – ' + esc(s.city) + (s.isNew ? '<em class="new">nouveau</em>' : '') + '</b><small>' + esc(s.address) + ', ' + esc(s.postcode) + ' ' + esc(s.city) + '</small>' +
        '<small>' + s.employees + ' collaborateurs' + (s.moveIn ? ' · emménagement ' + esc(s.moveIn) : '') + '</small></span></button>';
    }).join('');
    $('backup').checked = state.backup;
  }

  function renderRecap() {
    var o = offer(); var s = site();
    if (!o) return;
    normalizeSpeed();
    var monthly = o.monthly[state.speed] + (state.backup ? state.catalog.backup.monthly : 0);
    var rows = [['offre', o.name], ['débit', speedLabel(state.speed)], ['site', s ? s.label + ' – ' + s.city : '—']];
    if (state.backup) rows.push(['secours 4G/5G', '+' + eur(state.catalog.backup.monthly) + ' HT/mois']);
    rows.push(['frais de mise en service', o.setupFee ? eur(o.setupFee) + ' HT' : 'offerts']);
    rows.push(['éligibilité', 'vérifiée à la demande']);
    $('recap').innerHTML = '<h3>Votre demande</h3>' + rows.map(function (r) { return '<div class="row"><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>'; }).join('') +
      '<div class="row tot"><span>prix mensuel estimé</span><span>' + eur(monthly) + ' HT</span></div><div class="note">Engagement ' + state.catalog.commitmentMonths + ' mois. ' + esc(o.description) + '</div>';
    renderStage();
  }

  function go(step) {
    if (!state.catalog || (step > 1 && !state.offerId)) return;
    state.step = step;
    [1, 2, 3].forEach(function (n) { $('step-' + n).hidden = n !== step; });
    document.querySelectorAll('#steps li').forEach(function (li) { li.classList.toggle('on', Number(li.getAttribute('data-step')) <= step); });
    $('result').hidden = true;
    $('recap').hidden = false;
    if (step === 2) { renderSpeeds(); renderSites(); }
    renderRecap();
    var steps = $('steps');
    if (steps.getBoundingClientRect().top < document.querySelector('.top').offsetHeight) steps.scrollIntoView({ block: 'start' });
  }

  function showResult(html, ok) {
    [1, 2, 3].forEach(function (n) { $('step-' + n).hidden = true; });
    $('recap').hidden = true;
    $('result').className = 'result' + (ok ? '' : ' bad');
    $('result').innerHTML = html;
    $('result').hidden = false;
    $('result').scrollIntoView({ block: 'start' });
  }

  function submit() {
    if (state.busy) return;
    if (!$('consent').checked) { $('consent').focus(); return; }
    state.busy = true;
    var btn = $('submit');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> vérification de la couverture…';
    var payload = { offerId: state.offerId, speed: state.speed, siteId: state.siteId, backup: state.backup };
    if (!REPORTS_ON) payload.reports = 'off';
    fetch('/api/68fa505d/quotes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
      .then(function (res) {
        var b = res.body;
        if (res.ok && b.success) {
          var ready = b.status === 'QUOTE_READY';
          showResult('<h2>' + (ready ? 'Votre site est éligible : votre devis est prêt' : 'Une étude de faisabilité est nécessaire') + '</h2>' +
            '<p>' + esc(b.offer) + ' · ' + speedLabel(b.speed) + ' · ' + esc(b.site) + ', ' + esc(b.address) + '.</p>' +
            '<div class="recap"><div class="row"><span>technologie</span><b>' + esc(b.technology) + (ready ? ' disponible' : ' non disponible') + '</b></div>' +
            '<div class="row"><span>abonnement</span><b>' + eur(b.monthly) + ' HT/mois</b></div>' +
            (b.backupMonthly ? '<div class="row"><span>secours 4G/5G</span><b>' + eur(b.backupMonthly) + ' HT/mois</b></div>' : '') +
            '<div class="row"><span>frais de mise en service</span><b>' + (b.setupFee ? eur(b.setupFee) + ' HT' : 'offerts') + '</b></div>' +
            '<div class="row"><span>engagement</span><b>' + b.commitmentMonths + ' mois · ' + esc(b.sla) + '</b></div>' +
            '<div class="row tot"><span>total mensuel</span><span>' + eur(b.totalMonthly) + ' HT</span></div>' +
            '<div class="row"><span>mise en service estimée</span><b>sous ' + b.leadTimeWeeks + ' semaine' + (b.leadTimeWeeks > 1 ? 's' : '') + '</b></div></div>' +
            '<p>référence du devis : <span class="ref" data-testid="quote-id">' + esc(b.quoteId) + '</span></p><p class="hint">Un expert Orange Business vous rappelle sous 24 h ouvrées.</p>' +
            '<button class="btn outline" type="button" data-restart>nouvelle demande</button>', true);
        } else if (res.status >= 500) {
          showResult('<h2>Nous n\'avons pas pu vérifier l\'éligibilité de votre site</h2><p>Une erreur technique est survenue pendant la vérification de la couverture réseau. Votre demande de devis n\'a pas été transmise.</p>' +
            '<p>référence : <span class="ref" data-testid="error-ref">' + esc(b.reference || b.requestId || '—') + '</span> · code : <span class="ref" data-testid="error-code">' + esc(b.code || res.status) + '</span></p>' +
            '<p class="hint">Réessayez plus tard ou contactez votre interlocuteur commercial Orange Business.</p><button class="btn outline" type="button" data-restart>retour à ma demande</button>', false);
        } else {
          showResult('<h2>Demande incomplète</h2><p>' + esc(b.error || 'Vérifiez votre demande.') + '</p><button class="btn outline" type="button" data-restart>retour</button>', false);
        }
      })
      .catch(function () { showResult('<h2>Connexion perdue</h2><p>Vérifiez votre connexion et réessayez.</p><button class="btn outline" type="button" data-restart>retour</button>', false); })
      .then(function () { state.busy = false; btn.disabled = false; btn.textContent = 'vérifier l\'éligibilité et recevoir mon devis'; });
  }

  document.addEventListener('click', function (e) {
    var burger = e.target.closest('.burger');
    if (burger) { var open = document.body.classList.toggle('menu-open'); burger.setAttribute('aria-expanded', String(open)); if (open) document.querySelector('.menu a').focus(); return; }
    if (e.target.closest('.menu a, .nav-cta')) { document.body.classList.remove('menu-open'); document.querySelector('.burger').setAttribute('aria-expanded', 'false'); }
    var sc = e.target.closest('[data-scroll]');
    if (sc) { var c = $('expertises'); c.scrollBy({ left: Number(sc.getAttribute('data-scroll')) * c.clientWidth * 0.9, behavior: 'smooth' }); return; }
    if (state.busy) return;
    var pick = e.target.closest('[data-pick]');
    if (pick) {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button) return;
      state.offerId = pick.getAttribute('data-pick');
      if (state.catalog) { renderOffers(); go(1); }
      return;
    }
    var o = e.target.closest('[data-offer]');
    if (o) { state.offerId = o.getAttribute('data-offer'); renderOffers(); renderRecap(); return; }
    var sp = e.target.closest('[data-speed]');
    if (sp) { state.speed = Number(sp.getAttribute('data-speed')); renderSpeeds(); renderRecap(); return; }
    var s = e.target.closest('[data-site]');
    if (s) { state.siteId = s.getAttribute('data-site'); renderSites(); renderRecap(); return; }
    var back = e.target.closest('[data-back]');
    if (back) { go(Number(back.getAttribute('data-back'))); return; }
    if (e.target.closest('[data-restart]')) { go(1); return; }
    if (e.target.id === 'to-2') go(2);
    else if (e.target.id === 'to-3') go(3);
    else if (e.target.closest('#submit')) submit();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !document.body.classList.contains('menu-open')) return;
    var burger = document.querySelector('.burger');
    document.body.classList.remove('menu-open'); burger.setAttribute('aria-expanded', 'false'); burger.focus();
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'backup') { state.backup = e.target.checked; renderRecap(); }
  });

  window.addEventListener('hashchange', route);
  route();
  fetch('/api/68fa505d/catalog').then(function (r) { return r.json(); }).then(function (catalog) {
    state.catalog = catalog;
    if (!catalog.offers.some(function (o) { return o.id === state.offerId; })) state.offerId = catalog.offers[0].id;
    state.siteId = catalog.sites[0].id;
    bindAll('account', catalog.account.name);
    bindAll('contact', catalog.account.contact);
    bindAll('commitment', String(catalog.commitmentMonths));
    bindAll('backupLabel', catalog.backup.label);
    bindAll('backupPrice', eur(catalog.backup.monthly));
    renderOffers(); renderRecap();
  }).catch(function () {
    $('offers').innerHTML = '<p class="hint">Le catalogue des offres est momentanément indisponible. Rechargez la page pour réessayer.</p>';
  });
}());
