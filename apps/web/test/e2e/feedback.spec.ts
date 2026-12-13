import { expect, test } from '@playwright/test';

for (const locale of ['en', 'ru'] as const) {
  test(`feedback keeps its draft on failure and sends the selected screenshot (${locale})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const requests: Record<string, unknown>[] = [];
    let fail = true;
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/feedback')) {
        if (route.request().method() === 'GET')
          return route.fulfill({ json: { enabled: true, recipient: 'support@example.invalid' } });
        expect(route.request().headers()['x-valtally-csrf']).toBe('synthetic');
        requests.push(route.request().postDataJSON() as Record<string, unknown>);
        return fail
          ? route.fulfill({ status: 503, json: { code: 'feedback_delivery_failed' } })
          : route.fulfill({ json: { delivery: 'sent' } });
      }
      const body = path.endsWith('/auth/session')
        ? {
            authenticated: true,
            setup_required: false,
            csrf_token: 'synthetic',
            user: { id: '11111111-1111-4111-8111-111111111111', username: 'synthetic' },
          }
        : path.endsWith('/preferences')
          ? { ui_locale: locale }
          : path.endsWith('/spaces')
            ? { spaces: [], next_cursor: null }
            : path.endsWith('/invitations')
              ? { invitations: [] }
              : { plugins: [] };
      return route.fulfill({ json: body });
    });
    await page.goto(`/invitations?locale=${locale}`);
    const opener = page.getByRole('button', {
      name: locale === 'ru' ? 'Обратная связь / сообщение об ошибке' : 'Feedback or bug report',
      exact: true,
    });
    await opener.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('support@example.invalid', { exact: false })).toHaveCount(0);
    const close = dialog.getByRole('button', {
      name: locale === 'ru' ? 'Закрыть' : 'Close',
      exact: true,
    });
    expect(
      await close.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    expect(await close.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    );
    const message = dialog.getByRole('textbox');
    const submit = dialog.getByRole('button', {
      name: locale === 'ru' ? 'Отправить' : 'Send feedback',
      exact: true,
    });
    await expect(submit).toBeDisabled();
    await message.fill('Synthetic feedback');
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'unsafe.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg/>'),
    });
    await expect(dialog.getByRole('alert')).toBeVisible();
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    );
    await dialog
      .locator('input[type=file]')
      .setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: bytes });
    await expect(dialog.getByRole('img')).toBeVisible();
    expect(requests).toHaveLength(0);
    await submit.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(message).toHaveValue('Synthetic feedback');
    await expect(dialog.getByRole('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(message).toHaveValue('Synthetic feedback');
    fail = false;
    await submit.click();
    await expect(dialog.getByRole('status')).toHaveText(
      locale === 'ru'
        ? 'Спасибо! Ваше сообщение отправлено.'
        : 'Thank you! Your feedback has been sent.',
    );
    expect(requests).toHaveLength(2);
    const application = requests[1]!['application'] as { version: string; commit: string | null };
    expect(application.version).toBe('1.0.0');
    if (application.commit !== null) expect(application.commit).toMatch(/^[a-f0-9]{7,40}$/);
    expect(requests[1]).toEqual({
      message: 'Synthetic feedback',
      application,
      screenshot: { content_type: 'image/png', data: bytes.toString('base64') },
    });
    await page.keyboard.press('Escape');
    await opener.click();
    await expect(message).toHaveValue('');
    await expect(dialog.getByRole('img')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)).toBe(
      false,
    );
  });
}
