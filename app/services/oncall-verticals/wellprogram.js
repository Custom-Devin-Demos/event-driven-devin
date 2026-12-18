const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const PUBLISH_ROUTE = '/api/oncall/wellprogram/publish';
const SERVICE = 'checkout-api';
const DISPLAY_SERVICE = 'dwp-program-api';
const RELEASE = 'dwp-program-api@2026.12.2';
const PUBLISH_LATENCY_MS = [420, 760];

/**
 * Tubular catalog: pipe body and connection ratings per OD / weight / grade.
 * Ratings are illustrative minimums for the design check.
 */
const TUBULAR_CATALOG = {
  '20 in 94.0 lb/ft K-55': { burstPsi: 2110, collapsePsi: 520, tensionKlb: 1480 },
  '13-3/8 in 54.5 lb/ft J-55': { burstPsi: 2730, collapsePsi: 1130, tensionKlb: 853 },
  '9-5/8 in 40.0 lb/ft L-80': { burstPsi: 5750, collapsePsi: 3090, tensionKlb: 916 },
  '5-1/2 in 23.0 lb/ft P-110ICY': { burstPsi: 16030, collapsePsi: 15350, tensionKlb: 845 },
};

/** Fictional operator well; plan data is illustrative. */
const WELLS = {
  'RS-14-4H': {
    wellId: 'RS-14-4H',
    name: 'Ridgeback State 14-4H',
    operator: 'Permian Ridge Operating, LLC',
    api: '42-389-40231',
    field: 'Delaware Basin',
    county: 'Reeves County, TX',
    rig: 'H&P FlexRig 541',
    spud: '2027-01-11',
    revision: 'Rev 3',
    target: 'Wolfcamp A',
    tvdFt: 10840,
    mdFt: 21250,
    lateralFt: 10200,
    days: 18.6,
    afeUsd: 7420000,
    engineer: 'Karen Alvarez',
    casing: [
      { string: 'Conductor', od: '20 in', weight: '94.0 lb/ft', grade: 'K-55', connection: 'Welded', top: 0, shoe: 120, hole: '26 in', mud: 8.6, loads: { burstPsi: 60, collapsePsi: 55, tensionKlb: 11 } },
      { string: 'Surface', od: '13-3/8 in', weight: '54.5 lb/ft', grade: 'J-55', connection: 'BTC', top: 0, shoe: 1150, hole: '17-1/2 in', mud: 8.9, loads: { burstPsi: 1480, collapsePsi: 540, tensionKlb: 63 } },
      { string: 'Intermediate', od: '9-5/8 in', weight: '40.0 lb/ft', grade: 'L-80', connection: 'BTC', top: 0, shoe: 5300, hole: '12-1/4 in', mud: 10.2, loads: { burstPsi: 3720, collapsePsi: 2010, tensionKlb: 212 } },
      { string: 'Production', od: '5-1/2 in', weight: '23.0 lb/ft', grade: 'P110-ICY', connection: 'TLW', top: 0, shoe: 21250, hole: '8-3/4 in', mud: 12.4, loads: { burstPsi: 11200, collapsePsi: 8700, tensionKlb: 489 } },
    ],
  },
};

const DESIGN_FACTORS = { burst: 1.1, collapse: 1.0, tension: 1.6 };

function invalidRequest(message) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  return err;
}

function delay([min, max]) {
  return new Promise((resolve) => setTimeout(resolve, min + Math.floor(Math.random() * (max - min))));
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function getWell(wellId) {
  if (!Object.hasOwn(WELLS, wellId)) return null;
  const well = WELLS[wellId];
  return { ...well, designFactors: DESIGN_FACTORS };
}

/** Check every casing string against its catalog ratings. */
function checkCasingDesign(well) {
  return well.casing.map((s) => {
    const { burstPsi, collapsePsi, tensionKlb } = TUBULAR_CATALOG[`${s.od} ${s.weight} ${s.grade}`];
    const sf = {
      burst: round2(burstPsi / s.loads.burstPsi),
      collapse: round2(collapsePsi / s.loads.collapsePsi),
      tension: round2(tensionKlb / s.loads.tensionKlb),
    };
    const pass = sf.burst >= DESIGN_FACTORS.burst && sf.collapse >= DESIGN_FACTORS.collapse && sf.tension >= DESIGN_FACTORS.tension;
    return { string: s.string, safetyFactors: sf, pass };
  });
}

/** Run the design checks and publish the approved well program to the rig. */
async function publishWellProgram({ wellId, comments } = {}) {
  const startTime = Date.now();
  const publishId = `WP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const known = typeof wellId === 'string' && Object.hasOwn(WELLS, wellId);
  const tags = { route: PUBLISH_ROUTE, service: SERVICE, well: known ? wellId : 'unknown' };
  incrementMetric('wellprogram.publish.attempt', tags);

  try {
    if (!known) throw invalidRequest('Well plan not found.');
    const well = WELLS[wellId];
    await delay(PUBLISH_LATENCY_MS);
    const checks = checkCasingDesign(well);
    if (checks.some((c) => !c.pass)) throw invalidRequest('Casing design check failed. Review the flagged strings before publishing.');
    const durationMs = Date.now() - startTime;

    incrementMetric('wellprogram.publish.success', tags);
    recordTiming('wellprogram.publish.latency', durationMs, tags);
    logger.info('Well program published', {
      publishId, wellId, revision: well.revision, durationMs, service: SERVICE, route: PUBLISH_ROUTE, release: RELEASE,
    });
    return {
      success: true,
      publishId,
      wellId,
      well: well.name,
      revision: well.revision,
      rig: well.rig,
      publishedAt: new Date().toISOString(),
      checks,
      comments: typeof comments === 'string' ? comments.slice(0, 500) : '',
    };
  } catch (error) {
    const durationMs = Date.now() - startTime;
    recordTiming('wellprogram.publish.latency', durationMs, { ...tags, error: 'true' });
    if (error.code === 'INVALID_REQUEST') {
      incrementMetric('wellprogram.publish.rejected', tags);
      throw error;
    }
    error.publishId = publishId;
    incrementMetric('wellprogram.publish.failure', { ...tags, errorClass: error.name });
    logger.error('Well program publish failed', {
      publishId, wellId, error: error.message, errorClass: error.name, durationMs, service: DISPLAY_SERVICE, route: PUBLISH_ROUTE, release: RELEASE,
    });
    Sentry.captureException(error, {
      tags: { route: PUBLISH_ROUTE, service: DISPLAY_SERVICE, release: RELEASE },
      extra: { publishId, wellId },
    });
    throw error;
  }
}

module.exports = {
  getWell, publishWellProgram, checkCasingDesign, WELLS, TUBULAR_CATALOG, PUBLISH_ROUTE,
};
