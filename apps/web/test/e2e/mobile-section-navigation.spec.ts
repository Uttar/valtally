import { expect, test } from '@playwright/test';
import { createBankMock } from '../../scripts/bank-mock-api.js';

test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  const mock = createBankMock();
  await page.route('**/api/v1/**', (route) => {
    const url = new URL(route.request().url());
    const response = mock.request(route.request().method(), url);
    return route.fulfill({
      status: response.status,
      json: response.body,
      headers: { etag: '"v1"' },
    });
  });
});

test('phone section navigation supports deep links, Back and keyboard dismissal', async ({
  page,
}) => {
  await page.goto('/settings?locale=en#features');
  const nav = page.getByRole('navigation', { name: 'Settings sections' });
  const summary = nav.locator('summary');
  await expect(summary).toContainText('Features');
  await summary.focus();
  await page.keyboard.press('Enter');
  const general = nav.getByRole('link', { name: 'General' });
  await expect(general).toBeInViewport({ ratio: 1 });
  await general.focus();
  await page.keyboard.press('Escape');
  await expect(summary).toBeFocused();
  await expect(general).toBeHidden();
  await summary.tap();
  await general.tap();
  await expect(page).toHaveURL(/#general$/);
  await expect(general).toBeHidden();
  await page.goBack();
  await expect(summary).toContainText('Features');

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(nav.getByRole('link', { name: 'Features' })).toHaveAttribute('aria-current', 'page');
  await expect(summary).toHaveCount(0);
});

test('account sections stay within reach on a narrow phone', async ({ page }) => {
  await page.goto('/?view=accounts&locale=en');
  const nav = page.getByRole('navigation', { name: 'Manage your finances' });
  await nav.locator('summary').tap();
  const fields = nav.getByRole('button', { name: 'Transaction fields' });
  await expect(fields).toBeInViewport({ ratio: 1 });
  await fields.tap();
  await expect(page).toHaveURL(/view=fields/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Transaction fields');
  await expect(nav.locator('summary')).toHaveText('Switch section');
  await expect(fields).toBeHidden();
});

test('saves consecutive changes to different account groups', async ({ page }) => {
  const mock = createBankMock();
  const versions: number[] = [];
  const firstResponse = Promise.withResolvers<void>();
  await page.route('**/display-preferences', async (route) => {
    const request = route.request();
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
    const response = mock.request(request.method(), new URL(request.url()), body);
    if (request.method() === 'PATCH') {
      if (typeof body['expected_version'] !== 'number') throw new Error('Missing numeric version');
      versions.push(body['expected_version']);
      if (versions.length === 1) await firstResponse.promise;
    }
    await route.fulfill({ status: response.status, json: response.body });
  });
  await page.goto('/?view=accounts&locale=en');
  const money = page.locator('summary').filter({ hasText: /^Money/ });
  const receivables = page.locator('summary').filter({ hasText: /^Owed to me/ });
  try {
    await expect(money).toHaveAttribute('aria-disabled', 'false');
    await money.click();
    await expect.poll(() => versions.length).toBe(1);
    await receivables.click();
  } finally {
    firstResponse.resolve();
  }
  await expect.poll(() => versions).toEqual([0, 1]);
  await expect(money.locator('..')).not.toHaveAttribute('open', '');
  await expect(receivables.locator('..')).toHaveAttribute('open', '');
});
