const logger = require('../../telemetry/logger');
const { incrementMetric } = require('../../telemetry/datadog');
const recording = require('./tickerplant-tape.json');

const ROUTE = '/api/oncall/tickerplant/replay';

/**
 * Replay of the recorded 2026-12-17 market-open feed (channel 1) as the ticker
 * plant handled it. The ticker plant itself lives in COG-GTM/demo-bloomberg;
 * tickerplant-tape.json is the output of its `make replay TAPE=data/open_tape.csv`
 * on main, one row per feed message with whether the plant applied it. Nothing
 * is computed here, so there is no defect to find or fix in this repository.
 */
function replayMarketOpen() {
  const { result } = recording;
  incrementMetric('tickerplant.replay', { route: ROUTE });
  logger.warn('Ticker plant market-open replay: stale Treasury quotes', {
    service: 'ticker-plant', route: ROUTE, channel: recording.channel, ...result, quotes: undefined,
  });
  return { success: true, ...recording };
}

module.exports = { ROUTE, replayMarketOpen };
