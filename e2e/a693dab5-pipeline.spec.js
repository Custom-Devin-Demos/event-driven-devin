const { test, expect } = require('@playwright/test');

test('a late deep link response does not replace the selected pipeline run', async ({ page, request }) => {
  const response = await request.get('/api/a693dab5/runs');
  const { runs } = await response.json();
  const linkedRun = runs.find((run) => run.status === 'failed');
  const selectedRun = runs.find((run) => run.status === 'succeeded');

  await page.addInitScript(({ run }) => {
    const fetch = window.fetch.bind(window);
    window.fetch = (url, ...args) => {
      if (url !== '/api/a693dab5/runs/' + run.runId) return fetch(url, ...args);
      return new Promise((resolve) => {
        window.finishLinkedRun = async () => {
          resolve({ ok: true, json: () => Promise.resolve({ run }) });
          await new Promise((done) => requestAnimationFrame(done));
        };
      });
    };
  }, { run: linkedRun });

  await page.goto('/fleet-health?run=' + linkedRun.runId);
  await page.getByRole('button', { name: selectedRun.runId, exact: true }).click();
  await page.evaluate(() => window.finishLinkedRun());

  await expect(page.locator('#run-evidence')).toContainText(selectedRun.runId);
  expect(new URL(page.url()).searchParams.get('run')).toBe(selectedRun.runId);
});
