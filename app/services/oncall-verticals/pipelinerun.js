const crypto = require('crypto');
const logger = require('../../telemetry/logger');
const { incrementMetric, recordTiming } = require('../../telemetry/datadog');
const { Sentry } = require('../../telemetry/sentry');

const ROUTE = '/api/oncall/pipelinerun/runs';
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
    commitMessage: 'OTA scheduler: retry MX-13 ECU flash after weak-cellular drop',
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
        fleet: 'Kenworth · Peterbilt',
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
        fleet: 'DAF',
        trucks: 92310,
        // infra-config@2026.12.08: OTA secrets moved to the dedicated EU vault.
        settings: {
          'ServiceBus__ConnectionString': '@Microsoft.KeyVault(VaultName=kv-daf-connect-weu;SecretName=ota-servicebus-conn)',
          'Campaigns__SigningKey': '@Microsoft.KeyVault(VaultName=kv-daf-connect-weu;SecretName=ota-signing-key)',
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
    commitMessage: 'Map new MX-11 aftertreatment fault codes to dealer guidance',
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
        fleet: 'Kenworth · Peterbilt',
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
        fleet: 'DAF',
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
    incrementMetric('pipelinerun.run.success', tags);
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
    incrementMetric('pipelinerun.run.error', tags);
    logger.error('Pipeline run failed', { route: ROUTE, pipelineId: pipeline.id, runNumber, environment: current && current.id, error: error.message });
    Sentry.captureException(error, {
      tags: { vertical: 'pipelinerun', route: ROUTE },
      extra: { pipelineId: pipeline.id, runNumber, environment: current && current.id, cluster: current && current.cluster },
    });
    throw error;
  } finally {
    recordTiming('pipelinerun.run.duration', Date.now() - started, tags);
  }
}

module.exports = { runPipeline, listPipelines, parseKeyVaultReference, PIPELINES };
