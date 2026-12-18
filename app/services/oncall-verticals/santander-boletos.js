const { tracer, incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const logger = require('../../telemetry/logger');

const SERVICE = 'boleto-payments-api';
const RELEASE = 'internet-banking@1.1.0';

const ACCOUNTS = new Map([
  ['ACCT-1001', { label: 'Conta Corrente', available: 4820.35 }],
  ['ACCT-1002', { label: 'Conta Poupança', available: 12950.10 }],
]);

// Synthetic boletos with FEBRABAN 44-digit barcodes: collection (arrecadação)
// barcodes start with 8; bank boletos start with the issuing bank code.
const BOLETOS = {
  'BOL-ENEL-1225': { payee: 'Enel Distribuição São Paulo', description: 'Conta de luz', dueDate: '2026-12-19', barcode: '83800000002874300482026121900918273645500021' },
  'BOL-SABESP-1225': { payee: 'Sabesp', description: 'Conta de água', dueDate: '2026-12-22', barcode: '82640000000961200972026122200451209876500013' },
  'BOL-CARTAO-1225': { payee: 'Banco Santander (Brasil) S.A.', description: 'Fatura do cartão Santander SX', dueDate: '2026-12-20', barcode: '03391999800001549909123456780000000000420101' },
};

// Collection barcodes: the third digit is the value identifier, which sets the
// check-digit modulus and whether the amount field holds reais.
const VALUE_IDENTIFIERS = {
  6: { modulus: 10, amountInReais: true },
  7: { modulus: 10, amountInReais: false },
};

function mod10(digits) {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    const product = Number(digits[i]) * weight;
    sum += Math.floor(product / 10) + (product % 10);
    weight = weight === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

function weightedMod11(digits) {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += Number(digits[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  return sum % 11;
}

function collectionMod11(digits) {
  const rest = weightedMod11(digits);
  return rest === 0 || rest === 1 ? 0 : 11 - rest;
}

function bankMod11(digits) {
  const dv = 11 - weightedMod11(digits);
  return dv === 0 || dv > 9 ? 1 : dv;
}

function invalidBarcode() {
  return Object.assign(new Error('Código de barras inválido. Confira o boleto.'), { code: 'INVALID_BOLETO' });
}

function parseCollectionBarcode(barcode) {
  const rule = VALUE_IDENTIFIERS[barcode[2]];
  const payload = barcode.slice(0, 3) + barcode.slice(4);
  const expected = rule.modulus === 10 ? mod10(payload) : collectionMod11(payload);
  if (Number(barcode[3]) !== expected) throw invalidBarcode();
  return { kind: 'collection', segment: barcode[1], amount: rule.amountInReais ? Number(barcode.slice(4, 15)) / 100 : null };
}

function parseBankBarcode(barcode) {
  if (Number(barcode[4]) !== bankMod11(barcode.slice(0, 4) + barcode.slice(5))) throw invalidBarcode();
  return { kind: 'bank', bank: barcode.slice(0, 3), amount: Number(barcode.slice(9, 19)) / 100 };
}

function parseBarcode(barcode) {
  if (!/^\d{44}$/.test(barcode)) throw invalidBarcode();
  return barcode[0] === '8' ? parseCollectionBarcode(barcode) : parseBankBarcode(barcode);
}

function validatePayment(data = {}) {
  const boleto = Object.prototype.hasOwnProperty.call(BOLETOS, data.boletoId) ? BOLETOS[data.boletoId] : null;
  if (!boleto || !ACCOUNTS.has(data.fromAccount)) {
    throw Object.assign(new Error('Escolha um boleto e uma conta válidos.'), { code: 'INVALID_BOLETO' });
  }
  return { boletoId: data.boletoId, boleto, fromAccount: data.fromAccount };
}

async function payBoleto(data) {
  const payment = validatePayment(data);
  const started = Date.now();
  const tags = { service: SERVICE, release: RELEASE, route: '/api/oncall/santander/boletos/pay' };
  return tracer.trace('boleto.payment.submit', { service: SERVICE, tags }, async () => {
    try {
      const parsed = parseBarcode(payment.boleto.barcode);
      const amount = parsed.amount;
      incrementMetric('boleto.payment.success', { ...tags, kind: parsed.kind });
      recordTiming('boleto.payment.latency', Date.now() - started, tags);
      return {
        success: true,
        receipt: {
          authentication: `AUT-${Date.now().toString(36).toUpperCase()}`,
          payee: payment.boleto.payee,
          description: payment.boleto.description,
          amount,
          from: ACCOUNTS.get(payment.fromAccount).label,
          paidAt: new Date().toISOString(),
        },
      };
    } catch (error) {
      if (error.code === 'INVALID_BOLETO') throw error;
      incrementMetric('boleto.payment.failure', { ...tags, errorClass: error.name });
      recordTiming('boleto.payment.latency', Date.now() - started, { ...tags, error: 'true' });
      logger.error('Boleto payment failed', {
        ...tags, boletoId: payment.boletoId, payee: payment.boleto.payee, error: error.message, errorClass: error.name, stack: error.stack,
      });
      Sentry.captureException(error, { tags, extra: { boletoId: payment.boletoId } });
      throw error;
    }
  });
}

module.exports = { ACCOUNTS, BOLETOS, VALUE_IDENTIFIERS, payBoleto, SERVICE, RELEASE };
