/* Portal público — inicialização da home (legado). */
(function () {
  function getJSON(url) {
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error(url + ' ' + r.status);
      return r.json();
    });
  }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.body.appendChild(s);
    });
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function renderHero(banners) {
    var slides = document.getElementById('slides');
    var dots = document.getElementById('dots');
    slides.innerHTML = banners.map(function (b, i) {
      return '<div class="slide' + (i === 0 ? ' on' : '') + '">' +
        '<img src="/3c321a33/img/' + b.image + '.png" alt="">' +
        '<div class="copy"><div class="eyebrow">' + esc(b.eyebrow) + '</div><h1>' + esc(b.title) + '</h1>' +
        '<p>' + esc(b.text) + '</p><a class="btn" href="#simulador">' + esc(b.cta) + '</a></div></div>';
    }).join('');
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

  function init() {
    var cfg;
    getJSON('/api/3c321a33/config')
      .then(function (c) { cfg = c; return getJSON(cfg.endpoints.banners); })
      .then(function (b) { renderHero(b.banners); return getJSON(cfg.endpoints.taxas); })
      .then(function (t) { renderTaxas(t); return getJSON(cfg.endpoints.ofertas); })
      .then(function (o) { renderOfertas(o); return loadScript('/3c321a33/js/simulador.js'); })
      .then(function () { return getJSON(cfg.endpoints.simulador); })
      .then(function (p) { window.Simulador.init(p, cfg.endpoints.simular); })
      .catch(function (e) { console.error('[portal] falha ao carregar a home', e); });

    var busca = document.getElementById('agencia-q');
    busca.addEventListener('input', function () {
      var r = window.PortalLegado.buscarAgencia(busca.value.trim());
      document.getElementById('agencia-r').textContent = r.length ? r[0].nome + ' — ' + r[0].endereco : '';
    });
  }
  document.addEventListener('DOMContentLoaded', init);
})();
