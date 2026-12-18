const { randomUUID } = require('crypto');
const express = require('express');
const { processTransfer } = require('../services/oncall-verticals/banking');
const { processCashTransfer } = require('../services/oncall-verticals/statestreet-transfers');
const mchNav = require('../services/oncall-verticals/statestreet-mch');
const { submitOrder: submitWealthOrder } = require('../services/oncall-verticals/wealthorders');
const { submitPayment: submitWealthPayment } = require('../services/oncall-verticals/wealthpayments');
const { changePlan: changeInternetPlan } = require('../services/oncall-verticals/internetupgrades');
const { listCases: listDecisionCases, runDecision: runCaseDecision } = require('../services/oncall-verticals/casedecisions');
const { ACCOUNTS: REGIONS_ACCOUNTS, processCashTransfer: processRegionsTransfer } = require('../services/oncall-verticals/regions-transfers');
const { upgradePlan } = require('../services/oncall-verticals/telco');
const { provisionLicense } = require('../services/oncall-verticals/hightech');
const { processClaim } = require('../services/oncall-verticals/insurance');
const { finalizeTranscript } = require('../services/oncall-verticals/voice');
const { runCompletion } = require('../services/oncall-verticals/inference');
const streamtv = require('../services/oncall-verticals/streamtv');
const { processQuote } = require('../services/oncall-verticals/industrials');
const { addToCart } = require('../services/oncall-verticals/marketplace');
const { submitOrder } = require('../services/oncall-verticals/vaccines');
const { submitClaim } = require('../services/oncall-verticals/pbm');
const { submitPriorAuth } = require('../services/oncall-verticals/priorauth');
const { submitSampleOrder, PRESCRIBERS, PRODUCTS } = require('../services/oncall-verticals/samples');
const { addToBag } = require('../services/oncall-verticals/apparel');
const { purchasePlan } = require('../services/oncall-verticals/mobilityplans');
const { addKitToCart } = require('../services/oncall-verticals/fluidanalysis');
const { addToPickList } = require('../services/oncall-verticals/picklist');
const { findRetailers } = require('../services/oncall-verticals/wheretobuy');
const { evaluateReleaseGate } = require('../services/oncall-verticals/releasegate');
const { changeoverLine } = require('../services/oncall-verticals/linecontrol');
const { generateQuote } = require('../services/oncall-verticals/softwarequote');
const { enterOrder: enterBookbuildOrder } = require('../services/oncall-verticals/bookbuild');
const { quoteRates } = require('../services/oncall-verticals/shippingrates');
const { submitAogRequest } = require('../services/oncall-verticals/aogrequest');
const { evaluateLog } = require('../services/oncall-verticals/loginterp');
const { createDraft } = require('../services/oncall-verticals/reportdraft');
const { readWindows: readUpfWindows, receiveAlarmEvent: receiveUpfAlarmEvent } = require('../services/oncall-verticals/upfsla');
const { createCase } = require('../services/oncall-verticals/supportcase');
const { placeGiftOrder } = require('../services/oncall-verticals/giftcheckout');
const { placeMsiOrder } = require('../services/oncall-verticals/msicheckout');
const { enviarSollicitud } = require('../services/oncall-verticals/ajutslloguer');
const { pulseLine, listLines } = require('../services/oncall-verticals/linepulse');
const { approveFieldTicket } = require('../services/oncall-verticals/fieldticket');
const { checkEligibility } = require('../services/oncall-verticals/eligibility');
const { lookupEsn } = require('../services/oncall-verticals/esnlookup');
const { searchRecalls } = require('../services/oncall-verticals/recalllookup');
const { createReservation } = require('../services/oncall-verticals/evreservation');
const { replayMarketOpen } = require('../services/oncall-verticals/tickerplant');
const { checkCoverage } = require('../services/oncall-verticals/coveragecheck');
const { getAvailability: getPatientAvailability, bookAppointment } = require('../services/oncall-verticals/patientscheduling');
const { createDeployment } = require('../services/oncall-verticals/privatecloud');
const { filterPortfolio } = require('../services/oncall-verticals/portfoliofilter');
const { answerResearchQuery } = require('../services/oncall-verticals/research');
const { loadAssessments } = require('../services/oncall-verticals/commodityprices');
const { checkoutOrder: checkoutSportingGoodsOrder } = require('../services/oncall-verticals/sportinggoods');
const { checkoutOrder: checkoutClickCollectOrder } = require('../services/oncall-verticals/clickcollect');
const { checkoutOrder: checkoutStorePickupOrder } = require('../services/oncall-verticals/storepickup');
const { checkoutOrder: checkoutWirelessOrder } = require('../services/oncall-verticals/wirelesscheckout');
const { checkoutOrder: checkoutHomeImprovementOrder } = require('../services/oncall-verticals/homeimprovement');
const { checkoutBasket: checkoutBrandStoreBasket } = require('../services/oncall-verticals/brandstore');
const { rebookFlight } = require('../services/oncall-verticals/rebooking');
const { submitCardPayment } = require('../services/oncall-verticals/cardpayment');
const ericaDispute = require('../services/oncall-verticals/ericadispute');
const { createSessionAndAlert } = require('../services/devin-session');
const { getOncallSkin } = require('../../config/oncall-skins');
const { runWithAlertDestination } = require('../services/alert-destination');
const logger = require('../telemetry/logger');
const { createEnvironment, createApplication } = require('../services/oncall-verticals/identity');
const { getAvailability, confirmBooking } = require('../services/oncall-verticals/examscheduling');
const {
  referenceData, searchSessions, getSession, getWaitlist, bookSeat, candidateBookings, changeCapacity,
} = require('../services/oncall-verticals/assessmentscheduling');
const { generateReport } = require('../services/oncall-verticals/devicereports');
const { refreshRefillQueue, REFILLS } = require('../services/oncall-verticals/refillqueue');
const { dispatchResponsePlan } = require('../services/oncall-verticals/emergencydispatch');
const { createSession: createMemberSession } = require('../services/oncall-verticals/memberlogin');
const { prepareFulfillment, listCollection } = require('../services/oncall-verticals/nftcheckout');
const { getCatalog: getB2bCatalog, submitOrder: submitB2bOrder } = require('../services/oncall-verticals/b2bordering');
const { getWell: getDwpWell, publishWellProgram } = require('../services/oncall-verticals/wellprogram');
const { checkoutOrder, defaultPickupSlot: defaultGroceryPickupSlot, CART_ITEMS: GROCERY_CART_ITEMS } = require('../services/oncall-verticals/grocery');

const { processTransfer: processCibcTransfer } = require('../services/oncall-verticals/cibc-transfers');
const { payBoleto } = require('../services/oncall-verticals/santander-boletos');
const { evaluateRouting, releaseSupplierPOs } = require('../services/oncall-verticals/logicbroker-routing');
const { placeOrder: placeWalmartOrder } = require('../services/oncall-verticals/walmartorders');
const { reserveVehicle } = require('../services/oncall-verticals/vehiclereserve');
const router = express.Router();

router.post('/api/oncall/walmartorders/orders', async (req, res) => {
  try {
    res.json(await placeWalmartOrder(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_ORDER';
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: error.code || 'ORDER_NOT_PLACED',
      error: invalid ? error.message : "We couldn't place your order. You haven't been charged.",
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/logicbroker/evaluate', (req, res) => {
  try {
    res.json(evaluateRouting(req.body || {}));
  } catch (error) {
    res.status(400).json({ success: false, code: error.code, error: error.message });
  }
});

router.post('/api/oncall/logicbroker/release', async (req, res) => {
  try {
    res.json(await releaseSupplierPOs(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_ROUTING';
    res.status(invalid ? 400 : 500).json({ success: false, code: error.code || 'ROUTING_RELEASE_FAILED', error: invalid ? error.message : 'Supplier POs could not be released. The order remains pending. Please retry or contact operations.' });
  }
});

router.post('/api/oncall/cibc/transfers', async (req, res) => {
  try {
    res.json(await processCibcTransfer(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_TRANSFER';
    res.status(invalid ? 400 : 500).json({ success: false, code: error.code || 'TRANSFER_POSTING_FAILED', error: invalid ? error.message : 'Your transfer could not be completed. No money was moved.' });
  }
});

router.post('/api/oncall/santander/boletos/pay', async (req, res) => {
  try {
    res.json(await payBoleto(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_BOLETO';
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: error.code || 'BOLETO_PAYMENT_FAILED',
      error: invalid ? error.message : 'N\u00e3o foi poss\u00edvel pagar este boleto agora. Nenhum valor foi debitado.',
      errorClass: error.name,
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/internetupgrades/orders', async (req, res) => {
  try {
    res.json(await changeInternetPlan(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_PLAN_CHANGE';
    if (!invalid) logger.error('Internet plan change failed', { error: error.message, errorClass: error.name });
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: error.code || 'PLAN_CHANGE_FAILED',
      error: invalid ? error.message : 'We couldn\u2019t update your plan.',
      errorClass: error.name,
      requestId: req.requestId,
    });
  }
});

router.get('/api/oncall/casedecisions/cases', (_req, res) => {
  res.json({ cases: listDecisionCases() });
});

router.post('/api/oncall/casedecisions/decisions', async (req, res) => {
  try {
    res.json(await runCaseDecision(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_DECISION_REQUEST';
    if (!invalid) logger.error('Coverage decision failed', { error: error.message, errorClass: error.name });
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: error.code || 'DECISION_FAILED',
      error: invalid ? error.message : 'The Decision Engine could not draft a coverage position for this claim.',
      errorClass: error.name,
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/wealthpayments/payments', async (req, res) => {
  try {
    res.json(await submitWealthPayment(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_PAYMENT';
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: invalid ? error.code : 'PAYMENT_ROUTING_FAILED',
      error: invalid ? error.message : 'The payment could not be routed. No money was sent.',
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/wealthorders/orders', async (req, res) => {
  try {
    res.json(await submitWealthOrder(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_ORDER';
    if (!invalid) logger.error('Advisor Desk order routing failed', { error: error.message, errorClass: error.name });
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: error.code || 'ORDER_ROUTING_FAILED',
      error: invalid ? error.message : 'The order could not be routed.',
      errorClass: error.name,
      requestId: req.requestId,
    });
  }
});

router.get('/api/oncall/regions/accounts', (_req, res) => {
  res.json({
    client: { entity: 'Alex Morgan', clientId: 'RG-DEMO-042' },
    accounts: Object.values(REGIONS_ACCOUNTS),
    defaultFromAccount: 'CHK-1234', defaultToAccount: 'SAV-2345',
  });
});

router.post('/api/oncall/regions/transfers', async (req, res) => {
  try {
    res.json(await processRegionsTransfer(req.body));
  } catch (error) {
    logger.error('Regions Bank cash transfer failed', { code: error.code, error: error.message });
    res.status(error.code === 'INVALID_TRANSFER' ? 400 : 500).json({
      success: false, code: error.code || 'CASH_TRANSFER_FAILED',
      error: error.code === 'INVALID_TRANSFER' ? error.message : 'Unable to complete the cash transfer.',
    });
  }
});

router.post('/api/oncall/statestreet/transfers', async (req, res) => {
  try {
    res.json(await processCashTransfer(req.body));
  } catch (error) {
    logger.error('State Street cash transfer failed', { code: error.code, error: error.message });
    res.status(error.code === 'INVALID_TRANSFER' ? 400 : 500).json({
      success: false, code: error.code || 'CASH_TRANSFER_FAILED',
      error: error.code === 'INVALID_TRANSFER' ? error.message : 'Unable to complete the cash transfer.',
    });
  }
});

function sendNavError(res, req, error, fallbackCode) {
  const invalid = error instanceof mchNav.ValidationError;
  return res.status(invalid ? error.statusCode : 500).json({
    success: false,
    error: invalid ? error.message : 'NAV processing could not be completed.',
    errorClass: error.name,
    code: invalid ? error.code : fallbackCode,
    requestId: error.requestId || req.requestId,
  });
}

router.get('/api/oncall/statestreet-mch/cycle', (_req, res) => {
  res.json(mchNav.getCycle());
});

router.post(mchNav.ROUTE, async (req, res) => {
  try {
    res.json(await mchNav.strikeNav(req.body || {}));
  } catch (error) {
    sendNavError(res, req, error, 'NAV_STRIKE_FAILED');
  }
});

router.post(mchNav.RELEASE_ROUTE, async (req, res) => {
  try {
    const result = await mchNav.releaseNav(req.body || {}, {
      suppressIncident: req.get('X-Demo-Alerts') === 'off',
    });
    res.status(result.statusCode).json(result.body);
  } catch (error) {
    sendNavError(res, req, error, 'NAV_RELEASE_FAILED');
  }
});

router.post('/api/oncall/statestreet-mch/sod-reset', (_req, res) => {
  mchNav.resetCycle();
  res.json({ success: true });
});

router.get('/api/oncall/refillqueue/refills', (_req, res) => {
  res.json({ refills: REFILLS });
});

router.post('/api/oncall/refillqueue/refresh', async (req, res) => {
  try {
    res.json(await refreshRefillQueue(req.body));
  } catch (error) {
    const timeout = error.code === 'REFILL_REFRESH_TIMEOUT';
    res.status(timeout ? 504 : error.code === 'INVALID_REFILLS' ? 400 : 500).json({
      success: false,
      error: timeout
        ? 'Refill statuses could not be refreshed in time. Your saved queue is unchanged. Please try again.'
        : error.code === 'INVALID_REFILLS' ? error.message : 'Unable to refresh refill statuses. Please try again.',
      code: error.code || 'REFILL_REFRESH_FAILED',
      refreshId: error.refreshId,
      requestId: req.requestId,
    });
  }
});

/**
 * Upstream hold windows for skins with failAfterHang: the slow request then
 * outlives the hold and fails with a 504 instead of eventually succeeding.
 */
const UPSTREAM_HOLD_TTL_MS = { banking: 5000, telco: 5000, hightech: 4000 };

function upstreamHold(req, vertical) {
  const skin = getOncallSkin(req.get('x-oncall-skin'));
  if (!skin || !skin.failAfterHang || skin.vertical !== vertical) return {};
  return Number(skin.failAfterMs) > 0
    ? { holdTtlMs: Number(skin.failAfterMs), releaseHoldEarly: true }
    : { holdTtlMs: UPSTREAM_HOLD_TTL_MS[vertical] };
}

function sendHoldExpired(req, res, error, message) {
  res.status(504).json({
    success: false,
    error: message,
    errorClass: error.name,
    code: error.code,
    requestId: req.requestId,
  });
}

/**
 * POST /api/oncall/banking/transfer — process a fund transfer
 */
router.post('/api/oncall/banking/transfer', async (req, res) => {
  try {
    const result = await processTransfer({
      fromAccount: req.body.fromAccount || 'ACCT-1001',
      toAccount: req.body.toAccount || 'ACCT-1002',
      amount: req.body.amount || 500,
      accountTier: req.body.accountTier || 'standard',
      userId: req.body.userId || 'usr_banking_1',
    }, { debugTimings: req.get('x-debug-timings') === '1', ...upstreamHold(req, 'banking') });
    res.json(result);
  } catch (error) {
    if (error.code === 'HOLD_EXPIRED') {
      return sendHoldExpired(req, res, error, 'We couldn\u2019t complete your transfer right now. Please try again in a few minutes.');
    }
    const statusCode = error.code === 'INSUFFICIENT_FUNDS' ? 422 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'INTERNAL_ERROR',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/telco/upgrade — upgrade a customer's plan
 */
router.post('/api/oncall/telco/upgrade', async (req, res) => {
  try {
    const result = await upgradePlan({
      accountId: req.body.accountId || 'CUST-3001',
      currentPlanCode: String(req.body.currentPlanCode || 'BASIC-12').toUpperCase(),
      targetPlanCode: String(req.body.targetPlanCode || 'FAMILY-PLUS-12').toUpperCase(),
      billingDay: req.body.billingDay || 15,
    }, upstreamHold(req, 'telco'));
    res.json(result);
  } catch (error) {
    if (error.code === 'HOLD_EXPIRED') {
      return sendHoldExpired(req, res, error, 'We couldn\u2019t change your plan right now. Please try again in a few minutes.');
    }
    res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'UPGRADE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/licenses/provision — provision a new license
 */
router.post('/api/oncall/licenses/provision', async (req, res) => {
  try {
    const planName = (req.body.planName || 'Professional').trim();
    const result = await provisionLicense({
      orgName: req.body.orgName || 'New Customer Inc',
      planName,
      seats: Math.min(parseInt(req.body.seats, 10) || 10, 250),
      billingCycle: req.body.billingCycle || 'monthly',
    }, upstreamHold(req, 'hightech'));
    res.json(result);
  } catch (error) {
    if (error.code === 'HOLD_EXPIRED') {
      return sendHoldExpired(req, res, error, 'We couldn\u2019t add the licenses right now. Please try again in a few minutes.');
    }
    res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'PROVISION_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/voice/transcribe — finalize a dictated utterance
 */
router.post('/api/oncall/voice/transcribe', async (req, res) => {
  try {
    const result = await finalizeTranscript({
      workspace: req.body.workspace || 'Brightmail',
      dictionary: String(req.body.dictionary || 'general').toLowerCase(),
      utterance: String(req.body.utterance || '').slice(0, 4000),
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'TRANSCRIBE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/inference/completions — run a chat completion.
 * With `stream: true` the response is server-sent events in the
 * OpenAI-compatible chunk shape, so a client can measure time to first token
 * rather than only total wall clock.
 */
router.post('/api/oncall/inference/completions', async (req, res) => {
  const payload = {
    model: String(req.body.model || 'deepseek-v3').toLowerCase(),
    deployment: req.body.deployment || 'chat-prod',
    prompt: String(req.body.prompt || '').slice(0, 8000),
    maxTokens: req.body.maxTokens,
  };
  const options = {};

  if (req.body.stream !== true) {
    try {
      res.json(await runCompletion(payload, options));
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message,
        errorClass: error.name,
        code: error.code || 'COMPLETION_FAILED',
        requestId: req.requestId,
      });
    }
    return;
  }

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  try {
    const result = await runCompletion(payload, {
      ...options,
      onFirstToken: (ttftMs) => send({ object: 'chat.completion.chunk', ttftMs }),
      onToken: (token) => send({
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content: token } }],
      }),
    });
    send({
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: result.usage,
      ttftMs: result.ttftMs,
      tokensPerSecond: result.tokensPerSecond,
      id: result.id,
      model: result.model,
    });
    res.write('data: [DONE]\n\n');
  } catch (error) {
    send({ error: { message: error.message, code: error.code || 'COMPLETION_FAILED' } });
  }
  res.end();
});

/**
 * POST /api/oncall/insurance/claim — submit an insurance claim
 */
router.post('/api/oncall/insurance/claim', async (req, res) => {
  try {
    const result = await processClaim({
      policyId: req.body.policyId || 'POL-5001',
      claimType: req.body.claimType || 'collision',
      amount: req.body.amount || 5000,
      description: req.body.description || 'Vehicle damage from collision',
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'ADJUDICATION_TIMEOUT';
    res.status(isTimeout ? 504 : 500).json({
      success: false,
      error: isTimeout
        ? 'Claim submission timed out — please try again in a few minutes.'
        : error.message,
      errorClass: error.name,
      code: error.code || 'CLAIM_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/industrials/quote — generate an instant manufacturing quote
 */
router.post('/api/oncall/industrials/quote', async (req, res) => {
  try {
    const result = await processQuote({
      partNumber: req.body.partNumber || 'TM-DFM-4400',
      material: req.body.material || '7075-T6 Aluminum',
      toleranceClass: req.body.toleranceClass || 'Class B',
      quantity: req.body.quantity || 25,
      itarControlled: req.body.itarControlled === true,
      site: req.body.site || 'f3-mesa',
    }, { debugTimings: req.get('x-debug-timings') === '1' });
    res.json(result);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'QUOTE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/marketplace/cart — add a marketplace offer to the cart
 */
router.post('/api/oncall/marketplace/cart', async (req, res) => {
  try {
    const result = await addToCart({
      offerId: req.body.offerId || 'OFF-NA221-PHG',
      sellerId: req.body.sellerId || 'SELLER-PHILIPS-HHG',
      listingId: req.body.listingId || '408492471',
      quantity: req.body.quantity || 1,
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'RESERVATION_TIMEOUT';
    res.status(isTimeout ? 504 : 500).json({
      success: false,
      error: isTimeout
        ? 'Zeitüberschreitung beim Reservieren des Artikels. Bitte versuche es in einigen Minuten erneut.'
        : error.message,
      errorClass: error.name,
      code: error.code || 'CART_ADD_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/vaccines/order — submit a practice's vaccine order
 */
router.post('/api/oncall/vaccines/order', async (req, res) => {
  try {
    const result = await submitOrder({
      ndc: req.body.ndc || '5816084952',
      quantity: req.body.quantity || 1,
      practiceAccount: req.body.practiceAccount || 'ACCT-1004',
      shipTo: req.body.shipTo || 'ACCT-2101',
      accountTier: req.body.accountTier || 'standard',
      delivery: req.body.delivery === 'nextday' ? 'nextday' : 'standard',
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'ALLOCATION_TIMEOUT';
    res.status(isTimeout ? 504 : 500).json({
      success: false,
      error: isTimeout
        ? 'Your order timed out while confirming vaccine allocation. Please try again in a few minutes.'
        : error.message,
      errorClass: error.name,
      code: error.code || 'ORDER_SUBMIT_FAILED',
      requestId: req.requestId,
    });
  }
});

// Same per-IP sliding-hour cap as the on-call trigger endpoints: each alert
// posts to Slack and can start a Devin session.
const AUTOMATED_ALERT_HOURLY_CAP = 50;
const AUTOMATED_ALERT_WINDOW_MS = 3600000;
const automatedAlertWindows = new Map();

function automatedAlertAllowed(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const ip = typeof forwarded === 'string' && forwarded.trim()
    ? forwarded.split(',').pop().trim()
    : (req.socket.remoteAddress || 'unknown');
  const now = Date.now();
  for (const [key, window] of automatedAlertWindows) {
    while (window.length && window[0] <= now - AUTOMATED_ALERT_WINDOW_MS) window.shift();
    if (!window.length) automatedAlertWindows.delete(key);
  }
  const window = automatedAlertWindows.get(ip) || [];
  if (window.length >= AUTOMATED_ALERT_HOURLY_CAP) {
    logger.warn('Automated card-payment alert skipped — hourly cap hit', { ip, limit: AUTOMATED_ALERT_HOURLY_CAP });
    return false;
  }
  window.push(now);
  automatedAlertWindows.set(ip, window);
  return true;
}

/**
 * Skins with alertPath 'automated' (e.g. 8f167941) send card-payment server
 * errors to the legacy automated alert channel (always Slack, whatever the
 * hub's Teams/Slack choice) with a Devin session instead of the on-call card.
 */
function raiseAutomatedCardPaymentAlert(req, body, error) {
  const skin = getOncallSkin(req.get('x-oncall-skin'));
  if (!skin || skin.vertical !== 'cardpayment' || skin.alertPath !== 'automated') return;
  if (!automatedAlertAllowed(req)) return;
  runWithAlertDestination('slack', () => createSessionAndAlert({
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
    culprit: 'app/services/oncall-verticals/cardpayment.js — submitCardPayment',
    errorType: error.name || 'Error',
    errorValue: error.message,
    devinUserId: body.devinUserId,
    devinEmail: body.devinEmail,
    devinOrgId: body.devinOrgId,
    service: 'card-payments-api',
    verticalLabel: `${skin.company} Online Banking — Credit card payment`,
    customer: skin.slug,
    tags: [
      { key: 'route', value: '/api/oncall/cardpayment/payment' },
      { key: 'service', value: 'card-payments-api' },
      { key: 'fromAccount', value: String(body.fromAccount || '') },
    ],
    extra: { fromAccount: body.fromAccount, amount: body.amount, requestId: req.requestId },
    level: 'error',
    platform: 'node',
  })).catch(() => {});
}

/**
 * POST /api/oncall/pbm/claim — submit a pharmacy claim
 */
router.post('/api/oncall/pbm/claim', async (req, res) => {
  try {
    const result = await submitClaim({
      memberId: req.body.memberId || 'FRX-100245-01',
      ndc: req.body.ndc || '00093505898',
      pharmacyId: req.body.pharmacyId || '4012345',
      quantity: req.body.quantity || 30,
      daysSupply: req.body.daysSupply || 30,
      rxNumber: req.body.rxNumber || 'RX-7710452',
      prescriberNpi: req.body.prescriberNpi || '1467582039',
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'ADJUDICATION_TIMEOUT';
    res.status(isTimeout ? 504 : 500).json({
      success: false,
      error: isTimeout
        ? 'The claim timed out during adjudication. Please resubmit, or call the pharmacy help desk if it keeps failing.'
        : error.message,
      errorClass: error.name,
      code: error.code || 'CLAIM_SUBMIT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/payer/prior-auth — submit a prior-authorization request
 */
router.post('/api/oncall/payer/prior-auth', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitPriorAuth({
      memberId: body.memberId || 'LSHP-100245-01',
      providerNpi: body.providerNpi || '1316024598',
      cptCode: body.cptCode || '70553',
      icd10: body.icd10 || 'G43.909',
      serviceDate: body.serviceDate || new Date().toISOString().slice(0, 10),
      urgency: body.urgency || 'standard',
      clinicalNotes: typeof body.clinicalNotes === 'string' ? body.clinicalNotes.slice(0, 2000) : '',
    });
    res.json(result);
  } catch (error) {
    const statusCode = ['MEMBER_NOT_ELIGIBLE', 'PROCEDURE_NOT_FOUND'].includes(error.code) ? 422 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'PRIOR_AUTH_SUBMIT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/lifesciences/sample-order — request HCP drug samples
 */
router.post('/api/oncall/lifesciences/sample-order', async (req, res) => {
  const body = req.body || {};
  const defaultPrescriber = PRESCRIBERS.find((prescriber) => prescriber.hcpNpi === body.hcpNpi) || PRESCRIBERS[0];
  const defaultItems = [
    { productId: PRODUCTS[0].productId, quantity: 4 },
    { productId: PRODUCTS[1].productId, quantity: 4 },
    { productId: PRODUCTS[2].productId, quantity: 4 },
    { productId: PRODUCTS[0].productId, quantity: 4 },
  ];
  try {
    const result = await submitSampleOrder({
      hcpNpi: body.hcpNpi || defaultPrescriber.hcpNpi,
      stateLicense: body.stateLicense || defaultPrescriber.stateLicense,
      shipToAddressId: body.shipToAddressId || defaultPrescriber.shipToAddresses[0].addressId,
      items: body.items === undefined ? defaultItems : body.items,
      signature: body.signature === undefined ? defaultPrescriber.name : body.signature,
    });
    res.json(result);
  } catch (error) {
    const validationCodes = [
      'LICENSE_NOT_VALID',
      'PRODUCT_NOT_SAMPLEABLE',
      'QUANTITY_LIMIT_EXCEEDED',
      'SIGNATURE_REQUIRED',
      'INVALID_ORDER',
      'SHIP_TO_ADDRESS_NOT_FOUND',
    ];
    res.status(validationCodes.includes(error.code) ? 422 : 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'SAMPLE_ORDER_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/cardpayment/payment — pay a credit card from a deposit account
 */
router.post('/api/oncall/cardpayment/payment', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await submitCardPayment({
      fromAccount: body.fromAccount,
      toAccount: body.toAccount || 'CARD-4417',
      amount: body.amount,
    });
    res.json(result);
  } catch (error) {
    const status = error.code === 'INVALID_PAYMENT' ? 400 : error.code === 'INSUFFICIENT_FUNDS' ? 422 : 500;
    if (status === 500) raiseAutomatedCardPaymentAlert(req, body, error);
    res.status(status).json({
      success: false,
      error: status === 500 ? 'We could not process your payment.' : error.message,
      errorClass: error.name,
      code: error.code || 'PAYMENT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/ericadispute/chat — Erica chat on the Online Banking skin
 * (1d03555d). Its 500s page on-call through the shim (scenario alertOnStatus).
 */
router.post('/api/oncall/ericadispute/chat', (req, res) => {
  const body = req.body || {};
  try {
    res.json(ericaDispute.chat({
      text: typeof body.text === 'string' ? body.text.slice(0, 500) : '',
      action: body.action,
      locale: body.locale,
      sessionKey: req.get('X-CSRF-Token') || req.ip,
    }));
  } catch (error) {
    res.status(500).json({
      error: {
        code: 'ERICA_ACTION_FAILED',
        message: "Erica couldn't file your dispute. Nothing has changed.",
        errorClass: error.name,
        correlation_id: error.referenceId || req.requestId,
      },
      messages: error.ericaMessages,
    });
  }
});

/**
 * POST /api/oncall/sportinggoods/checkout — place a sporting-goods cart checkout
 */
router.post('/api/oncall/sportinggoods/checkout', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await checkoutSportingGoodsOrder({
      items: body.items,
      memberId: body.memberId || 'guest',
      fulfillment: body.fulfillment || 'ship',
      storeNumber: body.storeNumber || '0212',
      zipCode: body.zipCode,
      paymentMethod: body.paymentMethod || 'card',
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'STORE_HOLD_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_CART' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'Your order timed out while reserving items at your store. Please try again in a few minutes.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/clickcollect/checkout — place a Coppel cart checkout
 * (home delivery or "Recoger en tienda")
 */
router.post('/api/oncall/clickcollect/checkout', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await checkoutClickCollectOrder({
      items: body.items,
      delivery: body.delivery || 'domicilio',
      storeNumber: body.storeNumber || '0071',
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'STORE_HOLD_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_CART' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'Se agotó el tiempo al apartar tus productos en la tienda. Intenta de nuevo en unos minutos.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/wirelesscheckout/checkout — place a wireless device + plan order
 */
router.post('/api/oncall/wirelesscheckout/checkout', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await checkoutWirelessOrder({ items: body.items, state: body.state }));
  } catch (error) {
    const isTimeout = error.code === 'ACTIVATION_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_ORDER' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'Your order timed out while activating your line. You have not been charged. Please try again in a few minutes.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/storepickup/checkout — place a cart checkout
 */
router.post('/api/oncall/storepickup/checkout', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await checkoutStorePickupOrder({
      items: body.items,
      promoCode: body.promoCode,
      fulfillment: body.fulfillment || 'ship',
      storeNumber: body.storeNumber || '0412',
      zipCode: body.zipCode,
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'STORE_HOLD_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_CART' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'Your order timed out while reserving items at your store. Please try again in a few minutes.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/brandstore/checkout — place a brand-store basket checkout
 */
router.post('/api/oncall/brandstore/checkout', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await checkoutBrandStoreBasket({
      items: body.items,
      redeemPointz: body.redeemPointz === true,
      memberId: body.memberId,
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'POINTZ_REDEMPTION_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_BASKET' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'We couldn\u2019t apply your Pointz right now. Please try again in a few minutes.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/homeimprovement/checkout — place a home-improvement cart checkout
 */
router.post('/api/oncall/homeimprovement/checkout', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await checkoutHomeImprovementOrder({
      items: body.items,
      fulfillment: body.fulfillment || 'delivery',
      storeNumber: body.storeNumber || '6177',
      zipCode: body.zipCode,
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'PICKUP_RESERVATION_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_CART' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'We were unable to reserve your items at your store. Please try again in a few minutes.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/rebooking/rebook — rebook a disrupted traveler onto an
 * alternative flight (`action: 'rebook'`) or hold a seat on it (`action: 'hold'`)
 */
router.post('/api/oncall/rebooking/rebook', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await rebookFlight({
      tripId: body.tripId,
      alternativeId: body.alternativeId,
      action: body.action,
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'RESHOP_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_REBOOK' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'Rebooking is taking longer than expected. We could not confirm your new flight — your original ticket is still open.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'REBOOK_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/apparel/bag — add an apparel style to the bag
 */
router.post('/api/oncall/apparel/bag', async (req, res) => {
  try {
    const result = await addToBag({
      styleId: req.body.styleId || '8688977',
      size: req.body.size,
      color: req.body.color,
      quantity: req.body.quantity || 1,
    });
    res.json(result);
  } catch (error) {
    res.status(error.code === 'STYLE_NOT_FOUND' ? 404 : 500).json({
      success: false,
      error: 'We couldn\u2019t add this item to your Bag.',
      errorClass: error.name,
      code: error.code || 'BAG_ADD_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/mobilityplans/purchase — buy a mobility plan for a line
 */
router.post('/api/oncall/mobilityplans/purchase', async (req, res) => {
  try {
    const result = await purchasePlan({
      accountId: req.body.accountId || 'CUST-3001',
      currentPlanCode: String(req.body.currentPlanCode || 'BASIC-5G').toUpperCase(),
      planCode: String(req.body.planCode || 'COMPLETE-5G').toUpperCase(),
      addon: req.body.addon || 'none',
    });
    res.json(result);
  } catch (error) {
    const status = { PLAN_NOT_FOUND: 404, SAME_PLAN: 409 }[error.code] || 500;
    res.status(status).json({
      success: false,
      error: 'We couldn\u2019t complete your plan purchase.',
      errorClass: error.name,
      code: error.code || 'PLAN_PURCHASE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/grocery/checkout — place a PC Express pickup order
 */
router.post('/api/oncall/grocery/checkout', async (req, res) => {
  try {
    const result = await checkoutOrder({
      storeId: req.body.storeId || '1039',
      lines: Array.isArray(req.body.lines) && req.body.lines.length
        ? req.body.lines
        : GROCERY_CART_ITEMS.map((i) => ({ sku: i.sku, quantity: i.quantity })),
      pickupSlot: req.body.pickupSlot || defaultGroceryPickupSlot(),
    });
    res.json(result);
  } catch (error) {
    const statusCode = error.code === 'ITEM_NOT_FOUND' ? 422 : 500;
    res.status(statusCode).json({
      success: false,
      error: 'We couldn\'t calculate your order total. Please try again.',
      errorClass: error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/identity/environments', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await createEnvironment({
      name: body.name,
      description: body.description,
      licenseType: body.licenseType,
      useCase: body.useCase,
      type: body.type,
      services: body.services,
      samplePopulations: body.samplePopulations,
    });
    res.json(result);
  } catch (error) {
    const isTimeout = error.code === 'PROVISION_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_ENVIRONMENT' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'The environment could not be created. The request timed out before provisioning finished. Try again in a few minutes.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'ENVIRONMENT_CREATE_FAILED',
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/identity/applications', async (req, res) => {
  const body = req.body || {};
  try {
    const result = await createApplication({
      environmentId: body.environmentId,
      name: body.name,
      type: body.type,
    });
    res.json(result);
  } catch (error) {
    const status = error.code === 'INVALID_APPLICATION' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'APPLICATION_CREATE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/fluidanalysis/cart — add a FluidWatch test kit to a
 * marketplace buyer's cart
 */
router.post('/api/oncall/fluidanalysis/cart', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await addKitToCart({
      sku: body.sku || 'DEOK-B-5',
      accountId: body.accountId || 'CMI-DLR-40817',
      quantity: body.quantity || 1,
    }));
  } catch (error) {
    res.status(error.code === 'INVALID_CART' ? 400 : 500).json({
      success: false,
      error: 'We were unable to add this item to your cart.',
      errorClass: error.name,
      code: error.code || 'CART_ADD_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/picklist/add — add a genuine part to the pick list
 */
router.post('/api/oncall/picklist/add', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await addToPickList({ partNumber: body.partNumber || '3800984', quantity: body.quantity || 1 }));
  } catch (error) {
    res.status(error.code === 'PART_NOT_FOUND' ? 404 : 500).json({
      success: false,
      error: 'Unable to add this part to your Pick List.',
      errorClass: error.name,
      code: error.code || 'PICKLIST_ADD_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/eligibility/check — website "Check your eligibility" for a
 * secured homeowner loan
 */
router.post('/api/oncall/eligibility/check', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await checkEligibility({
      loanAmount: body.loanAmount,
      propertyValue: body.propertyValue,
      employmentType: body.employmentType,
      annualIncome: body.annualIncome,
      postcode: body.postcode,
      consent: body.consent === true,
    }));
  } catch (error) {
    const clientError = error.statusCode === 400;
    res.status(clientError ? 400 : 500).json({
      success: false,
      error: clientError ? error.message : 'Something went wrong. Please try again later.',
      errorClass: error.name,
      code: error.code || 'ELIGIBILITY_CHECK_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/wheretobuy/retailers — list distributors for a SKU
 */
router.post('/api/oncall/wheretobuy/retailers', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await findRetailers({ sku: body.sku || 'J6060B' }));
  } catch (error) {
    res.status(error.code === 'SKU_NOT_FOUND' ? 404 : 500).json({
      success: false,
      error: 'Unable to load retailers for this product.',
      errorClass: error.name,
      code: error.code || 'WHERE_TO_BUY_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/releasegate/evaluate — score a program's release candidate
 */
router.post('/api/oncall/releasegate/evaluate', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await evaluateReleaseGate({ program: body.program || 'INV800' }));
  } catch (error) {
    res.status(error.code === 'PROGRAM_NOT_FOUND' ? 404 : 500).json({
      success: false,
      error: 'Release gate evaluation failed.',
      errorClass: error.name,
      code: error.code || 'RELEASE_GATE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/linecontrol/changeover — change an assembly line over to
 * a new model and download station recipes
 */
router.post('/api/oncall/linecontrol/changeover', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await changeoverLine({ line: body.line || 'L3', model: body.model || 'HX-450-G2', workOrder: body.workOrder }));
  } catch (error) {
    const notFound = error.code === 'LINE_NOT_FOUND' || error.code === 'MODEL_NOT_FOUND';
    res.status(notFound ? 404 : 500).json({
      success: false,
      error: notFound ? error.message : 'Changeover failed: station recipe download was rejected.',
      errorClass: error.name,
      code: error.code || 'CHANGEOVER_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/softwarequote/quote — price the cart under the selected
 * agreement term and create a software quote
 */
router.post('/api/oncall/softwarequote/quote', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await generateQuote({
      agreementTerm: body.agreementTerm,
      items: body.items,
      customerPo: body.customerPo,
      country: body.country,
    }));
  } catch (error) {
    const status = { INVALID_TERM: 400, EMPTY_CART: 400, INVALID_QUANTITY: 400, PRODUCT_NOT_FOUND: 404 }[error.code] || 500;
    res.status(status).json({
      success: false,
      error: status === 500 ? 'We were unable to generate your quote.' : error.message,
      errorClass: error.name,
      code: error.code || 'QUOTE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/bookbuild/orders — enter an institutional order into a live
 * ECM bookbuild
 */
router.post('/api/oncall/bookbuild/orders', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await enterBookbuildOrder({
      dealId: body.dealId,
      investorId: body.investorId,
      demandAud: body.demandAud,
      orderType: body.orderType,
      limitPrice: body.limitPrice,
    }));
  } catch (error) {
    const status = { INVALID_ORDER: 400, DEAL_NOT_FOUND: 404, INVESTOR_NOT_FOUND: 404 }[error.code] || 500;
    res.status(status).json({
      success: false,
      error: status === 500 ? 'Order could not be entered into the book.' : error.message,
      errorClass: error.name,
      code: error.code || 'BOOKBUILD_ORDER_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/shippingrates/rates — quote FedEx list rates per service
 */
router.post('/api/oncall/shippingrates/rates', async (req, res) => {
  try {
    res.json(await quoteRates(req.body || {}));
  } catch (error) {
    res.status(error.code === 'INVALID_SHIPMENT' ? 400 : 500).json({
      success: false,
      error: error.code === 'INVALID_SHIPMENT' ? error.message : 'Rates are unavailable right now.',
      errorClass: error.name,
      code: error.code || 'RATE_QUOTE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/loginterp/evaluate — SLB Log Interpretation Charts
 * openhole zone evaluation (Gen-6, Gen-9, SP-1, SP-2, Archie)
 */
router.post('/api/oncall/loginterp/evaluate', async (req, res) => {
  try {
    res.json(await evaluateLog(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "We couldn't evaluate this zone. Please try again later.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'ZONE_EVALUATION_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/reportdraft/drafts — Harrison.Rad 2 draft report with
 * findings linked to images
 */
router.post('/api/oncall/reportdraft/drafts', async (req, res) => {
  try {
    res.json(await createDraft(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "We couldn't draft a report for this study. Please try again.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'REPORT_DRAFT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/vehiclereserve/reservations — inventory "Reserve this
 * vehicle": holds a dealer stock unit with a refundable deposit
 */
router.post('/api/oncall/vehiclereserve/reservations', async (req, res) => {
  try {
    res.json(await reserveVehicle(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "We couldn't reserve this vehicle. Your deposit was not charged. Please try again.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'RESERVATION_FAILED',
      requestId: req.requestId,
    });
  }
});

function sendUpfError(req, res, error, fallback) {
  const invalid = error.code === 'INVALID_REQUEST';
  res.status(invalid ? 400 : 500).json({
    success: false,
    error: invalid ? error.message : fallback,
    field: invalid ? error.field : undefined,
    code: error.code || 'UPF_TELEMETRY_FAILED',
    requestId: req.requestId,
  });
}

/**
 * GET /api/oncall/upfsla/windows — izzi NOC live UPF telemetry (2 s windows)
 */
router.get('/api/oncall/upfsla/windows', (req, res) => {
  try {
    res.json(readUpfWindows(req.query));
  } catch (error) {
    sendUpfError(req, res, error, 'No se pudo leer la telemetría del UPF.');
  }
});

/**
 * POST /api/oncall/upfsla/alarms — izzi NOC monitor alarm.raise / alarm.clear
 */
router.post('/api/oncall/upfsla/alarms', (req, res) => {
  try {
    res.json(receiveUpfAlarmEvent(req.body || {}));
  } catch (error) {
    sendUpfError(req, res, error, 'No se pudo registrar la alarma.');
  }
});

/**
 * POST /api/oncall/supportcase/cases — Ubisoft Help: open a support case
 */
router.post('/api/oncall/supportcase/cases', async (req, res) => {
  try {
    res.json(await createCase(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "We couldn't open your case right now. Please try again later.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'CASE_CREATE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/giftcheckout/checkout — Marshalls gift checkout: Place Order
 */
router.post('/api/oncall/giftcheckout/checkout', async (req, res) => {
  try {
    res.json(await placeGiftOrder(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "Sorry, we couldn't place your order. You have not been charged. Please try again.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/msicheckout/checkout — Office Depot México checkout: Pagar ahora
 */
router.post('/api/oncall/msicheckout/checkout', async (req, res) => {
  try {
    res.json(await placeMsiOrder(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_CHECKOUT';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : 'No pudimos procesar tu pago. No se realizó ningún cargo a tu tarjeta. Intenta de nuevo.',
      errorClass: invalid ? 'Revisa tu compra' : 'Pago no procesado',
      code: invalid ? error.code : 'CHECKOUT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/ajutslloguer/enviament — OVT ayudas al alquiler jóvenes: Enviar a tramitar
 */
router.post('/api/oncall/ajutslloguer/enviament', async (req, res) => {
  try {
    res.status(201).json(await enviarSollicitud(req.body || {}));
  } catch (error) {
    const invalid = error.status === 400;
    res.status(invalid ? 400 : error.status === 503 ? 503 : 500).json({
      success: false,
      error: invalid ? error.message : "No se ha podido enviar la solicitud. Vuelva a intentarlo más tarde.",
      camp: invalid ? error.body.camp : undefined,
      code: invalid ? 'SOLLICITUD_INVALIDA' : 'ERROR_ENVIAMENT',
      requestId: req.requestId,
    });
  }
});

/**
 * GET /api/oncall/linepulse/lines — LEAP final-assembly pulse lines (board)
 */
router.get('/api/oncall/linepulse/lines', (_req, res) => {
  res.json(listLines());
});

/**
 * POST /api/oncall/linepulse/pulse — pulse a final-assembly line one station
 * forward and load each station's work instruction and torque program
 */
router.post('/api/oncall/linepulse/pulse', async (req, res) => {
  try {
    res.json(await pulseLine(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "We couldn't pulse the line. The line is held at its current position.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'LINE_PULSE_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/aogrequest/requests — Boeing Global Services AOG &
 * Emergent Services request for a grounded airplane
 */
router.post('/api/oncall/aogrequest/requests', async (req, res) => {
  try {
    res.json(await submitAogRequest(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "We couldn't submit your AOG request. Please try again later.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'AOG_REQUEST_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/fieldticket/approve — myHalliburton Commerce Central
 * field ticket approval (customer e-sign)
 */
router.post('/api/oncall/fieldticket/approve', async (req, res) => {
  try {
    res.json(await approveFieldTicket(req.body || {}));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      error: invalid ? error.message : "We couldn't approve this field ticket. Please try again later.",
      field: invalid ? error.field : undefined,
      errorClass: error.name,
      code: error.code || 'FIELD_TICKET_APPROVAL_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/evreservation/reservations — place a refundable R2
 * reservation for the configured build
 */
router.post('/api/oncall/evreservation/reservations', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await createReservation({ trim: body.trim || 'performance', paint: body.paint }));
  } catch (error) {
    res.status(error.code === 'INVALID_CONFIGURATION' ? 400 : 500).json({
      success: false,
      error: 'We couldn\'t complete your reservation. Your card has not been charged.',
      errorClass: error.name,
      code: error.code || 'RESERVATION_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/tickerplant/replay — replay the recorded market-open feed
 * through the ticker plant (recorded output of COG-GTM/demo-bloomberg)
 */
router.post('/api/oncall/tickerplant/replay', (_req, res) => {
  res.json(replayMarketOpen());
});

/**
 * POST /api/oncall/coveragecheck/coverage — check whether Pomelo visits are
 * in-network with the member's insurer during signup
 */
router.post('/api/oncall/coveragecheck/coverage', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await checkCoverage({ state: body.state, insurer: body.insurer }));
  } catch (error) {
    res.status(error.code === 'INVALID_COVERAGE_REQUEST' ? 400 : 500).json({
      success: false,
      error: 'Something went wrong. Please try again.',
      errorClass: error.name,
      code: error.code || 'COVERAGE_CHECK_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/patientscheduling/availability — open times for a
 * provider at a location
 */
router.post('/api/oncall/patientscheduling/availability', (req, res) => {
  const body = req.body || {};
  try {
    res.json(getPatientAvailability({ providerId: body.providerId, locationId: body.locationId }));
  } catch (error) {
    res.status(error.code === 'INVALID_BOOKING' ? 400 : 500).json({
      success: false,
      error: error.code === 'INVALID_BOOKING' ? error.message : 'We couldn\'t load open times. Please try again.',
      errorClass: error.name,
      code: error.code || 'AVAILABILITY_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/patientscheduling/appointments — book an open time
 */
router.post('/api/oncall/patientscheduling/appointments', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await bookAppointment({
      providerId: body.providerId,
      locationId: body.locationId,
      visitType: body.visitType,
      slotId: body.slotId,
    }));
  } catch (error) {
    res.status(error.code === 'INVALID_BOOKING' ? 400 : 500).json({
      success: false,
      error: error.code === 'INVALID_BOOKING' ? error.message : 'This time can\'t be booked right now.',
      errorClass: error.name,
      code: error.code || 'BOOKING_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/privatecloud/deployments — render the desired-state plan
 * for a validated blueprint and start the deployment on a site
 */
router.post('/api/oncall/privatecloud/deployments', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await createDeployment({
      blueprintId: body.blueprintId || 'dpc-vsphere',
      siteId: body.siteId || 'rr-dc02',
      clusterName: body.clusterName,
      nodeCount: body.nodeCount == null ? 4 : body.nodeCount,
      storagePolicy: body.storagePolicy,
      target: body.target,
      secret: body.secret,
    }));
  } catch (error) {
    res.status(error.code === 'INVALID_DEPLOYMENT' ? 400 : 500).json({
      success: false,
      error: 'The deployment could not be started. No changes were made to the selected endpoints.',
      errorClass: error.name,
      code: error.code || 'DEPLOYMENT_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/research/answers — answer a research question from the
 * in-scope filings (native research app)
 */
router.post('/api/oncall/research/answers', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await answerResearchQuery({
      query: body.query, tickers: body.tickers, sources: body.sources, model: body.model,
    }));
  } catch (error) {
    const status = error.code === 'INVALID_QUERY' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: status === 400 ? error.message : 'The answer could not be generated.',
      errorClass: error.name,
      code: error.code || 'RESEARCH_ANSWER_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/commodityprices/assessments — latest daily benchmark
 * assessments for one commodity sector (price grid)
 */
router.post('/api/oncall/commodityprices/assessments', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await loadAssessments({ sector: body.sector }, { synthetic: Boolean(req.headers['x-synthetic']) }));
  } catch (error) {
    const status = error.code === 'INVALID_SECTOR' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: status === 400 ? 'Choose an available sector.' : 'Assessments could not be loaded.',
      code: error.code || 'ASSESSMENTS_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/portfoliofilter/companies — filter the public portfolio
 * by sector, investment status and geography
 */
router.post('/api/oncall/portfoliofilter/companies', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await filterPortfolio({ sector: body.sector, status: body.status, geography: body.geography }));
  } catch (error) {
    const status = error.code === 'INVALID_FILTER' ? 400 : error.code === 'PORTFOLIO_TIMEOUT' ? 504 : 500;
    res.status(status).json({
      success: false,
      error: 'The portfolio could not be loaded.',
      errorClass: error.name,
      code: error.code || 'PORTFOLIO_FILTER_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/esnlookup/lookup — look up an engine serial number and
 * list its service manuals
 */
router.post('/api/oncall/esnlookup/lookup', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await lookupEsn({ esn: body.esn }));
  } catch (error) {
    const status = error.code === 'INVALID_ESN' ? 400 : error.code === 'ESN_NOT_FOUND' ? 404 : 500;
    res.status(status).json({
      success: false,
      error: status === 500 ? 'Service information is temporarily unavailable for this engine.' : error.message,
      errorClass: error.name,
      code: error.code || 'ESN_LOOKUP_FAILED',
      requestId: req.requestId,
    });
  }
});

/**
 * POST /api/oncall/recalllookup/search — look up a vehicle by chassis number and
 * list the recalls and service campaigns that apply to it
 */
router.post('/api/oncall/recalllookup/search', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await searchRecalls({ frameDiv: body.frameDiv, frameNo: body.frameNo }));
  } catch (error) {
    const status = error.code === 'INVALID_CHASSIS' ? 400 : error.code === 'CHASSIS_NOT_FOUND' ? 404 : 500;
    res.status(status).json({
      success: false,
      error: status === 500 ? '現在、リコール等の検索を一時的にご利用いただけません。' : error.message,
      errorClass: error.name,
      code: error.code || 'RECALL_SEARCH_FAILED',
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/examscheduling/availability', (req, res) => {
  try {
    res.json(getAvailability(req.body || {}));
  } catch (error) {
    const status = error.code === 'INVALID_BOOKING' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'AVAILABILITY_FAILED',
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/examscheduling/appointments', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await confirmBooking({
      examCode: body.examCode,
      testCentreId: body.testCentreId,
      slotId: body.slotId,
      candidate: body.candidate,
      residencyRegion: body.residencyRegion,
    }));
  } catch (error) {
    const isTimeout = error.code === 'BOOKING_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_BOOKING' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'We couldn\'t confirm your booking. The request timed out before your appointment was reserved. Please try again in a few minutes.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'BOOKING_FAILED',
      requestId: req.requestId,
    });
  }
});

const ASSESSMENT_SCHEDULING_STATUS = {
  VALIDATION: 400,
  CENTER_NOT_FOUND: 404,
  SESSION_NOT_FOUND: 404,
  SESSION_NOT_OPEN: 409,
  DUPLICATE_BOOKING: 409,
  NO_ACCOMMODATION_SEAT: 409,
  CAPACITY_BELOW_ACCOMMODATION_FLOOR: 409,
};

// Same error body as scheduling-service's ApiExceptionHandler: {"error","message","legacyCode"}.
function sendAssessmentSchedulingError(req, res, error, fallbackCode) {
  const status = ASSESSMENT_SCHEDULING_STATUS[error.code] || 500;
  if (status === 500) logger.error('scheduling-service replica error', { error: error.message, requestId: req.requestId });
  res.status(status).json({
    error: status === 500 ? fallbackCode : error.code,
    message: status === 500 ? 'scheduling-service could not process the request' : error.message,
    legacyCode: status === 500 ? null : (error.legacyCode ?? null),
  });
}

// Mounted in server.js on the assessmentscheduling prefix: malformed JSON bodies
// answer 400 BAD_REQUEST (as scheduling-service does) instead of the global 500.
function assessmentSchedulingBodyErrorHandler(err, req, res, next) {
  if (err && err.type === 'entity.parse.failed') {
    // The request-ID middleware runs after the body parser, so set it here.
    const requestId = req.requestId || req.headers['x-request-id'] || randomUUID();
    res.setHeader('x-request-id', requestId);
    return res.status(400).json({ error: 'BAD_REQUEST', message: 'Malformed JSON request body', legacyCode: null });
  }
  return next(err);
}

/**
 * Northwind scheduling-service replica: session search, seat booking and
 * session capacity changes for centre administrators.
 */
function assessmentSchedulingRoute(path, handler, fallbackCode, status = 200) {
  router.post(`/api/oncall/assessmentscheduling${path}`, (req, res) => {
    try {
      res.status(status).json(handler(req.body || {}));
    } catch (error) {
      sendAssessmentSchedulingError(req, res, error, fallbackCode);
    }
  });
}

assessmentSchedulingRoute('/reference', () => referenceData(), 'REFERENCE_FAILED');
assessmentSchedulingRoute('/sessions/search', (b) => searchSessions({ centerCode: b.centerCode, examCode: b.examCode, from: b.from, to: b.to }), 'SEARCH_FAILED');
assessmentSchedulingRoute('/sessions/detail', (b) => getSession({ sessionId: b.sessionId }), 'SESSION_FAILED');
assessmentSchedulingRoute('/sessions/waitlist', (b) => getWaitlist({ sessionId: b.sessionId }), 'WAITLIST_FAILED');
assessmentSchedulingRoute('/bookings', (b) => bookSeat({ sessionId: b.sessionId, candidateNumber: b.candidateNumber, accommodationCode: b.accommodationCode }), 'BOOKING_FAILED', 201);
assessmentSchedulingRoute('/candidates/bookings', (b) => candidateBookings({ candidateNumber: b.candidateNumber }), 'BOOKINGS_FAILED');
assessmentSchedulingRoute('/sessions/capacity', (b) => changeCapacity({ sessionId: b.sessionId, newCapacity: b.newCapacity, actor: b.actor }), 'CAPACITY_CHANGE_FAILED');

router.post('/api/oncall/devicereports/reports', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await generateReport({
      patientId: body.patientId,
      uploadType: body.uploadType,
      uploadSource: body.uploadSource,
      periodDays: body.periodDays,
    }));
  } catch (error) {
    const isTimeout = error.code === 'REPORT_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_REPORT_REQUEST' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'Report could not be generated. The upload timed out before the report was ready.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'REPORT_FAILED',
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/emergencydispatch/dispatch', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await dispatchResponsePlan({
      incidentId: body.incidentId,
      resources: body.resources,
      approvedBy: body.approvedBy,
    }));
  } catch (error) {
    const isTimeout = error.code === 'DISPATCH_TIMEOUT';
    const status = isTimeout ? 504 : error.code === 'INVALID_DISPATCH' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: isTimeout
        ? 'Resource tasking timed out before every agency confirmed. No units were tasked — retry or task by radio.'
        : error.message,
      errorClass: isTimeout ? 'GatewayTimeout' : error.name,
      code: error.code || 'DISPATCH_FAILED',
      dispatchId: error.dispatchId,
      requestId: req.requestId,
    });
  }
});

router.post('/api/oncall/memberlogin/session', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await createMemberSession({
      userId: body.userId,
      password: body.password,
      accountType: body.accountType,
    }));
  } catch (error) {
    const expired = error.code === 'SESSION_EXPIRED';
    const status = expired ? 401 : error.code === 'INVALID_LOGIN' ? 400 : 500;
    res.status(status).json({
      success: false,
      error: expired ? 'Your session has expired. Please log in again.' : status === 400 ? error.message : 'We could not log you in. Please try again.',
      code: error.code || 'LOGIN_FAILED',
      requestId: req.requestId,
    });
  }
});

router.get('/api/oncall/nftcheckout/listings', (req, res) => {
  res.json(listCollection());
});

router.post('/api/oncall/nftcheckout/fulfillment', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await prepareFulfillment({ tokenIds: body.tokenIds }));
  } catch (error) {
    if (error.code === 'SEAPORT_REVERT') {
      return res.status(422).json({
        success: false,
        code: error.code,
        step: 'Preparing transaction',
        error: 'This transaction would fail. Seaport rejected the order bundle during simulation, so nothing was sent to your wallet.',
        revert: { name: error.revert.name, selector: error.revert.selector, method: 'fulfillAvailableAdvancedOrders' },
        checkoutId: error.checkoutId,
        requestId: req.requestId,
      });
    }
    const invalid = error.code === 'INVALID_CHECKOUT';
    return res.status(invalid ? 400 : 500).json({
      success: false,
      code: error.code || 'CHECKOUT_FAILED',
      error: invalid ? error.message : 'We could not prepare your transaction. Please try again.',
      requestId: req.requestId,
    });
  }
});

router.get('/api/oncall/b2bordering/catalog', (req, res) => {
  res.json(getB2bCatalog());
});

/**
 * POST /api/oncall/b2bordering/orders — submit a B2B beverage order with an
 * optional promotion code
 */
router.post('/api/oncall/b2bordering/orders', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await submitB2bOrder({
      items: body.items,
      promoCode: body.promoCode,
      deliveryDate: body.deliveryDate,
      poNumber: body.poNumber,
    }));
  } catch (error) {
    const invalid = error.code === 'INVALID_ORDER';
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: invalid ? error.code : 'ORDER_SUBMIT_FAILED',
      error: invalid ? error.message : 'We couldn\'t place your order right now. Please try again or contact your PepsiCo representative.',
      orderId: error.orderId,
      requestId: req.requestId,
    });
  }
});

router.get('/api/oncall/wellprogram/wells/:wellId', (req, res) => {
  const well = getDwpWell(req.params.wellId);
  if (!well) return res.status(404).json({ success: false, error: 'Well plan not found.' });
  return res.json(well);
});

/**
 * POST /api/oncall/wellprogram/publish — run the design checks and publish
 * the approved well program to the rig
 */
router.post('/api/oncall/wellprogram/publish', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await publishWellProgram({ wellId: body.wellId, comments: body.comments }));
  } catch (error) {
    const invalid = error.code === 'INVALID_REQUEST';
    res.status(invalid ? 400 : 500).json({
      success: false,
      code: invalid ? error.code : 'PROGRAM_PUBLISH_FAILED',
      error: invalid ? error.message : 'We couldn\'t publish this well program. Please try again or contact Landmark support.',
      publishId: error.publishId,
      requestId: req.requestId,
    });
  }
});

/**
 * streamtv-home-api — the StreamTV TV home screen (skin 6217a32d) calls these
 * directly. Resume points come from the watch-progress service.
 */
function sendHomeApiError(res, req, error) {
  const status = error.status || 500;
  res.status(status).json({
    error: error.code || 'HOME_API_ERROR',
    message: status >= 500 ? 'Something went wrong. Try again.' : error.message,
    requestId: req.requestId,
  });
}

router.get('/api/home/rows', async (req, res) => {
  const profileId = String(req.query.profileId || 'p-maya');
  try {
    res.json(await streamtv.getHomeRows(profileId));
  } catch (error) {
    sendHomeApiError(res, req, error);
  }
});

router.get('/api/home/continue-watching', async (req, res) => {
  const profileId = String(req.query.profileId || '');
  if (!profileId) {
    return res.status(400).json({ error: 'PROFILE_ID_REQUIRED', message: 'profileId is required', requestId: req.requestId });
  }
  try {
    res.set('Cache-Control', 'private, no-store');
    res.json(await streamtv.getContinueWatching(profileId));
  } catch (error) {
    sendHomeApiError(res, req, error);
  }
});

router.post('/api/playback/start', async (req, res) => {
  const body = req.body || {};
  try {
    res.json(await streamtv.startPlayback({ profileId: body.profileId, titleId: body.titleId, row: body.row }));
  } catch (error) {
    sendHomeApiError(res, req, error);
  }
});

module.exports = router;
module.exports.assessmentSchedulingBodyErrorHandler = assessmentSchedulingBodyErrorHandler;
