const fs = require('fs');
const path = require('path');

const PAGE_FILE = path.join(__dirname, '..', '..', 'public', 'verticals', '4f230559', 'index.html');
const SNAPSHOT_PLACEHOLDER = '/*__SNAPSHOT__*/null';

// One programme snapshot per tenant. The Migration Bot refreshes it by PR.
const SNAPSHOTS = {
  nouf: require('./4f230559-snapshot.json'),
};

function getSnapshot(tenant) {
  const key = String(tenant || '').toLowerCase();
  if (!Object.hasOwn(SNAPSHOTS, key)) {
    const error = new Error(`Unknown tenant: ${tenant}`);
    error.status = 404;
    throw error;
  }
  return SNAPSHOTS[key];
}

function renderPage(tenant) {
  const json = JSON.stringify(getSnapshot(tenant)).replace(/</g, '\\u003c');
  return fs.readFileSync(PAGE_FILE, 'utf8').replace(SNAPSHOT_PLACEHOLDER, () => json);
}

module.exports = { SNAPSHOTS, getSnapshot, renderPage };
