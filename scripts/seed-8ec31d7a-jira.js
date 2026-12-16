/* global fetch */
const fs = require('node:fs');
const path = require('node:path');

const BASE = 'https://cog-gtm.atlassian.net';
const PROJECT = 'RCCL';
const STORY = '13963';
const SUMMARY = 'Build Port Day Planner in My Royal Cruise';
const LABEL = 'rccl-greenfield';
const SPEC = path.join(__dirname, '../docs/8ec31d7a-port-day-planner.md');

function description(spec) {
  return {
    type: 'doc',
    version: 1,
    content: spec.split('\n').slice(1).filter(line => line.trim()).map(line => {
      if (line.startsWith('## ')) {
        return { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: line.slice(3) }] };
      }
      return { type: 'paragraph', content: [{ type: 'text', text: line }] };
    }),
  };
}

async function seed(request, spec) {
  let nextPageToken;
  do {
    const page = await request('/search/jql', 'POST', {
      jql: `project = ${PROJECT} AND summary ~ '"Port Day Planner"'`,
      fields: ['summary'],
      ...(nextPageToken && { nextPageToken }),
    });
    const match = page.issues.find(issue => issue.fields.summary === SUMMARY);
    if (match) return { key: match.key, created: false };
    nextPageToken = page.nextPageToken;
  } while (nextPageToken);

  const reporter = await request('/myself');
  const result = await request('/issue', 'POST', {
    fields: {
      project: { key: PROJECT },
      issuetype: { id: STORY },
      reporter: { id: reporter.accountId },
      summary: SUMMARY,
      labels: [LABEL],
      description: description(spec),
    },
  });
  return { key: result.key, created: true };
}

async function main() {
  if (!process.env.JIRA_API_TOKEN) throw new Error('Set JIRA_API_TOKEN for cog-gtm.atlassian.net.');
  const user = process.env.JIRA_EMAIL || 'giri@cognition.ai';
  const authorization = `Basic ${Buffer.from(`${user}:${process.env.JIRA_API_TOKEN}`).toString('base64')}`;
  const request = async (route, method = 'GET', body) => {
    const response = await fetch(`${BASE}/rest/api/3${route}`, {
      method,
      headers: { Authorization: authorization, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Jira ${method} ${route} returned HTTP ${response.status}: ${await response.text()}`);
    return response.json();
  };

  const { key, created } = await seed(request, fs.readFileSync(SPEC, 'utf8'));
  console.log(`${created ? 'Created' : 'Reused'} ${BASE}/browse/${key}`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { seed };
