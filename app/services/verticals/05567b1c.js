const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const ROUTE = '/api/05567b1c/export';
const SERVICE = 'spciq-fund-performance-export';

const FUND_METADATA = {
  miKey: '14987699',
  spciqKey: '612550196',
  name: 'Accel-KKR Capital Partners VI, LP',
  sponsor: 'Accel Management Co. L.L.C; Accel-KKR LLC',
  fundFamily: 'Accel-KKR',
  currency: 'USD',
  kpis: {
    netIrr: {
      latest: 5.54,
      asOf: '12/31/2025 - MstRctQtr.',
      min: -57.47,
      minDate: '6/30/2021',
      max: 6.00,
      maxDate: '9/30/2024',
    },
    netMultiple: {
      latest: 1.17,
      asOf: '12/31/2025 - MstRctQtr.',
      min: 0.00,
      minDate: '9/30/2020',
      max: 1.78,
      maxDate: '3/31/2021',
    },
  },
};

const CURRENCY_FX = {
  USD: { symbol: '$', rate: 1.0, label: 'U.S. Dollar (USD)' },
  EUR: { symbol: '€', rate: 0.92, label: 'Euro (EUR)' },
  GBP: { symbol: '£', rate: 0.79, label: 'British Pound (GBP)' },
};

const SUPPORTED_FORMATS = ['csv', 'json'];

/**
 * Quarterly historical fund performance points (Q1 2020 – Q4 2025).
 */
const HISTORICAL_PERFORMANCE = [
  { date: '3/31/2020', netIrr: null, netMultiple: 0.00, calledPct: 4.2, dpiPct: 0.0, rvpiPct: 0.0, source: 'State Board of Administration of Florida' },
  { date: '6/30/2020', netIrr: null, netMultiple: 0.00, calledPct: 8.5, dpiPct: 0.0, rvpiPct: 0.0, source: 'State Board of Administration of Florida' },
  { date: '9/30/2020', netIrr: null, netMultiple: 0.00, calledPct: 12.1, dpiPct: 0.0, rvpiPct: 0.0, source: 'State Board of Administration of Florida' },
  { date: '12/31/2020', netIrr: null, netMultiple: 1.72, calledPct: 19.4, dpiPct: 0.0, rvpiPct: 172.0, source: 'State Board of Administration of Florida' },
  { date: '3/31/2021', netIrr: null, netMultiple: 1.78, calledPct: 24.8, dpiPct: 0.0, rvpiPct: 178.0, source: 'State Board of Administration of Florida' },
  { date: '6/30/2021', netIrr: -57.47, netMultiple: 0.89, calledPct: 31.0, dpiPct: 0.0, rvpiPct: 89.0, source: 'State Board of Administration of Florida' },
  { date: '9/30/2021', netIrr: -48.10, netMultiple: 0.92, calledPct: 36.5, dpiPct: 0.0, rvpiPct: 92.0, source: 'State Board of Administration of Florida' },
  { date: '12/31/2021', netIrr: -31.25, netMultiple: 0.97, calledPct: 44.2, dpiPct: 0.0, rvpiPct: 97.0, source: 'State Board of Administration of Florida' },
  { date: '3/31/2022', netIrr: 1.84, netMultiple: 1.02, calledPct: 51.6, dpiPct: 1.4, rvpiPct: 100.6, source: 'CalPERS Private Equity' },
  { date: '6/30/2022', netIrr: 2.15, netMultiple: 1.03, calledPct: 58.0, dpiPct: 2.1, rvpiPct: 100.9, source: 'CalPERS Private Equity' },
  { date: '9/30/2022', netIrr: 2.40, netMultiple: 1.04, calledPct: 63.4, dpiPct: 3.0, rvpiPct: 101.0, source: 'CalPERS Private Equity' },
  { date: '12/31/2022', netIrr: 2.88, netMultiple: 1.04, calledPct: 69.2, dpiPct: 4.5, rvpiPct: 99.5, source: 'State Board of Administration of Florida' },
  { date: '3/31/2023', netIrr: 3.12, netMultiple: 1.05, calledPct: 74.1, dpiPct: 5.8, rvpiPct: 99.2, source: 'State Board of Administration of Florida' },
  { date: '6/30/2023', netIrr: 3.05, netMultiple: 1.04, calledPct: 78.6, dpiPct: 6.4, rvpiPct: 97.6, source: 'Teacher Retirement System of Texas' },
  { date: '9/30/2023', netIrr: 3.24, netMultiple: 1.05, calledPct: 82.0, dpiPct: 7.9, rvpiPct: 97.1, source: 'Teacher Retirement System of Texas' },
  { date: '12/31/2023', netIrr: 3.51, netMultiple: 1.07, calledPct: 85.4, dpiPct: 9.2, rvpiPct: 97.8, source: 'State Board of Administration of Florida' },
  { date: '3/31/2024', netIrr: 3.78, netMultiple: 1.08, calledPct: 88.2, dpiPct: 11.0, rvpiPct: 97.0, source: 'CalPERS Private Equity' },
  { date: '6/30/2024', netIrr: 5.42, netMultiple: 1.11, calledPct: 90.8, dpiPct: 13.5, rvpiPct: 97.5, source: 'CalPERS Private Equity' },
  { date: '9/30/2024', netIrr: 6.00, netMultiple: 1.13, calledPct: 92.4, dpiPct: 15.2, rvpiPct: 97.8, source: 'State Board of Administration of Florida' },
  { date: '12/31/2024', netIrr: 5.85, netMultiple: 1.14, calledPct: 94.1, dpiPct: 17.8, rvpiPct: 96.2, source: 'State Board of Administration of Florida' },
  { date: '3/31/2025', netIrr: 5.72, netMultiple: 1.15, calledPct: 95.3, dpiPct: 19.4, rvpiPct: 95.6, source: 'Teacher Retirement System of Texas' },
  { date: '6/30/2025', netIrr: 5.66, netMultiple: 1.16, calledPct: 96.0, dpiPct: 21.1, rvpiPct: 94.9, source: 'State Board of Administration of Florida' },
  { date: '9/30/2025', netIrr: 5.59, netMultiple: 1.16, calledPct: 96.8, dpiPct: 22.7, rvpiPct: 93.3, source: 'CalPERS Private Equity' },
  { date: '12/31/2025', netIrr: 5.54, netMultiple: 1.17, calledPct: 97.5, dpiPct: 24.3, rvpiPct: 92.7, source: 'State Board of Administration of Florida' },
];

/**
 * Available attribution sources for the Historical Fund Performance chart.
 *
 * In Q4 2025 (PMDP-3842), Private Markets Data Platform rolled out the blended
 * "Recommended" source that reconciles LP public pension filings with GP audited
 * statements under the RECOMMENDED_COMPOSITE schema.
 */
const DATA_SOURCES = {
  recommended: {
    id: 'recommended',
    label: 'Recommended',
    schemaKey: 'RECOMMENDED_COMPOSITE',
    description: 'Blended LP-reported & S&P Capital IQ Pro composite attribution',
  },
  lp_reported: {
    id: 'lp_reported',
    label: 'LP Reported',
    schemaKey: 'LP_REPORTED',
    description: 'Public pension & institutional LP quarterly disclosures',
  },
  gp_audited: {
    id: 'gp_audited',
    label: 'GP Audited',
    schemaKey: 'GP_AUDITED',
    description: 'Audited general partner capital account statements',
  },
};

/**
 * Export serialization schemas keyed by attribution feed.
 *
 * Schemas are owned by Private Markets Export Service and mirrored here for
 * chart CSV/Excel downloads. The Q4 2025 Recommended composite rollout
 * (PMDP-3842) began emitting RECOMMENDED_COMPOSITE on the default chart view.
 */
const SERIES_EXPORT_SCHEMAS = {
  LP_REPORTED: {
    mimeType: 'text/csv',
    fileExtension: 'csv',
    columnHeaders: ['As Of Date', 'Net IRR (%)', 'Net Multiple (x)', 'Called (%)', 'DPI (%)', 'RVPI (%)', 'LP Source'],
    includeAttribution: true,
  },
  GP_AUDITED: {
    mimeType: 'text/csv',
    fileExtension: 'csv',
    columnHeaders: ['As Of Date', 'Net IRR (%)', 'Net Multiple (x)', 'Called (%)', 'DPI (%)', 'RVPI (%)'],
    includeAttribution: false,
  },
  BENCHMARK_ONLY: {
    mimeType: 'text/csv',
    fileExtension: 'csv',
    columnHeaders: ['As Of Date', 'Net IRR (%)', 'Net Multiple (x)'],
    includeAttribution: false,
  },
};

function validateExportRequest(body) {
  if (!body || typeof body !== 'object') {
    return { code: 'INVALID_BODY', message: 'Export request payload is required' };
  }
  const fundKey = String(body.fundKey || FUND_METADATA.miKey);
  if (fundKey !== FUND_METADATA.miKey) {
    return { code: 'UNKNOWN_FUND', message: `Unknown fund MI KEY: ${fundKey}` };
  }
  const sourceId = body.source || 'recommended';
  if (!Object.prototype.hasOwnProperty.call(DATA_SOURCES, sourceId)) {
    return { code: 'UNKNOWN_SOURCE', message: `Unsupported attribution source: ${sourceId}` };
  }
  const format = String(body.format || 'csv').toLowerCase();
  if (!SUPPORTED_FORMATS.includes(format)) {
    return { code: 'UNSUPPORTED_FORMAT', message: `Unsupported export format: ${format}` };
  }
  const currency = String(body.currency || 'USD').toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(CURRENCY_FX, currency)) {
    return { code: 'UNSUPPORTED_CURRENCY', message: `Unsupported currency: ${currency}` };
  }
  return null;
}

/**
 * Resolves the fund performance series and looks up its export serialization schema.
 */
function resolveExportSeries({ fundKey, sourceId, currency }) {
  const source = DATA_SOURCES[sourceId];
  const fx = CURRENCY_FX[currency];
  const rows = HISTORICAL_PERFORMANCE.map((pt) => ({
    ...pt,
    currency,
    fxRate: fx.rate,
  }));

  return {
    fund: { ...FUND_METADATA, miKey: fundKey },
    source,
    currency,
    rows,
    schema: SERIES_EXPORT_SCHEMAS[source.schemaKey],
  };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serializes the resolved historical fund performance series into a downloadable export payload.
 */
function serializeChartExport(series, format) {
  const headers = series.schema.columnHeaders;
  const includeAttribution = series.schema.includeAttribution;

  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of series.rows) {
    const cells = [
      row.date,
      row.netIrr === null ? '' : row.netIrr.toFixed(2),
      row.netMultiple.toFixed(2),
      row.calledPct.toFixed(1),
      row.dpiPct.toFixed(1),
      row.rvpiPct.toFixed(1),
    ];
    if (includeAttribution) {
      cells.push(row.source);
    }
    lines.push(cells.slice(0, headers.length).map(escapeCsvCell).join(','));
  }

  const ext = format === 'json' ? 'json' : series.schema.fileExtension;
  const mimeType = format === 'json' ? 'application/json' : series.schema.mimeType;
  const content = format === 'json'
    ? JSON.stringify({ fund: series.fund.name, miKey: series.fund.miKey, source: series.source.label, currency: series.currency, rows: series.rows }, null, 2)
    : lines.join('\n');

  return {
    filename: `SPCIQ_FundPerformance_${series.fund.miKey}_${series.source.id}_${series.currency}.${ext}`,
    mimeType,
    rowCount: series.rows.length,
    columnCount: headers.length,
    content,
  };
}

/**
 * Handles chart data download requests from the S&P Capital IQ Pro Fund Performance view.
 */
async function exportChartData(params) {
  const startTime = Date.now();
  const exportId = uuidv4();
  const fundKey = String(params.fundKey || FUND_METADATA.miKey);
  const sourceId = params.source || 'recommended';
  const format = String(params.format || 'csv').toLowerCase();
  const currency = String(params.currency || 'USD').toUpperCase();

  logger.info('Processing S&P Capital IQ Pro chart export', {
    exportId,
    fundKey,
    sourceId,
    format,
    currency,
    service: SERVICE,
    route: ROUTE,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 80 + Math.random() * 100));

    const series = resolveExportSeries({ fundKey, sourceId, currency });
    const payload = serializeChartExport(series, format);

    const duration = Date.now() - startTime;
    incrementMetric('chart_export.success', { route: ROUTE, source: 'spciq-pro-fund-performance' });
    recordTiming('chart_export.latency', duration, { route: ROUTE });

    return {
      success: true,
      exportId,
      referenceCode: `SPCIQ-${exportId.slice(0, 8).toUpperCase()}`,
      fundName: series.fund.name,
      miKey: fundKey,
      source: series.source.label,
      currency,
      format,
      filename: payload.filename,
      mimeType: payload.mimeType,
      rowCount: payload.rowCount,
      columnCount: payload.columnCount,
      content: payload.content,
      exportedAt: new Date().toISOString(),
    };
  } catch (error) {
    const duration = Date.now() - startTime;

    incrementMetric('chart_export.failure', { route: ROUTE, errorClass: error.name, source: 'spciq-pro-fund-performance' });
    recordTiming('chart_export.latency', duration, { route: ROUTE, error: 'true' });

    logger.error('S&P Capital IQ Pro chart export failed', {
      exportId,
      fundKey,
      sourceId,
      format,
      error: error.message,
      errorClass: error.name,
      durationMs: duration,
      service: SERVICE,
    });

    Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, source: 'spciq-pro-fund-performance', alert_path: 'instant' },
      extra: { exportId, fundKey, sourceId, format, currency },
    });

    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      customer: '05567b1c',
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: 'app/services/verticals/05567b1c.js \u2014 serializeChartExport',
      errorType: error.name || 'Error',
      errorValue: error.message,
      devinUserId: params.devinUserId,
      devinEmail: params.devinEmail,
      devinOrgId: params.devinOrgId,
      service: SERVICE,
      verticalLabel: 'S&P Capital IQ Pro — Chart Data Export',
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'journey', value: 'fund-performance-chart-export' },
        { key: 'ticket_prefix', value: 'PMDP' },
      ],
      extra: { exportId, fundKey, sourceId, format, currency },
      level: 'error',
      platform: 'node',
      firstSeen: '',
      lastSeen: new Date().toISOString(),
      count: '',
      shortId: '',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || 'spciq-fund-performance@2026.12.1',
      environment: process.env.DD_ENV || 'prod',
      triggeredRule: '',
      skipVulnerablePr: true,
    }).catch((err) => {
      logger.error('Failed to trigger Devin session from S&P Capital IQ chart export error', { error: err.message });
    });

    throw error;
  }
}

module.exports = {
  exportChartData,
  validateExportRequest,
  resolveExportSeries,
  serializeChartExport,
  FUND_METADATA,
  HISTORICAL_PERFORMANCE,
  DATA_SOURCES,
  SERIES_EXPORT_SCHEMAS,
  CURRENCY_FX,
};
