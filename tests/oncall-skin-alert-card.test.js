/* global afterEach, beforeEach, describe, expect, jest, test */

jest.mock('../app/services/slack', () => ({
  ownerRotation: jest.requireActual('../app/services/slack').ownerRotation,
  postMessage: jest.fn().mockResolvedValue('1700000000.000100'),
  postThreadReply: jest.fn().mockResolvedValue('1700000000.000200'),
  lookupSlackUserByEmail: jest.fn().mockResolvedValue(null),
  findChannelByNameFragment: jest.fn().mockResolvedValue(null),
  joinChannel: jest.fn().mockResolvedValue(undefined),
  postPersonaMessage: jest.fn().mockResolvedValue(undefined),
  inviteToChannel: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../app/services/devin-api', () => ({
  createDevinSession: jest.fn().mockResolvedValue({ sessionId: 's', url: 'https://app.devin.ai/sessions/s' }),
}));

jest.mock('../app/services/sonar-pr-trigger', () => ({
  scheduleVulnerablePR: jest.fn(),
}));

const { postMessage } = require('../app/services/slack');
const { getOncallSkin } = require('../config/oncall-skins');

process.env.SLACK_ONCALL_BOT_TOKEN = 'xoxb-test';
process.env.SLACK_ONCALL_ALERTS_CHANNEL_ID = 'C0TEST';

const { postOncallAlert, ALERT_SCENARIOS } = require('../app/services/oncall');

const NOW = new Date('2026-10-02T12:00:00.000Z');

async function postCard(skin) {
  await postOncallAlert(skin.vertical, { skin, runRef: 'run-test' });
  const [, , text, blocks] = postMessage.mock.calls[postMessage.mock.calls.length - 1];
  return { text, blocks: JSON.stringify(blocks) };
}

describe('per-skin alertCard overrides on the #oncall-alerts card', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    jest.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('fe4f39ba posts vaccine-ordering wording with no banking copy', async () => {
    const skin = getOncallSkin('fe4f39ba');
    const { text, blocks } = await postCard(skin);

    expect(text).toContain(':rotating_light: *[Triggered] Vaccine order submissions failing (504)*');
    expect(text).toContain('*Service:* vaccine-ordering-api (GSK)');
    expect(text).toContain('*Endpoint:* POST /api/oncall/vaccines/order');
    expect(text).toContain('*Owner:* hcp-ordering-oncall');
    expect(text).toContain('Release: hcp-ordering-web@1.0.4');
    expect(text).toContain('/oncall/c/fe4f39ba');
    expect(blocks).toContain('[Triggered] Vaccine order submissions failing (504)');
    expect(blocks).toContain('Service: `vaccine-ordering-api`');
    for (const out of [text, blocks]) {
      expect(out).not.toMatch(/banking|apex|transfer|payments-oncall|checkout-api/i);
    }
  });

  test('fe4f39ba alertCard stays metric-shaped and keeps the company out of identifiers', () => {
    const { alertCard } = getOncallSkin('fe4f39ba');
    for (const key of ['service', 'endpointLabel', 'release', 'team', 'metricQuery']) {
      expect(alertCard[key]).not.toMatch(/gsk/i);
    }
    expect(Object.values(alertCard).join(' ')).not.toMatch(/\.js|TypeError|screening|compliance|premium|tier/i);
  });

  test('RCCL checkout posts the regular metric-shaped card to the shared Slack channel', async () => {
    const skin = getOncallSkin('8ec31d7a');
    const { text, blocks } = await postCard(skin);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][1]).toBe('C0TEST');
    expect(text).toContain('*[Triggered] 5xx rate — Cruise Planner add-on checkout*');
    expect(text).toContain('*Endpoint:* POST /api/oncall/cruiseplanner/checkout');
    expect(text).toContain('/oncall/c/8ec31d7a');
    expect(blocks).toContain('http.status_code:500');
    expect(`${text}\n${blocks}`).not.toMatch(/TypeError|\.js:\d+/);
  });

  test('a banking skin without alertCard keeps the vertical card text', async () => {
    const skin = getOncallSkin('cb84fd21');
    expect(skin.alertCard).toBeUndefined();
    const scenario = ALERT_SCENARIOS.banking;
    const { text, blocks } = await postCard(skin);

    const firstSeen = new Date(NOW.getTime() - 5 * 60000).toISOString();
    expect(text).toBe([
      `:rotating_light: *[Triggered] ${scenario.monitor}*`,
      '',
      `*Service:* ${scenario.service} (${skin.company})`,
      `*Affected page:* https://devindemos.com/oncall/c/${skin.slug}`,
      `*Endpoint:* ${scenario.endpoint}`,
      `*Metric value:* ${scenario.metricValue} | *Threshold:* ${scenario.threshold} | *Baseline:* ${scenario.baseline}`,
      `*Monitor query:* \`${scenario.metricQuery}\``,
      '*Owner:* payments-oncall',
      '*Incident Ref:* run-test',
      '',
      `Env: production | Release: ${scenario.release}`,
      `Events: 3 | First: ${firstSeen} | Last: ${NOW.toISOString()}`,
      '',
      'Repo: https://github.com/COG-GTM/event-driven-devin',
    ].join('\n'));
    expect(blocks).toContain(`[Triggered] ${scenario.monitor}`);
    expect(blocks).toContain(`Service: \`${scenario.service}\``);
    expect(blocks).toContain(scenario.release);
  });

  test('PBM scenario card uses Splunk/Dynatrace wording', async () => {
    await postOncallAlert('pbm', { runRef: 'run-pbm', destination: 'slack' });
    const [, , text, blockValues] = postMessage.mock.calls[postMessage.mock.calls.length - 1];
    const blocks = JSON.stringify(blockValues);
    const query = 'index=prod sourcetype=claims service:pbm-claims-api http.status=504 | timechart span=5m count';
    expect(text).toContain('[OPEN Problem] Response time degradation — pbm-claims-api');
    expect(text).toContain('*Splunk search:*');
    expect(text).toContain(query);
    expect(blocks).toContain('Splunk search');
    expect(blocks).toContain(query);
    expect(`${text}\n${blocks}`).not.toMatch(/Datadog|sum:trace|Monitor query|Triggered|View in Datadog/);
    const renderedQuery = text.match(/\*Splunk search:\* `([^`]+)`/)[1];
    expect(renderedQuery).not.toMatch(/Fernway/i);
  });

  test('payer prior-auth card uses Splunk/Dynatrace wording', async () => {
    await postOncallAlert('payer', { runRef: 'run-payer', destination: 'slack' });
    const [, , text, blockValues] = postMessage.mock.calls[postMessage.mock.calls.length - 1];
    const blocks = JSON.stringify(blockValues);
    const query = 'index=prod sourcetype=priorauth service:payer-priorauth-api | timechart span=5m p95(duration_ms)';
    expect(text).toContain('[OPEN Problem] Response time degradation — payer-priorauth-api');
    expect(text).toContain('*Splunk search:*');
    expect(text).toContain(query);
    expect(blocks).toContain('Splunk search');
    expect(blocks).toContain(query);
    expect(`${text}\n${blocks}`).not.toMatch(/Datadog|sum:trace|p95:trace|Monitor query|Triggered|View in Datadog/);
  });

  test('lifesciences sample-order card uses Splunk/Dynatrace wording', async () => {
    await postOncallAlert('lifesciences', { runRef: 'run-lifesciences', destination: 'slack' });
    const [, , text, blockValues] = postMessage.mock.calls[postMessage.mock.calls.length - 1];
    const blocks = JSON.stringify(blockValues);
    const query = 'index=prod sourcetype=samples service:hcp-sample-order-api | timechart span=5m p95(duration_ms)';
    expect(text).toContain('[OPEN Problem] Response time degradation — hcp-sample-order-api');
    expect(text).toContain('*Splunk search:*');
    expect(text).toContain(query);
    expect(blocks).toContain('Splunk search');
    expect(blocks).toContain(query);
    expect(`${text}\n${blocks}`).not.toMatch(/Datadog|sum:trace|p95:trace|Monitor query|Triggered|View in Datadog/);
  });

  test('partial alertCard overrides only the given fields', async () => {
    const base = getOncallSkin('cb84fd21');
    const scenario = ALERT_SCENARIOS.banking;
    const { text } = await postCard({ ...base, alertCard: { service: 'custom-api', team: 'custom-oncall' } });

    expect(text).toContain('*Service:* custom-api (RBC Royal Bank)');
    expect(text).toContain('*Owner:* custom-oncall');
    expect(text).toContain(`*[Triggered] ${scenario.monitor}*`);
    expect(text).toContain(`*Endpoint:* ${scenario.endpoint}`);
    expect(text).toContain(`Release: ${scenario.release}`);
    expect(text).not.toContain('*Symptom:*');
    expect(text).not.toContain('*Impact:*');
  });

  test('d7dd38ef reports insurance claim latency as a p95 metric, not a 5xx rate', async () => {
    const skin = getOncallSkin('d7dd38ef');
    expect(skin.vertical).toBe('insurance');
    const { text, blocks } = await postCard(skin);

    expect(text).toContain('*[Triggered] p95 latency — group benefits claim submissions*');
    expect(text).toContain('*Metric value:* 7.6s | *Threshold:* > 1.5s | *Baseline:* ~350ms (7-day p95)');
    expect(text).toContain('`p95:trace.express.request.duration{service:checkout-api,resource:POST /api/oncall/insurance/claim}`');
    expect(blocks).toContain('7.6s');
    for (const out of [text, blocks]) {
      expect(out).not.toMatch(/5xx|error rate|504 on/i);
    }
    for (const key of ['release', 'team', 'metricQuery']) {
      expect(skin.alertCard[key]).not.toMatch(new RegExp(skin.company, 'i'));
    }
  });

  test('eaf6aa64 (Manulife) reuses the insurance claim latency card with its own release and team', async () => {
    const skin = getOncallSkin('eaf6aa64');
    expect(skin.vertical).toBe('insurance');
    expect(skin.paths).toEqual(['/manulife-claims']);
    const { text } = await postCard(skin);

    expect(text).toContain('*[Triggered] p95 latency — group benefits claim submissions*');
    expect(text).toContain('Release: gb-member-claims@2.14.0');
    expect(text).not.toMatch(/MetLife|mybenefits/i);
    for (const key of ['release', 'team', 'metricQuery']) {
      expect(skin.alertCard[key]).not.toMatch(new RegExp(skin.company, 'i'));
    }
  });

  test('86ba63ab posts its own release and team instead of the generic banking ones', async () => {
    const skin = getOncallSkin('86ba63ab');
    const { text } = await postCard(skin);

    expect(text).toContain('*Endpoint:* POST /api/oncall/banking/transfer');
    expect(text).toContain('Release: savings-online@2026.10.3');
    expect(text).toContain('savings-payments-oncall');
    expect(text).toContain('/oncall/c/86ba63ab');
    expect(text).not.toMatch(/apex/i);
    expect(skin.paths).toEqual(['/ybs']);
    for (const key of ['release', 'team']) {
      expect(skin.alertCard[key]).not.toMatch(/ybs|yorkshire/i);
    }
  });
});
