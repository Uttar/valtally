import { expect, test, type Page } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';

async function sources(page: Page) {
  const mock = createBankMock();
  const url = (route: string) =>
    new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/${route}`);
  mock.request('PUT', url(`bank-accounts/${mockId(6)}/settings`), {
    account_id: mockId(7),
    sync_interval_hours: 24,
    expected_version: 1,
  });
  mock.request('POST', url('bank-history'));
  mock.request('POST', url(`bank-history/${mockId(1000)}/fetch`), { page: 0 });
  mock.request('POST', url(`bank-history/${mockId(1000)}/fetch`), { page: 1 });
  let removed = false;
  let disabled = false;
  let submissions = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      requestUrl = new URL(request.url());
    if (requestUrl.pathname.endsWith('/apply')) submissions++;
    const reply = mock.request(
      request.method(),
      requestUrl,
      (request.postDataJSON() as Record<string, unknown> | null) ?? {},
      request.headers()['idempotency-key'],
    );
    if (requestUrl.pathname === '/api/v1/plugins')
      reply.body = {
        plugins: [
          {
            id: 'enable-banking',
            source: 'bundled',
            available: true,
            enabled: !disabled,
            version: 1,
          },
          { id: 'crypto', source: 'bundled', available: true, enabled: true, version: 1 },
        ],
      };
    if (requestUrl.pathname.endsWith('/crypto-connections')) {
      reply.status = 200;
      reply.body = { items: [], next_cursor: null };
    }
    if (requestUrl.pathname.endsWith('/bank-review')) {
      const body = reply.body as { items: Record<string, unknown>[] };
      const first = body.items[0]!;
      // B is deliberately unmapped: it cannot display A's history from the mock.
      body.items = [
        ...(removed ? [] : [first]),
        { ...first, id: mockId(60), name: 'Second source', account_id: null, account_name: null },
      ];
    }
    await route.fulfill({
      status: reply.status,
      json: reply.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  const picker = page.locator('[data-searchable-select="integration-review-source"]');
  const input = picker.getByRole('combobox');
  async function choose(id: number) {
    await expect(input).toBeEnabled();
    await input.click();
    await picker.locator(`[data-option-id="bank:${mockId(id)}"]`).click();
  }
  async function selected(id: number) {
    await expect(input).toHaveAttribute('data-selected-id', 'bank:' + mockId(id));
    await expect(page).toHaveURL(new RegExp('source=bank(?:%3A|:)' + mockId(id)));
    await expect(page.getByText('Synthetic purchase 3', { exact: true })).toHaveCount(
      id === 6 ? 1 : 0,
    );
    await expect(input).toBeEnabled();
  }
  return {
    choose,
    selected,
    input,
    remove: () => {
      removed = true;
    },
    disable: () => {
      disabled = true;
    },
    submissions: () => submissions,
  };
}

test('journal source follows Back and Forward without retaining a different form', async ({
  page,
}) => {
  const fixture = await sources(page);
  await page.goto(`/?view=journal&review=all&source=bank:${mockId(6)}&locale=en`);
  await fixture.selected(6);
  await fixture.choose(60);
  await fixture.selected(60);
  await fixture.choose(6);
  await fixture.selected(6);
  await page.goBack();
  await fixture.selected(60);
  await page.goBack();
  await fixture.selected(6);
  await page.goForward();
  await fixture.selected(60);
  await page.goForward();
  await fixture.selected(6);
});

test('a removed source clears its clean form after a background refresh', async ({ page }) => {
  await page.clock.install();
  const fixture = await sources(page);
  await page.goto(`/?view=journal&review=all&source=bank:${mockId(6)}&locale=en`);
  await fixture.selected(6);
  fixture.remove();
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/bank-review'));
  await page.clock.runFor(60_001);
  await refreshed;
  await expect(fixture.input).toHaveAttribute('data-selected-id', '');
  await expect(page.getByText('Synthetic purchase 3', { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Confirm selected transactions', exact: true }),
  ).toHaveCount(0);
  expect(fixture.submissions()).toBe(0);
});

test('disabling banking releases the source selector when its draft form unmounts', async ({
  page,
}) => {
  const unloadBlocked = () =>
    page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      return !window.dispatchEvent(event);
    });
  await page.clock.install();
  const fixture = await sources(page);
  await page.goto(`/?view=journal&review=all&source=bank:${mockId(6)}&locale=en`);
  await fixture.selected(6);
  const row = page.locator('article[data-selected]').filter({
    has: page.getByText('Synthetic purchase 3', { exact: true }),
  });
  await row.getByRole('checkbox').check();
  await expect(fixture.input).toBeDisabled();
  await expect.poll(unloadBlocked).toBe(true);
  fixture.disable();
  const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/plugins');
  await page.clock.runFor(15_001);
  await refreshed;
  await expect(fixture.input).toBeEnabled();
  await expect(fixture.input).toHaveAttribute('data-selected-id', '');
  await expect(row).toHaveCount(0);
  await expect.poll(unloadBlocked).toBe(false);
  expect(fixture.submissions()).toBe(0);
});
