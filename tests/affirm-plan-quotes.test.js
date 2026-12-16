/* global describe, expect, test */

const express = require('express');
const http = require('http');
const { quotePlans, PAYMENT_PLANS } = require('../app/services/verticals/b25c3f24');
const router = require('../app/routes/verticals/b25c3f24');

function getJson(path) {
  const app = express();
  app.use(router);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      http.get(`http://127.0.0.1:${server.address().port}${path}`, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        });
      }).on('error', (err) => { server.close(); reject(err); });
    });
  });
}

describe('Affirm plan quotes', () => {
  test('quotes the Solstice $500 checkout', () => {
    const quote = quotePlans({ amount: 500, merchant: 'solstice' });
    expect(quote).toMatchObject({ merchant: 'solstice', amount: 500, currency: 'USD' });
    expect(quote.plans).toEqual([
      {
        id: 'pay-in-4', cadence: 'biweekly', installments: 4, termMonths: 2, apr: 0,
        payment: 125, lastPayment: 125, dueToday: 125, interest: 0, totalOfPayments: 500,
      },
      {
        id: 'plan-6', cadence: 'monthly', installments: 6, termMonths: 6, apr: 15,
        payment: 87.02, lastPayment: 87, dueToday: 0, interest: 22.1, totalOfPayments: 522.1,
      },
      {
        id: 'plan-12', cadence: 'monthly', installments: 12, termMonths: 12, apr: 15,
        payment: 45.13, lastPayment: 45.12, dueToday: 0, interest: 41.55, totalOfPayments: 541.55,
      },
    ]);
  });

  test('installments always add up to the total of payments', () => {
    [50, 99.99, 500, 1944.39, 30000].forEach((amount) => {
      ['solstice', 'brilliant-earth'].forEach((merchant) => {
        quotePlans({ amount, merchant }).plans.forEach((plan) => {
          const sumCents = Math.round(plan.payment * 100) * (plan.installments - 1)
            + Math.round(plan.lastPayment * 100);
          expect(sumCents).toBe(Math.round(plan.totalOfPayments * 100));
          expect(Math.round((plan.totalOfPayments - amount) * 100)).toBe(Math.round(plan.interest * 100));
        });
      });
    });
  });

  test('rounds half-cent interest ties up', () => {
    const twelve = quotePlans({ amount: 50, merchant: 'solstice' }).plans.find((plan) => plan.id === 'plan-12');
    expect(twelve.interest).toBe(4.18);
  });

  test('defaults to the Brilliant Earth order used by the on-call checkout', () => {
    expect(PAYMENT_PLANS.map((plan) => [plan.id, plan.termMonths])).toEqual([
      ['plan-6', 6], ['plan-12', 12], ['plan-24', 24],
    ]);
    expect(quotePlans().amount).toBe(1944.39);
  });

  test('GET /api/b25c3f24/plans returns quotes for the requested amount', async () => {
    const { status, body } = await getJson('/api/b25c3f24/plans?amount=500&merchant=solstice');
    expect(status).toBe(200);
    expect(body.plans.map((plan) => plan.payment)).toEqual([125, 87.02, 45.13]);
  });

  test.each([
    ['/api/b25c3f24/plans?amount=10&merchant=solstice', 'INVALID_AMOUNT'],
    ['/api/b25c3f24/plans?amount=abc', 'INVALID_AMOUNT'],
    ['/api/b25c3f24/plans?amount=500&merchant=unknown', 'UNKNOWN_MERCHANT'],
    ['/api/b25c3f24/plans?amount=500&merchant=toString', 'UNKNOWN_MERCHANT'],
  ])('GET %s is rejected with 400', async (path, code) => {
    const { status, body } = await getJson(path);
    expect(status).toBe(400);
    expect(body.code).toBe(code);
  });
});
