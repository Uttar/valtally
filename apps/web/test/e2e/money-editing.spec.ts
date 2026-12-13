import { expect, test, type Page } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';
import type { ListJournal200OperationsItem } from '../../src/api/generated/valtally.js';

async function openAmount(page: Page, locale: 'en' | 'ru' | 'fr') {
  const mock = createBankMock();
  const row: ListJournal200OperationsItem = {
    id: mockId(20),
    revision_id: mockId(120),
    kind: 'expense',
    state: 'posted',
    effective_date: '2026-01-02',
    comment: null,
    tags: [],
    category: { id: mockId(9), name: 'Everyday spending' },
    legs: [
      {
        account_id: mockId(7),
        account_name: 'Everyday · EUR',
        asset: {
          id: mockId(2),
          code: 'EUR',
          kind: 'fiat',
          decimal_places: 2,
          display_precision: 2,
          network: null,
          contract_address: null,
        },
        quantity: '-100000',
      },
    ],
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { etag: '"synthetic-v1"' };
    if (url.pathname.endsWith('/preferences')) {
      return route.fulfill({ json: { ui_locale: locale }, headers });
    }
    if (url.pathname.endsWith('/household')) {
      return route.fulfill({ json: { people: [], fields: [] }, headers });
    }
    if (url.pathname.endsWith('/journal')) {
      return route.fulfill({
        json: { operations: [row], next_cursor: null, summary: [], summary_next_cursor: null },
        headers,
      });
    }
    if (url.pathname.endsWith('/history')) {
      return route.fulfill({
        json: {
          current_revision_id: row.revision_id,
          next_cursor: null,
          revisions: [
            {
              ...row,
              action: 'create',
              revision_number: 1,
              previous_revision_id: null,
              committed_at: '2026-01-02T12:00:00Z',
              category_id: row.category!.id,
              category_name: row.category!.name,
            },
          ],
        },
        headers,
      });
    }
    const response = mock.request(request.method(), url);
    return route.fulfill({ status: response.status, json: response.body, headers });
  });
  await page.goto(`/?locale=${locale}`);
  await page.locator('[data-journal-operation] button[aria-describedby]').click();
  const amount = page.getByRole('dialog').locator('[name=entry-amount]');
  await expect(amount).toBeFocused();
  return amount;
}

for (const [locale, group] of [
  ['en', ','],
  ['ru', '\u00a0'],
  ['fr', '\u202f'],
] as const) {
  test(`money focus preserves selection without marking an existing operation dirty (${locale})`, async ({
    page,
  }) => {
    const amount = await openAmount(page, locale);
    await expect(amount).toHaveValue('100000');
    await expect(amount).toHaveAttribute('autocomplete', 'off');
    await amount.blur();
    await expect(amount).toHaveValue(`100${group}000`);
    await amount.evaluate((node) => {
      const input = node as HTMLInputElement;
      input.setSelectionRange(2, 5, 'backward');
      input.focus();
    });
    await expect(amount).toHaveValue('100000');
    expect(
      await amount.evaluate((node) => {
        const input = node as HTMLInputElement;
        return [input.selectionStart, input.selectionEnd, input.selectionDirection];
      }),
    ).toEqual([2, 4, 'backward']);
    const confirmations: string[] = [];
    page.on('dialog', async (dialog) => {
      confirmations.push(dialog.message());
      await dialog.dismiss();
    });
    const details = {
      en: 'Transaction details',
      ru: 'Подробности операции',
      fr: 'Détails de l’opération',
    }[locale];
    await page.getByRole('dialog').getByRole('button', { name: details, exact: true }).click();
    expect(confirmations).toEqual([]);
  });

  test(`money can append digits after blur and refocus (${locale})`, async ({ page }) => {
    const amount = await openAmount(page, locale);
    await amount.fill('100000');
    await amount.blur();
    await expect(amount).toHaveValue(`100${group}000`);
    await amount.focus();
    await expect(amount).toHaveValue('100000');
    await amount.press('End');
    await amount.pressSequentially('0');
    await expect(amount).toHaveValue('1000000');
    await amount.blur();
    await expect(amount).toHaveValue(`1${group}000${group}000`);
    await expect(amount).toHaveAttribute('aria-invalid', 'false');

    const expression = `1${group}000 + 2${group}000`;
    await amount.fill(expression);
    await amount.blur();
    await expect(amount).toHaveValue(`3${group}000`);

    await amount.fill(expression);
    await amount.press('Enter');
    await expect(amount).toBeFocused();
    await expect(amount).toHaveValue('3000');
    expect(
      await amount.evaluate((node) => {
        const input = node as HTMLInputElement;
        return [input.selectionStart, input.selectionEnd];
      }),
    ).toEqual([4, 4]);
    await amount.pressSequentially('0');
    await expect(amount).toHaveValue('30000');
    await amount.blur();
    await expect(amount).toHaveValue(`30${group}000`);
    await expect(amount).toHaveAttribute('aria-invalid', 'false');

    await amount.fill(`100${group}0000`);
    await amount.blur();
    await amount.focus();
    await expect(amount).toHaveValue(`100${group}0000`);
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
  });
}
