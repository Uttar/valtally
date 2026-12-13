import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { createBankMock } from '../../scripts/bank-mock-api.js';

test('a browser package can filter history and suggest a comment without posting or replacing a draft', async ({
  page,
}) => {
  const mock = createBankMock('unconnected');
  const app = await readFile(
    new URL('../../../../examples/plugins/journal-shortcuts/app.js', import.meta.url),
    'utf8',
  );
  let enabled = true;
  const writes: string[] = [];
  await page.clock.install();
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') writes.push(url.pathname);
    if (url.pathname === '/api/v1/plugins')
      return route.fulfill({
        json: {
          plugins: [
            {
              id: 'journal-shortcuts',
              source: 'local',
              name: 'Journal shortcuts',
              description: '',
              version: '1.0.0',
              enabled,
              available: true,
              preference_version: 1,
              requires_pro: false,
              access_reason: null,
              app_url: '/api/v1/plugins/journal-shortcuts/app.js',
              surfaces: ['journal', 'entry'],
            },
          ],
        },
      });
    if (url.pathname === '/api/v1/plugins/journal-shortcuts/app.js')
      return route.fulfill({ contentType: 'text/javascript', body: app });
    const reply = mock.request(
      request.method(),
      url,
      (request.postDataJSON() as Record<string, unknown> | null) ?? {},
    );
    return route.fulfill({
      status: reply.status,
      json: reply.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  await page.goto('/?view=journal&locale=en');
  const journal = page.locator('[data-plugin-surface="journal"]');
  await journal.getByRole('button', { name: 'Rent' }).click();
  await expect(page.getByLabel('Search history', { exact: true })).toHaveValue('Rent');
  await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
  const entry = page.locator('[data-plugin-surface="entry"]');
  await entry.getByRole('button', { name: 'Add “Groceries”' }).click();
  const comment = page.getByRole('dialog').getByLabel('Comment', { exact: true });
  await expect(comment).toHaveValue('Groceries');
  await comment.fill('My own comment');
  await expect(entry.getByRole('button')).toHaveCount(0);
  enabled = false;
  const refreshed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/v1/plugins',
  );
  await page.clock.runFor(15001);
  await refreshed;
  await expect(entry).toHaveCount(0);
  await expect(journal).toHaveCount(0);
  await expect(comment).toHaveValue('My own comment');
  expect(writes).toEqual([]);
});
