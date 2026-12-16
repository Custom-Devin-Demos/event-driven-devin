// Health100 demo replica — synthetic health plan + pharmacy journeys that mirror the page and API names in
// Quantum Metric's `health` demo subscription (docs/e3b71c5a-qm.md). Synthetic data only; not connected to
// CVS Health or Health100 production systems.
module.exports = {
  label: 'Health100 demo replica',
  triggerMode: 'api',
  githubOrg: 'COG-GTM',
  aliases: ['health100'],
};
