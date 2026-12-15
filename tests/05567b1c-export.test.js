process.env.NODE_ENV = 'test';

jest.mock('../app/services/devin-session', () => ({
  createSessionAndAlert: jest.fn(() => Promise.resolve()),
}));

const { createSessionAndAlert } = require('../app/services/devin-session');
const {
  exportChartData,
  validateExportRequest,
  HISTORICAL_PERFORMANCE,
} = require('../app/services/verticals/05567b1c');

describe('S&P Capital IQ Pro chart data export (05567b1c)', () => {
  beforeEach(() => createSessionAndAlert.mockClear());

  // Demo regression: the default Recommended source must keep failing so the incident flow fires.
  test('default Recommended source fails with TypeError and raises alert', async () => {
    await expect(
      exportChartData({ fundKey: '14987699', source: 'recommended', format: 'csv', currency: 'USD' })
    ).rejects.toThrow(TypeError);

    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0]).toMatchObject({
      customer: '05567b1c',
      errorType: 'TypeError',
      culprit: 'app/services/verticals/05567b1c.js \u2014 serializeChartExport',
    });
  });

  test('LP Reported source exports CSV with attribution column and does not alert', async () => {
    const result = await exportChartData({
      fundKey: '14987699',
      source: 'lp_reported',
      format: 'csv',
      currency: 'USD',
    });

    expect(result.success).toBe(true);
    expect(result.referenceCode).toMatch(/^SPCIQ-[0-9A-F]{8}$/);
    expect(result.filename).toBe('SPCIQ_FundPerformance_14987699_lp_reported_USD.csv');
    expect(result.rowCount).toBe(HISTORICAL_PERFORMANCE.length);
    expect(result.content).toContain('As Of Date,Net IRR (%),Net Multiple (x)');
    expect(result.content).toContain('State Board of Administration of Florida');
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('GP Audited source exports CSV without LP attribution', async () => {
    const result = await exportChartData({
      fundKey: '14987699',
      source: 'gp_audited',
      format: 'csv',
      currency: 'EUR',
    });

    expect(result.success).toBe(true);
    expect(result.filename).toBe('SPCIQ_FundPerformance_14987699_gp_audited_EUR.csv');
    expect(result.columnCount).toBe(6);
    expect(createSessionAndAlert).not.toHaveBeenCalled();
  });

  test('rejects invalid fund keys, sources, formats and currencies', () => {
    expect(validateExportRequest({ fundKey: '99999999' })).toMatchObject({ code: 'UNKNOWN_FUND' });
    expect(validateExportRequest({ fundKey: '14987699', source: 'bogus' })).toMatchObject({ code: 'UNKNOWN_SOURCE' });
    expect(validateExportRequest({ fundKey: '14987699', format: 'pdf' })).toMatchObject({ code: 'UNSUPPORTED_FORMAT' });
    expect(validateExportRequest({ fundKey: '14987699', currency: 'JPY' })).toMatchObject({ code: 'UNSUPPORTED_CURRENCY' });
    expect(validateExportRequest({ fundKey: '14987699', source: 'recommended', format: 'csv', currency: 'USD' })).toBeNull();
  });
});
