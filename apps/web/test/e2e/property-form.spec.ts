import { expect, test, type Page } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';
import type {
  SetPropertyOwnersBody,
  SetPropertyValuationBody,
} from '../../src/api/generated/valtally.js';

test('a saved property can retry a failed read and leave the form without another write', async ({
  page,
}) => {
  const mock = createBankMock();
  const name = 'a'.repeat(79) + '🏠';
  const category = 'b'.repeat(39) + '🚗';
  let writes = 0;
  let failedReads = 0;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname.includes('/property-objects/')) {
      expect(request.postDataJSON()).toMatchObject({ name, category });
      writes++;
      return route.fulfill({ json: { object_id: url.pathname.split('/').at(-1) } });
    }
    if (url.pathname.endsWith('/property-objects')) {
      if (writes) {
        failedReads++;
        return route.fulfill({ status: 503, json: { code: 'service_unavailable' } });
      }
      return route.fulfill({ json: { objects: [] } });
    }
    const response = mock.request(request.method(), url);
    return route.fulfill({
      status: response.status,
      json: response.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  await page.goto('/?view=property&property_create=1&locale=en');
  await page.getByRole('textbox', { name: 'Object name' }).fill(name);
  await page.locator('[name=property-type]').selectOption('custom');
  await page.locator('[name=property-custom-type]').fill(category);
  await page.locator('[name=property-value]').fill('250');
  await page.getByRole('button', { name: 'Create object' }).click();

  const retry = page.getByRole('button', { name: 'Retry refresh' });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect.poll(() => failedReads).toBe(2);
  await expect(retry).toBeEnabled();
  await expect(page.getByRole('textbox', { name: 'Object name' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Property', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'All objects' })).toBeVisible();
  expect(writes).toBe(1);
});

async function propertyFixture(page: Page) {
  const mock = createBankMock();
  const bicycle = {
    id: mockId(20),
    name: 'Bicycle',
    category: 'transport',
    icon: 'box',
    asset_id: mockId(2),
    version: 1,
    latest: { effective_date: '2026-01-05', quantity: '125' },
  };
  const state = {
    bicycle,
    objects: [bicycle],
    person: mockId(21),
    personIds: [] as string[],
    failOwnerReads: false,
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.pathname.endsWith('/property-objects'))
      return route.fulfill({ json: { objects: state.objects } });
    if (url.pathname.endsWith('/household'))
      return route.fulfill({
        json: {
          people: [{ id: state.person, name: 'Alex', version: 1, archived: false }],
          fields: [],
        },
      });
    if (url.pathname.endsWith('/valuations')) {
      expect(request.method()).toBe('GET');
      return route.fulfill({ json: { valuations: [bicycle.latest], next_cursor: null } });
    }
    if (url.pathname.endsWith('/owners')) {
      if (request.method() === 'POST') {
        const body = request.postDataJSON() as SetPropertyOwnersBody;
        expect(body.expected_version).toBe(bicycle.version);
        bicycle.version++;
        state.personIds = body.person_ids;
        return route.fulfill({ json: { object_id: bicycle.id } });
      }
      if (state.failOwnerReads)
        return route.fulfill({ status: 503, json: { code: 'service_unavailable' } });
      return route.fulfill({ json: { version: bicycle.version, person_ids: state.personIds } });
    }
    const response = mock.request(request.method(), url);
    return route.fulfill({
      status: response.status,
      json: response.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  return state;
}

test('property owners can be assigned and cleared from the detail without editing a valuation', async ({
  page,
}) => {
  const state = await propertyFixture(page);
  await page.goto('/?view=property&property_category=transport&locale=en');
  await expect(page.getByRole('heading', { name: 'Bicycle' })).toBeVisible();
  await expect(page.getByText('Latest valuation')).toHaveCount(0);
  await expect(page.locator('time[datetime="2026-01-05"]')).toHaveCount(1);
  const owner = page.getByRole('checkbox', { name: 'Alex' });
  await owner.check();
  // A failed background read on reconnect must preserve this unsaved selection.
  state.failOwnerReads = true;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  const reload = page.getByRole('button', { name: 'Reload saved version' });
  await expect(reload).toBeVisible();
  state.failOwnerReads = false;
  await reload.click();
  await expect(owner).toBeChecked();
  await expect(page.getByRole('button', { name: 'Save owners' })).toBeEnabled();
  state.failOwnerReads = true;
  await page.getByRole('button', { name: 'Save owners' }).click();
  const retryRefresh = page.getByRole('button', { name: 'Retry refresh' });
  await expect(retryRefresh).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Update valuation' })).toBeDisabled();
  state.failOwnerReads = false;
  await retryRefresh.click();
  await expect(page.getByText('Owners saved.')).toBeVisible();
  await page.reload();
  await expect(owner).toBeChecked();
  expect(state.personIds).toEqual([state.person]);
  await owner.uncheck();
  await page.getByRole('button', { name: 'Save owners' }).click();
  await expect(page.getByText('Owners saved.')).toBeVisible();
  await expect(owner).not.toBeChecked();
  expect(state.bicycle.version).toBe(3);
  expect(state.personIds).toEqual([]);
});

test('a valuation uses the committed ownership version after leaving a failed refresh', async ({
  page,
}) => {
  const state = await propertyFixture(page);
  const { bicycle } = state;
  await page.route('**/account-group-summary', (route) => {
    const total = { count: '1', subtotal: bicycle.latest.quantity, valuation_complete: true };
    return route.fulfill({
      json: {
        asset: {
          id: bicycle.asset_id,
          kind: 'fiat',
          code: 'EUR',
          decimal_places: 2,
          display_precision: 2,
          network: null,
          contract_address: null,
        },
        date: bicycle.latest.effective_date,
        capital: total.subtotal,
        valuation_complete: true,
        groups: [],
        property: {
          ...total,
          missing_assets: [],
          categories: [{ ...total, category: bicycle.category }],
        },
      },
    });
  });
  await page.route('**/property-objects/*/valuations', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const { expected_version, effective_date, quantity } = route
      .request()
      .postDataJSON() as SetPropertyValuationBody;
    if (expected_version !== bicycle.version)
      return route.fulfill({ status: 412, json: { code: 'precondition_failed' } });
    bicycle.version++;
    bicycle.latest = { effective_date, quantity };
    return route.fulfill({ json: { object_id: bicycle.id } });
  });
  await page.goto('/?view=property&property_category=transport&locale=en');
  await page.getByRole('checkbox', { name: 'Alex' }).check();
  state.failOwnerReads = true;
  await page.getByRole('button', { name: 'Save owners' }).click();
  await expect(page.getByRole('button', { name: 'Retry refresh' })).toBeEnabled();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  state.failOwnerReads = false;
  await page.getByRole('button', { name: /Bicycle/ }).click();
  await page.getByRole('button', { name: 'Update valuation' }).click();
  await page.locator('[name=property-value]').fill('240.25');
  await page.locator('[name=property-date]').fill('15/02/2026');
  const write = page.waitForResponse(
    (r) => r.url().endsWith('/valuations') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Save valuation' }).click();
  expect((await write).status()).toBe(200);
  await expect(page.getByText('Property saved.')).toBeVisible();
  await expect(page.locator('time[datetime="2026-02-15"]')).toBeVisible();
  expect(bicycle.latest).toEqual({ effective_date: '2026-02-15', quantity: '240.25' });
});

test('an uncertain ownership save can be retried after another property appears on reconnect', async ({
  page,
}) => {
  const state = await propertyFixture(page);
  const writes: { url: string; key: string | undefined; body: string | null }[] = [];
  await page.route('**/property-objects/*/owners', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    writes.push({
      url: request.url(),
      key: request.headers()['idempotency-key'],
      body: request.postData(),
    });
    if (writes.length === 1) {
      // The server committed the command, but its response never reached the browser.
      state.bicycle.version++;
      state.personIds = (request.postDataJSON() as SetPropertyOwnersBody).person_ids;
      return route.abort('connectionreset');
    }
    return route.fulfill({ json: { object_id: state.bicycle.id } });
  });
  await page.goto('/?view=property&property_category=transport&locale=en');
  await page.getByRole('checkbox', { name: 'Alex' }).check();
  await page.getByRole('button', { name: 'Save owners' }).click();
  const retry = page.getByRole('button', { name: 'Retry save' });
  await expect(retry).toBeEnabled();
  state.objects.push({ ...state.bicycle, id: mockId(22), name: 'Scooter' });
  const inventory = page.waitForResponse((r) => r.url().endsWith('/property-objects'));
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  expect((await inventory).ok()).toBe(true);
  await expect(page.getByRole('checkbox', { name: 'Alex' })).toBeDisabled();
  await retry.click();
  await expect(page.getByText('Owners saved.')).toBeVisible();
  expect(writes[0]?.key).toBeTruthy();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: /Scooter/ })).toBeVisible();
});

test('deactivation between retries preserves the property object and command identity', async ({
  page,
}) => {
  const mock = createBankMock();
  const writes: { url: string; key: string | undefined; body: string | null }[] = [];
  let enabled = true;
  await page.clock.install();
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.pathname === '/api/v1/plugins') {
      return route.fulfill({
        json: {
          plugins: [
            {
              id: 'valtally-property',
              source: 'bundled',
              available: true,
              enabled,
              preference_version: enabled ? 0 : 1,
            },
          ],
        },
      });
    }
    if (url.pathname === '/api/v1/plugins/valtally-property' && request.method() === 'PUT') {
      expect(request.headers()['if-match']).toBe('"1"');
      expect(request.postDataJSON()).toEqual({ enabled: true });
      enabled = true;
      return route.fulfill({ json: { enabled, version: 2 } });
    }
    if (url.pathname.endsWith('/property-objects')) return route.fulfill({ json: { objects: [] } });
    if (request.method() === 'POST' && url.pathname.includes('/property-objects/')) {
      writes.push({
        url: request.url(),
        key: request.headers()['idempotency-key'],
        body: request.postData(),
      });
      if (writes.length === 1) return route.abort('connectionreset');
      if (writes.length === 2) {
        enabled = false;
        return route.fulfill({ status: 404, json: { code: 'not_found' } });
      }
      return route.fulfill({ json: { object_id: url.pathname.split('/').at(-1) } });
    }
    const response = mock.request(request.method(), url);
    return route.fulfill({
      status: response.status,
      json: response.body,
      headers: { etag: '"synthetic-v1"' },
    });
  });
  await page.goto('/?view=property&property_create=1&locale=en');
  const name = page.getByRole('textbox', { name: 'Object name' });
  await name.fill('Synthetic property');
  await page.locator('[name=property-value]').fill('250');
  await page.getByRole('button', { name: 'Create object' }).click();
  const retry = page.getByRole('button', { name: 'Retry same save', exact: true });
  await retry.click();
  await expect.poll(() => writes.length).toBe(2);
  await page.clock.runFor(15001);
  await expect(name).toBeHidden();
  await page.getByRole('button', { name: 'Enable plugin and resume' }).click();
  await expect(name).toHaveValue('Synthetic property');
  await expect(name).toBeDisabled();
  await retry.click();
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[0]?.key).toBeTruthy();
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[2]).toEqual(writes[0]);
});
