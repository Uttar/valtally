import { expect, test } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';

test('rejects the whole selection including hidden operations without categories or journal changes', async ({
  page,
}) => {
  const mock = createBankMock();
  const url = (route: string) =>
    new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/${route}`);
  mock.request('PUT', url(`bank-accounts/${mockId(6)}/settings`), {
    account_id: mockId(7),
    sync_interval_hours: 24,
    expected_version: 1,
  });
  mock.request('POST', url('bank-history'));
  const history = mockId(1000);
  mock.request('POST', url(`bank-history/${history}/fetch`), { page: 0 });
  mock.request('POST', url(`bank-history/${history}/fetch`), { page: 1 });
  let submissions = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const requestUrl = new URL(request.url());
    const body = (request.postDataJSON() as Record<string, unknown> | null) ?? {};
    if (requestUrl.pathname.endsWith('/apply')) {
      submissions++;
      expect(body).toEqual({
        account_id: mockId(7),
        ledger_version: '0',
        reviewed: true,
        opening: 'unchanged',
        decisions: [
          { row_id: mockId(102), kind: 'skip' },
          { row_id: mockId(105), kind: 'skip' },
        ],
      });
    }
    const reply = mock.request(
      request.method(),
      requestUrl,
      body,
      request.headers()['idempotency-key'],
    );
    await route.fulfill({
      status: reply.status,
      headers: { etag: '"synthetic-v1"' },
      json: reply.body,
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=journal&review=bank&locale=en');
  const confirm = page.getByRole('button', { name: 'Confirm selected transactions', exact: true });
  await expect(confirm).toBeDisabled();
  const row = (text: string) =>
    page.locator('article[data-selected]').filter({ has: page.getByText(text, { exact: true }) });
  await row('Synthetic purchase 3').getByRole('checkbox').check();
  await row('Synthetic salary').getByRole('checkbox').check();
  await page.getByLabel('Search descriptions on this page', { exact: true }).fill('salary');
  await expect(row('Synthetic purchase 3')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Confirm selected transactions', exact: true }),
  ).toBeDisabled();
  await page.locator(`[data-choice-summary="bank-${mockId(1000)}-batch-action"]`).click();
  await page
    .locator(`[data-searchable-select="bank-${mockId(1000)}-batch-action"] [data-option-id="skip"]`)
    .click();
  await confirm.click();
  await expect(
    page.getByRole('status').filter({ hasText: '0 created, 0 linked, 2 excluded' }),
  ).toBeVisible();
  await expect(confirm).toBeDisabled();
  expect(submissions).toBe(1);
  expect(mock.inspect()).toEqual({ runs: 1, decisions: 2, version: 0 });
  expect(mock.request('GET', url(`bank-history/${history}`)).body).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({ id: mockId(102), decision: 'skipped' }),
      expect.objectContaining({ id: mockId(105), decision: 'skipped' }),
      expect.objectContaining({ id: mockId(103), decision: 'unreviewed' }),
    ]),
  });
});
