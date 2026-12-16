const express = require('express');

jest.mock('../app/services/devin-session', () => ({ createSessionAndAlert: jest.fn().mockResolvedValue(null) }));
jest.mock('../app/telemetry/sentry', () => ({ Sentry: { captureException: jest.fn() } }));
jest.mock('../app/telemetry/logger', () => ({ error: jest.fn(), warn: jest.fn() }));
jest.mock('../app/telemetry/datadog', () => ({ incrementMetric: jest.fn(), recordTiming: jest.fn() }));

const router = require('../app/routes/verticals/184e6dd9');
const { STAYS, quoteStay, searchStays } = require('../app/services/verticals/184e6dd9');
const { createSessionAndAlert } = require('../app/services/devin-session');
const { Sentry } = require('../app/telemetry/sentry');
const { incrementMetric, recordTiming } = require('../app/telemetry/datadog');
const logger = require('../app/telemetry/logger');

describe('Stay search', () => {
  let server;
  let url;
  beforeAll((done) => {
    server = express().use(router).listen(0, '127.0.0.1', () => {
      url = `http://127.0.0.1:${server.address().port}/api/184e6dd9/search`;
      done();
    });
  });
  afterAll((done) => {
    server.close(done);
  });

  test('quotes a stay with guest fees and one cleaning fee', () => {
    const trip = { checkIn: '2028-01-01', nights: 2 };
    expect(quoteStay(STAYS[0], trip)).toMatchObject({ totalCents: 75840, currency: 'USD' });
  });

  test('keeps the nginx request ID for correlation', async () => {
    const requestId = require('crypto').randomBytes(16).toString('hex');
    await expect(searchStays({ requestId, reports: false })).rejects.toMatchObject({ requestId });
  });

  test('rehearsals reproduce the failure without consuming the alert window', async () => {
    const previous = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = require('crypto').randomUUID();
    try {
      const denied = await fetch(url, { method: 'POST' });
      expect(denied.status).toBe(401);
      const rehearsal = await fetch(`${url}?reports=off`, { method: 'POST' });
      expect(rehearsal.status).toBe(500);
      expect(await rehearsal.json()).toMatchObject({ errorClass: 'TypeError', code: 'STAY_SEARCH_FAILED' });
      expect(Sentry.captureException).not.toHaveBeenCalled();
      expect(createSessionAndAlert).not.toHaveBeenCalled();
      expect(incrementMetric).not.toHaveBeenCalled();
      expect(recordTiming).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = previous;
    }
  });

  test('repeated searches fail but only alert once during the cooldown', async () => {
    const options = { method: 'POST', headers: { 'x-session-secret': process.env.SESSION_SECRET || '' } };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await fetch(url, options);
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ errorClass: 'TypeError', requestId: expect.any(String) });
    }
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(incrementMetric).toHaveBeenCalledTimes(2);
    expect(recordTiming).toHaveBeenCalledTimes(2);
    expect(createSessionAndAlert).toHaveBeenCalledTimes(1);
    expect(createSessionAndAlert.mock.calls[0][0]).toMatchObject({ customer: '184e6dd9', errorType: 'TypeError' });
  });
});
