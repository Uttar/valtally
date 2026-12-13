import { expect, test, type Page } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';
import type { ListJournal200OperationsItem } from '../../src/api/generated/valtally.js';

async function showJournalTable(page: Page) {
  const journal = page.locator('[data-daily-journal]');
  if (page.viewportSize()!.width <= 600) {
    const toggle = journal.locator('[class*="mobileControls"] > button');
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click();
  }
  await expect(journal.locator('table')).toBeVisible();
}

function syntheticJournalOperation(): ListJournal200OperationsItem {
  const asset = {
    id: mockId(2),
    code: 'EUR',
    kind: 'fiat' as const,
    decimal_places: 2,
    display_precision: 2,
    network: null,
    contract_address: null,
  };
  return {
    id: mockId(20),
    revision_id: mockId(120),
    kind: 'expense',
    state: 'posted',
    effective_date: '2026-10-02',
    comment: 'Synthetic note',
    merchant: 'Synthetic merchant',
    tags: ['Synthetic tag'],
    category: {
      id: mockId(9),
      icon: 'gift',
      name: 'Synthetic category with a longer title for mobile wrapping',
    },
    legs: [{ account_id: mockId(7), account_name: 'Synthetic account', asset, quantity: '-10' }],
  };
}

for (const locale of ['en', 'ru'] as const) {
  test(`remembers journal fields, page size and period with compact bounds (${locale})`, async ({
    page,
  }) => {
    const mock = createBankMock();
    const journalRequests: URL[] = [];
    const accountRequests: URL[] = [];
    const operation = syntheticJournalOperation();
    await page.route('**/api/v1/**', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.pathname.endsWith('/preferences'))
        return route.fulfill({ json: { ui_locale: locale }, headers: { etag: '"synthetic-v1"' } });
      if (url.pathname.endsWith('/journal')) {
        journalRequests.push(url);
        return route.fulfill({
          json: {
            operations: [operation],
            next_cursor: null,
            summary: [],
            summary_next_cursor: null,
            ledger_version: '1',
            selection_version: 'a'.repeat(64),
          },
        });
      }
      if (url.pathname.endsWith('/accounts')) accountRequests.push(url);
      let body: Record<string, unknown> = {};
      try {
        body = request.postDataJSON() as Record<string, unknown>;
      } catch {
        /* GET */
      }
      const result = mock.request(
        request.method(),
        url,
        body,
        request.headers()['idempotency-key'],
      );
      await route.fulfill({
        status: result.status,
        json: result.body,
        headers: { etag: '"synthetic-v1"' },
      });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/?locale=${locale}`);
    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
    expect(accountRequests).toHaveLength(0);
    await page.locator('thead [data-journal-column="accounts"] button').click();
    await expect.poll(() => accountRequests.at(-1)?.searchParams.get('order')).toBe('usage');
    await page.keyboard.press('Escape');
    const displayUrl = new URL('/api/v1/spaces/' + mockId(1) + '/display-preferences', page.url());
    const savedDisplay = mock.request('GET', displayUrl).body as { version: number };
    expect(
      mock.request('PATCH', displayUrl, {
        expected_version: savedDisplay.version,
        journal: { pageSize: 25 },
      }).status,
    ).toBe(200);
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(
      page.getByLabel(locale === 'en' ? 'Transactions per page' : 'Операций на странице', {
        exact: true,
      }),
    ).toHaveValue('25');
    const today = new Date().toISOString().slice(0, 10),
      monthStart = today.slice(0, 7) + '-01';
    expect(journalRequests.at(-1)?.searchParams.get('from')).toBe(monthStart);
    const controls = page.locator('[data-daily-journal]');
    await controls
      .getByLabel(locale === 'en' ? 'Transactions per page' : 'Операций на странице', {
        exact: true,
      })
      .selectOption('100');
    await expect.poll(() => journalRequests.at(-1)?.searchParams.get('limit')).toBe('100');
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    await controls
      .getByRole('button', {
        name: locale === 'en' ? 'Move Date later' : 'Переместить «Дата» правее',
        exact: true,
      })
      .click();
    const headerOrder = controls.locator('thead [data-journal-column]');
    await expect(headerOrder.first()).toHaveAttribute('data-journal-column', 'category');
    await expect(headerOrder.nth(1)).toHaveAttribute('data-journal-column', 'date');
    await controls
      .getByRole('checkbox', { name: locale === 'en' ? 'Accounts' : 'Счета', exact: true })
      .uncheck();
    await controls
      .getByRole('checkbox', { name: locale === 'en' ? 'Comment' : 'Комментарий', exact: true })
      .check();
    const row = page.locator('[data-journal-operation]');
    await expect(row.getByText('Synthetic account', { exact: true })).toHaveCount(0);
    await expect(row.getByText('Synthetic note', { exact: true }).first()).toBeVisible();
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    await controls
      .getByRole('button', {
        name: locale === 'en' ? 'Filter: Comment' : 'Фильтр: Комментарий',
        exact: true,
      })
      .click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-column-filter]').getByRole('searchbox')).toBeFocused();
    await page.keyboard.press('Escape');
    const commentHeader = controls.getByRole('button', {
      name: locale === 'en' ? 'Filter: Comment' : 'Фильтр: Комментарий',
      exact: true,
    });
    await expect(commentHeader).toBeFocused();
    await commentHeader.click();
    await page
      .locator('[data-column-filter]')
      .getByRole('button', {
        name: locale === 'en' ? 'Clear this filter' : 'Сбросить этот фильтр',
        exact: true,
      })
      .press('Tab');
    await expect(page.locator('[data-column-filter]')).toHaveCount(0);
    await expect(commentHeader).not.toBeFocused();
    await commentHeader.click();
    await commentHeader.click();
    await expect(page.locator('[data-column-filter]')).toHaveCount(0);
    await commentHeader.click();
    await page.locator('[data-column-filter]').getByRole('searchbox').fill('Synthetic column');
    await page
      .getByRole('button', {
        name: locale === 'en' ? 'Apply filter' : 'Применить фильтр',
        exact: true,
      })
      .click();
    await expect
      .poll(() => journalRequests.at(-1)?.searchParams.get('comment'))
      .toBe('Synthetic column');
    expect(journalRequests.at(-1)?.searchParams.has('search')).toBe(false);
    await controls
      .getByRole('button', { name: locale === 'en' ? 'Period' : 'Период', exact: true })
      .click();
    await page
      .locator('[data-column-filter]')
      .getByRole('combobox', { name: locale === 'en' ? 'Period' : 'Период', exact: true })
      .selectOption('custom');
    const from = page.locator('[data-column-filter]').locator('[data-date-input="date"]').nth(0),
      to = page.locator('[data-column-filter]').locator('[data-date-input="date"]').nth(1);
    const calendarTrigger = page
      .locator('[data-column-filter]')
      .getByRole('button', {
        name: locale === 'en' ? 'Choose date' : 'Выбрать дату',
        exact: true,
      })
      .first();
    const calendar = page.locator('[data-date-picker]:popover-open');
    await calendarTrigger.click();
    await calendar
      .getByRole('spinbutton', { name: locale === 'en' ? 'Year' : 'Год', exact: true })
      .fill('2001');
    await calendar
      .getByRole('combobox', { name: locale === 'en' ? 'Month' : 'Месяц', exact: true })
      .selectOption('02');
    await calendar.getByRole('grid').getByRole('button').filter({ hasText: /^3$/ }).click();
    await expect(from).toHaveValue('03/02/2001');
    await expect(calendar).toHaveCount(0);
    await expect(calendarTrigger).toBeFocused();
    await expect.poll(() => journalRequests.at(-1)?.searchParams.get('from')).toBe('2001-02-03');
    await calendarTrigger.click();
    await calendar
      .getByRole('grid')
      .getByRole('button')
      .filter({ hasText: /^3$/ })
      .press('ArrowRight');
    await expect(
      calendar.getByRole('grid').getByRole('button').filter({ hasText: /^4$/ }),
    ).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(calendar).toHaveCount(0);
    await expect(calendarTrigger).toBeFocused();
    await expect(page.locator('[data-column-filter]')).toBeVisible();
    await expect(from).toHaveAttribute('placeholder', 'dd/mm/yyyy');
    await from.fill('31/02/2026');
    await from.press('Tab');
    await expect(from).toHaveValue('31/02/2026');
    await expect(from).toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => journalRequests.at(-1)?.searchParams.has('from')).toBe(false);
    await from.fill('03/09/2026');
    await to.fill('07/09/2026');
    await expect.poll(() => journalRequests.at(-1)?.searchParams.get('to')).toBe('2026-09-07');
    await page.reload();
    await expect(headerOrder.first()).toHaveAttribute('data-journal-column', 'category');
    await expect(row.locator('[data-journal-column]').first()).toHaveAttribute(
      'data-journal-column',
      'category',
    );
    await expect(
      controls.getByLabel(locale === 'en' ? 'Transactions per page' : 'Операций на странице', {
        exact: true,
      }),
    ).toHaveValue('100');
    await controls
      .getByRole('button', { name: locale === 'en' ? 'Period' : 'Период', exact: true })
      .click();
    await expect(from).toHaveValue('03/09/2026');
    await expect(to).toHaveValue('07/09/2026');
    await expect(row.getByText('Synthetic account', { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    // Resize placement is asynchronous; compare both visible fields in the same layout snapshot.
    await expect
      .poll(() =>
        page.locator('[data-column-filter] [data-date-input="date"]').evaluateAll((inputs) => {
          const bounds = inputs.map((input) => input.getBoundingClientRect());
          if (bounds.length !== 2 || bounds.some((box) => box.width <= 0 || box.height <= 0))
            return Number.POSITIVE_INFINITY;
          return Math.abs(bounds[0]!.y - bounds[1]!.y);
        }),
      )
      .toBeLessThan(2);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page
      .locator('[data-column-filter]')
      .getByRole('button', { name: locale === 'en' ? 'Close' : 'Закрыть', exact: true })
      .click();
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    await controls
      .getByRole('button', {
        name: locale === 'en' ? 'Restore default columns' : 'Вернуть столбцы по умолчанию',
        exact: true,
      })
      .click();
    await expect(headerOrder.first()).toHaveAttribute('data-journal-column', 'date');
    for (const [en, ru] of [
      ['Category', 'Категория'],
      ['Accounts', 'Счета'],
      ['Merchant', 'Продавец'],
      ['Amount', 'Сумма'],
    ] as const) {
      await expect(
        controls.getByRole('checkbox', { name: locale === 'en' ? en : ru, exact: true }),
      ).toBeChecked();
    }
    for (const [en, ru] of [
      ['Type', 'Тип'],
      ['Participant', 'Участник'],
      ['Comment', 'Комментарий'],
      ['Tags', 'Теги'],
    ] as const) {
      await expect(
        controls.getByRole('checkbox', { name: locale === 'en' ? en : ru, exact: true }),
      ).not.toBeChecked();
    }
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    const choices = await controls.locator('[class*="columnChoices"]').boundingBox();
    expect(choices).not.toBeNull();
    expect(choices!.x).toBeGreaterThanOrEqual(0);
    expect(choices!.x + choices!.width).toBeLessThanOrEqual(390);
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    await showJournalTable(page);
    const viewport = controls.getByRole('region', {
      name: locale === 'en' ? 'Journal' : 'Журнал',
      exact: true,
    });
    await viewport.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    const accountCell = await row.locator('[data-journal-column="accounts"]').boundingBox();
    const amountCell = await row.locator('[data-journal-column="amount"]').boundingBox();
    expect(accountCell).not.toBeNull();
    expect(amountCell).not.toBeNull();
    expect(Math.abs(accountCell!.y - amountCell!.y)).toBeLessThan(8);
    expect(accountCell!.x).toBeLessThan(amountCell!.x);
    await expect(row.locator('[data-category-icon="gift"]')).toBeVisible();
    expect(await viewport.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      true,
    );
    await page.setViewportSize({ width: 320, height: 720 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.goto(`/?locale=${locale}&period=all`);
    await showJournalTable(page);
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    await controls
      .getByRole('checkbox', { name: locale === 'en' ? 'Type' : 'Тип', exact: true })
      .check();
    await controls.getByText(locale === 'en' ? 'Columns' : 'Столбцы', { exact: true }).click();
    await expect(controls.locator('[data-date-input="date"]')).toHaveCount(0);
    await expect.poll(() => journalRequests.at(-1)?.searchParams.has('from')).toBe(false);
    const search = page.getByLabel(locale === 'en' ? 'Search history' : 'Поиск по истории', {
      exact: true,
    });
    const searchText = 'Synthetic filter '.repeat(8).trim();
    await search.fill(searchText);
    const typeHeader = controls.getByRole('button', {
      name: locale === 'en' ? 'Filter: Type' : 'Фильтр: Тип',
      exact: true,
    });
    await typeHeader.click();
    const filterPanel = page.locator('[data-column-filter]');
    await expect(filterPanel.getByRole('combobox')).toBeFocused();
    await filterPanel.getByRole('combobox').selectOption('income');
    await expect.poll(() => journalRequests.at(-1)?.searchParams.get('kind')).toBe('income');
    await expect(
      filterPanel.getByText(
        locale === 'en' ? 'Changes apply immediately.' : 'Изменения применяются сразу.',
        { exact: true },
      ),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(typeHeader).toBeFocused();
    const typeChip = page.locator('[data-filter-chip="type"]');
    await expect(typeChip).toHaveText(locale === 'en' ? 'Type: Income' : 'Тип: Доход');
    await expect(typeHeader).toHaveAttribute('data-active', 'true');
    await expect(page.locator('[data-filter-chip="search"]')).toContainText(searchText);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await typeHeader.click();
    await filterPanel
      .getByRole('button', { name: locale === 'en' ? 'Close' : 'Закрыть', exact: true })
      .click();
    await expect(typeHeader).toBeFocused();
    await typeHeader.click();
    await search.click();
    await expect(filterPanel).toHaveCount(0);
    await typeChip.click();
    await expect.poll(() => journalRequests.at(-1)?.searchParams.has('kind')).toBe(false);
    await expect(search).toHaveValue(searchText);
    await expect(page.locator('[data-filter-chip="search"]')).toBeFocused();
    const unbrokenSearch = 'X'.repeat(200);
    await search.fill(unbrokenSearch);
    const searchChip = page.locator('[data-filter-chip="search"]');
    await expect(searchChip).toHaveAttribute(
      'title',
      `${locale === 'en' ? 'Search history' : 'Поиск по истории'}: ${unbrokenSearch}`,
    );
    await expect(searchChip).toHaveAccessibleName(new RegExp(unbrokenSearch));
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page
      .locator('[data-active-filters]')
      .getByRole('button', { name: locale === 'en' ? 'Clear all' : 'Сбросить все', exact: true })
      .click();
    await expect(page.locator('[data-active-filters]')).toHaveCount(0);
    await expect(search).toHaveValue('');
    await expect(
      page.getByRole('button', { name: locale === 'en' ? 'Filters' : 'Фильтры', exact: true }),
    ).toBeFocused();
  });
}

test('changing the period while a column save is pending releases the picker', async ({ page }) => {
  const mock = createBankMock();
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let patches = 0;
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith('/display-preferences') && req.method() === 'PATCH') {
      patches += 1;
      if (patches === 1) await held;
    }
    const reply = mock.request(
      req.method(),
      url,
      (req.postDataJSON() as Record<string, unknown> | null) ?? {},
    );
    await route.fulfill({
      status: reply.status,
      json: reply.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  await page.goto('/?locale=en');
  const controls = page.locator('[data-daily-journal]');
  const size = controls.getByLabel('Transactions per page', { exact: true });
  await controls.getByText('Columns', { exact: true }).click();
  const tags = controls.getByRole('checkbox', { name: 'Tags', exact: true });
  try {
    await tags.check();
    await expect(tags).toBeChecked();
    await expect(tags).toBeDisabled();
    await expect.poll(() => patches).toBe(1);
    await controls.getByText('Columns', { exact: true }).click();
    await controls.getByRole('button', { name: 'Period', exact: true }).click();
    await page
      .locator('[data-column-filter]')
      .getByRole('combobox', { name: 'Period', exact: true })
      .selectOption('week');
    await page.keyboard.press('Escape');
  } finally {
    release();
  }
  await expect.poll(() => patches).toBe(2);
  await expect(size).toBeEnabled();
  await page.reload();
  await controls.getByText('Columns', { exact: true }).click();
  await expect(tags).toBeEnabled();
  await expect(tags).toBeChecked();
});

test('long journal values stay bounded while localized headers remain complete', async ({
  page,
}) => {
  const mock = createBankMock();
  const shortOperation = syntheticJournalOperation();
  const longComment = 'Synthetic long journal comment '.repeat(30);
  const longOperation: ListJournal200OperationsItem = {
    ...shortOperation,
    comment: longComment,
    merchant: 'Synthetic merchant '.repeat(8),
    category: { ...shortOperation.category!, name: 'Synthetic category '.repeat(8) },
    tags: Array.from({ length: 10 }, (_, index) => `Synthetic journal tag ${index}`),
    legs: shortOperation.legs.map((leg) => ({
      ...leg,
      account_name: 'Synthetic account '.repeat(8),
    })),
  };
  let operation = shortOperation;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/journal'))
      return route.fulfill({
        json: {
          operations: [operation],
          next_cursor: null,
          summary: [],
          summary_next_cursor: null,
          ledger_version: '1',
          selection_version: 'a'.repeat(64),
        },
      });
    const reply = mock.request(
      request.method(),
      url,
      (request.postDataJSON() as Record<string, unknown> | null) ?? {},
    );
    await route.fulfill({
      status: reply.status,
      headers: { etag: '"synthetic-v1"' },
      json: reply.body,
    });
  });
  await page.goto('/?locale=en&period=all');
  const journal = page.locator('[data-daily-journal]');
  await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
  await journal.getByText('Columns', { exact: true }).click();
  await journal.getByRole('checkbox', { name: 'Tags', exact: true }).check();
  const showComment = journal.getByRole('checkbox', { name: 'Comment', exact: true });
  await showComment.check();
  await expect(showComment).toBeEnabled();
  await expect(showComment).toBeChecked();
  await journal.getByText('Columns', { exact: true }).click();
  for (const locale of ['en', 'ru', 'en-XA', 'en-XB']) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      operation = shortOperation;
      await page.goto(`/?locale=${locale}&period=all`);
      await showJournalTable(page);
      const row = page.locator('[data-journal-operation]');
      const comment = row.locator('[data-journal-column="comment"] bdi');
      await expect(comment).toHaveText(shortOperation.comment!);
      const baseline = await journal.locator('table').boundingBox();
      operation = longOperation;
      await page.reload();
      await showJournalTable(page);
      await expect(comment).toHaveText(longComment);
      await expect(comment).toHaveAttribute('title', longComment);
      const expanded = await journal.locator('table').boundingBox();
      expect(expanded!.width).toBeLessThanOrEqual(baseline!.width + 2);
      expect(await comment.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
        true,
      );
      expect(
        await journal
          .locator('thead button > span')
          .evaluateAll((headings) =>
            headings.every((heading) => heading.scrollWidth <= heading.clientWidth + 1),
          ),
      ).toBe(true);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  }
});

test('an open date filter and calendar follow async reference-label reflow', async ({ page }) => {
  const mock = createBankMock();
  const participantId = mockId(60);
  let releaseHousehold!: () => void;
  const householdReady = new Promise<void>((resolve) => {
    releaseHousehold = resolve;
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.pathname.endsWith('/household')) {
      await householdReady;
      return route.fulfill({
        json: {
          people: [{ id: participantId, name: 'A', archived: false, version: 1 }],
          fields: [],
        },
      });
    }
    if (url.pathname.endsWith('/preferences'))
      return route.fulfill({ json: { ui_locale: 'en' }, headers: { etag: '"synthetic-v1"' } });
    if (url.pathname.endsWith('/journal'))
      return route.fulfill({
        json: {
          operations: [syntheticJournalOperation()],
          next_cursor: null,
          summary: [],
          summary_next_cursor: null,
          ledger_version: '1',
          selection_version: 'a'.repeat(64),
        },
      });
    let body: Record<string, unknown> = {};
    try {
      body = request.postDataJSON() as Record<string, unknown>;
    } catch {
      /* GET */
    }
    const result = mock.request(request.method(), url, body, request.headers()['idempotency-key']);
    await route.fulfill({
      status: result.status,
      json: result.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  try {
    await page.setViewportSize({ width: 390, height: 1600 });
    await page.goto(
      `/?locale=en&period=custom&from=2026-11-01&to=2026-11-30&kind=income&participant_id=${participantId}`,
    );
    await showJournalTable(page);
    const header = page.locator('thead [data-journal-column="date"] button');
    await header.click();
    const panel = page.locator('[data-column-filter]');
    await expect(panel).toBeVisible();
    await expect(page.locator('[data-filter-chip="participant"]')).toContainText(participantId);
    await panel.getByRole('button', { name: 'Choose date', exact: true }).first().click();
    const calendar = page.locator('[data-date-picker]:popover-open');
    await expect(calendar).toBeVisible();
    const originalTop = (await header.boundingBox())!.y;
    releaseHousehold();
    await expect(page.locator('[data-filter-chip="participant"]')).toHaveText('Participant: A');
    await expect.poll(async () => (await header.boundingBox())!.y).toBeLessThan(originalTop - 20);
    await expect
      .poll(async () => {
        const trigger = (await header.boundingBox())!,
          popup = (await panel.boundingBox())!;
        return Math.min(
          Math.abs(popup.y - trigger.y - trigger.height - 6),
          Math.abs(trigger.y - popup.y - popup.height - 6),
        );
      })
      .toBeLessThan(2);
    await expect
      .poll(async () => {
        const field = (await panel.locator('[data-date-input="date"]').first().boundingBox())!;
        const popup = (await calendar.boundingBox())!;
        return Math.abs(popup.y - field.y - field.height - 6);
      })
      .toBeLessThan(2);
  } finally {
    releaseHousehold();
  }
});

test('shows a selected account closing balance in its own currency for the same period', async ({
  page,
}) => {
  const mock = createBankMock();
  const accountId = mockId(7);
  const euro = syntheticJournalOperation().legs[0]!.asset;
  const dollar = { ...euro, id: mockId(62), code: 'USD' };
  let lastJournal: URL | undefined;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.pathname.endsWith('/preferences'))
      return route.fulfill({ json: { ui_locale: 'en' }, headers: { etag: '"synthetic-v1"' } });
    if (url.pathname.endsWith('/journal')) {
      lastJournal = url;
      const bounded = url.searchParams.has('to');
      return route.fulfill({
        json: {
          operations: [],
          next_cursor: null,
          summary_next_cursor: null,
          summary: [
            {
              asset: dollar,
              opening: '20',
              change: bounded ? '-7.66' : '-20',
              closing: bounded ? '12.34' : '0',
              matching_change: bounded ? '-7.66' : '-20',
              income: '0',
              expense: bounded ? '7.66' : '20',
            },
          ],
          valued_summary: {
            asset: euro,
            closing: bounded ? '11.11' : '0',
            income: '0',
            expense: bounded ? '6.9' : '18',
            matching_change: bounded ? '-6.9' : '-18',
            valuation_complete: true,
          },
          ledger_version: '1',
          selection_version: 'a'.repeat(64),
        },
      });
    }
    let body: Record<string, unknown> = {};
    try {
      body = request.postDataJSON() as Record<string, unknown>;
    } catch {
      /* GET */
    }
    const result = mock.request(request.method(), url, body, request.headers()['idempotency-key']);
    await route.fulfill({
      status: result.status,
      json: result.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  await page.goto(`/?locale=en&period=custom&to=2026-10-31&account_id=${accountId}`);
  const accountFilter = page.locator('[data-filter-chip="accounts"]');
  const balance = page.locator('[data-filter-balance]');
  await expect(balance).toBeVisible();
  await expect(balance).toContainText('Balance at period end');
  await expect(balance).toContainText('USD 12.34');
  await expect(balance).not.toContainText('EUR');
  await expect(accountFilter).toHaveAccessibleDescription(/Balance at period end.*USD\s+12\.34/);
  const closing = page.locator('[data-metric="closing"]');
  const native = closing.locator('[data-account-currency-balance]');
  await expect(native).toContainText('12.34');
  await expect(native).toContainText('USD');
  await expect(closing).toContainText('11.11');
  await expect(closing).toContainText('EUR');
  await expect.poll(() => lastJournal?.searchParams.get('to')).toBe('2026-10-31');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.locator('[data-filter-chip="date"]').click();
  await expect(balance).toContainText('Current balance');
  await expect(balance).toContainText('USD 0.00');
  await expect(accountFilter).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page
    .locator('[data-active-filters]')
    .getByRole('button', { name: 'Clear all', exact: true })
    .click();
  await expect(balance).toHaveCount(0);
  await expect(native).toHaveCount(0);
});
