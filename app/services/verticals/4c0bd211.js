const { v4: uuidv4 } = require('uuid');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');

const ROUTE = '/api/4c0bd211/models/:id/publish';
const SERVICE = 'sas-model-manager-publishing';
const SLACK_MEMBER_ID = process.env.SAS_SLACK_MEMBER_ID || '';

const USER = { name: 'Dana Whitfield', initial: 'D', role: 'Model Risk Lead', tenant: 'Northgate Bank (synthetic)' };

const DESTINATIONS = {
  maslocal: { id: 'maslocal', label: 'SAS Micro Analytic Service (maslocal)', type: 'microAnalyticService', execution: 'Real-time REST scoring' },
  cas_public: { id: 'cas_public', label: 'CAS (_CAS_PUBLIC_)', type: 'cas', execution: 'In-memory batch scoring' },
  azure_acr: { id: 'azure_acr', label: 'Azure Container Registry (scrprod)', type: 'azure', execution: 'SAS Container Runtime image' },
  git_models: { id: 'git_models', label: 'Git Repository (model-ops)', type: 'git', execution: 'Score code under version control' },
};

/**
 * How each score code type is packaged for a publishing destination: the
 * wrapper that exposes the score method, the runtime it needs, and the
 * destination types it can be published to.
 */
const SCORE_CODE_PACKAGING = {
  'DS2 multi-type': { wrapper: 'ds2Package', runtime: 'DS2', destinations: ['microAnalyticService', 'cas', 'azure', 'git'] },
  'DATA step': { wrapper: 'dataStepToDs2', runtime: 'DS2', destinations: ['microAnalyticService', 'cas', 'azure', 'git'] },
  'Analytic store': { wrapper: 'astoreEpScore', runtime: 'ASTORE', destinations: ['microAnalyticService', 'cas', 'azure', 'git'] },
  Python: { wrapper: 'pyMasModule', runtime: 'Python 3.11', destinations: ['microAnalyticService', 'azure', 'git'] },
};

const PROJECTS = {
  'card-fraud': {
    id: 'card-fraud', name: 'Card Fraud Detection', version: 'Version 3 (3.0)', modelFunction: 'Classification', operationalStatus: 'Production',
    description: 'Scores card-present and card-not-present authorizations for fraud in real time.',
    targetVariable: 'FRAUD_FLAG', targetLevel: 'Binary', eventValue: '1', modifiedBy: 'Dana Whitfield', dateModified: '2026-11-27T14:12:51Z', tags: ['fraud', 'real-time'],
  },
  'home-equity': {
    id: 'home-equity', name: 'Home Equity Analysis', version: 'Version 1 (1.0)', modelFunction: 'Classification', operationalStatus: 'Production',
    description: 'Predicts default on home equity lines of credit.',
    targetVariable: 'BAD', targetLevel: 'Binary', eventValue: '1', modifiedBy: 'Marcus Oyelaran', dateModified: '2026-11-18T09:06:23Z', tags: ['credit risk'],
  },
  'customer-churn': {
    id: 'customer-churn', name: 'Retail Customer Churn', version: 'Version 2 (2.0)', modelFunction: 'Classification', operationalStatus: 'Prototype',
    description: 'Flags retail banking customers likely to close their primary account within 90 days.',
    targetVariable: 'CHURN_90D', targetLevel: 'Binary', eventValue: '1', modifiedBy: 'Priya Raman', dateModified: '2026-11-21T16:40:02Z', tags: ['marketing'],
  },
  'loss-forecast': {
    id: 'loss-forecast', name: 'Loss Given Default Forecast', version: 'Version 1 (1.0)', modelFunction: 'Prediction', operationalStatus: 'Test',
    description: 'Estimates loss given default for the unsecured lending book.',
    targetVariable: 'LGD', targetLevel: 'Interval', eventValue: '', modifiedBy: 'Marcus Oyelaran', dateModified: '2026-11-12T11:27:44Z', tags: ['credit risk', 'IFRS 9'],
  },
};

function monitoring(ks, misc, psi) {
  const periods = ['2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4'];
  return periods.map((period, i) => ({ period, ks: ks[i], misclassification: misc[i], psi: psi[i] }));
}

const MODELS = {
  'fraud-gb-onnx': {
    id: 'fraud-gb-onnx', projectId: 'card-fraud', name: 'Gradient Boosting (ONNX Fraud Scorer)', version: '3.0', role: 'champion',
    algorithm: 'Gradient boosting', scoreCodeType: 'ONNX', tool: 'Python (LightGBM)', language: 'Python', modeler: 'Priya Raman', responsibleParty: 'Dana Whitfield',
    modifiedBy: 'Dana Whitfield', dateModified: '2026-11-27T14:12:51Z', tags: ['ONNX'],
    description: 'Predicts whether a card authorization is fraudulent. Retrained on Q3 chargebacks and exported to ONNX for low-latency scoring.',
    training: { ks: 0.7421, auc: 0.9612, misclassification: 0.0184, trainMisclassification: 0.0171, fairness: { variable: 'CUSTOMER_AGE_BAND', disparity: 0.031, pass: true } },
    monitoring: monitoring([0.741, 0.738, 0.729, 0.712], [0.0186, 0.0191, 0.0204, 0.0227], [0.02, 0.04, 0.07, 0.12]),
    influentialVariables: ['TXN_VELOCITY_1H', 'MERCHANT_RISK_SCORE', 'AMT_VS_30D_AVG', 'DEVICE_AGE_DAYS', 'CARD_PRESENT_FLAG'],
    fairnessVariables: ['CUSTOMER_AGE_BAND', 'REGION'], limitationsDocumented: true,
    files: ['fraud_scorer.onnx', 'inputVar.json', 'outputVar.json', 'ModelProperties.json', 'fileMetadata.json', 'dmcas_fitstat.json', 'requirements.json'],
  },
  'fraud-gb-ds2': {
    id: 'fraud-gb-ds2', projectId: 'card-fraud', name: 'Gradient Boosting (SAS Automatically Generated Pipeline)', version: '2.1', role: 'challenger',
    algorithm: 'Gradient boosting', scoreCodeType: 'DS2 multi-type', tool: 'Model Studio', language: 'SAS', modeler: 'Marcus Oyelaran', responsibleParty: 'Dana Whitfield',
    modifiedBy: 'Marcus Oyelaran', dateModified: '2026-10-30T08:55:10Z', tags: ['DS2 multi-type'],
    description: 'Previous production fraud model built with the automated pipeline in Model Studio.',
    training: { ks: 0.7012, auc: 0.9475, misclassification: 0.0229, trainMisclassification: 0.0214, fairness: { variable: 'CUSTOMER_AGE_BAND', disparity: 0.044, pass: true } },
    monitoring: monitoring([0.701, 0.693, 0.671, 0.642], [0.0231, 0.0244, 0.0268, 0.0302], [0.03, 0.08, 0.14, 0.23]),
    influentialVariables: ['TXN_VELOCITY_1H', 'AMT_VS_30D_AVG', 'MERCHANT_RISK_SCORE', 'MCC_GROUP', 'HOUR_OF_DAY'],
    fairnessVariables: ['CUSTOMER_AGE_BAND', 'REGION'], limitationsDocumented: true,
    files: ['dmcas_epscorecode.sas', 'dmcas_packagescorecode.sas', 'inputVar.json', 'outputVar.json', 'ModelProperties.json', 'dmcas_fitstat.json', 'dmcas_lift.json', 'dmcas_roc.json'],
  },
  'fraud-logit-py': {
    id: 'fraud-logit-py', projectId: 'card-fraud', name: 'Logistic Regression (scikit-learn)', version: '1.0', role: '',
    algorithm: 'Logistic regression', scoreCodeType: 'Python', tool: 'Python (scikit-learn)', language: 'Python', modeler: 'Priya Raman', responsibleParty: 'Dana Whitfield',
    modifiedBy: 'Priya Raman', dateModified: '2026-10-14T13:20:37Z', tags: ['Python'],
    description: 'Interpretable benchmark model registered with sasctl.',
    training: { ks: 0.6124, auc: 0.9031, misclassification: 0.0312, trainMisclassification: 0.0307, fairness: { variable: 'CUSTOMER_AGE_BAND', disparity: 0.028, pass: true } },
    monitoring: monitoring([0.612, 0.609, 0.604, 0.598], [0.0313, 0.0316, 0.0321, 0.0329], [0.01, 0.03, 0.05, 0.08]),
    influentialVariables: ['MERCHANT_RISK_SCORE', 'TXN_VELOCITY_1H', 'CARD_PRESENT_FLAG', 'AMT_VS_30D_AVG', 'CROSS_BORDER_FLAG'],
    fairnessVariables: ['CUSTOMER_AGE_BAND', 'REGION'], limitationsDocumented: false,
    files: ['score_fraud_logit.py', 'fraud_logit.pickle', 'inputVar.json', 'outputVar.json', 'ModelProperties.json', 'requirements.json'],
  },
  'hmeq-gb': {
    id: 'hmeq-gb', projectId: 'home-equity', name: 'Gradient Boosting (1) (SAS Automatically Generated Pipeline)', version: '1.1', role: 'champion',
    algorithm: 'Gradient boosting', scoreCodeType: 'DS2 multi-type', tool: 'Model Studio', language: 'SAS', modeler: 'Marcus Oyelaran', responsibleParty: 'Dana Whitfield',
    modifiedBy: 'Marcus Oyelaran', dateModified: '2026-11-18T09:06:23Z', tags: ['DS2 multi-type'],
    description: 'Predicts whether an applicant will default on a home equity line of credit.',
    training: { ks: 0.7429, auc: 0.9388, misclassification: 0.0921, trainMisclassification: 0.0794, fairness: { variable: 'APPLICANT_AGE_BAND', disparity: 0.112, pass: false } },
    monitoring: monitoring([0.742, 0.731, 0.725, 0.719], [0.0925, 0.0948, 0.0961, 0.0977], [0.02, 0.05, 0.06, 0.09]),
    influentialVariables: ['M_SQRT_DEBTINC', 'IMP_SQRT_CLAGE', 'IMP_SQRT_DEBTINC', 'SQRT_LOAN', 'WOEENC_DELINQ'],
    fairnessVariables: ['APPLICANT_AGE_BAND'], limitationsDocumented: true,
    files: ['dmcas_epscorecode.sas', 'dmcas_packagescorecode.sas', 'inputVar.json', 'outputVar.json', 'ModelProperties.json', 'dmcas_fitstat.json', 'dmcas_lift.json', 'dmcas_roc.json'],
  },
  'hmeq-tree': {
    id: 'hmeq-tree', projectId: 'home-equity', name: 'Decision Tree (Pipeline 1)', version: '1.0', role: 'challenger',
    algorithm: 'Decision tree', scoreCodeType: 'DATA step', tool: 'Model Studio', language: 'SAS', modeler: 'Marcus Oyelaran', responsibleParty: 'Dana Whitfield',
    modifiedBy: 'Marcus Oyelaran', dateModified: '2026-11-03T15:31:09Z', tags: ['DATA step'],
    description: 'Simple, explainable challenger for the home equity default model.',
    training: { ks: 0.6204, auc: 0.8642, misclassification: 0.1187, trainMisclassification: 0.1102, fairness: { variable: 'APPLICANT_AGE_BAND', disparity: 0.064, pass: true } },
    monitoring: monitoring([0.62, 0.617, 0.611, 0.602], [0.119, 0.1201, 0.1224, 0.1259], [0.02, 0.04, 0.07, 0.11]),
    influentialVariables: ['DEBTINC', 'DELINQ', 'CLAGE', 'DEROG', 'LOAN'],
    fairnessVariables: ['APPLICANT_AGE_BAND'], limitationsDocumented: true,
    files: ['dmcas_scorecode.sas', 'inputVar.json', 'outputVar.json', 'ModelProperties.json', 'dmcas_fitstat.json'],
  },
  'churn-forest': {
    id: 'churn-forest', projectId: 'customer-churn', name: 'Forest (Pipeline 2)', version: '2.0', role: 'champion',
    algorithm: 'Forest', scoreCodeType: 'Analytic store', tool: 'Model Studio', language: 'SAS', modeler: 'Priya Raman', responsibleParty: 'Priya Raman',
    modifiedBy: 'Priya Raman', dateModified: '2026-11-21T16:40:02Z', tags: ['Analytic store'],
    description: 'Flags customers likely to close their primary account within 90 days.',
    training: { ks: 0.5512, auc: 0.8457, misclassification: 0.1432, trainMisclassification: 0.1218, fairness: { variable: 'REGION', disparity: 0.052, pass: true } },
    monitoring: monitoring([0.551, 0.548, 0.541, 0.537], [0.1435, 0.1442, 0.1461, 0.1473], [0.01, 0.02, 0.04, 0.05]),
    influentialVariables: ['TENURE_MONTHS', 'DIGITAL_LOGINS_30D', 'PRODUCT_COUNT', 'FEE_EVENTS_90D', 'SALARY_DEPOSIT_FLAG'],
    fairnessVariables: ['REGION'], limitationsDocumented: false,
    files: ['_forest_churn_astore.sasast', 'dmcas_epscorecode.sas', 'inputVar.json', 'outputVar.json', 'ModelProperties.json', 'dmcas_fitstat.json'],
  },
  'lgd-glm': {
    id: 'lgd-glm', projectId: 'loss-forecast', name: 'GLM (Pipeline 1)', version: '1.0', role: 'champion',
    algorithm: 'Generalized linear model', scoreCodeType: 'DATA step', tool: 'Model Studio', language: 'SAS', modeler: 'Marcus Oyelaran', responsibleParty: 'Dana Whitfield',
    modifiedBy: 'Marcus Oyelaran', dateModified: '2026-11-12T11:27:44Z', tags: ['DATA step'],
    description: 'Estimates loss given default for the unsecured lending book.',
    training: { ks: null, auc: null, misclassification: 0.0862, trainMisclassification: 0.0841, fairness: { variable: 'REGION', disparity: 0.039, pass: true } },
    monitoring: monitoring([null, null, null, null], [0.0865, 0.0871, 0.0884, 0.0892], [0.01, 0.03, 0.04, 0.06]),
    influentialVariables: ['COLLATERAL_RATIO', 'UTILIZATION', 'MONTHS_ON_BOOK', 'BUREAU_SCORE', 'PRODUCT_TYPE'],
    fairnessVariables: ['REGION'], limitationsDocumented: true,
    files: ['dmcas_scorecode.sas', 'inputVar.json', 'outputVar.json', 'ModelProperties.json', 'dmcas_fitstat.json'],
  },
};

// Models already in production before the demo starts.
const SEED_PUBLISHED = {
  'fraud-gb-ds2': { destination: 'maslocal', publishedName: 'Gradient_Boosting__SAS_Automatically_Generated_Pipeline_', publishedAt: '2026-10-30T09:02:41Z', publishedBy: 'Marcus Oyelaran' },
  'hmeq-tree': { destination: 'cas_public', publishedName: 'Decision_Tree__Pipeline_1_', publishedAt: '2026-11-03T15:44:18Z', publishedBy: 'Marcus Oyelaran' },
};

// Publish state per browser (x-demo-id), so presenters do not affect each other.
const published = new Map();

function publishedFor(demoId) {
  const key = demoId || '';
  if (!published.has(key)) published.set(key, { ...SEED_PUBLISHED });
  return published.get(key);
}

function publishedName(model) {
  return model.name.replace(/[^A-Za-z0-9]/g, '_').slice(0, 60);
}

function modelView(model, demoId) {
  const pub = (published.get(demoId || '') || SEED_PUBLISHED)[model.id] || null;
  return { ...model, projectName: PROJECTS[model.projectId].name, projectVersion: PROJECTS[model.projectId].version, defaultPublishedName: publishedName(model), published: pub };
}

function getModel(id, demoId) {
  return modelView(MODELS[id], demoId);
}

function getWorkspace(demoId) {
  const models = Object.values(MODELS).map((m) => modelView(m, demoId));
  const projects = Object.values(PROJECTS).map((p) => {
    const own = models.filter((m) => m.projectId === p.id);
    return { ...p, modelCount: own.length, publishedCount: own.filter((m) => m.published).length };
  });
  return { user: USER, projects, models, destinations: Object.values(DESTINATIONS) };
}

function resetPublishing(demoId) {
  published.delete(demoId || '');
}

/**
 * Builds the publishing package for a model: wraps its score code for the
 * destination runtime and lists the files that ship with it.
 */
function buildPublishPackage(model, destination) {
  const packaging = SCORE_CODE_PACKAGING[model.scoreCodeType];
  if (!packaging.destinations.includes(destination.type)) {
    const err = new Error(`${model.scoreCodeType} score code cannot be published to ${destination.label}`);
    err.name = 'ValidationError';
    throw err;
  }
  return {
    wrapper: packaging.wrapper,
    runtime: packaging.runtime,
    destinationType: destination.type,
    files: model.files,
    module: `${publishedName(model)}_${model.version.replace('.', '_')}`.toLowerCase(),
  };
}

async function publishModel(data) {
  const startTime = Date.now();
  const model = MODELS[data.modelId];
  const destination = DESTINATIONS[data.destinationId];
  const requestId = data.requestId || uuidv4();
  const publishId = `PUB-${uuidv4().slice(0, 8).toUpperCase()}`;
  const name = (typeof data.publishedName === 'string' && data.publishedName.trim().slice(0, 100)) || publishedName(model);

  logger.info('Publishing model to destination', {
    publishId, requestId, modelId: model.id, scoreCodeType: model.scoreCodeType, destination: destination.id, service: SERVICE, route: ROUTE,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 900 + Math.random() * 500));

    const pkg = buildPublishPackage(model, destination);

    incrementMetric('model.publish.success', { route: ROUTE });
    recordTiming('model.publish.latency', Date.now() - startTime, { route: ROUTE });

    const record = { destination: destination.id, publishedName: name, publishedAt: new Date().toISOString(), publishedBy: USER.name };
    publishedFor(data.demoId)[model.id] = record;
    return {
      success: true,
      publishId,
      modelId: model.id,
      modelName: model.name,
      destination: destination.label,
      publishedName: name,
      module: pkg.module,
      runtime: pkg.runtime,
      status: 'Published successfully',
      publishedAt: record.publishedAt,
    };
  } catch (error) {
    error.publishId = publishId;
    if (error.name === 'ValidationError') throw error;

    const duration = Date.now() - startTime;
    incrementMetric('model.publish.failure', { route: ROUTE, errorClass: error.name });
    recordTiming('model.publish.latency', duration, { route: ROUTE, error: 'true' });

    logger.error('Model publish failed', {
      publishId, requestId, modelId: model.id, scoreCodeType: model.scoreCodeType, destination: destination.id, error: error.message, errorClass: error.name, durationMs: duration, service: SERVICE,
    });

    if (data.alertsSuppressed) throw error;

    Sentry.captureException(error, {
      tags: { route: ROUTE, service: SERVICE, source: 'sas-model-manager-publish', alert_path: 'instant' },
      extra: { publishId, modelId: model.id, scoreCodeType: model.scoreCodeType, destination: destination.id },
    });

    createSessionAndAlert({
      issueTitle: `${error.name}: ${error.message}`,
      issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/?project=${process.env.SENTRY_PROJECT_ID || ''}&query=is%3Aunresolved`,
      culprit: 'app/services/verticals/4c0bd211.js \u2014 buildPublishPackage',
      errorType: error.name || 'Error',
      errorValue: error.message,
      customer: '4c0bd211',
      devinUserId: data.devinUserId,
      devinEmail: data.devinEmail,
      devinOrgId: data.devinOrgId,
      slackMemberIdFallback: SLACK_MEMBER_ID,
      service: SERVICE,
      verticalLabel: 'SAS Model Manager \u2014 Publish champion model',
      skipVulnerablePr: true,
      tags: [
        { key: 'route', value: ROUTE },
        { key: 'service', value: SERVICE },
        { key: 'project', value: PROJECTS[model.projectId].name },
        { key: 'score_code_type', value: model.scoreCodeType },
        { key: 'destination', value: destination.id },
      ],
      extra: { publishId, modelId: model.id, modelName: model.name, scoreCodeType: model.scoreCodeType, destination: destination.label },
      level: 'error',
      platform: 'node',
      firstSeen: '',
      lastSeen: new Date().toISOString(),
      count: '',
      shortId: '',
      project: 'event-driven-devin',
      release: process.env.SENTRY_RELEASE || `${SERVICE}@2026.11`,
      environment: process.env.DD_ENV || 'prod',
      triggeredRule: '',
    }).catch((err) => {
      logger.error('Failed to trigger Devin session from SAS Model Manager publish error', { error: err.message });
    });

    throw error;
  }
}

module.exports = {
  publishModel,
  buildPublishPackage,
  getWorkspace,
  getModel,
  resetPublishing,
  MODELS,
  PROJECTS,
  DESTINATIONS,
  SCORE_CODE_PACKAGING,
  USER,
};
