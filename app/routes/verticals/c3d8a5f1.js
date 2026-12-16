const express = require('express');
const path = require('path');
const svc = require('../../services/verticals/c3d8a5f1');

const router = express.Router();
const API = `/api/${svc.SLUG}`;
const PAGES = path.join(__dirname, '..', '..', 'public', 'verticals', svc.SLUG);

function handle(fn, fallbackCode) {
  return async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, ...(await fn(req)) });
    } catch (error) {
      const upstream = error.response && error.response.status;
      const statusCode = error.statusCode || (upstream === 401 || upstream === 403 ? 502 : upstream) || 500;
      res.status(statusCode).json({ success: false, error: error.message, code: error.code || fallbackCode });
    }
  };
}

const presenter = (req) => req.get('x-presenter-key');
const noIndex = (res) => res.set('X-Robots-Tag', 'noindex, nofollow');

router.get(['/bbva/linear', `/${svc.SLUG}/linear`], (_req, res) => noIndex(res).sendFile(path.join(PAGES, 'linear.html')));
router.get(['/bbva/jira', `/${svc.SLUG}/jira`], (_req, res) => noIndex(res).sendFile(path.join(PAGES, 'jira.html')));

router.get(`${API}/status`, handle(async () => svc.status(), 'STATUS_FAILED'));
router.get(`${API}/linear/issues`, handle(async () => svc.listLinear(), 'LINEAR_FAILED'));
router.get(`${API}/linear/issues/:id`, handle(async (req) => ({ issue: await svc.getLinear(req.params.id) }), 'LINEAR_FAILED'));
router.post(`${API}/linear/issues/:id/label`, handle(async (req) => svc.setLinearLabel(req.params.id, {
  add: req.body?.add !== false, presenter: presenter(req),
}), 'LINEAR_ACTION_FAILED'));
router.post(`${API}/linear/issues/:id/state`, handle(async (req) => svc.setLinearState(req.params.id, {
  stateId: String(req.body?.stateId || ''), presenter: presenter(req),
}), 'LINEAR_ACTION_FAILED'));

router.get(`${API}/jira/issues`, handle(async () => svc.listJira(), 'JIRA_FAILED'));
router.get(`${API}/jira/issues/:key`, handle(async (req) => ({ issue: await svc.getJira(req.params.key) }), 'JIRA_FAILED'));
router.post(`${API}/jira/issues/:key/assignee`, handle(async (req) => svc.setJiraAssignee(req.params.key, {
  assign: req.body?.assign !== false, presenter: presenter(req),
}), 'JIRA_ACTION_FAILED'));
router.post(`${API}/jira/issues/:key/label`, handle(async (req) => svc.setJiraLabel(req.params.key, {
  label: String(req.body?.label || ''), add: req.body?.add !== false, presenter: presenter(req),
}), 'JIRA_ACTION_FAILED'));

module.exports = router;
