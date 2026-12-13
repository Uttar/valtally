import { expect, test, type Page } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';
import type { ListJournal200OperationsItem } from '../../src/api/generated/valtally.js';

const asset = {
  id: mockId(2),
  code: 'EUR',
  kind: 'fiat' as const,
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};
function operation(
  id: number,
  kind: ListJournal200OperationsItem['kind'],
): ListJournal200OperationsItem {
  const leg = { account_id: mockId(7), account_name: 'Everyday · EUR', asset, quantity: '-10' };
  return {
    id: mockId(id),
    revision_id: mockId(id + 100),
    kind,
    state: 'posted',
    effective_date: '2026-01-02',
    comment: null,
    tags: [],
    category: kind === 'expense' ? { id: mockId(9), name: 'Everyday spending' } : null,
    legs:
      kind === 'transfer'
        ? [leg, { ...leg, account_id: mockId(8), account_name: 'Savings · EUR', quantity: '10' }]
        : [leg],
  };
}
const labels = {
  en: {
    page: 'Select page',
    open: 'Delete selected (2)…',
    confirm: 'Delete selected (2)',
    progress: 'Deleted 1 of 2.',
    done: 'Deleted 2 of 2.',
    retry: 'Retry remaining deletions',
    single: 'Delete entry…',
    confirmSingle: 'Confirm deletion',
    close: 'Close',
  },
  ru: {
    page: 'Выбрать страницу',
    open: 'Удалить выбранные (2)…',
    confirm: 'Удалить выбранные (2)',
    progress: 'Удалено 1 из 2.',
    done: 'Удалено 2 из 2.',
    retry: 'Повторить оставшиеся удаления',
    single: 'Удалить запись…',
    confirmSingle: 'Подтвердить удаление',
    close: 'Закрыть',
  },
};
async function installMock(
  page: Page,
  locale: 'en' | 'ru',
  rows: ListJournal200OperationsItem[],
  loseReply = false,
  historyReady?: Promise<void>,
) {
  const mock = createBankMock();
  const deleted = new Set<string>();
  const previews: unknown[] = [];
  const commits: { body: unknown; key: string }[] = [];
  let lost = false;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    const headers = { etag: '"synthetic-v1"' };
    if (path.endsWith('/household'))
      return route.fulfill({ json: { people: [], fields: [] }, headers });
    if (path.endsWith('/preferences'))
      return route.fulfill({ json: { ui_locale: locale }, headers });
    if (path.endsWith('/journal'))
      return route.fulfill({
        json: {
          operations: rows.filter((row) =>
            url.searchParams.get('state') === 'deleted'
              ? deleted.has(row.id)
              : !deleted.has(row.id),
          ),
          next_cursor: null,
          summary: [],
          summary_next_cursor: null,
        },
        headers,
      });
    if (path.endsWith('/history')) {
      await historyReady;
      const row = rows.find((row) => path.includes(row.id))!;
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
              category_id: row.category?.id ?? null,
              category_name: row.category?.name ?? null,
            },
          ],
        },
        headers,
      });
    }
    if (path.endsWith('/corrections/preview')) {
      const command = request.postDataJSON() as { entry_id: string };
      previews.push(command);
      return route.fulfill({
        json: { receipt: `synthetic-${command.entry_id}`, balance_changes: [] },
        headers,
      });
    }
    if (path.endsWith('/corrections/commit')) {
      const body = request.postDataJSON() as {
        command: { entry_id: string; expected_revision_id: string; action: string };
      };
      commits.push({ body, key: request.headers()['idempotency-key']! });
      deleted.add(body.command.entry_id);
      if (loseReply && body.command.entry_id === rows[1]!.id && !lost) {
        lost = true;
        return route.abort('failed');
      }
      return route.fulfill({
        status: 201,
        json: {
          journal_entry_id: body.command.entry_id,
          journal_entry_revision_id: mockId(500),
          ledger_version: '2',
        },
        headers,
      });
    }
    const response = mock.request(request.method(), url);
    return route.fulfill({ status: response.status, json: response.body, headers });
  });
  return { previews, commits, deleted };
}

for (const locale of ['en', 'ru'] as const) {
  for (const width of [1440, 390]) {
    test(`journal editor keeps its modal while history loads (${locale}, ${width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      let releaseHistory!: () => void;
      const historyReady = new Promise<void>((resolve) => {
        releaseHistory = resolve;
      });
      const calls = await installMock(
        page,
        locale,
        [operation(20, 'expense')],
        false,
        historyReady,
      );
      await page.goto(`/?locale=${locale}`);
      const opener = page.getByRole('button', {
        name: locale === 'en' ? 'Edit entry' : 'Изменить запись',
        exact: true,
      });
      await opener.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('status')).toBeVisible();
      const original = await dialog.elementHandle();
      try {
        releaseHistory();
        await expect(dialog.locator('[name=entry-amount]')).toBeVisible();
        expect(
          await original.evaluate(
            (element) => element.isConnected && element === document.querySelector('dialog[open]'),
          ),
        ).toBe(true);
        await expect(dialog).toHaveCount(1);
        await expect(dialog).toHaveAccessibleName(
          locale === 'en' ? 'Edit entry' : 'Изменить запись',
        );
        await expect(dialog.locator('[name=entry-amount]')).toBeFocused();
        expect(calls.previews).toEqual([]);
        expect(calls.commits).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(opener).toBeFocused();
        // Reopening with cached history must use the same editor flow.
        await opener.click();
        await expect(dialog.locator('[name=entry-amount]')).toBeVisible();
        await dialog.getByRole('button', { name: labels[locale].close, exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(opener).toBeFocused();
      } finally {
        releaseHistory();
      }
    });
  }

  test(`selected deletion confirms, excludes openings and retries only uncertain operations (${locale})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const rows = [operation(20, 'expense'), operation(21, 'transfer'), operation(22, 'opening')];
    const calls = await installMock(page, locale, rows, true);
    const text = labels[locale];
    await page.goto(`/?locale=${locale}`);
    await expect(page.locator('[data-journal-operation]')).toHaveCount(3);
    await expect(page.locator('[data-journal-operation] input[type=checkbox]')).toHaveCount(2);
    await page.getByRole('checkbox', { name: text.page, exact: true }).check();
    // The transfer is selected for deletion, without being passed to the expense editor.
    await expect(
      page.getByRole('button', {
        name: locale === 'en' ? 'Edit selected (2)' : 'Изменить выбранные (2)',
        exact: true,
      }),
    ).toBeDisabled();
    await page.getByRole('button', { name: text.open, exact: true }).click();
    const dialog = page.getByRole('dialog');
    expect(calls.commits).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(calls.previews).toEqual([]);
    await page.getByRole('checkbox', { name: text.page, exact: true }).check();
    await page.getByRole('button', { name: text.open, exact: true }).click();
    await dialog.getByRole('button', { name: text.confirm, exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText(text.progress);
    await expect(dialog.getByRole('button', { name: text.close, exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: text.retry, exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText(text.done);
    expect(calls.previews).toEqual(
      rows.slice(0, 2).map((row) => ({
        action: 'delete',
        entry_id: row.id,
        expected_revision_id: row.revision_id,
      })),
    );
    expect(calls.commits).toHaveLength(3);
    expect(calls.commits[2]).toEqual(calls.commits[1]);
    expect(calls.deleted.size).toBe(2);
    await dialog.getByRole('button', { name: text.close, exact: true }).first().click();
    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
  });

  test(`operation editor exposes deletion and requires separate confirmation (${locale})`, async ({
    page,
  }) => {
    const row = operation(20, 'expense');
    const calls = await installMock(page, locale, [row]);
    const text = labels[locale];
    await page.goto(`/?locale=${locale}`);
    await page.locator('[data-journal-operation] button[aria-describedby]').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: text.single, exact: true }).click();
    await expect(
      dialog.getByRole('button', { name: text.confirmSingle, exact: true }),
    ).toBeVisible();
    expect(calls.previews).toEqual([
      { action: 'delete', entry_id: row.id, expected_revision_id: row.revision_id },
    ]);
    expect(calls.commits).toEqual([]);
    await dialog.getByRole('button', { name: text.confirmSingle, exact: true }).click();
    await expect(dialog.getByRole('status')).toHaveText(
      locale === 'en' ? 'Transaction saved.' : 'Операция сохранена.',
    );
    await expect(page.locator('[data-journal-operation]')).toHaveCount(0);
    expect(calls.commits).toHaveLength(1);
  });
}
