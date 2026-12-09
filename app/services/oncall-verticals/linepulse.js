const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ROUTE = '/api/oncall/linepulse/pulse';

/**
 * Stations of the LEAP final-assembly pulse line, in flow order. Every pulse
 * moves each engine one station forward; bolting stations load the torque
 * program for the engine model before the pulse is released.
 */
const STATIONS = [
  { id: 'ST10', name: 'Fan module build-up', wi: 'WI-FAN', bolting: false },
  { id: 'ST20', name: 'Core module install', wi: 'WI-CORE', bolting: true },
  { id: 'ST30', name: 'HPT module install', wi: 'WI-HPT', bolting: true },
  { id: 'ST40', name: 'LPT module & shaft', wi: 'WI-LPT', bolting: true },
  { id: 'ST50', name: 'Gearbox & dressing', wi: 'WI-AGB', bolting: true },
  { id: 'ST60', name: 'Borescope & leak check', wi: 'WI-BSI', bolting: false },
  { id: 'ST70', name: 'Test cell prep', wi: 'WI-TCP', bolting: false },
];

/**
 * Lines in the plant. `engines` is the build sequence (oldest first); at pulse
 * p, station i holds engines[p + (STATIONS.length - 1 - i)].
 */
const LINES = {
  L2: { id: 'L2', name: 'Line 2', model: 'LEAP-1B', aircraft: '737 MAX', firstPulse: 1482, shippedThisWeek: 9, weeklyPlan: 14, engines: Array.from({ length: 24 }, (_, i) => `602-${311 + i}`) },
  L1: { id: 'L1', name: 'Line 1', model: 'LEAP-1A', aircraft: 'A320neo family', firstPulse: 2117, shippedThisWeek: 12, weeklyPlan: 16, engines: Array.from({ length: 24 }, (_, i) => `598-${231 + i}`) },
};

/**
 * Nutrunner torque programs per bolting station and engine model, from the
 * tooling-sync@2026.12.07 torque program import.
 */
const TORQUE_PROGRAMS = {
  ST20: {
    'LEAP-1A': { programId: 'TQ20-1A-14', tool: 'DC nutrunner NR-20A', joints: 36, targetNm: 68 },
    'LEAP-1B': { programId: 'TQ20-1B-11', tool: 'DC nutrunner NR-20A', joints: 36, targetNm: 68 },
  },
  ST30: {
    'LEAP-1A': { programId: 'TQ30-1A-09', tool: 'DC nutrunner NR-30H', joints: 48, targetNm: 95 },
    'LEAP-1B28': { programId: 'TQ30-1B-07', tool: 'DC nutrunner NR-30H', joints: 48, targetNm: 102 },
  },
  ST40: {
    'LEAP-1A': { programId: 'TQ40-1A-05', tool: 'Spline nut wrench SW-40', joints: 1, targetNm: 2710 },
    'LEAP-1B': { programId: 'TQ40-1B-05', tool: 'Spline nut wrench SW-40', joints: 1, targetNm: 2710 },
  },
  ST50: {
    'LEAP-1A': { programId: 'TQ50-1A-21', tool: 'DC nutrunner NR-12', joints: 64, targetNm: 24 },
    'LEAP-1B': { programId: 'TQ50-1B-18', tool: 'DC nutrunner NR-12', joints: 64, targetNm: 24 },
  },
};

function requestError(message, field) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  err.status = 400;
  err.field = field;
  return err;
}

function normalizeRequest(body) {
  const lineId = String(body.lineId == null ? '' : body.lineId).trim().toUpperCase().slice(0, 10);
  if (!lineId) throw requestError('Select a line to pulse.', 'lineId');
  if (!Object.hasOwn(LINES, lineId)) throw requestError('That line is not in this plant.', 'lineId');
  const pulse = Number(body.pulse == null ? 0 : body.pulse);
  if (!Number.isInteger(pulse) || pulse < 0 || pulse >= LINES[lineId].engines.length - STATIONS.length) {
    throw requestError('The line is not at that pulse. Refresh the board and try again.', 'pulse');
  }
  return { lineId, pulse };
}

function lineSnapshot(line, pulse) {
  const last = STATIONS.length - 1;
  return {
    lineId: line.id,
    name: line.name,
    model: line.model,
    aircraft: line.aircraft,
    pulse,
    pulseNumber: line.firstPulse + pulse,
    maxPulse: line.engines.length - STATIONS.length,
    shippedThisWeek: line.shippedThisWeek + pulse,
    weeklyPlan: line.weeklyPlan,
    nextInQueue: line.engines[pulse + STATIONS.length] || null,
    stations: STATIONS.map((st, i) => ({ id: st.id, name: st.name, esn: line.engines[pulse + last - i] })),
  };
}

function listLines() {
  return { success: true, plant: 'Lafayette, IN \u2014 LEAP final assembly', taktHours: 6, lines: Object.values(LINES).map((line) => {
    const snapshot = lineSnapshot(line, 0);
    const rev = line.model.replace('LEAP-', '');
    return { ...snapshot, stations: snapshot.stations.map((station, i) => ({ ...station, workInstruction: `${STATIONS[i].wi}-${rev} rev C` })) };
  }) };
}

function loadStationPrograms(line, snapshot) {
  const rev = line.model.replace('LEAP-', '');
  return snapshot.stations.map((station, i) => {
    const st = STATIONS[i];
    const program = st.bolting ? TORQUE_PROGRAMS[st.id][line.model] : null;
    return {
      ...station,
      workInstruction: `${st.wi}-${rev} rev C`,
      torqueProgram: st.bolting ? { id: program.programId, tool: program.tool, joints: program.joints, targetNm: program.targetNm } : null,
    };
  });
}

async function pulseLine(body = {}) {
  const started = Date.now();
  const request = normalizeRequest(body);
  const line = LINES[request.lineId];
  const tags = [`route:${ROUTE}`, `line:${line.id}`, `engine_model:${line.model}`];
  try {
    const before = lineSnapshot(line, request.pulse);
    const after = lineSnapshot(line, request.pulse + 1);
    const stations = loadStationPrograms(line, after);
    incrementMetric('linepulse.pulse.success', tags);
    logger.info('Line pulsed', { route: ROUTE, lineId: line.id, model: line.model, pulseNumber: after.pulseNumber });
    return {
      success: true,
      pulseId: `PLS-${crypto.randomInt(100000, 1000000)}`,
      ...after,
      stations,
      shipped: before.stations[before.stations.length - 1].esn,
      loaded: after.stations[0].esn,
      pulsedAt: new Date().toISOString(),
    };
  } catch (error) {
    incrementMetric('linepulse.pulse.error', tags);
    logger.error('Line pulse failed', { route: ROUTE, lineId: line.id, model: line.model, error: error.message });
    Sentry.captureException(error, { tags: { vertical: 'linepulse', route: ROUTE }, extra: { lineId: line.id, model: line.model, pulse: request.pulse } });
    throw error;
  } finally {
    recordTiming('linepulse.pulse.duration', Date.now() - started, tags);
  }
}

module.exports = { pulseLine, listLines, LINES, STATIONS };
