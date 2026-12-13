import { expect, test } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';

test('bank settings choose the enabled section after delayed plugin inventory', async ({
  page,
}) => {
  const mock = createBankMock('unconnected');
  let releasePlugins = () => {};
  const inventoryReady = new Promise<void>((resolve) => {
    releasePlugins = resolve;
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/plugins') await inventoryReady;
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
  try {
    await page.goto('/settings/integrations?locale=en');
    await expect(page.getByRole('status')).toHaveText('Loading plugins…');
    releasePlugins();
    await expect(page.getByRole('button', { name: 'Banks', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      page.getByRole('heading', { name: 'Bank connections', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Settings', exact: true }).last()).toBeVisible();
  } finally {
    releasePlugins();
  }
});

test('plugin inventory refresh preserves the automatically selected crypto draft', async ({
  page,
}) => {
  const mock = createBankMock('unconnected');
  let bankEnabled = false;
  await page.clock.install();
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/plugins')
      return route.fulfill({
        json: {
          plugins: [
            { id: 'crypto', source: 'bundled', available: true, enabled: true, version: 1 },
            {
              id: 'enable-banking',
              source: 'bundled',
              available: true,
              enabled: bankEnabled,
              version: bankEnabled ? 2 : 1,
            },
          ],
        },
      });
    if (url.pathname.endsWith('/crypto-connections'))
      return route.fulfill({ json: { items: [], next_cursor: null } });
    if (url.pathname.endsWith('/crypto-connections/portfolio'))
      return route.fulfill({ json: { connections: [], warnings: [] } });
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
  await page.goto('/settings/integrations?locale=en');
  const crypto = page.getByRole('button', { name: 'Wallets and exchanges', exact: true });
  const name = page.getByLabel('Connection name (for example, Ledger or MetaMask)', {
    exact: true,
  });
  const address = page.getByLabel('Public EVM wallet address', { exact: true });
  const key = page.getByLabel('DeBank API key', { exact: true });
  await expect(crypto).toHaveAttribute('aria-pressed', 'true');
  await expect(name).toBeEnabled();
  await name.fill('Synthetic unsaved wallet');
  await address.fill('0x' + '1'.repeat(40));
  await key.fill('synthetic-private-draft');
  bankEnabled = true;
  await page.clock.runFor(15_001);
  const bank = page.getByRole('button', { name: 'Banks', exact: true });
  await expect(bank).toBeVisible();
  await expect(crypto).toHaveAttribute('aria-pressed', 'true');
  await expect(name).toBeVisible();
  await expect(name).toHaveValue('Synthetic unsaved wallet');
  await expect(address).toHaveValue('0x' + '1'.repeat(40));
  await expect(key).toHaveValue('synthetic-private-draft');
  await bank.click();
  await expect(bank).toHaveAttribute('aria-pressed', 'true');
  await expect(name).toBeHidden();
  await crypto.click();
  await expect(crypto).toHaveAttribute('aria-pressed', 'true');
  await expect(name).toBeVisible();
  await expect(name).toHaveValue('Synthetic unsaved wallet');
  await expect(address).toHaveValue('0x' + '1'.repeat(40));
  await expect(key).toHaveValue('synthetic-private-draft');
});

test('a bank callback connects automatically once and refreshes its sources', async ({ page }) => {
  const mock = createBankMock('unconnected');
  let completions = 0;
  let finish = (): void => undefined;
  const providerResponse = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/bank-authorizations/complete')) {
      completions++;
      expect(request.postDataJSON()).toEqual({ code: 'synthetic', state: 'synthetic' });
      expect(request.headers()['x-valtally-csrf']).toBe('synthetic-csrf');
      await providerResponse;
    }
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
  await page.goto('/bank-connections/callback?code=synthetic&state=synthetic&locale=en');
  await expect(page.getByRole('status')).toHaveText('Connecting your bank…');
  await expect(page.getByRole('button', { name: 'Retry connection', exact: true })).toHaveCount(0);
  finish();
  await expect(page.getByRole('status')).toContainText('Bank connected.');
  await expect(page.getByRole('heading', { name: 'Synthetic Bank', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry connection', exact: true })).toHaveCount(0);
  expect(completions).toBe(1);
  await expect(page).toHaveURL(/\/bank-connections\/callback$/);
});

test('an automatic callback failure offers an explicit retry', async ({ page }) => {
  const mock = createBankMock('unconnected');
  let completions = 0;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/bank-authorizations/complete') && ++completions === 1) {
      await route.fulfill({
        status: 503,
        json: {
          type: 'about:blank',
          status: 503,
          code: 'bank_provider_unavailable',
          correlation_id: mockId(999),
        },
      });
      return;
    }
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
  await page.goto('/bank-connections/callback?code=synthetic&state=synthetic&locale=en');
  const retry = page.getByRole('button', { name: 'Retry connection', exact: true });
  await expect(retry).toBeVisible();
  expect(completions).toBe(1);
  await retry.click();
  await expect(page.getByRole('status')).toContainText('Bank connected.');
  expect(completions).toBe(2);
});

for (const query of ['error=access_denied&state=synthetic', 'state=synthetic']) {
  test(`an incomplete bank callback does not exchange a code: ${query}`, async ({ page }) => {
    const mock = createBankMock('unconnected');
    let completions = 0;
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname.endsWith('/bank-authorizations/complete')) completions++;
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
    await page.goto(`/bank-connections/callback?${query}&locale=en`);
    await expect(page.getByRole('alert')).toContainText('Bank authorization was cancelled');
    expect(completions).toBe(0);
    await expect(page.getByRole('button', { name: 'Retry connection', exact: true })).toHaveCount(
      0,
    );
  });
}
