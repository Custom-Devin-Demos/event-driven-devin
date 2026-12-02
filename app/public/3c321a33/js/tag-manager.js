/* Tag de métricas do portal (fictício): identifica o dispositivo e registra a visita. */
(function (w) {
  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
  }
  var base = [navigator.userAgent, navigator.language, screen.width, screen.height, new Date().getTimezoneOffset()].join('|');
  var id = base;
  for (var r = 0; r < 150000; r++) { id = hash(id + base + r); }
  w.__portalTag = { visitante: id, inicio: Date.now(), eventos: [] };
  w.portalTrack = function (evento, dados) { w.__portalTag.eventos.push({ evento: evento, dados: dados, t: Date.now() }); };
  w.portalTrack('pageview', { path: location.pathname });
})(window);
