const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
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
const ASSETS = path.join(PUBLIC, 'verticals', '3c321a33-assets');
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

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// Runs on the libuv thread pool so the one-off build never blocks other demos.
async function compressed(body) {
  const [br, gz] = await Promise.all([
    brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }),
    gzip(body, { level: 9 }),
  ]);
  return { br, gzip: gz, identity: body };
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

function heroSlide(banner, v) {
  const img = `/bradesco/site/static/img/${banner.image}`;
  return `<div class="slide on"><img src="${img}-1280.webp?v=${v}" srcset="${img}-640.webp?v=${v} 640w, ${img}-1280.webp?v=${v} 1280w" sizes="100vw" width="1280" height="480" alt="" fetchpriority="high" decoding="async">`
    + `<div class="copy"><div class="eyebrow">${esc(banner.eyebrow)}</div><h1>${esc(banner.title)}</h1>`
    + `<p>${esc(banner.text)}</p><a class="btn" href="#simulador">${esc(banner.cta)}</a></div></div>`;
}

async function buildAssets() {
  const files = new Map();
  const pending = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
    const full = path.join(dir, d.name);
    if (d.isDirectory()) return walk(full);
    const ext = path.extname(d.name);
    if (!TYPES[ext]) return;
    const body = fs.readFileSync(full);
    const rel = path.relative(ASSETS, full).split(path.sep).join('/');
    const asset = { type: TYPES[ext], variants: { identity: body } };
    files.set(rel, asset);
    if (COMPRESSIBLE.has(ext)) pending.push(compressed(body).then((variants) => { asset.variants = variants; }));
  });
  walk(ASSETS);
  await Promise.all(pending);
  return files;
}

// Built on first request and kept in memory: assets are compressed once and
// the page gets the critical CSS and first hero banner inlined, so the browser
// can paint the fold from the HTML alone.
let site;
async function buildSite() {
  const assets = await buildAssets();
  const version = crypto.createHash('sha1');
  [...assets.keys()].sort().forEach((k) => version.update(k).update(assets.get(k).variants.identity));
  const v = version.digest('hex').slice(0, 10);
  const heroImg = `/bradesco/site/static/img/${BANNERS[0].image}`;
  const html = fs.readFileSync(PAGE, 'utf8')
    .replace('<!--site-css-->', assets.get('css/site.css').variants.identity.toString('utf8'))
    .replace('<!--preload-hero-->', `<link rel="preload" as="image" href="${heroImg}-1280.webp?v=${v}" imagesrcset="${heroImg}-640.webp?v=${v} 640w, ${heroImg}-1280.webp?v=${v} 1280w" imagesizes="100vw" fetchpriority="high">`)
    .replace('<!--hero-->', heroSlide(BANNERS[0], v))
    .replace(/<!--v-->/g, v);
  return { assets, page: await compressed(Buffer.from(html)) };
}
function getSite() {
  site = site || buildSite().catch((err) => {
    site = null;
    throw err;
  });
  return site;
}

router.get(['/bradesco/site', '/bradesco/site/', '/3c321a33'], async (req, res, next) => {
  try {
    send(req, res, (await getSite()).page, 'text/html; charset=utf-8', 'no-cache');
  } catch (err) {
    next(err);
  }
});

router.get('/bradesco/site/static/*file', async (req, res, next) => {
  try {
    const asset = (await getSite()).assets.get([].concat(req.params.file).join('/'));
    if (!asset) return next();
    send(req, res, asset.variants, asset.type, ONE_YEAR);
  } catch (err) {
    next(err);
  }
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
