/**
 * Bradesco public site mock (/bradesco/site) — local stand-in for the site's
 * BFF. The real BFF lives in a separate service; this module only reproduces
 * its response shapes and its current latency so the front-end can be
 * measured on its own. All data is fictional.
 */

// Measured latency of each BFF endpoint today (ms). Front-end work must not
// change these: the site is measured with the same backend before and after.
const BFF_LATENCY_MS = {
  config: 300,
  banners: 450,
  taxas: 400,
  ofertas: 500,
  simuladorParametros: 650,
  simular: 900,
};

const BANNERS = [
  {
    id: 'conta',
    eyebrow: 'Abra sua conta',
    title: 'Conta digital sem tarifa de manutenção',
    text: 'Pix, cartão e investimentos em um só app. Abertura 100% on-line.',
    cta: 'Abrir minha conta',
    image: 'banner-conta',
  },
  {
    id: 'credito',
    eyebrow: 'Crédito Pessoal',
    title: 'Dinheiro na conta em minutos',
    text: 'Simule agora, escolha o prazo e pague em até 96 meses.',
    cta: 'Simular crédito',
    image: 'banner-credito',
  },
  {
    id: 'app',
    eyebrow: 'App Bradesco',
    title: 'Sua vida financeira na palma da mão',
    text: 'Pagamentos, Pix e chave de segurança direto no celular.',
    cta: 'Conhecer o app',
    image: 'banner-app',
  },
];

const TAXAS = {
  atualizadoEm: '2026-12-01T18:00:00-03:00',
  itens: [
    { id: 'poupanca', label: 'Poupança (mês)', valor: '0,62%' },
    { id: 'cdi', label: 'CDI (ano)', valor: '11,15%' },
    { id: 'selic', label: 'Selic meta', valor: '11,25%' },
    { id: 'dolar', label: 'Dólar comercial', valor: 'R$ 5,41' },
    { id: 'credito', label: 'Crédito pessoal a partir de', valor: '1,89% a.m.' },
  ],
};

const OFERTAS = [
  { id: 'app', title: 'App Bradesco', text: 'Experimente uma vida mais prática.' },
  { id: 'chave', title: 'Chave de segurança', text: 'Autorize transações com o seu celular.' },
  { id: 'ib', title: 'Internet Banking', text: 'Como acessar e usar o seu banco pelo computador.' },
  { id: 'agencias', title: 'Agências', text: 'Encontre a agência mais perto de você.' },
];

const SIMULADOR_PARAMETROS = {
  valorMin: 1000,
  valorMax: 100000,
  valorPadrao: 15000,
  prazos: [12, 24, 36, 48, 60, 72, 84, 96],
  prazoPadrao: 36,
  taxaMensal: 0.0189,
  iofFixo: 0.0038,
  iofDiario: 0.000082,
  tarifaCadastro: 0,
};

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parcelaPrice(valor, taxa, prazo) {
  return (valor * taxa) / (1 - (1 + taxa) ** -prazo);
}

function simular({ valor, prazo }, params = SIMULADOR_PARAMETROS) {
  const v = Math.min(params.valorMax, Math.max(params.valorMin, Number(valor) || params.valorPadrao));
  const p = params.prazos.includes(Number(prazo)) ? Number(prazo) : params.prazoPadrao;
  const iof = v * params.iofFixo + v * params.iofDiario * Math.min(365, p * 30);
  const financiado = v + iof + params.tarifaCadastro;
  const parcela = parcelaPrice(financiado, params.taxaMensal, p);
  return {
    valor: v,
    prazo: p,
    parcela: Math.round(parcela * 100) / 100,
    total: Math.round(parcela * p * 100) / 100,
    iof: Math.round(iof * 100) / 100,
    taxaMensal: params.taxaMensal,
  };
}

module.exports = {
  BFF_LATENCY_MS,
  BANNERS,
  TAXAS,
  OFERTAS,
  SIMULADOR_PARAMETROS,
  simular,
  wait,
};
