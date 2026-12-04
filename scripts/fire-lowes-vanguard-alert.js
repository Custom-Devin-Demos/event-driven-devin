#!/usr/bin/env node
/**
 * Fire a synthetic Lowe's Grafana alert through the mock Vanguard router.
 *
 *   node scripts/fire-lowes-vanguard-alert.js --scenario cart-500s-after-deploy --target both
 *   node scripts/fire-lowes-vanguard-alert.js --all --target webhook
 *   node scripts/fire-lowes-vanguard-alert.js --scenario search-degraded --dry-run
 *
 * LOWES_DEMO_DRY_RUN=true has the same effect as --dry-run.
 * Targets read their configuration from the environment only:
 *   teams    VANGUARD_TEAMS_WEBHOOK_URL
 *   webhook  VANGUARD_DEVIN_WEBHOOK_URL + VANGUARD_DEVIN_WEBHOOK_SECRET
 */
const {
  SCENARIOS, buildGrafanaAlert, buildVanguardEvent, buildVanguardTeamsCard, routeThroughVanguard,
} = require('../app/services/verticals/a4c19e72-vanguard');

const TARGET_CHOICES = { teams: ['teams'], webhook: ['webhook'], both: ['teams', 'webhook'] };

function usage() {
  return [
    'Usage: fire-lowes-vanguard-alert [--scenario <name> | --all] [--target teams|webhook|both] [--env <env>] [--dry-run] [--print teams] [--list]',
    '',
    'Scenarios:',
    ...Object.entries(SCENARIOS).map(([name, s]) => `  ${name.padEnd(26)} ${s.severity.padEnd(9)} ${s.alertname}`),
  ].join('\n');
}

function parseArgs(argv) {
  const opts = { scenario: 'cart-500s-after-deploy', target: 'both', env: 'prod', dryRun: false, all: false, list: false, help: false, print: 'webhook' };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split(/=(.*)/s);
    const value = () => {
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined || v === '' || v.startsWith('-')) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === '--scenario' || flag === '-s') opts.scenario = value();
    else if (flag === '--target' || flag === '-t') opts.target = value();
    else if (flag === '--env') opts.env = value();
    else if (flag === '--print') opts.print = value();
    else if (flag === '--dry-run') opts.dryRun = true;
    else if (flag === '--all') opts.all = true;
    else if (flag === '--list') opts.list = true;
    else if (flag === '--help' || flag === '-h') opts.help = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!TARGET_CHOICES[opts.target]) throw new Error(`--target must be one of: ${Object.keys(TARGET_CHOICES).join(', ')}`);
  if (!['webhook', 'teams'].includes(opts.print)) throw new Error('--print must be webhook or teams');
  if (!opts.all && !SCENARIOS[opts.scenario]) throw new Error(`Unknown scenario "${opts.scenario}". Choose one of: ${Object.keys(SCENARIOS).join(', ')}`);
  return opts;
}

async function main(argv = process.argv.slice(2), out = console) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    out.error(`${error.message}\n\n${usage()}`);
    return 2;
  }
  if (opts.help || opts.list) {
    out.log(usage());
    return 0;
  }
  const names = opts.all ? Object.keys(SCENARIOS) : [opts.scenario];
  const targets = TARGET_CHOICES[opts.target];
  const dryRun = opts.dryRun || process.env.LOWES_DEMO_DRY_RUN === 'true';
  let failed = false;
  for (const name of names) {
    const alert = buildGrafanaAlert(name, { env: opts.env });
    if (dryRun) {
      const event = buildVanguardEvent(alert);
      out.log(JSON.stringify(opts.print === 'teams' ? buildVanguardTeamsCard(event) : event, null, 2));
      continue;
    }
    const { eventId, idempotencyKey, results } = await routeThroughVanguard(alert, { targets });
    for (const target of targets) {
      const r = results[target];
      if (r.sent) out.log(`${name} -> ${target}: sent (HTTP ${r.status}) event=${eventId} idempotency-key=${idempotencyKey}`);
      else {
        failed = true;
        out.error(`${name} -> ${target}: not sent (${r.reason || r.error})`);
      }
    }
  }
  return failed ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}

module.exports = { main, parseArgs };
