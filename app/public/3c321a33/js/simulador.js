/* Simulador de crédito pessoal (legado): recalcula a tabela completa a cada alteração. */
(function (w) {
  var fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

  // Tabela de amortização mês a mês, com juros capitalizados por dia útil.
  function tabelaCompleta(valor, taxaMensal, prazos) {
    var taxaDia = Math.pow(1 + taxaMensal, 1 / 30) - 1;
    var linhas = [];
    prazos.forEach(function (prazo) {
      var lo = 0, hi = valor;
      for (var it = 0; it < 60; it++) {
        var parcela = (lo + hi) / 2;
        var saldo = valor;
        for (var m = 0; m < prazo; m++) {
          for (var d = 0; d < 30; d++) saldo *= 1 + taxaDia;
          saldo -= parcela;
        }
        if (saldo > 0) lo = parcela; else hi = parcela;
      }
      linhas.push({ prazo: prazo, parcela: (lo + hi) / 2 });
    });
    return linhas;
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

      function atualizar() {
        document.getElementById('sim-valor-txt').textContent = fmt.format(valor);
        document.querySelectorAll('#sim-prazos button').forEach(function (b) { b.classList.toggle('on', Number(b.dataset.p) === prazo); });
        tabelaCompleta(valor, p.taxaMensal, p.prazos);
        res.innerHTML = '<div>Calculando…</div>';
        fetch(urlSimular, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ valor: valor, prazo: prazo }) })
          .then(function (r) { return r.json(); })
          .then(function (s) {
            if (s.valor !== valor || s.prazo !== prazo) return;
            res.innerHTML = '<div>Parcela<strong>' + fmt.format(s.parcela) + '</strong></div>' +
              '<div>Total a pagar<strong>' + fmt.format(s.total) + '</strong></div>' +
              '<div>Taxa<strong>' + (s.taxaMensal * 100).toFixed(2).replace('.', ',') + '% a.m.</strong></div>' +
              '<div>IOF<strong>' + fmt.format(s.iof) + '</strong></div>';
            card.dataset.ready = '1';
          });
      }
      document.getElementById('sim-valor').addEventListener('input', function (e) { valor = Number(e.target.value); atualizar(); });
      document.getElementById('sim-prazos').addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return; prazo = Number(b.dataset.p); atualizar();
      });
      atualizar();
    },
  };
})(window);
