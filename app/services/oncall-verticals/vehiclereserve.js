const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ROUTE = '/api/oncall/vehiclereserve/reservations';
const DEPOSIT = 500;
const HOLD_HOURS = 48;
const PAYMENT_METHODS = ['credit', 'debit', 'applepay'];

/** Representative dealer inventory near each shopper; prices are illustrative. */
const INVENTORY = {
  '27SE48213': { modelYear: 2027, model: 'SILVERADO_EV', name: 'Silverado EV', trim: '3LT 4WD Crew Cab', color: 'Black', fuel: 'EV', bodyStyle: 'truck', msrp: 83395, dealerDiscount: 1250, range: '478 mi est. range', image: 'sev-3lt.png' },
  '27SE48877': { modelYear: 2027, model: 'SILVERADO_EV', name: 'Silverado EV', trim: 'Trail Boss 4WD Crew Cab', color: 'Radiant Red Tintcoat', fuel: 'EV', bodyStyle: 'truck', msrp: 90195, dealerDiscount: 0, range: '459 mi est. range', image: 'sev-tb.png' },
  '27EQ31544': { modelYear: 2027, model: 'EQUINOX_EV', name: 'Equinox EV', trim: '2LT FWD', color: 'Riptide Blue Metallic', fuel: 'EV', bodyStyle: 'suv', msrp: 43795, dealerDiscount: 500, range: '319 mi est. range', image: 'equinox-ev.jpg' },
  '27BZ22610': { modelYear: 2027, model: 'BLAZER_EV', name: 'Blazer EV', trim: 'RS AWD', color: 'Radiant Red Tintcoat', fuel: 'EV', bodyStyle: 'suv', msrp: 56795, dealerDiscount: 750, range: '279 mi est. range', image: 'blazer-ev.jpg' },
  '26SH70921': { modelYear: 2026, model: 'SILVERADO_HD', name: 'Silverado 2500 HD', trim: 'ZR2 4WD Crew Cab', color: 'Woodland Green', fuel: 'Diesel', bodyStyle: 'truck', msrp: 74120, dealerDiscount: 1500, range: '6.6L Duramax Turbo-Diesel', image: 'silverado-hd.jpg' },
  '26TA55102': { modelYear: 2026, model: 'TAHOE', name: 'Tahoe', trim: 'Z71 4WD', color: 'Woodland Green', fuel: 'Gas', bodyStyle: 'suv', msrp: 72195, dealerDiscount: 1000, range: '5.3L EcoTec3 V8', image: 'tahoe.jpg' },
  '27EQ40418': { modelYear: 2027, model: 'EQUINOX', name: 'Equinox', trim: 'RS AWD', color: 'Radiant Red Tintcoat', fuel: 'Gas', bodyStyle: 'suv', msrp: 36495, dealerDiscount: 750, range: '1.5L Turbo', image: 'equinox.jpg' },
};

const ZIP_STATES = [
  [900, 961, 'CA'], [480, 499, 'MI'], [750, 799, 'TX'], [100, 149, 'NY'], [600, 629, 'IL'], [850, 865, 'AZ'],
];

const DEALERS = {
  CA: { name: 'Mission Bay Chevrolet', city: 'San Francisco, CA', distance: '3.2 mi' },
  MI: { name: 'Woodward Avenue Chevrolet', city: 'Detroit, MI', distance: '2.8 mi' },
  TX: { name: 'Trinity River Chevrolet', city: 'Dallas, TX', distance: '4.1 mi' },
  NY: { name: 'Hudson Yards Chevrolet', city: 'New York, NY', distance: '1.9 mi' },
  IL: { name: 'Lakeshore Chevrolet', city: 'Chicago, IL', distance: '3.6 mi' },
  AZ: { name: 'Camelback Chevrolet', city: 'Phoenix, AZ', distance: '5.0 mi' },
};

/**
 * Manufacturer and state incentive programs, synced from incentive-feed.
 * incentive-feed@2026.12.09 added CA-CLEAN-TRUCK-2027.
 */
const INCENTIVE_PROGRAMS = [
  { id: 'GM-EV-BONUS-Q4', name: 'Chevy EV Bonus Cash', states: '*', fuels: ['EV'], amount: 1000, limits: { maxMsrp: 100000 } },
  { id: 'GM-HD-TRUCK-MONTH', name: 'Truck Month Bonus Cash', states: '*', models: ['SILVERADO_HD'], amount: 2500, limits: { maxMsrp: 120000 } },
  { id: 'CA-EV-CHARGE-CREDIT', name: 'California Home Charging Credit', states: ['CA'], fuels: ['EV'], amount: 500, limits: { maxMsrp: 70000 } },
  { id: 'CA-CLEAN-TRUCK-2027', name: 'California Clean Truck Rebate', states: ['CA'], models: ['SILVERADO_EV'], amount: 1500, msrpCap: 95000 },
  { id: 'MI-EV-CHARGE-2027', name: 'Michigan EV Charging Rebate', states: ['MI'], fuels: ['EV'], amount: 750, limits: { maxMsrp: 90000 } },
];

function invalid(message, field) {
  const err = new Error(message);
  err.code = 'INVALID_REQUEST';
  err.field = field;
  return err;
}

function readText(body, field, label, pattern, max = 80) {
  const value = String(body[field] == null ? '' : body[field]).replace(/\s+/g, ' ').trim();
  if (!value || value.length > max || (pattern && !pattern.test(value))) throw invalid(`Enter a valid ${label}.`, field);
  return value;
}

function stateForZip(zip) {
  const prefix = Number(zip.slice(0, 3));
  const match = ZIP_STATES.find(([lo, hi]) => prefix >= lo && prefix <= hi);
  return match ? match[2] : null;
}

function normalizeRequest(body) {
  const stockNumber = String(body.stockNumber == null ? '' : body.stockNumber).trim().toUpperCase();
  if (!Object.hasOwn(INVENTORY, stockNumber)) throw invalid('That vehicle is no longer available.', 'stockNumber');
  const zip = readText(body, 'zip', 'ZIP code', /^\d{5}$/, 5);
  const state = stateForZip(zip);
  if (!state) throw invalid('Online reservations are not available in that ZIP code yet.', 'zip');
  const customer = {
    firstName: readText(body, 'firstName', 'first name', /^[\p{L}'’ .-]+$/u, 40),
    lastName: readText(body, 'lastName', 'last name', /^[\p{L}'’ .-]+$/u, 40),
    email: readText(body, 'email', 'email address', /^[^\s@]+@[^\s@]+\.[^\s@]+$/, 120),
    phone: readText(body, 'phone', 'phone number', /^[\d ()+.-]{10,20}$/, 20),
  };
  if (!PAYMENT_METHODS.includes(body.paymentMethod)) throw invalid('Choose how to pay the deposit.', 'paymentMethod');
  if (body.acceptTerms !== true) throw invalid('Accept the reservation terms to continue.', 'acceptTerms');
  return { stockNumber, vehicle: INVENTORY[stockNumber], zip, state, customer, paymentMethod: body.paymentMethod };
}

function applicableIncentives(vehicle, state) {
  return INCENTIVE_PROGRAMS
    .filter((program) => program.states === '*' || program.states.includes(state))
    .filter((program) => (program.fuels || []).includes(vehicle.fuel) || (program.models || []).includes(vehicle.model))
    .filter((program) => vehicle.msrp <= program.limits.maxMsrp)
    .map(({ id, name, amount }) => ({ id, name, amount }));
}

async function reserveVehicle(body = {}) {
  const started = Date.now();
  const request = normalizeRequest(body);
  const { vehicle, state } = request;
  const reservationId = crypto.randomUUID();
  const tags = [`route:${ROUTE}`, `model:${vehicle.model}`, `state:${state}`];
  try {
    const incentives = applicableIncentives(vehicle, state);
    const incentivesTotal = incentives.reduce((sum, i) => sum + i.amount, 0);
    const estimatedPrice = vehicle.msrp - vehicle.dealerDiscount - incentivesTotal;
    incrementMetric('vehiclereserve.reservation.created', tags);
    logger.info('Vehicle reserved', { route: ROUTE, reservationId, stockNumber: request.stockNumber, state });
    return {
      success: true,
      reservationNumber: `RSV-${reservationId.slice(0, 8).toUpperCase()}`,
      status: 'reserved',
      holdExpiresAt: new Date(Date.now() + HOLD_HOURS * 3600 * 1000).toISOString(),
      vehicle: { stockNumber: request.stockNumber, modelYear: vehicle.modelYear, name: vehicle.name, trim: vehicle.trim, color: vehicle.color },
      dealer: DEALERS[state],
      pricing: {
        msrp: vehicle.msrp,
        dealerDiscount: vehicle.dealerDiscount,
        incentives,
        incentivesTotal,
        estimatedPrice,
        deposit: DEPOSIT,
        dueAtDealer: estimatedPrice - DEPOSIT,
        currency: 'USD',
      },
    };
  } catch (error) {
    incrementMetric('vehiclereserve.reservation.error', tags);
    const context = { reservationId, stockNumber: request.stockNumber, model: vehicle.model, state };
    logger.error('Vehicle reservation failed', { route: ROUTE, ...context, error: error.message });
    Sentry.captureException(error, { tags: { vertical: 'vehiclereserve', route: ROUTE }, extra: context });
    throw error;
  } finally {
    recordTiming('vehiclereserve.reservation.duration', Date.now() - started, tags);
  }
}

module.exports = { reserveVehicle, INVENTORY, INCENTIVE_PROGRAMS, DEALERS, DEPOSIT };
