/* Portal público — inicialização da home. */
/* global window, document, fetch */
(function () {
  var API = '/api/3c321a33';
  var STATIC = '/bradesco/site/static';

  function getJSON(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error(url + ' ' + r.status);
      return r.json();
    });
  }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.async = true; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function falha(e) { console.error('[portal] falha ao carregar a home', e); }
  function idle(fn) { (window.requestIdleCallback || function (f) { setTimeout(f, 1); })(fn); }

  function renderHero(banners) {
    var slides = document.getElementById('slides');
    var dots = document.getElementById('dots');
    slides.insertAdjacentHTML('beforeend', banners.slice(1).map(function (b) {
      var img = STATIC + '/img/' + b.image;
      var v = '?v=' + window.__portalVersao;
      return '<div class="slide">' +
        '<img src="' + img + '-1280.webp' + v + '" srcset="' + img + '-640.webp' + v + ' 640w, ' + img + '-1280.webp' + v + ' 1280w" sizes="100vw" width="1280" height="480" alt="" loading="lazy" decoding="async">' +
        '<div class="copy"><div class="eyebrow">' + esc(b.eyebrow) + '</div><h1>' + esc(b.title) + '</h1>' +
        '<p>' + esc(b.text) + '</p><a class="btn" href="#simulador">' + esc(b.cta) + '</a></div></div>';
    }).join(''));
    dots.innerHTML = banners.map(function (_b, i) { return '<button aria-label="Banner ' + (i + 1) + '"' + (i === 0 ? ' class="on"' : '') + '></button>'; }).join('');
    startCarousel();
  }
  function startCarousel() {
    var i = 0;
    var slides = document.querySelectorAll('#slides .slide');
    var dots = document.querySelectorAll('#dots button');
    function show(n) {
      slides[i].classList.remove('on'); dots[i].classList.remove('on');
      i = n; slides[i].classList.add('on'); dots[i].classList.add('on');
    }
    dots.forEach(function (d, n) { d.addEventListener('click', function () { show(n); }); });
    setInterval(function () { show((i + 1) % slides.length); }, 7000);
  }
  function renderTaxas(t) {
    document.getElementById('taxas').innerHTML = t.itens.map(function (x) {
      return '<div><span>' + esc(x.label) + '</span><strong>' + esc(x.valor) + '</strong></div>';
    }).join('') + '<span class="upd">Atualizado em 01/12/2026 18:00 · valores fictícios</span>';
  }
  function renderOfertas(o) {
    document.getElementById('ofertas').innerHTML = o.ofertas.map(function (x) {
      return '<a class="oferta" href="#"><h3>' + esc(x.title) + '</h3><p>' + esc(x.text) + '</p></a>';
    }).join('');
  }

  // Base de agências: só é baixada quando o visitante usa a busca.
  var agencias;
  function semAcento(s) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
  function carregarAgencias() {
    agencias = agencias || getJSON(STATIC + '/agencias.json?v=' + window.__portalVersao).then(function (lista) {
      return lista.map(function (a) { return { a: a, texto: semAcento(a.nome + ' ' + a.endereco + ' ' + a.cidade).split(/\s+/) }; });
    }).catch(function (e) { agencias = null; throw e; });
    return agencias;
  }
  function buscarAgencia(q) {
    var termo = semAcento(q);
    return carregarAgencias().then(function (lista) {
      if (!termo) return [];
      var r = [];
      for (var i = 0; i < lista.length && r.length < 5; i++) {
        if (lista[i].texto.some(function (t) { return t.indexOf(termo) === 0; })) r.push(lista[i].a);
      }
      return r;
    });
  }

  function init() {
    // Chamadas independentes saem juntas; cada bloco é exibido assim que sua resposta chega.
    getJSON(API + '/banners').then(function (b) { renderHero(b.banners); }).catch(falha);
    getJSON(API + '/taxas').then(renderTaxas).catch(falha);
    getJSON(API + '/ofertas').then(renderOfertas).catch(falha);
    Promise.all([getJSON(API + '/simulador/parametros'), loadScript(STATIC + '/js/simulador.js?v=' + window.__portalVersao)])
      .then(function (r) { window.Simulador.init(r[0], API + '/simulador'); })
      .catch(falha);

    var busca = document.getElementById('agencia-q');
    busca.addEventListener('focus', carregarAgencias, { once: true });
    busca.addEventListener('input', function () {
      var q = busca.value.trim();
      buscarAgencia(q).then(function (r) {
        if (busca.value.trim() !== q) return;
        document.getElementById('agencia-r').textContent = r.length ? r[0].nome + ' — ' + r[0].endereco : '';
      });
    });

    idle(function () { loadScript(STATIC + '/js/tag-manager.js?v=' + window.__portalVersao).catch(function () {}); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
