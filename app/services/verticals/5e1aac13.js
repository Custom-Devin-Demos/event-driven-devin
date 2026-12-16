const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');
const { createSessionAndAlert } = require('../devin-session');
const { runWithAlertDestination } = require('../alert-destination');

const SERVICE = '5e1aac13-api';
const ROUTE = '/api/5e1aac13/runs';
const RELEASE = '2026.12.3';
const PREVIOUS_RELEASE = '2026.12.2';
const REGISTRY = 'acrconnectprod.azurecr.io';

/**
 * Release pipelines (Azure Pipelines YAML, multi-stage). Each production
 * environment is an AKS cluster; its app settings are rendered into the
 * deployment manifest, and settings that hold secrets are Key Vault
 * references resolved by the pipeline's workload identity at deploy time.
 */
const PIPELINES = {
  'connect-ota-api': {
    id: 'connect-ota-api',
    name: 'connect-ota-api',
    description: 'Over-the-air software campaigns for connected trucks',
    repo: 'connect-platform/connect-ota-api',
    branch: 'main',
    commit: 'a91f3c2',
    commitMessage: 'OTA scheduler: retry ECU flash after weak-cellular drop',
    author: 'K. Osei',
    tests: 1284,
    lastRun: { number: '2026.12.2.4', result: 'succeeded', finished: 'Dec 2' },
    environments: [
      {
        id: 'stg-wus2',
        name: 'Staging',
        region: 'West US 2',
        cluster: 'aks-connect-stg-wus2',
        fleet: 'Synthetic test fleet',
        settings: {
          'ServiceBus__ConnectionString': '@Microsoft.KeyVault(SecretUri=https://kv-connect-stg-wus2.vault.azure.net/secrets/ota-servicebus-conn/)',
          'Campaigns__SigningKey': '@Microsoft.KeyVault(SecretUri=https://kv-connect-stg-wus2.vault.azure.net/secrets/ota-signing-key/)',
          'Campaigns__MaxConcurrentFlashes': '200',
        },
      },
      {
        id: 'prod-wus2',
        name: 'Production · North America',
        region: 'West US 2',
        cluster: 'aks-connect-prod-wus2',
        fleet: 'NA fleet',
        trucks: 186420,
        settings: {
          'ServiceBus__ConnectionString': '@Microsoft.KeyVault(SecretUri=https://kv-connect-prod-wus2.vault.azure.net/secrets/ota-servicebus-conn/)',
          'Campaigns__SigningKey': '@Microsoft.KeyVault(SecretUri=https://kv-connect-prod-wus2.vault.azure.net/secrets/ota-signing-key/)',
          'Campaigns__MaxConcurrentFlashes': '4000',
        },
      },
      {
        id: 'prod-weu',
        name: 'Production · Europe',
        region: 'West Europe',
        cluster: 'aks-connect-prod-weu',
        fleet: 'EU fleet',
        trucks: 92310,
        // infra-config@2026.12.08: OTA secrets moved to the dedicated EU vault.
        settings: {
          'ServiceBus__ConnectionString': '@Microsoft.KeyVault(VaultName=kv-connect-ota-weu;SecretName=ota-servicebus-conn)',
          'Campaigns__SigningKey': '@Microsoft.KeyVault(VaultName=kv-connect-ota-weu;SecretName=ota-signing-key)',
          'Campaigns__MaxConcurrentFlashes': '2500',
        },
      },
    ],
  },
  'connect-remote-diagnostics': {
    id: 'connect-remote-diagnostics',
    name: 'connect-remote-diagnostics',
    description: 'Fault-code streaming and remote diagnostics for dealers',
    repo: 'connect-platform/connect-remote-diagnostics',
    branch: 'main',
    commit: '4d7be10',
    commitMessage: 'Map new aftertreatment fault codes to dealer guidance',
    author: 'R. Lindqvist',
    tests: 932,
    lastRun: { number: '2026.12.2.2', result: 'succeeded', finished: 'Dec 3' },
    environments: [
      {
        id: 'stg-wus2',
        name: 'Staging',
        region: 'West US 2',
        cluster: 'aks-connect-stg-wus2',
        fleet: 'Synthetic test fleet',
        settings: {
          'EventHub__ConnectionString': '@Microsoft.KeyVault(SecretUri=https://kv-connect-stg-wus2.vault.azure.net/secrets/diag-eventhub-conn/)',
          'Diagnostics__RetentionDays': '30',
        },
      },
      {
        id: 'prod-wus2',
        name: 'Production · North America',
        region: 'West US 2',
        cluster: 'aks-connect-prod-wus2',
        fleet: 'NA fleet',
        trucks: 186420,
        settings: {
          'EventHub__ConnectionString': '@Microsoft.KeyVault(SecretUri=https://kv-connect-prod-wus2.vault.azure.net/secrets/diag-eventhub-conn/)',
          'Diagnostics__RetentionDays': '400',
        },
      },
      {
        id: 'prod-weu',
        name: 'Production · Europe',
        region: 'West Europe',
        cluster: 'aks-connect-prod-weu',
        fleet: 'EU fleet',
        trucks: 92310,
        settings: {
          'EventHub__ConnectionString': '@Microsoft.KeyVault(SecretUri=https://kv-connect-prod-weu.vault.azure.net/secrets/diag-eventhub-conn/2f9c41d07a4e4b5c9e2a7d1b0c3f6e8a)',
          'Diagnostics__RetentionDays': '400',
        },
      },
    ],
  },
};

const KEY_VAULT_REFERENCE = /^@Microsoft\.KeyVault\(SecretUri=https:\/\/([a-z0-9-]+)\.vault\.azure\.net\/secrets\/([A-Za-z0-9-]+)\/?([0-9a-f]{32})?\)$/;

function invalid(message, field) {
  const error = new Error(message);
  error.code = 'INVALID_REQUEST';
  error.field = field;
  return error;
}

function normalizeRequest(body = {}) {
  const pipelineId = typeof body.pipelineId === 'string' ? body.pipelineId.trim() : '';
  if (!Object.prototype.hasOwnProperty.call(PIPELINES, pipelineId)) throw invalid('Choose a pipeline to run.', 'pipelineId');
  return { pipelineId };
}

function parseKeyVaultReference(value) {
  const match = KEY_VAULT_REFERENCE.exec(value);
  if (!match) return undefined;
  return { vault: match[1], secret: match[2], version: match[3] || 'latest' };
}

function isKeyVaultReference(value) {
  return typeof value === 'string' && value.startsWith('@Microsoft.KeyVault(');
}

function resolveSecretSettings(environment) {
  const resolved = [];
  for (const [key, value] of Object.entries(environment.settings)) {
    if (!isKeyVaultReference(value)) continue;
    const { vault, secret, version } = parseKeyVaultReference(value);
    resolved.push({ key, vault, secret, version });
  }
  return resolved;
}

function shortDigest(seed) {
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12);
}

function deployEnvironment(pipeline, environment, image) {
  const secrets = resolveSecretSettings(environment);
  return {
    id: `deploy-${environment.id}`,
    kind: 'deploy',
    name: `Deploy ${environment.name}`,
    environment: environment.id,
    region: environment.region,
    cluster: environment.cluster,
    fleet: environment.fleet,
    trucks: environment.trucks || null,
    result: 'succeeded',
    detail: `${environment.cluster} · ${secrets.length} Key Vault ${secrets.length === 1 ? 'secret' : 'secrets'}`,
    image,
    secrets,
  };
}

function buildStages(pipeline, runNumber) {
  const image = `${REGISTRY}/${pipeline.id}:${runNumber}`;
  return [
    { id: 'build', kind: 'build', name: 'Build', result: 'succeeded', detail: `dotnet publish · ${pipeline.commit}` },
    { id: 'test', kind: 'test', name: 'Unit & integration tests', result: 'succeeded', detail: `${pipeline.tests.toLocaleString('en-US')} passed · 0 failed` },
    { id: 'push', kind: 'push', name: 'Push image to ACR', result: 'succeeded', detail: `${pipeline.id}:${runNumber} · sha256:${shortDigest(image)}` },
  ];
}

function listPipelines() {
  return {
    release: RELEASE,
    previousRelease: PREVIOUS_RELEASE,
    pipelines: Object.values(PIPELINES).map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      repo: p.repo,
      branch: p.branch,
      commit: p.commit,
      commitMessage: p.commitMessage,
      author: p.author,
      lastRun: p.lastRun,
      stages: [
        { id: 'build', name: 'Build' },
        { id: 'test', name: 'Unit & integration tests' },
        { id: 'push', name: 'Push image to ACR' },
        ...p.environments.map((e) => ({
          id: `deploy-${e.id}`,
          name: `Deploy ${e.name}`,
          region: e.region,
          cluster: e.cluster,
          fleet: e.fleet,
          trucks: e.trucks || null,
        })),
      ],
    })),
  };
}

const PROMPT_APPENDIX = 'Release Center (/release-center) runs Azure Pipelines for connected-vehicle services: Run pipeline builds connect-ota-api, '
  + 'pushes the image to ACR, then deploys to AKS Staging, Production \u00b7 North America and Production \u00b7 Europe, resolving each environment\'s '
  + 'Key Vault-referenced app settings at deploy time. Release 2026.12.3 fails at Production \u00b7 Europe (aks-connect-prod-weu) with HTTP 500 after '
  + 'North America deploys, so the EU fleet stays on 2026.12.2; connect-remote-diagnostics deploys to all three environments.\n\n'
  + 'Work in the terminal first, step by step: (1) Reproduce: start the app with no alert webhooks '
  + '(`env -i PATH="$PATH" HOME="$HOME" PORT=3000 npm start`), then `curl -s -X POST localhost:3000/api/5e1aac13/runs '
  + '-H \'Content-Type: application/json\' -d \'{"pipelineId":"connect-ota-api"}\' | jq` and show the 500 with completedStages and failedStage. '
  + '(2) Prove the cause: write a short node script that prints, for every environment of both pipelines, each app setting, its vault and whether '
  + 'the reference resolves; it should show only Production \u00b7 Europe failing. '
  + '(3) Fix test-first: add a regression test, run it and show it failing, fix the code, show it passing, then run `npm test`. '
  + '(4) Re-run the step 1 curl and show all six stages succeeding, and run connect-remote-diagnostics to show it is unchanged. '
  + '(5) Record the verification as a screen recording that shows the terminal, not just the browser: open a terminal window on the desktop '
  + 'next to the browser and, on camera, run `git diff --stat`, the new regression test, `npm test` and the step 1 curl for both pipelines, '
  + 'pausing on each result. Then switch to /release-center in the browser, run connect-ota-api and pause on its job log through '
  + 'the Production \u00b7 Europe stage, then run connect-remote-diagnostics. Take a screenshot of each pipeline.\n\n'
  + 'Open a PR whose description lists each connect-ota-api deploy stage after the fix with its cluster and the Key Vault each secret resolves from, '
  + 'and includes the before and after terminal output and the recording. Reply in the alert thread with findings and the PR link. Do not deploy or merge.';

/** Teams alert for the Devin automation; the responder owns the session and thread updates. */
function dispatchAlert(error, { pipeline, runNumber, environment, identity = {} }) {
  const where = environment ? ` at Deploy ${environment.name} (${environment.cluster})` : '';
  const errorValue = [
    `Pipeline ${pipeline.id} run ${runNumber} failed${where}.`,
    error.message, ...(error.stack || '').split('\n').slice(1, 4),
  ].join('\n');
  logger.info('Invoking createSessionAndAlert', { service: SERVICE, runNumber, alertDestination: 'teams' });
  runWithAlertDestination('teams', () => createSessionAndAlert({
    issueTitle: `${error.name}: ${error.message}`,
    issueUrl: `https://${process.env.SENTRY_ORG_SLUG || 'sentry-org'}.sentry.io/issues/`,
    culprit: 'app/services/verticals/5e1aac13.js \u2014 runPipeline',
    errorType: error.name, errorValue,
    devinUserId: identity.devinUserId, devinOrgId: identity.devinOrgId, devinEmail: identity.devinEmail,
    service: SERVICE, verticalLabel: 'Release Center',
    promptAppendix: PROMPT_APPENDIX, skipVulnerablePr: true,
    tags: [{ key: 'service', value: SERVICE }, { key: 'route', value: ROUTE }, { key: 'pipeline', value: pipeline.id }],
    extra: { pipelineId: pipeline.id, runNumber, environment: environment && environment.id, cluster: environment && environment.cluster },
    level: 'error', platform: 'node',
    firstSeen: '', lastSeen: new Date().toISOString(), count: '', shortId: '',
    project: 'event-driven-devin', release: process.env.SENTRY_RELEASE || `5e1aac13@${RELEASE}`,
    environment: process.env.DD_ENV || 'prod', triggeredRule: '',
  })).catch(err => logger.error('Session dispatch failed', { service: SERVICE, error: err.message }));
}

async function runPipeline(body = {}) {
  const started = Date.now();
  const request = normalizeRequest(body);
  const pipeline = PIPELINES[request.pipelineId];
  const runNumber = `${RELEASE}.${crypto.randomInt(5, 10)}`;
  const tags = [`route:${ROUTE}`, `pipeline:${pipeline.id}`];
  const stages = buildStages(pipeline, runNumber);
  const image = `${pipeline.id}:${runNumber}`;
  let current = null;
  try {
    for (const environment of pipeline.environments) {
      current = environment;
      stages.push(deployEnvironment(pipeline, environment, image));
    }
    incrementMetric('5e1aac13.run.success', tags);
    logger.info('Pipeline run succeeded', { route: ROUTE, pipelineId: pipeline.id, runNumber });
    return {
      success: true,
      runId: `RUN-${crypto.randomInt(100000, 1000000)}`,
      runNumber,
      pipelineId: pipeline.id,
      result: 'succeeded',
      stages,
      finishedAt: new Date().toISOString(),
    };
  } catch (error) {
    error.completedStages = stages;
    error.failedStage = current && {
      id: `deploy-${current.id}`,
      name: `Deploy ${current.name}`,
      cluster: current.cluster,
      region: current.region,
      fleet: current.fleet,
    };
    error.runNumber = runNumber;
    incrementMetric('5e1aac13.run.error', tags);
    logger.error('Pipeline run failed', { route: ROUTE, pipelineId: pipeline.id, runNumber, environment: current && current.id, error: error.message });
    Sentry.captureException(error, {
      tags: { service: SERVICE, route: ROUTE, alert_path: 'instant' },
      extra: { pipelineId: pipeline.id, runNumber, environment: current && current.id, cluster: current && current.cluster },
    });
    dispatchAlert(error, { pipeline, runNumber, environment: current, identity: body });
    throw error;
  } finally {
    recordTiming('5e1aac13.run.duration', Date.now() - started, tags);
  }
}

module.exports = { runPipeline, listPipelines, parseKeyVaultReference, PIPELINES };
