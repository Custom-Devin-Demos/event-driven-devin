const express = require('express');
const path = require('path');
const {
  BFF_LATENCY_MS,
  BANNERS,
  TAXAS,
  OFERTAS,
  SIMULADOR_PARAMETROS,
  simular,
  wait,
} = require('../../services/verticals/3c321a33');

const router = express.Router();
const PAGE = path.join(__dirname, '..', '..', 'public', 'verticals', '3c321a33.html');

router.get(['/bradesco/site', '/bradesco/site/'], (_req, res) => {
  res.sendFile(PAGE);
});

function bff(key, payload) {
  return async (_req, res) => {
    await wait(BFF_LATENCY_MS[key]);
    res.set('Cache-Control', 'no-store');
    res.json(typeof payload === 'function' ? payload() : payload);
  };
}

router.get('/api/3c321a33/config', bff('config', {
  endpoints: {
    banners: '/api/3c321a33/banners',
    taxas: '/api/3c321a33/taxas',
    ofertas: '/api/3c321a33/ofertas',
    simulador: '/api/3c321a33/simulador/parametros',
    simular: '/api/3c321a33/simulador',
  },
}));
router.get('/api/3c321a33/banners', bff('banners', { banners: BANNERS }));
router.get('/api/3c321a33/taxas', bff('taxas', TAXAS));
router.get('/api/3c321a33/ofertas', bff('ofertas', { ofertas: OFERTAS }));
router.get('/api/3c321a33/simulador/parametros', bff('simuladorParametros', SIMULADOR_PARAMETROS));

router.post('/api/3c321a33/simulador', async (req, res) => {
  await wait(BFF_LATENCY_MS.simular);
  res.set('Cache-Control', 'no-store');
  res.json(simular(req.body || {}));
});

module.exports = router;
