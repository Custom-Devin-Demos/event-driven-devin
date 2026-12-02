const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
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
const PUBLIC = path.join(__dirname, '..', '..', 'public');
const ASSETS = path.join(PUBLIC, '3c321a33');
const PAGE = path.join(PUBLIC, 'verticals', '3c321a33.html');
const ONE_YEAR = 'public, max-age=31536000, immutable';
const TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
};
const COMPRESSIBLE = new Set(['.js', '.css', '.json']);

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function compressed(body) {
  return {
    br: zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }),
    gzip: zlib.gzipSync(body, { level: 9 }),
    identity: body,
  };
}

function pickEncoding(req, variants) {
  if (!variants.br) return 'identity';
  const accept = req.headers['accept-encoding'] || '';
  if (/\bbr\b/.test(accept)) return 'br';
  if (/\bgzip\b/.test(accept)) return 'gzip';
  return 'identity';
}

function send(req, res, variants, type, cacheControl) {
  const encoding = pickEncoding(req, variants);
  res.set('Content-Type', type);
  res.set('Cache-Control', cacheControl);
  if (variants.br) res.set('Vary', 'Accept-Encoding');
  if (encoding !== 'identity') res.set('Content-Encoding', encoding);
  res.send(variants[encoding]);
}

function heroSlide(banner) {
  const img = `/bradesco/site/static/img/${banner.image}`;
  return `<div class="slide on"><img src="${img}-1280.webp" srcset="${img}-640.webp 640w, ${img}-1280.webp 1280w" sizes="100vw" width="1280" height="480" alt="" fetchpriority="high" decoding="async">`
    + `<div class="copy"><div class="eyebrow">${esc(banner.eyebrow)}</div><h1>${esc(banner.title)}</h1>`
    + `<p>${esc(banner.text)}</p><a class="btn" href="#simulador">${esc(banner.cta)}</a></div></div>`;
}

function buildAssets() {
  const files = new Map();
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return walk(full);
    const ext = path.extname(d.name);
    if (!TYPES[ext]) return;
    const body = fs.readFileSync(full);
    const rel = path.relative(ASSETS, full).split(path.sep).join('/');
    files.set(rel, { type: TYPES[ext], variants: COMPRESSIBLE.has(ext) ? compressed(body) : { identity: body } });
  });
  walk(ASSETS);
  return files;
}

// Built on first request and kept in memory: assets are compressed once and
// the page gets the critical CSS and first hero banner inlined, so the browser
// can paint the fold from the HTML alone.
let site;
function buildSite() {
  const assets = buildAssets();
  const version = crypto.createHash('sha1');
  [...assets.keys()].sort().forEach((k) => version.update(k).update(assets.get(k).variants.identity));
  const v = version.digest('hex').slice(0, 10);
  const heroImg = `/bradesco/site/static/img/${BANNERS[0].image}`;
  const html = fs.readFileSync(PAGE, 'utf8')
    .replace('<!--site-css-->', assets.get('css/site.css').variants.identity.toString('utf8'))
    .replace('<!--preload-hero-->', `<link rel="preload" as="image" href="${heroImg}-1280.webp" imagesrcset="${heroImg}-640.webp 640w, ${heroImg}-1280.webp 1280w" imagesizes="100vw" fetchpriority="high">`)
    .replace('<!--hero-->', heroSlide(BANNERS[0]))
    .replace(/<!--v-->/g, v);
  return { assets, page: compressed(Buffer.from(html)) };
}
function getSite() {
  site = site || buildSite();
  return site;
}

router.get(['/bradesco/site', '/bradesco/site/'], (req, res) => {
  send(req, res, getSite().page, 'text/html; charset=utf-8', 'no-cache');
});

router.get('/bradesco/site/static/*file', (req, res, next) => {
  const asset = getSite().assets.get([].concat(req.params.file).join('/'));
  if (!asset) return next();
  send(req, res, asset.variants, asset.type, ONE_YEAR);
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
