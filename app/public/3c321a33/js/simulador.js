/* Simulador de crédito pessoal. */
/* global window, document, fetch */
(function (w) {
  var fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

  // Mesma fórmula do BFF (Price + IOF): o resultado aparece na hora e a
  // resposta do servidor só confirma os valores depois que o visitante para.
  function calcular(p, valor, prazo) {
    var iof = valor * p.iofFixo + valor * p.iofDiario * Math.min(365, prazo * 30);
    var financiado = valor + iof + p.tarifaCadastro;
    var parcela = (financiado * p.taxaMensal) / (1 - Math.pow(1 + p.taxaMensal, -prazo));
    return {
      valor: valor, prazo: prazo,
      parcela: Math.round(parcela * 100) / 100,
      total: Math.round(parcela * prazo * 100) / 100,
      iof: Math.round(iof * 100) / 100,
      taxaMensal: p.taxaMensal,
    };
  }

  w.Simulador = {
    init: function (p, urlSimular) {
      var card = document.getElementById('sim-card');
      var valor = p.valorPadrao, prazo = p.prazoPadrao;
      card.innerHTML =
        '<label for="sim-valor">De quanto você precisa?</label>' +
        '<div class="valor" id="sim-valor-txt"></div>' +
        '<input id="sim-valor" type="range" min="' + p.valorMin + '" max="' + p.valorMax + '" step="500" value="' + valor + '">' +
        '<label style="margin-top:14px">Em quantas parcelas?</label>' +
        '<div class="prazos" id="sim-prazos">' + p.prazos.map(function (n) { return '<button data-p="' + n + '">' + n + 'x</button>'; }).join('') + '</div>' +
        '<div class="resultado" id="sim-res"><div>Calculando…</div></div>' +
        '<p style="font-size:11px;color:#6b6b6b;margin:12px 0 0">Simulação ilustrativa com dados fictícios.</p>';
      var res = document.getElementById('sim-res');

      var confirmar;
      function exibir(r) {
        res.innerHTML = '<div>Parcela<strong>' + fmt.format(r.parcela) + '</strong></div>' +
          '<div>Total a pagar<strong>' + fmt.format(r.total) + '</strong></div>' +
          '<div>Taxa<strong>' + (r.taxaMensal * 100).toFixed(2).replace('.', ',') + '% a.m.</strong></div>' +
          '<div>IOF<strong>' + fmt.format(r.iof) + '</strong></div>';
      }
      function atualizar() {
        document.getElementById('sim-valor-txt').textContent = fmt.format(valor);
        document.querySelectorAll('#sim-prazos button').forEach(function (b) { b.classList.toggle('on', Number(b.dataset.p) === prazo); });
        exibir(calcular(p, valor, prazo));
        card.dataset.ready = '1';
        clearTimeout(confirmar);
        confirmar = setTimeout(function () {
          var v = valor, n = prazo;
          fetch(urlSimular, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valor: v, prazo: n }) })
            .then(function (r) { return r.json(); })
            .then(function (s) { if (s.valor === valor && s.prazo === prazo) exibir(s); })
            .catch(function () {});
        }, 400);
      }
      document.getElementById('sim-valor').addEventListener('input', function (e) { valor = Number(e.target.value); atualizar(); });
      document.getElementById('sim-prazos').addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return; prazo = Number(b.dataset.p); atualizar();
      });
      atualizar();
    },
  };
})(window);
