const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ROUTE = '/api/oncall/loginterp/evaluate';

/**
 * Unit systems offered by the chart calculator. Each carries the temperature
 * unit its inputs are entered in and the depth unit used for the gradient.
 */
const UNIT_SYSTEMS = {
  english: { tempUnit: 'degF', depthUnit: 'ft', label: 'English (\u00b0F, ft)' },
  metric: { tempUnit: 'degC', depthUnit: 'm', label: 'Metric (\u00b0C, m)' },
};

/**
 * Chart Gen-9 (Arps) resistivity-temperature constants and Chart SP-1
 * electrochemical coefficient per temperature unit, from the
 * chartbook-sync@2026.12.02 chart constants import.
 */
const CHART_CONSTANTS = {
  degF: { arpsOffset: 6.77, spK0: 61, spKSlope: 0.133 },
  DEGC: { arpsOffset: 21.5, spK0: 65, spKSlope: 0.24 },
};

const LIMITS = {
  surfaceTemp: [-40, 140, 'Surface temperature'],
  bottomHoleTemp: [0, 650, 'Bottomhole temperature'],
  totalDepth: [1, 50000, 'Total depth'],
  formationDepth: [1, 50000, 'Formation depth'],
  rmf: [0.01, 20, 'Rmf'],
  rmfTemp: [-40, 650, 'Rmf measurement temperature'],
  ssp: [-250, 100, 'SSP'],
  rt: [0.05, 2000, 'Rt'],
  porosity: [1, 45, 'Porosity'],
  a: [0.5, 1.5, 'Tortuosity factor a'],
  m: [1.3, 3, 'Cementation exponent m'],
  n: [1.3, 3, 'Saturation exponent n'],
};

const SATURATION_MODELS = { archie: 'Archie', simandoux: 'Simandoux' };

const SHALE_LIMITS = {
  vsh: [0, 0.6, 'Shale volume Vsh'],
  rsh: [0.1, 200, 'Shale resistivity Rsh'],
};

function requestError(message, field) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  err.status = 400;
  err.field = field;
  return err;
}

function text(value, max = 120) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function readNumbers(body, limits, request) {
  for (const [field, [min, max, label]] of Object.entries(limits)) {
    const raw = body[field];
    const value = typeof raw === 'number' ? raw : Number(text(raw, 20));
    const blank = raw === '' || raw == null || (limits === SHALE_LIMITS && text(raw) === '');
    if (blank || !Number.isFinite(value)) throw requestError(`${label} is required.`, field);
    if (value < min || value > max) throw requestError(`${label} must be between ${min} and ${max}.`, field);
    request[field] = value;
  }
}

function normalizeRequest(body) {
  const unitSystem = text(body.unitSystem, 10).toLowerCase();
  if (!UNIT_SYSTEMS[unitSystem]) throw requestError('Select a unit system.', 'unitSystem');
  const saturationModel = body.saturationModel == null || body.saturationModel === '' ? 'archie' : text(body.saturationModel, 20).toLowerCase();
  if (!Object.hasOwn(SATURATION_MODELS, saturationModel)) throw requestError('Select a saturation model (Archie or Simandoux).', 'saturationModel');
  const request = { well: text(body.well), zone: text(body.zone, 60), unitSystem, saturationModel };
  if (!request.well) throw requestError('Well name is required.', 'well');
  readNumbers(body, LIMITS, request);
  if (saturationModel === 'simandoux') readNumbers(body, SHALE_LIMITS, request);
  if (request.formationDepth > request.totalDepth) throw requestError('Formation depth must not exceed total depth.', 'formationDepth');
  if (request.bottomHoleTemp <= request.surfaceTemp) throw requestError('Bottomhole temperature must exceed surface temperature.', 'bottomHoleTemp');
  return request;
}

function round(value, digits) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * Simandoux (1963) shaly-sand saturation: solves
 * 1/Rt = (phi^m / (a Rw)) Sw^n + (Vsh / Rsh) Sw for Sw by bisection. The left
 * side increases with Sw, and the clean-sand (Archie) Sw bounds the root.
 */
function simandouxSw({ phi, rw, rt, a, m, n, vsh, rsh }, archieSw) {
  if (vsh === 0) return archieSw;
  const clean = phi ** m / (a * rw);
  const shale = vsh / rsh;
  const excess = (sw) => clean * sw ** n + shale * sw - 1 / rt;
  let lo = 0;
  let hi = archieSw;
  for (let i = 0; i < 100 && hi - lo > 1e-12; i += 1) {
    const mid = (lo + hi) / 2;
    if (excess(mid) > 0) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

function interpret(sw) {
  return sw < 0.5 ? 'Hydrocarbon-bearing' : sw < 0.7 ? 'Transition / evaluate further' : 'Water-bearing';
}

function evaluateZone(request) {
  const { tempUnit, depthUnit } = UNIT_SYSTEMS[request.unitSystem];
  const constants = CHART_CONSTANTS[tempUnit];
  const offset = constants.arpsOffset;
  // Chart Gen-6: linear geothermal gradient between surface and TD.
  const formationTemp = request.surfaceTemp
    + ((request.bottomHoleTemp - request.surfaceTemp) * request.formationDepth) / request.totalDepth;
  // Chart Gen-9: Arps resistivity-temperature conversion.
  const rmfAtFormation = (request.rmf * (request.rmfTemp + offset)) / (formationTemp + offset);
  // Chart SP-1: equivalent resistivities and the electrochemical coefficient K.
  const rmfe = rmfAtFormation > 0.1 ? 0.85 * rmfAtFormation : (146 * rmfAtFormation - 5) / (337 * rmfAtFormation + 77);
  const k = constants.spK0 + constants.spKSlope * formationTemp;
  const rwe = rmfe / 10 ** (-request.ssp / k);
  // Chart SP-2: Rw from Rwe.
  const rw = rwe > 0.12 ? rwe : (77 * rwe + 5) / (146 - 377 * rwe);
  // Archie water saturation.
  const phi = request.porosity / 100;
  const archieRaw = ((request.a * rw) / (phi ** request.m * request.rt)) ** (1 / request.n);
  if (!(rmfe > 0) || !(rw > 0) || !Number.isFinite(archieRaw)) {
    throw requestError('These readings fall outside the SP-1 and SP-2 chart range. Check Rmf and SSP.', rmfe > 0 ? 'ssp' : 'rmf');
  }
  const archieSw = Math.min(1, archieRaw);
  const shaly = request.saturationModel === 'simandoux';
  const simandoux = shaly ? Math.min(1, simandouxSw({ ...request, phi, rw }, archieRaw)) : null;
  const sw = shaly ? simandoux : archieSw;
  return {
    saturationModel: request.saturationModel,
    ...(shaly ? { vsh: request.vsh, rsh: request.rsh } : {}),
    units: { temperature: tempUnit === 'degF' ? '\u00b0F' : '\u00b0C', depth: depthUnit },
    formationTemperature: round(formationTemp, 1),
    rmfAtFormation: round(rmfAtFormation, 4),
    rmfe: round(rmfe, 4),
    k: round(k, 1),
    rwe: round(rwe, 4),
    rw: round(rw, 4),
    archieSw: round(archieSw, 3),
    ...(shaly ? { simandouxSw: round(simandoux, 3) } : {}),
    sw: round(sw, 3),
    hydrocarbonSaturation: round(1 - sw, 3),
    interpretation: interpret(sw),
  };
}

async function evaluateLog(body = {}) {
  const started = Date.now();
  const request = normalizeRequest(body);
  const tags = [`route:${ROUTE}`, `unit_system:${request.unitSystem}`, `saturation_model:${request.saturationModel}`];
  try {
    const result = evaluateZone(request);
    incrementMetric('loginterp.evaluate.success', tags);
    logger.info('Log interpretation evaluated', { route: ROUTE, well: request.well, unitSystem: request.unitSystem });
    return {
      success: true,
      evaluationId: `LIC-${crypto.randomInt(100000, 1000000)}`,
      well: request.well,
      zone: request.zone || null,
      unitSystem: request.unitSystem,
      ...result,
    };
  } catch (error) {
    if (error.code === 'INVALID_REQUEST') throw error;
    incrementMetric('loginterp.evaluate.error', tags);
    logger.error('Log interpretation failed', { route: ROUTE, well: request.well, unitSystem: request.unitSystem, error: error.message });
    Sentry.captureException(error, {
      tags: { vertical: 'loginterp', route: ROUTE },
      extra: { well: request.well, unitSystem: request.unitSystem },
    });
    throw error;
  } finally {
    recordTiming('loginterp.evaluate.duration', Date.now() - started, tags);
  }
}

module.exports = { evaluateLog, UNIT_SYSTEMS, SATURATION_MODELS };
