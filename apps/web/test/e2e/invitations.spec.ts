import { expect, test } from '@playwright/test';
const actor = '11111111-1111-4111-8111-111111111111';
const space = '22222222-2222-4222-8222-222222222222';
const invitation = '33333333-3333-4333-8333-333333333333';
// Focused UI contract with synthetic HTTP responses. Real grants/RLS have separate integration coverage.
for (const locale of ['en', 'ru', 'en-XA', 'en-XB']) {
  test(`invitation requires an explicit accept at narrow width (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let acceptCount = 0;
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      let body: unknown = {};
      if (path.endsWith('/auth/session'))
        body = {
          authenticated: true,
          setup_required: false,
          csrf_token: 'synthetic',
          user: { id: actor, username: 'synthetic' },
        };
      else if (path.endsWith('/preferences')) body = { ui_locale: locale === 'ru' ? 'ru' : 'en' };
      else if (path.endsWith('/spaces')) body = { spaces: [], next_cursor: null };
      else if (path.endsWith('/invitations'))
        body = {
          invitations: [
            {
              id: invitation,
              financial_space_id: space,
              space_name: 'Synthetic family',
              expires_at: '2030-01-01T00:00:00.000Z',
            },
          ],
        };
      else if (path.endsWith('/accept')) {
        acceptCount++;
        body = {
          type: 'about:blank',
          title: 'Not Found',
          status: 404,
          code: 'not_found',
          correlation_id: 'synthetic',
        };
        return route.fulfill({ status: 404, json: body });
      } else if (path.endsWith('/plugins')) body = { plugins: [] };
      return route.fulfill({ json: body });
    });
    await page.goto(`/invitations?locale=${locale}`);
    await expect(page.getByRole('heading', { name: 'Synthetic family' })).toBeVisible();
    expect(acceptCount).toBe(0);
    const accept = page
      .locator('li')
      .filter({ has: page.getByRole('heading', { name: 'Synthetic family' }) })
      .getByRole('button');
    await accept.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => acceptCount).toBe(1);
    await expect(page.getByRole('alert')).toBeVisible();
    // Failed/revoked invitation does not navigate or imply access.
    await expect(page).toHaveURL(/\/invitations/);
    const overflows = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth + 1,
    );
    expect(overflows).toBe(false);
  });
}

test('received invitations report an invalid session without identity confirmation', async ({
  page,
}) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/invitations')
      return route.fulfill({ status: 401, json: { code: 'authentication_required' } });
    const body = path.endsWith('/auth/session')
      ? {
          authenticated: true,
          setup_required: false,
          csrf_token: 'synthetic',
          user: { id: actor, username: 'synthetic' },
        }
      : path.endsWith('/preferences')
        ? { ui_locale: 'en' }
        : path.endsWith('/spaces')
          ? { spaces: [], next_cursor: null }
          : { plugins: [] };
    return route.fulfill({ json: body });
  });
  await page.goto('/invitations?locale=en');
  await expect(
    page.getByRole('heading', { name: 'Received invitations', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Workspace navigation', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with email', exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole('button', { name: 'Accept and open space', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(1);
  await expect(
    page.getByRole('link', { name: 'Back to access & account', exact: true }),
  ).toHaveAttribute('href', '/settings#access');
});

test('a stale space link requires a deliberate choice before opening another space', async ({
  page,
}) => {
  const reads: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    reads.push(path);
    if (path.endsWith('/spaces/' + invitation))
      return route.fulfill({ status: 404, json: { code: 'not_found' } });
    let body: unknown = {};
    if (path.endsWith('/auth/session'))
      body = {
        authenticated: true,
        setup_required: false,
        csrf_token: 'synthetic',
        user: { id: actor, username: 'synthetic' },
      };
    else if (path.endsWith('/spaces'))
      body = { spaces: [{ id: space, name: 'Available space' }], next_cursor: null };
    else if (path.endsWith('/preferences')) body = { ui_locale: 'en' };
    else if (path.endsWith('/plugins')) body = { plugins: [] };
    await route.fulfill({ json: body });
  });
  await page.goto('/?space=' + invitation);
  await expect(page.getByRole('alert')).toContainText('no longer available');
  await expect(page.getByRole('combobox', { name: 'Current space' })).toBeVisible();
  expect(reads.some((path) => path.includes('/spaces/' + space))).toBe(false);
});
