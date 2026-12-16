/* global describe, expect, test */

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/73627760.html'), 'utf8');
const config = require('../config/customers/73627760');

describe('hospital patient app replica', () => {
  test('is reachable at its friendly alias', () => {
    expect(config.aliases).toContain('sirio/app');
  });

  test('labels itself as a fictional replica', () => {
    expect(html).toContain('réplica fictícia para demonstração');
    expect(html).toContain('Não é o app oficial nem o código do Hospital Sírio-Libanês');
  });

  test('every launch asks for CPF, senha and an SMS code (no kept session)', () => {
    expect(html).toContain("screen: 'login', signedIn: false");
    expect(html).toContain('data-action="verify-sms"');
    expect(html).not.toMatch(/localStorage|sessionStorage|Manter conectado|Face ID/);
  });

  test('PET-CT waitlist slots have no room, which the slot list dereferences', () => {
    expect(html).toContain("if (examId === 'pet-ct') slots.push({ time: '17:30', encaixe: true, equipamento: null });");
    expect(html).toContain('${slot.equipamento.sala}</small></button>');
  });
});
