jest.mock('../app/telemetry/sentry', () => ({
  Sentry: { captureException: jest.fn() },
  initSentry: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { stopGateway } = require('../app/services/oncall-verticals/industrials-edge');

// Stand-in for the Java habitatge-tramits service: echoes the contract the Spring
// controller returns, so these tests cover the Express front door and page only.
const tramits = express();
tramits.use(express.json());
const registered = [];
tramits.post('/api/tramits/HAB020SOL2/enviament', (req, res) => {
  const s = (req.body && req.body.solicitant) || {};
  if (!s.tipusDocument) return res.status(400).json({ success: false, code: 'SOLLICITUD_INVALIDA', camp: 'tipusDocument', error: 'Debe indicar el tipo de documento identificativo.' });
  if (s.tipusDocument === 'NIE' && process.env.TRAMITS_STUB_NIE_FAILS === '1') {
    return res.status(500).json({ success: false, code: 'ERROR_INTERN', exception: 'java.lang.NullPointerException' });
  }
  const justificant = { numeroRegistre: `2026/${String(4121 + registered.length).padStart(7, '0')}`, codiExpedient: 'HAB020SOL2-2026-004121', idServei: 'HAB020SOL2', nomSolicitant: `${s.nom} ${s.primerCognom}`, documentsAdjunts: 1 };
  registered.push(justificant);
  return res.status(201).json({ success: true, justificant });
});

const oncallRoutes = require('../app/routes/oncall');
const oncallVerticalRoutes = require('../app/routes/oncall-verticals');
const { ALERT_SCENARIOS } = require('../app/services/oncall');
const { getOncallSkin } = require('../config/oncall-skins');

let server;
let tramitsServer;
let baseUrl;

beforeAll((done) => {
  tramitsServer = http.createServer(tramits).listen(0, () => {
    process.env.HABITATGE_TRAMITS_URL = `http://127.0.0.1:${tramitsServer.address().port}`;
    const app = express();
    app.use(express.json());
    app.use(oncallRoutes);
    app.use(oncallVerticalRoutes);
    server = http.createServer(app);
    server.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      done();
    });
  });
});

afterAll((done) => {
  delete process.env.HABITATGE_TRAMITS_URL;
  server.closeAllConnections();
  tramitsServer.closeAllConnections();
  tramitsServer.close();
  server.close(() => stopGateway().then(() => done()));
});

const TITLE = 'Ayudas al alquiler para personas jóvenes que tengan 35 años o menos - Gencat demo';
const PAGE = fs.readFileSync(path.join(__dirname, '../app/public/verticals/9f9fbd68.html'), 'utf8');
const sollicitud = (identificacio) => ({
  solicitant: { ...identificacio, nom: 'Laia', primerCognom: 'Prova', dataNaixement: '2000-01-01' },
  habitatge: { adreca: 'Carrer de Prova, 1', municipi: 'Barcelona', codiPostal: '08001', importLloguerMensual: 650 },
  documents: [{ tipus: 'FORMULARI', nomFitxer: 'HAB020SOL2_formulario.pdf', midaBytes: 182311 }],
  declaracioResponsable: true,
});
const DNI = { tipusDocument: 'DNI', dni: { numero: '00000000T', idesp: 'AAA000000' } };
const NIE = { tipusDocument: 'NIE', nie: { numero: 'X0000000T', numeroSuport: 'E00000000' } };
const enviar = (body) => fetch(`${baseUrl}/api/oncall/ajutslloguer/enviament`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('9f9fbd68 Gencat demo OVT ayudas al alquiler on-call skin', () => {
  test('is a native, unlisted ajutslloguer skin alerting to Slack and triaged by the channel responder', () => {
    const skin = getOncallSkin('9f9fbd68');
    expect(skin).toMatchObject({
      company: 'Gencat demo', vertical: 'ajutslloguer', oncallOnly: true, alertDestination: 'slack', locale: 'es',
      paths: ['/gencat-demo', '/gencat-demo-oncall'], page: { file: '9f9fbd68.html', title: TITLE },
    });
    expect(skin.devinSession.auto).toBeUndefined();
    for (const phrase of ['THREE child Devin sessions', 'PHASE 1 BASELINE', 'PHASE 2 FIX', 'PHASE 3 FIX ON SEVERAL DEVICES AT ONCE', '*-annotations.json', 'habitatge-tramits', 'cc @Jordi Vidal (tramits-habitatge-oncall)']) {
      expect(skin.devinSession.promptAppendix).toContain(phrase);
    }
    expect(ALERT_SCENARIOS.ajutslloguer).toMatchObject({
      page: '9f9fbd68.html', oncallApiPath: '/api/oncall/ajutslloguer/enviament', alertOnStatus: [500], unlisted: true,
    });
    for (const text of [JSON.stringify(skin.alertCard), JSON.stringify(ALERT_SCENARIOS.ajutslloguer)]) {
      expect(text).not.toMatch(/NullPointer|Exception|\.java|getIdesp|NIE/);
    }
  });

  test('friendly paths, skin URL and direct slug serve the same shimmed page with no in-app banner', async () => {
    const pages = await Promise.all(['/gencat-demo', '/gencat-demo-oncall', '/oncall/c/9f9fbd68', '/9f9fbd68'].map(async (p) => {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status).toBe(200);
      return res.text();
    }));
    pages.slice(1).forEach((page) => expect(page).toEqual(pages[0]));
    expect(pages[0]).toContain(`<title>${TITLE}</title>`);
    expect(pages[0]).toContain('const apiPath = "/gsitgf/AppJava/traint/enviar.do"');
    expect(pages[0]).toContain('const oncallApiPath = "/api/oncall/ajutslloguer/enviament"');
    expect(pages[0]).toContain('const alertOnStatus = [500]');
    expect(pages[0]).toContain('var disclaimer = ""');
  });

  test('page keeps the OVT three steps, Spanish copy and both document types', () => {
    for (const text of ['lang="es"', 'Descargar el formulario', 'Rellenar, validar y guardar', 'Enviar a tramitar y recibir recibo de registro', 'value="DNI"', 'value="NIE"', 'Aviso legal', 'Política de cookies', 'Accesibilidad']) {
      expect(PAGE).toContain(text);
    }
    expect(PAGE).not.toContain('href="/gencat-demo"');
  });

  test('DNI submission is forwarded to the Java service and returns the registration receipt', async () => {
    const res = await enviar(sollicitud(DNI));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ success: true, justificant: { idServei: 'HAB020SOL2', numeroRegistre: expect.stringMatching(/^2026\/\d{7}$/) } });
  });

  test('a Java 500 surfaces as a generic Spanish 500 without backend internals', async () => {
    process.env.TRAMITS_STUB_NIE_FAILS = '1';
    try {
      const res = await enviar(sollicitud(NIE));
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body).toMatchObject({ success: false, code: 'ERROR_ENVIAMENT', error: expect.stringMatching(/^No se ha podido enviar la solicitud/) });
      expect(JSON.stringify(body)).not.toMatch(/NullPointer|Exception|java/);
    } finally {
      delete process.env.TRAMITS_STUB_NIE_FAILS;
    }
  });

  test('a Java 400 keeps the validation message and field', async () => {
    const res = await enviar({ solicitant: {} });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, code: 'SOLLICITUD_INVALIDA', camp: 'tipusDocument' });
  });

  test('an unreachable Java service answers 503 so it does not page as the submission incident', async () => {
    const saved = process.env.HABITATGE_TRAMITS_URL;
    process.env.HABITATGE_TRAMITS_URL = 'http://127.0.0.1:9';
    try {
      const res = await enviar(sollicitud(DNI));
      expect(res.status).toBe(503);
    } finally {
      process.env.HABITATGE_TRAMITS_URL = saved;
    }
  });
});
