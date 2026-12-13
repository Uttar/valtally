import { expect, test } from '@playwright/test';
import { createBankMock } from '../../scripts/bank-mock-api.js';

for (const locale of ['en', 'ru'] as const) {
  test(`account erasure requires fresh password and explicit confirmation (${locale})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const calls: string[] = [];
    let deleted = false;
    let blocked = true;
    const mock = createBankMock();
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/auth/reauthenticate')) {
        expect(route.request().postDataJSON()).toEqual({ password: 'synthetic-password' });
        calls.push('reauthenticate');
        return route.fulfill({ status: 204 });
      }
      if (path.endsWith('/auth/account') && route.request().method() === 'DELETE') {
        expect(route.request().headers()['x-valtally-csrf']).toBe('synthetic');
        expect(route.request().postDataJSON()).toEqual({ confirmation: 'delete-account' });
        calls.push('delete');
        if (blocked)
          return route.fulfill({
            status: 409,
            json: { code: 'account_deletion_transfer_required' },
          });
        deleted = true;
        return route.fulfill({ json: { status: 'pending' } });
      }
      const body = path.endsWith('/auth/session')
        ? {
            authenticated: !deleted,
            setup_required: false,
            csrf_token: 'synthetic',
            user: deleted
              ? null
              : { id: '11111111-1111-4111-8111-111111111111', username: 'synthetic' },
          }
        : path.endsWith('/auth/account/deletion')
          ? { enabled: true }
          : path.endsWith('/preferences')
            ? { ui_locale: locale }
            : undefined;
      if (body !== undefined)
        return route.fulfill({ json: body, headers: { etag: '"synthetic-v1"' } });
      const response = mock.request(route.request().method(), new URL(route.request().url()));
      return route.fulfill({
        status: response.status,
        json: response.body,
        headers: { etag: '"synthetic-v1"' },
      });
    });
    await page.goto(`/settings?locale=${locale}#access`);
    const title = locale === 'ru' ? 'Удалить аккаунт' : 'Delete account';
    const opener = page.getByRole('button', { name: title, exact: true });
    await opener.click();
    const dialog = page.getByRole('dialog');
    const submit = dialog.getByRole('button', { name: title, exact: true });
    await expect(submit).toBeDisabled();
    await dialog
      .getByLabel(locale === 'ru' ? 'Текущий пароль' : 'Current password', { exact: true })
      .fill('synthetic-password');
    await expect(submit).toBeDisabled();
    expect(calls).toEqual([]);
    await dialog.getByRole('checkbox').check();
    await submit.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/settings/);
    expect(calls).toEqual(['reauthenticate', 'delete']);
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(dialog.getByRole('checkbox')).not.toBeChecked();
    await expect(dialog.locator('input[type=password]')).toHaveValue('');
    blocked = false;
    await dialog.locator('input[type=password]').fill('synthetic-password');
    await dialog.getByRole('checkbox').check();
    await submit.click();
    await expect(page).toHaveURL(/\/login\?account_deleted=pending/);
    await expect(
      page.getByText(
        locale === 'ru'
          ? 'Удаление профиля входа или платёжного профиля поставлено в очередь'
          : 'Removal of your sign-in or payment profile is queued',
        { exact: false },
      ),
    ).toBeVisible();
  });
}
