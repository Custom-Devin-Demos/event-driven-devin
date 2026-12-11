const express = require('express');
const { verifySessionSecret } = require('../../middleware/verify-session-secret');
const { getCatalog, reviewOptions, enroll, submitRefill, resetAlert } = require('../../services/verticals/e3b71c5a');

const router = express.Router();
const BASE = '/api/e3b71c5a/v1';

const reportsEnabled = req => req.body?.reports === 'on' && !req.get('x-synthetic');
const authorizeReports = (req, res, next) => (reportsEnabled(req) ? verifySessionSecret(req, res, next) : next());
const stringOrUndefined = value => (typeof value === 'string' && value ? value : undefined);
const send = (res, { status, body }) => res.status(status).json(body);

router.get(BASE + '/catalog', (_req, res) => res.set('Cache-Control', 'no-store').json(getCatalog()));
router.post(BASE + '/review-options', authorizeReports, (req, res) => {
  const { applicant, devinOrgId, devinUserId, devinEmail } = req.body || {};
  send(res, reviewOptions({
    applicant,
    requestId: req.requestId,
    reports: reportsEnabled(req),
    synthetic: Boolean(req.get('x-synthetic')),
    presenter: {
      devinOrgId: stringOrUndefined(devinOrgId),
      devinUserId: stringOrUndefined(devinUserId),
      devinEmail: stringOrUndefined(devinEmail),
    },
  }));
});
router.post(BASE + '/payment-details', (req, res) => send(res, enroll({ planId: req.body?.planId, requestId: req.requestId })));
router.post(BASE + '/refill', (req, res) => send(res, submitRefill({ ...req.body, requestId: req.requestId })));
router.post(BASE + '/reset', verifySessionSecret, (_req, res) => res.json(resetAlert()));

module.exports = router;
