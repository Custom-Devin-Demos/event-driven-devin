const { seed } = require('../scripts/seed-8ec31d7a-jira');

const spec = '# Build Port Day Planner in My Royal Cruise\n\n## Scope\n\nBuild a synthetic port preview.';

test('reuses the exact story from a later search page without creating or changing it', async () => {
  const request = jest.fn()
    .mockResolvedValueOnce({ issues: [{ key: 'RCCL-11', fields: { summary: 'Port Day Planner follow-up' } }], nextPageToken: 'next' })
    .mockResolvedValueOnce({ issues: [{ key: 'RCCL-12', fields: { summary: 'Build Port Day Planner in My Royal Cruise' } }] });
  await expect(seed(request, spec)).resolves.toEqual({ key: 'RCCL-12', created: false });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('/search/jql', 'POST', expect.objectContaining({ nextPageToken: 'next' }));
});

test('creates one staged Story scoped to RCCL, without an assignee or trigger label', async () => {
  const request = jest.fn()
    .mockResolvedValueOnce({ issues: [] })
    .mockResolvedValueOnce({ accountId: 'demo-account' })
    .mockResolvedValueOnce({ key: 'RCCL-12' });
  await expect(seed(request, spec)).resolves.toEqual({ key: 'RCCL-12', created: true });
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith('/issue', 'POST', {
    fields: {
      project: { key: 'RCCL' }, issuetype: { id: '13963' }, reporter: { id: 'demo-account' },
      summary: 'Build Port Day Planner in My Royal Cruise', labels: ['rccl-greenfield'],
      description: {
        type: 'doc', version: 1,
        content: [
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Scope' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Build a synthetic port preview.' }] },
        ],
      },
    },
  });
});
