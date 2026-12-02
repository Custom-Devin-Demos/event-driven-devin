/* global describe, expect, test */

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../app/public/verticals/42c6832f.html'), 'utf8');
const config = require('../config/customers/42c6832f');

describe('real-estate customer app replica', () => {
  test('is reachable at its friendly alias', () => {
    expect(config.aliases).toContain('cyrela/app');
  });

  test('labels itself as a fictional replica', () => {
    expect(html).toContain('réplica fictícia para demonstração');
    expect(html).toContain('Não é o app oficial nem o código da Cyrela');
  });

  test('lists open boletos that are paid one at a time', () => {
    const open = html.match(/status: '(open|late)'/g);
    expect(open).toHaveLength(6);
    expect(html).toContain('data-action="open-boleto"');
    expect(html).toContain("case 'show-pix':");
  });

  test('"Ver tudo" decodes every full-resolution photo before rendering the gallery', () => {
    expect(html).toContain('data-action="gallery-all"');
    expect(html).toContain('photos: folder.photos.map(decodeFullRes)');
    const months = (html.match(/const MONTHS = \[([^\]]*)\]/)[1].match(/'/g) || []).length / 2;
    const perFolder = Number(html.match(/PHOTOS_PER_FOLDER = (\d+)/)[1]);
    const decodeMs = Number(html.match(/FULL_RES_DECODE_MS = (\d+)/)[1]);
    const anrMs = Number(html.match(/ANR_THRESHOLD_MS = (\d+)/)[1]);
    expect(months * perFolder * decodeMs).toBeGreaterThan(anrMs);
  });
});
