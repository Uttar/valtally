import { expect, test } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';

test('creates draft tags from the mobile bank review picker and sends them only on confirmation', async ({
  page,
}) => {
  const mock = createBankMock();
  const url = (path: string) => new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/${path}`);
  mock.request('PUT', url(`bank-accounts/${mockId(6)}/settings`), {
    account_id: mockId(7),
    sync_interval_hours: 24,
    expected_version: 1,
  });
  mock.request('POST', url('bank-history'));
  mock.request('POST', url(`bank-history/${mockId(1000)}/fetch`), { page: 0 });
  mock.request('POST', url(`bank-history/${mockId(1000)}/fetch`), { page: 1 });
  let submissions = 0;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const requestUrl = new URL(request.url());
    const body = (request.postDataJSON() as Record<string, unknown> | null) ?? {};
    if (requestUrl.pathname.endsWith('/apply')) {
      submissions++;
      expect(body['decisions']).toEqual([
        {
          row_id: mockId(102),
          kind: 'expense',
          category_id: mockId(9),
          tag_ids: [mockId(11)],
          tags: ['Synthetic new tag'],
        },
      ]);
    }
    const reply = mock.request(
      request.method(),
      requestUrl,
      body,
      request.headers()['idempotency-key'],
    );
    await route.fulfill({
      status: reply.status,
      json: reply.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=journal&review=bank&locale=en');
  const row = page
    .locator('article[data-selected]')
    .filter({ has: page.getByText('Synthetic purchase 3', { exact: true }) });
  await row.getByRole('checkbox').check();
  const input = page.getByRole('combobox', { name: 'Tags for selected imports', exact: true });
  await input.fill('Synthetic new tag');
  await expect(
    page.getByRole('option', { name: 'Create “Synthetic new tag”', exact: true }),
  ).toBeVisible();
  await input.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Remove tag Synthetic new tag', exact: true }),
  ).toBeVisible();
  await input.fill('Synthetic new tag');
  await expect(
    page.getByRole('option', { name: 'Create “Synthetic new tag”', exact: true }),
  ).toHaveCount(0);
  await input.press('Escape');
  await page.getByRole('button', { name: 'Remove tag Synthetic new tag', exact: true }).click();
  await input.fill('Synthetic new tag');
  await page.getByRole('option', { name: 'Create “Synthetic new tag”', exact: true }).click();
  await input.fill('Synthetic shared tag');
  await page.getByRole('option', { name: 'Synthetic shared tag', exact: true }).click();
  await input.press('Escape');
  expect(submissions).toBe(0);
  await page.getByRole('button', { name: 'Apply tags', exact: true }).click();
  await row.getByRole('combobox', { name: 'Category', exact: true }).click();
  await page.getByRole('option', { name: 'Everyday spending', exact: true }).click();
  await page.getByRole('checkbox', { name: /^I checked the selected transactions/ }).check();
  await page.getByRole('button', { name: 'Confirm selected transactions', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '1 created, 0 linked, 0 excluded' }),
  ).toBeVisible();
  expect(submissions).toBe(1);
});
