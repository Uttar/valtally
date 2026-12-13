import { expect, test } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test.beforeEach(async ({ page }) => {
  const mock = createBankMock();
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const response = mock.request(route.request().method(), url);
    if (url.pathname.endsWith('/household')) {
      return route.fulfill({ json: { people: [], fields: [] } });
    }
    return route.fulfill({
      status: response.status,
      json: response.body,
      headers: { etag: '"v1"' },
    });
  });
});

test('phone entry stays reachable, keeps the draft across keyboard changes and restores focus', async ({
  page,
}) => {
  await page.goto('/?view=journal&locale=en');
  const add = page.getByRole('button', { name: 'Add transaction', exact: true });
  await expect(add).toHaveCount(1);
  const scroll = page.locator('[data-workspace-scroll]');
  await scroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(add).toBeInViewport({ ratio: 1 });
  await add.tap();
  const dialog = page.getByRole('dialog');
  const source = dialog.getByRole('combobox', { name: 'Account', exact: true });
  await source.tap();
  await dialog.locator(`[data-option-id="${mockId(7)}"]`).tap();
  const amount = dialog.locator('[name="entry-amount"]');
  await expect(amount).toHaveAttribute('inputmode', 'decimal');
  await amount.fill('12.50');
  const formula = dialog.getByRole('button', { name: 'Formula', exact: true });
  await formula.tap();
  await expect(amount).toBeFocused();
  await expect(amount).toHaveValue('12.50');
  await expect(amount).toHaveAttribute('inputmode', 'text');
  await amount.fill('12.50+0.25');
  await amount.press('Enter');
  await expect(amount).toHaveValue('12.75');
  await formula.tap();
  await expect(amount).toHaveAttribute('inputmode', 'decimal');
  await amount.fill('10.25+2.50');
  await amount.press('Tab');
  await expect(amount).toHaveValue('12.75');
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeInViewport({
    ratio: 1,
  });
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  page.once('dialog', (confirmation) => confirmation.dismiss());
  await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
  await expect(amount).toHaveValue('12.75');
  page.once('dialog', (confirmation) => confirmation.accept());
  await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
});

test('Home keeps the phone action outside the scroll area and uses the heading on a wider screen', async ({
  page,
}) => {
  await page.goto('/?view=home&locale=en');
  const add = page.getByRole('button', { name: 'Add transaction', exact: true });
  await expect(add).toHaveCount(1);
  await expect(
    page.locator('[data-workspace-scroll]').getByRole('button', { name: 'Add transaction' }),
  ).toHaveCount(0);
  await add.tap();
  await expect(page.getByRole('dialog', { name: 'Add transaction' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).tap();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(
    page.locator('[data-page-heading]').getByRole('button', { name: 'Add transaction' }),
  ).toBeVisible();
  await expect(add).toHaveCount(1);
});

test('read-only journal and Home omit the phone create action', async ({ page }) => {
  await page.route('**/api/v1/auth/session', async (route) => {
    const session = createBankMock().request('GET', new URL(route.request().url()));
    return route.fulfill({ json: { ...(session.body as object), read_only: true } });
  });
  for (const [view, heading] of [
    ['journal', 'Journal'],
    ['home', 'Overview'],
  ] as const) {
    await page.goto('/?view=' + view + '&locale=en');
    await expect(page.getByRole('heading', { name: heading, exact: true, level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add transaction', exact: true })).toHaveCount(0);
  }
});

for (const width of [480, 568, 640, 866]) {
  test(`landscape entry keeps the amount action and account options within a short keyboard viewport at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 320 });
    await page.goto('/?view=journal&locale=en');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).tap();
    const dialog = page.getByRole('dialog');
    const account = dialog.getByRole('combobox', { name: 'Account', exact: true });
    const amountWidth = () =>
      dialog.locator('[name="entry-amount"]').evaluate((el) => el.getBoundingClientRect().width);
    await expect.poll(amountWidth).toBeGreaterThanOrEqual(100);
    await account.tap();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, 'height', { configurable: true, value: 68 });
      viewport.dispatchEvent(new Event('resize'));
    });
    await account.scrollIntoViewIfNeeded();
    const option = dialog.locator(`[data-option-id="${mockId(7)}"]`);
    await option.tap();
    await expect(account).toHaveValue('Everyday · EUR');
    const amount = dialog.locator('[name="entry-amount"]');
    await expect(amount).toBeEnabled();
    await expect.poll(amountWidth).toBeGreaterThanOrEqual(100);
    const submit = dialog.getByRole('button', { name: 'Add', exact: true });
    for (const height of [68, 51, 26]) {
      await page.evaluate((height) => {
        const viewport = window.visualViewport!;
        Object.defineProperty(viewport, 'height', { configurable: true, value: height });
        viewport.dispatchEvent(new Event('resize'));
      }, height);
      await expect
        .poll(() => submit.evaluate((el) => el.getBoundingClientRect().bottom))
        .toBeLessThanOrEqual(height);
    }
  });
}
