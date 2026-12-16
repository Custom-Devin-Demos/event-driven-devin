const express = require('express');
const {
  getQuote, getOptions, JIRA_PROJECT_KEY, JIRA_BOARD_URL,
} = require('../../services/verticals/291b5b4e');

const router = express.Router();

router.get('/api/291b5b4e/options', (req, res) => {
  res.json(getOptions());
});

router.post('/api/291b5b4e/quote', (req, res) => {
  const body = req.body || {};
  try {
    res.json(getQuote({
      zip: body.zip,
      propertyType: body.propertyType,
      homeSize: body.homeSize,
      optionalCoverage: body.optionalCoverage,
    }));
  } catch (error) {
    const isValidation = error.statusCode === 400;
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      errorClass: error.name,
      code: error.code || 'PLAN_QUOTE_FAILED',
      quoteId: error.quoteId,
      sentryEventId: error.sentryEventId,
      jira: null,
      devinAssigned: Boolean(error.devinAssigned),
      jiraBoard: !isValidation && error.devinAssigned ? { project: JIRA_PROJECT_KEY, url: JIRA_BOARD_URL } : null,
      requestId: req.requestId,
    });
  }
});

module.exports = router;
