/**
 * Synthetic seed for the Kestrel Freight charterer portal (eaee7436), copied
 * from COG-GTM/kestrel-freight data/seed (vessels, voyages, ports, rates) and
 * extended with the other charterers that share the multi-tenant fleet
 * registry. Every name, IMO, contact and hash here is fictional.
 */

const CHARTERERS = [
  { id: 'MBC', name: 'Meridian Bulk Corp' },
  { id: 'CGC', name: 'Caspian Grain Co' },
  { id: 'HMT', name: 'Helios Maritime Trading' },
  { id: 'NDC', name: 'Northstar Dry Cargo' },
];

// Signed-in portal user (the presenter is a Meridian Bulk Corp operator).
const PORTAL_USER = {
  userId: 'usr_mbc_0142',
  name: 'Ada Okafor',
  email: 'a.okafor@meridianbulk.example',
  role: 'Chartering Manager',
  chartererId: 'MBC',
  sessionId: 'kfs_7c41e2a9',
  ip: '198.51.100.24',
};

const VESSELS = [
  { id: 1, imo: '9000101', name: 'MV Kestrel Horizon', vesselClass: 'Capesize', dwt: 180500, flag: 'MH', chartererId: 'MBC', dailyHireUsd: 23850, position: 'Malacca Strait, 2.4N 101.2E', status: 'Laden' },
  { id: 7, imo: '9000107', name: 'MV Coral Venture', vesselClass: 'Capesize', dwt: 179300, flag: 'LR', chartererId: 'MBC', dailyHireUsd: 22400, position: 'Port Hedland anchorage', status: 'Loading' },
  { id: 8, imo: '9000108', name: 'MV Tasman Ridge', vesselClass: 'Panamax', dwt: 81600, flag: 'SG', chartererId: 'MBC', dailyHireUsd: 14200, position: 'Off Durban, 30.1S 31.6E', status: 'Ballast' },
  { id: 9, imo: '9000109', name: 'MV Saltmarsh Dawn', vesselClass: 'Supramax', dwt: 61200, flag: 'MT', chartererId: 'MBC', dailyHireUsd: 12950, position: 'Jebel Ali berth 7', status: 'Discharging' },
  { id: 2, imo: '9000102', name: 'MV Northwind Crest', vesselClass: 'Panamax', dwt: 82100, flag: 'SG', chartererId: 'CGC', dailyHireUsd: 15600, position: 'South Atlantic, 12.8S 25.4W', status: 'Laden' },
  { id: 10, imo: '9000110', name: 'MV Steppe Harvest', vesselClass: 'Supramax', dwt: 58900, flag: 'PA', chartererId: 'CGC', dailyHireUsd: 13100, position: 'Santos outer anchorage', status: 'Waiting berth' },
  { id: 11, imo: '9000111', name: 'MV Volga Meadow', vesselClass: 'Handysize', dwt: 38200, flag: 'CY', chartererId: 'CGC', dailyHireUsd: 10450, position: 'Rotterdam Botlek', status: 'Discharging' },
  { id: 3, imo: '9000103', name: 'MV Albatross Meridian', vesselClass: 'Supramax', dwt: 58400, flag: 'PA', chartererId: 'HMT', dailyHireUsd: 12700, position: 'Singapore eastern anchorage', status: 'Idle' },
  { id: 6, imo: '9000106', name: 'MV Pelagic Star', vesselClass: 'Handysize', dwt: 37900, flag: 'CY', chartererId: 'HMT', dailyHireUsd: 9800, position: 'Arabian Sea, 18.2N 63.0E', status: 'Laden' },
  { id: 12, imo: '9000112', name: 'MV Sunspire', vesselClass: 'Panamax', dwt: 80700, flag: 'MH', chartererId: 'HMT', dailyHireUsd: 14900, position: 'Gulf of Oman', status: 'Ballast' },
  { id: 4, imo: '9000104', name: 'MV Solent Carrier', vesselClass: 'Panamax', dwt: 79800, flag: 'GB', chartererId: 'NDC', dailyHireUsd: 15250, position: 'Houston ship channel', status: 'Loading' },
  { id: 5, imo: '9000105', name: 'MV Boreal Trader', vesselClass: 'Capesize', dwt: 176200, flag: 'NO', chartererId: 'NDC', dailyHireUsd: 24300, position: 'North Atlantic, 44.9N 38.2W', status: 'Laden' },
  { id: 13, imo: '9000113', name: 'MV Aurora Fjell', vesselClass: 'Supramax', dwt: 63500, flag: 'NO', chartererId: 'NDC', dailyHireUsd: 13650, position: 'Felixstowe', status: 'Discharging' },
];

// Portal accounts for every charterer (synthetic; hashes are placeholders, not real credentials).
const PORTAL_USERS = [
  { id: 'usr_mbc_0142', email: 'a.okafor@meridianbulk.example', fullName: 'Ada Okafor', role: 'Chartering Manager', chartererId: 'MBC', mfa: 'TOTP', passwordHash: '$2b$12$SYNTHETICdemoHASHmbc0142notarealsecret', lastLoginIp: '198.51.100.24' },
  { id: 'usr_mbc_0007', email: 'ops-admin@meridianbulk.example', fullName: 'Tomas Lind', role: 'Portal Admin', chartererId: 'MBC', mfa: 'TOTP', passwordHash: '$2b$12$SYNTHETICdemoHASHmbc0007notarealsecret', lastLoginIp: '198.51.100.31' },
  { id: 'usr_cgc_0311', email: 'chartering@caspiangrain.example', fullName: 'Leyla Aliyeva', role: 'Chartering Manager', chartererId: 'CGC', mfa: 'none', passwordHash: '$2b$12$SYNTHETICdemoHASHcgc0311notarealsecret', lastLoginIp: '203.0.113.61' },
  { id: 'usr_cgc_0002', email: 'finance@caspiangrain.example', fullName: 'Arman Sadykov', role: 'Finance Approver', chartererId: 'CGC', mfa: 'none', passwordHash: '$2b$12$SYNTHETICdemoHASHcgc0002notarealsecret', lastLoginIp: '203.0.113.62' },
  { id: 'usr_hmt_0420', email: 'desk@heliosmaritime.example', fullName: 'Nikos Pappas', role: 'Operator', chartererId: 'HMT', mfa: 'SMS', passwordHash: '$2b$12$SYNTHETICdemoHASHhmt0420notarealsecret', lastLoginIp: '192.0.2.18' },
  { id: 'usr_ndc_0099', email: 'fixtures@northstardry.example', fullName: 'Grace Whitfield', role: 'Portal Admin', chartererId: 'NDC', mfa: 'TOTP', passwordHash: '$2b$12$SYNTHETICdemoHASHndc0099notarealsecret', lastLoginIp: '192.0.2.77' },
];

const VOYAGES = [
  { voyageCode: 'KF-2026-001', vesselId: 1, chartererId: 'MBC', cargoType: 'Iron Ore', cargoTonnes: 165000, status: 'InTransit', departureUtc: '2026-12-01T06:00:00Z', route: ['AUHED', 'SGSIN', 'CNSHA'], berthHours: 104, etaUtc: '2026-12-29T09:00:00Z' },
  { voyageCode: 'KF-2026-011', vesselId: 7, chartererId: 'MBC', cargoType: 'Iron Ore', cargoTonnes: 172000, status: 'Planned', departureUtc: '2027-01-04T04:00:00Z', route: ['AUHED', 'CNSHA'], berthHours: 88, etaUtc: '2027-01-15T12:00:00Z' },
  { voyageCode: 'KF-2026-014', vesselId: 8, chartererId: 'MBC', cargoType: 'Bauxite', cargoTonnes: 76000, status: 'InTransit', departureUtc: '2026-12-11T15:00:00Z', route: ['BRSSZ', 'NLRTM'], berthHours: 86, etaUtc: '2026-12-30T07:00:00Z' },
  { voyageCode: 'KF-2026-017', vesselId: 9, chartererId: 'MBC', cargoType: 'Cement Clinker', cargoTonnes: 54000, status: 'InTransit', departureUtc: '2026-12-08T09:00:00Z', route: ['AEJEA', 'SGSIN'], berthHours: 68, etaUtc: '2026-12-24T18:00:00Z' },
  { voyageCode: 'KF-2026-009', vesselId: 1, chartererId: 'MBC', cargoType: 'Iron Ore', cargoTonnes: 168500, status: 'Completed', departureUtc: '2026-10-22T06:00:00Z', route: ['AUHED', 'CNSHA'], berthHours: 91, etaUtc: '2026-11-03T10:00:00Z' },
  { voyageCode: 'KF-2026-002', vesselId: 2, chartererId: 'CGC', cargoType: 'Soybeans', cargoTonnes: 74000, status: 'InTransit', departureUtc: '2026-12-03T11:30:00Z', route: ['BRSSZ', 'NLRTM'], berthHours: 88, etaUtc: '2026-12-19T16:00:00Z' },
  { voyageCode: 'KF-2026-003', vesselId: 3, chartererId: 'HMT', cargoType: 'Cement Clinker', cargoTonnes: 52000, status: 'Completed', departureUtc: '2026-11-18T09:00:00Z', route: ['AEJEA', 'SGSIN'], berthHours: 68, etaUtc: '2026-11-28T12:00:00Z' },
  { voyageCode: 'KF-2026-004', vesselId: 4, chartererId: 'NDC', cargoType: 'Thermal Coal', cargoTonnes: 76500, status: 'Planned', departureUtc: '2026-12-24T08:00:00Z', route: ['USHOU', 'GBFXT', 'NLRTM'], berthHours: 100, etaUtc: '2027-01-08T15:00:00Z' },
];

const PORTS = {
  NLRTM: 'Rotterdam', SGSIN: 'Singapore', USHOU: 'Houston', CNSHA: 'Shanghai',
  GBFXT: 'Felixstowe', AEJEA: 'Jebel Ali', BRSSZ: 'Santos', AUHED: 'Port Hedland',
};

const PORT_FEES_USD = {
  NLRTM: 18500, SGSIN: 16200, USHOU: 21000, CNSHA: 17400, GBFXT: 15800, AEJEA: 14900, BRSSZ: 19200, AUHED: 17800,
};

// data/seed/rates.csv from COG-GTM/kestrel-freight.
const RATES = [
  { origin: 'AUHED', destination: 'CNSHA', vesselClass: 'Capesize', distanceNm: 3560, baseRateUsdPerTonne: 11.4, bunkerSurchargePct: 0.12 },
  { origin: 'BRSSZ', destination: 'NLRTM', vesselClass: 'Panamax', distanceNm: 5320, baseRateUsdPerTonne: 28.9, bunkerSurchargePct: 0.14 },
  { origin: 'USHOU', destination: 'NLRTM', vesselClass: 'Panamax', distanceNm: 5010, baseRateUsdPerTonne: 26.5, bunkerSurchargePct: 0.13 },
  { origin: 'USHOU', destination: 'GBFXT', vesselClass: 'Panamax', distanceNm: 4890, baseRateUsdPerTonne: 25.8, bunkerSurchargePct: 0.13 },
  { origin: 'AEJEA', destination: 'SGSIN', vesselClass: 'Supramax', distanceNm: 3410, baseRateUsdPerTonne: 18.2, bunkerSurchargePct: 0.11 },
  { origin: 'SGSIN', destination: 'CNSHA', vesselClass: 'Supramax', distanceNm: 2210, baseRateUsdPerTonne: 14.6, bunkerSurchargePct: 0.1 },
  { origin: 'NLRTM', destination: 'SGSIN', vesselClass: 'Capesize', distanceNm: 8280, baseRateUsdPerTonne: 31.2, bunkerSurchargePct: 0.15 },
  { origin: 'BRSSZ', destination: 'CNSHA', vesselClass: 'Capesize', distanceNm: 11240, baseRateUsdPerTonne: 34.5, bunkerSurchargePct: 0.16 },
];

const VESSEL_CLASS_MULTIPLIER = { Capesize: 0.92, Panamax: 1.0, Supramax: 1.08, Handysize: 1.15 };

module.exports = {
  CHARTERERS, PORTAL_USER, VESSELS, PORTAL_USERS, VOYAGES, PORTS, PORT_FEES_USD, RATES, VESSEL_CLASS_MULTIPLIER,
};
