/* Tag de métricas do portal (fictício): identifica o dispositivo e registra a visita. */
/* global window, crypto, localStorage, location */
(function (w) {
  var id;
  try {
    id = localStorage.getItem('portal-visitante');
    if (!id) { id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)); localStorage.setItem('portal-visitante', id); }
  } catch { id = String(Math.random()).slice(2); }
  w.__portalTag = { visitante: id, inicio: Date.now(), eventos: [] };
  w.portalTrack = function (evento, dados) { w.__portalTag.eventos.push({ evento: evento, dados: dados, t: Date.now() }); };
  w.portalTrack('pageview', { path: location.pathname });
})(window);
