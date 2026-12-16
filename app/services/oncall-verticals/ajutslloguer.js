const axios = require('axios');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

// Presentation/business/data layers live in the Spring service ./habitatge-tramits;
// this route is the OVT front door that forwards the final "Enviar a tramitar" step.
const ROUTE = 'POST /api/oncall/ajutslloguer/enviament';
const TRAMITS_URL = () => (process.env.HABITATGE_TRAMITS_URL || 'http://habitatge-tramits:8081').replace(/\/$/, '');
const TIMEOUT_MS = () => Number(process.env.HABITATGE_TRAMITS_TIMEOUT_MS) || 8000;

class TramitError extends Error {
  constructor(status, body) {
    super((body && body.error) || 'No se ha podido enviar la solicitud.');
    this.name = 'TramitError';
    this.status = status;
    this.body = body || {};
  }
}

async function enviarSollicitud(sollicitud) {
  const started = Date.now();
  const tipusDocument = ['DNI', 'NIE'].includes(sollicitud && sollicitud.solicitant && sollicitud.solicitant.tipusDocument)
    ? sollicitud.solicitant.tipusDocument
    : 'desconegut';
  const tags = [`route:${ROUTE}`, `tipus_document:${tipusDocument}`];
  try {
    const resp = await axios.post(`${TRAMITS_URL()}/api/tramits/HAB020SOL2/enviament`, sollicitud, {
      timeout: TIMEOUT_MS(),
      validateStatus: () => true,
    });
    if (resp.status === 201) {
      incrementMetric('ajutslloguer.enviament.registrada', tags);
      logger.info('Sol·licitud HAB020SOL2 registrada', { route: ROUTE, tipusDocument, numeroRegistre: resp.data.justificant.numeroRegistre });
      return resp.data;
    }
    throw new TramitError(resp.status, resp.data);
  } catch (error) {
    const status = error instanceof TramitError ? error.status : 503;
    const body = error instanceof TramitError ? error.body : { code: 'SERVEI_NO_DISPONIBLE' };
    if (status >= 500) {
      incrementMetric('ajutslloguer.enviament.error', [...tags, `http.status_code:${status}`]);
      const context = { tipusDocument, status, backendException: body.exception, backendMessage: body.exceptionMessage, backendOrigen: body.origen };
      logger.error('Enviament HAB020SOL2 fallit', { route: ROUTE, ...context, error: error.message });
      Sentry.captureException(error, { tags: { vertical: 'ajutslloguer', route: ROUTE, tipus_document: tipusDocument }, extra: context });
    }
    throw error instanceof TramitError ? error : new TramitError(503, body);
  } finally {
    recordTiming('ajutslloguer.enviament.duration', Date.now() - started, tags);
  }
}

module.exports = { enviarSollicitud, TramitError, TRAMITS_URL };
