import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Dialog,
  type Locator,
  type Page,
  type Request,
  type Response,
} from '@playwright/test';

import type {
  Account,
  Category,
  GetSession200,
  ListSpaces200,
  GetPreferences200,
  UpdatePreferencesBody,
  CreateAccountResult,
  CommitTransferBody,
  PreviewJournalCorrectionBody,
  ListJournal200,
  ListJournalHistory200,
  ListTags200,
  ListAccountPlugins200,
  PreviewJournalCorrection200,
} from '../../src/api/generated/valtally.js';

import sourceCatalog from '../../../../locales/web/en.json' with { type: 'json' };

const BRAND_NAMES = {
  en: 'Valtally',
  ru: 'Valtally',
  'en-XA': '[Ṽȧȧŀŧȧȧŀŀẏ]',
  'en-XB': '\u202eɅɐʅʇɐʅʅʎ\u202c',
} as const;

/**
 * The whole M0 surface against a real deployment in a real browser: bootstrap, sign-in,
 * sign-out, onboarding, the space settings, and the shell onboarding leads into.
 *
 * Everything is graded through the interface a person uses. The generated client makes
 * the requests, the browser decides whether the credential cookies are acceptable, and
 * the accessibility and layout checks run on what was actually rendered.
 */

/** Open the real settings route, retaining the address for a return to the workspace. */
async function openPreferences(page: Page): Promise<string | undefined> {
  // Initial session/catalog loading has no preference controls. Wait for the actual
  // screen before deciding whether settings navigation is needed.
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  if (await page.locator('select[name="locale"]').isVisible()) return undefined;
  const address = page.url();
  const url = new URL(address);
  if (url.pathname === '/settings') {
    await page.locator('a[href$="#general"]').click();
  } else {
    const settingsLink = page.locator('nav a[href="/settings"]');
    if (
      (await page.evaluate(() => matchMedia('(max-width: 1023px)').matches)) &&
      !(await settingsLink.isVisible())
    ) {
      await settingsLink.locator('xpath=ancestor::details[1]/summary').click();
    }
    await settingsLink.click();
  }
  await expect(page.locator('select[name="locale"]')).toBeVisible();
  return address;
}

async function returnFromPreferences(
  page: Page,
  address: string | undefined,
  locale?: string,
): Promise<void> {
  if (address === undefined) return;
  const url = new URL(address);
  if (url.pathname === '/settings') {
    const section =
      url.hash === '#plugins'
        ? '#features'
        : url.hash === '#subscription'
          ? '#access'
          : ['#features', '#access', '#connections'].includes(url.hash)
            ? url.hash
            : '#general';
    await page.locator(`a[href$="${section}"]`).click();
  } else {
    if (locale !== undefined) url.searchParams.delete('locale');
    if (locale !== undefined) await page.goto(url.toString());
    else await page.goBack();
  }
}

async function selectAppearance(page: Page, mode: string): Promise<void> {
  const address = await openPreferences(page);
  await saveAppearanceControl(page, page.locator('select[data-appearance-mode]'), 'mode', mode);
  await returnFromPreferences(page, address);
}

async function saveAppearanceControl(
  page: Page,
  control: Locator,
  field: 'mode' | 'theme' | 'layout',
  chosen: string,
): Promise<void> {
  await expect(control).toBeEnabled();
  const authenticated = await page.evaluate(async () => {
    const response = await fetch('/api/v1/auth/session');
    if (!response.ok) throw new Error('synthetic session state unavailable');
    return ((await response.json()) as GetSession200).authenticated;
  });
  if (!authenticated) {
    await control.selectOption(chosen);
    await expect(control).toHaveValue(chosen);
    return;
  }
  const saved = page.waitForResponse((response) => {
    const request = response.request();
    return (
      response.url().endsWith('/api/v1/preferences') &&
      request.method() === 'PUT' &&
      (request.postDataJSON() as UpdatePreferencesBody).appearance?.[field] === chosen
    );
  });
  const refreshed = page.waitForResponse(async (response) => {
    if (!response.url().endsWith('/api/v1/preferences') || response.request().method() !== 'GET')
      return false;
    return response.headers()['etag'] === (await saved).headers()['etag'];
  });
  await control.selectOption(chosen);
  expect((await saved).status()).toBe(200);
  expect((await refreshed).status()).toBe(200);
  await expect(control).toBeEnabled();
}

async function openJournalColumn(page: Page, column: string): Promise<Locator> {
  await expect(page.locator('[data-daily-journal]')).toBeVisible();
  const dialog = page.getByRole('region', { name: column, exact: true });
  if (!(await dialog.isVisible())) {
    const header = page.getByRole('button', { name: `Filter: ${column}`, exact: true });
    if (await header.count()) await header.click();
    else if (column === 'Date')
      await page.getByRole('button', { name: 'Period', exact: true }).click();
    else {
      const filters = page.getByRole('button', { name: 'Filters', exact: true });
      if ((await filters.getAttribute('aria-expanded')) !== 'true') await filters.click();
      await page
        .locator('[class*="columnFilterShortcuts"]')
        .getByRole('button', { name: column === 'Transaction' ? 'Category' : column, exact: true })
        .click();
    }
  }
  await expect(dialog).toBeVisible();
  return dialog;
}
async function openAccountPicker(page: Page): Promise<Locator> {
  await openJournalColumn(page, 'Accounts');
  return page.locator('[data-account-picker]');
}
async function waitForMobileNavigation(page: Page): Promise<void> {
  await expect(
    page
      .getByRole('navigation')
      .filter({ has: page.locator('a[href="/settings"]') })
      .locator('summary'),
  ).toBeVisible();
}
async function transactionConfirmation(
  locale: 'en' | 'ru' | 'en-XA' | 'en-XB',
  kind: 'discard' | 'details',
): Promise<string> {
  const ids = { discard: 'SNatym', details: 'XiNx0j' } as const;
  const id = ids[kind];
  if (locale === 'en') return sourceCatalog[id].defaultMessage;
  const path = locale === 'ru' ? 'web/ru.json' : `compiled/${locale}.json`;
  const catalog = JSON.parse(
    await readFile(new URL(`../../../../locales/${path}`, import.meta.url), 'utf8'),
  ) as Record<string, string | { type: number; value: string }[]>;
  const message = catalog[id];
  if (typeof message === 'string') return message;
  if (!Array.isArray(message) || message.some((part) => part.type !== 0))
    throw new Error(`Missing literal confirmation: ${locale}/${kind}`);
  return message.map((part) => part.value).join('');
}
async function respondToConfirmation(
  page: Page,
  action: () => Promise<void>,
  expectedMessage: string | null,
  accept = true,
): Promise<void> {
  let observed: { type: string; message: string } | undefined;
  let response: Promise<void> | undefined;
  const onDialog = (dialog: Dialog) => {
    observed = { type: dialog.type(), message: dialog.message() };
    response = expectedMessage !== null && accept ? dialog.accept() : dialog.dismiss();
  };
  page.on('dialog', onDialog);
  try {
    await action();
    if (response) await response;
  } finally {
    page.off('dialog', onDialog);
  }
  if (expectedMessage === null) expect(observed).toBeUndefined();
  else expect(observed).toEqual({ type: 'confirm', message: expectedMessage });
}
async function openAccountManagement(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Workspace navigation', exact: true })
    .getByRole('button', { name: 'Accounts', exact: true })
    .click();
}
async function selectJournalAccount(page: Page, name: string): Promise<void> {
  const picker = await openAccountPicker(page);
  await picker.getByRole('searchbox', { name: 'Find an account', exact: true }).fill(name);
  await picker.locator('button').filter({ hasText: name }).click();
  await expect(picker.locator('button').filter({ hasText: name })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.keyboard.press('Escape');
}

/** Compare the rendered control contract across page-specific CSS and themes. */
async function choiceAppearance(input: Locator) {
  await input.click();
  await expect(input).toHaveAttribute('placeholder', 'Search…');
  return input.evaluate((node) => {
    const control = node as HTMLInputElement;
    const style = getComputedStyle(control);
    const label = getComputedStyle(control.labels![0]!);
    const hint = getComputedStyle(control, '::placeholder');
    return {
      height: control.getBoundingClientRect().height,
      font: style.fontSize,
      line: style.lineHeight,
      padding: style.padding,
      radius: style.borderRadius,
      border: style.borderColor,
      background: style.backgroundColor,
      labelFont: label.fontSize,
      labelColor: label.color,
      labelLine: label.lineHeight,
      placeholderColor: hint.color,
    };
  });
}

async function selectEntryAccount(
  drawer: Locator,
  side: 'entry-source' | 'entry-destination',
  account: string,
): Promise<void> {
  await selectPicker(drawer.locator(`[data-searchable-select="${side}"]`), account);
}

async function selectSearchable(scope: Page | Locator, name: string, value: string): Promise<void> {
  await selectPicker(scope.locator(`[data-searchable-select="${name}"]`), value);
}

async function selectPicker(picker: Locator, value: string): Promise<void> {
  const input = picker.getByRole('combobox');
  await input.click();
  if (!value) {
    await input.fill('');
    await picker.locator('[data-option-id=""]').click();
  } else {
    const option = picker.locator(`[data-option-id="${value}"]`);
    if (!(await option.count())) await input.fill(value);
    if (await option.count()) await option.click();
    else await picker.getByRole('option', { name: value, exact: true }).click();
  }
  if (await picker.locator('[role="listbox"][aria-multiselectable="true"]').count())
    await input.press('Escape');
  await expect(input).toHaveAttribute('aria-expanded', 'false');
}

async function openSetupPanel(page: Page, panel: 'create' | 'imports'): Promise<void> {
  const button = page.locator(`[data-setup-panel="${panel}"]`);
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

async function expectSetupSpace(page: Page, timezone: string): Promise<void> {
  const spaces = await page.evaluate(
    async () =>
      (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { timezone: string; default_locale: string; base_asset: { code: string } }[];
      },
  );
  expect(spaces.spaces[0]).toMatchObject({
    timezone,
    default_locale: SPACE.locale,
    base_asset: { code: SPACE.currency },
  });
}

async function chooseEntry(picker: Locator, value: { label: string }): Promise<string> {
  await picker.click();
  await picker.fill(value.label.slice(0, 120));
  const options = picker.locator('..').getByRole('option');
  let chosen: string | undefined;
  await expect
    .poll(async () => {
      chosen = await options.evaluateAll(
        (nodes, name) => nodes.find((node) => node.textContent === name)?.id,
        value.label,
      );
      return chosen !== undefined;
    })
    .toBe(true);
  const id = chosen!.slice(-36);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  await picker.locator('..').locator(`[id="${chosen!}"]`).click();
  return id;
}

async function createEntryTag(drawer: Locator, name: string): Promise<void> {
  const picker = drawer.getByRole('combobox', { name: 'Tags', exact: true });
  await expect(picker).toBeVisible();
  await expect(drawer.getByText('Tags & comment', { exact: true })).toHaveCount(0);
  await picker.fill(name);
  const existing = drawer.getByRole('option', { name, exact: true });
  const create = drawer.getByRole('option', { name: `Create “${name}”`, exact: true });
  await expect(existing.or(create)).toBeVisible();
  if (await existing.count()) await existing.click();
  else {
    for (let index = 0; index < (await picker.locator('..').getByRole('option').count()); index++)
      await picker.press('ArrowDown');
    await picker.press('Enter');
  }
  await expect(
    drawer
      .locator('ul')
      .filter({ has: drawer.page().getByRole('button', { name: 'Remove tag' }) })
      .getByText(name, { exact: true }),
  ).toBeVisible();
  await expect(picker).toHaveAttribute('aria-expanded', 'true');
  await expect(picker).toBeFocused();
  await picker.press('Escape');
}

const USERNAME = 'owner';
const PASSWORD = 'synthetic-owner-passphrase';
const WRONG_PASSWORD = 'synthetic-wrong-passphrase';

/** Supplied by the verification entry point, which reads it as an operator would. */
const SETUP_SECRET = process.env['VALTALLY_E2E_SETUP_SECRET'] ?? '';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** The space onboarding creates: a Russian-speaking household counting days in Auckland. */
const SPACE = { currency: 'RUB', timezone: 'Pacific/Auckland', locale: 'ru' };
const UPDATED = { timezone: 'Europe/Moscow' };
const CONFLICT = {
  draft: 'Europe/Paris',
  confirmed: 'Pacific/Auckland',
  timezone: 'America/Toronto',
};
const MAX_MIXED_SPACE_NAME = `Ledger${'A'.repeat(32)}${'בית'.repeat(7)}${'9'.repeat(21)}`;

function pagedAccount(index: number): Record<string, unknown> {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  return {
    id,
    name: `Synthetic account ${String(index).padStart(3, '0')}`,
    account_type: 'generic',
    accounting_role: 'liability',
    normal_balance: 'credit',
    posting_sign_convention: 'debit_positive',
    asset_policy: {
      kind: 'single_asset',
      asset: {
        id: '20000000-0000-4000-8000-000000000002',
        code: SPACE.currency,
        kind: 'fiat',
        decimal_places: 2,
        display_precision: 2,
        network: null,
        contract_address: null,
      },
    },
    version: 1,
  };
}

function pagedCategory(index: number, direction: 'expense' | 'income' = 'expense') {
  return {
    id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: `Synthetic ${direction} category ${String(index).padStart(3, '0')}`,
    direction,
    version: 1,
  };
}

/**
 * The locales this suite grades. `en` and `ru` ship; the other two are generated from
 * English and exist only to be tested against, which is why an explicit request is the
 * only way to select one.
 */
const GRADED_LOCALES = ['en', 'ru', 'en-XA', 'en-XB'] as const;

const MESSAGE_IDENTIFIERS = Object.keys(sourceCatalog);

async function auditAccessibility(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (violation) =>
        `${violation.id}: ${violation.help} (${violation.nodes.map((node) => node.target.join(' ')).join('; ')})`,
    ),
  ).toEqual([]);
}

async function revealSections(navigation: Locator) {
  await expect(navigation).toBeVisible();
  const closed = navigation.locator('details:not([open]) > summary');
  if (await closed.isVisible()) await closed.click();
}

async function openCategories(page: Page) {
  const navigation = page.getByRole('navigation', { name: 'Manage your finances' });
  await revealSections(navigation);
  await navigation.getByRole('button', { name: 'Categories & tags', exact: true }).click();
}

async function optionValues(select: Locator): Promise<string[]> {
  const options = select.locator('option');
  const count = await options.count();
  return Promise.all(
    Array.from(
      { length: count },
      async (_value, index) => (await options.nth(index).getAttribute('value')) ?? '',
    ),
  );
}

/**
 * A message identifier reaching a person means the catalog was not applied. Checking the
 * identifiers the extractor actually produced is exact, where a pattern for "looks like
 * an identifier" would flag ordinary words.
 */
async function expectNoRawMessageIdentifier(page: Page): Promise<void> {
  const rendered = await page.evaluate(() => document.body.innerText);
  expect(MESSAGE_IDENTIFIERS.filter((id) => rendered.includes(id))).toEqual([]);
}

/** Nothing may be cut off, and nothing may push the document sideways. */
async function expectNothingClipped(page: Page): Promise<void> {
  const clipped = await page.evaluate(() => {
    // Form controls scroll their own content by design — a select is a widget, not a
    // layout box — so what is graded here is the text around them and the page itself.
    const widgets = new Set(['SELECT', 'INPUT', 'TEXTAREA']);
    const overflowing = [...document.querySelectorAll('body *')].filter((element) => {
      const box = element as HTMLElement;
      return (
        !widgets.has(box.tagName) &&
        box.checkVisibility() &&
        box.clientWidth > 0 &&
        box.scrollWidth > box.clientWidth + 1 &&
        getComputedStyle(box).overflow === 'visible'
      );
    });
    return {
      sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      elements: overflowing.slice(0, 5).map((element) => ({
        selector: element.tagName.toLowerCase() + '.' + element.className,
        parent: element.parentElement?.className,
        grandparent: element.parentElement?.parentElement?.className,
        table: element.closest('table')?.className,
        client: element.clientWidth,
        scroll: element.scrollWidth,
        whiteSpace: getComputedStyle(element).whiteSpace,
        overflowWrap: getComputedStyle(element).overflowWrap,
      })),
    };
  });

  expect(clipped).toEqual({ sideways: false, elements: [] });
}

test('layout QA ignores collapsed disclosure contents and rejects rendered overflow', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.evaluate(() => {
    const details = document.createElement('details');
    details.setAttribute('data-synthetic-layout-probe', '');
    const summary = document.createElement('summary');
    summary.textContent = 'Synthetic layout probe';
    const content = document.createElement('p');
    content.style.width = '40px';
    content.textContent = 'SyntheticUnbrokenOverflow'.repeat(4);
    details.append(summary, content);
    document.body.append(details);
  });
  await expectNothingClipped(page);
  await page.locator('[data-synthetic-layout-probe]').evaluate((details) => {
    (details as HTMLDetailsElement).open = true;
  });
  await expect(expectNothingClipped(page)).rejects.toThrow();
});

async function documentLocale(page: Page): Promise<{ lang: string; dir: string }> {
  return page.evaluate(() => ({
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
  }));
}

/** What a screen must hold in any locale, whatever the words happen to be. */
async function expectRendersCleanly(page: Page, locale: string): Promise<void> {
  // Polled, because the catalog for a non-source locale is fetched before it is applied
  // and the document's language follows the catalog rather than the navigation.
  await expect
    .poll(() => documentLocale(page))
    .toEqual({
      lang: locale,
      dir: locale === 'en-XB' ? 'rtl' : 'ltr',
    });
  await expectNoRawMessageIdentifier(page);
  await expectNothingClipped(page);
  await auditAccessibility(page);
}

/** The label of whatever currently has focus, which is what a keyboard user perceives. */
async function focusedLabel(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (active === null) {
      return '';
    }
    if (active instanceof HTMLInputElement || active instanceof HTMLSelectElement) {
      return active.labels?.[0]?.textContent?.trim() ?? '';
    }
    return active.textContent?.trim() ?? '';
  });
}

/** Whether the focused element actually draws a focus indicator. */
async function focusIsVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) {
      return false;
    }
    const style = getComputedStyle(active);
    return active.matches(':focus-visible') && Number.parseFloat(style.outlineWidth) > 0;
  });
}

async function signIn(page: Page): Promise<void> {
  await page.locator('input[name="username"]').fill(USERNAME);
  await page.locator('input[name="password"]').fill(PASSWORD);
  const established = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/auth/session') && response.request().method() === 'POST',
  );
  await page.locator('form button[type="submit"]').click();
  expect((await established).status()).toBe(200);
  // Signed in only once the credential form is gone; navigating before that would
  // abandon the request that was establishing the session.
  await expect(page.locator('input[name="password"]')).toHaveCount(0);
}

/**
 * Headless Chromium keeps parallel pages visibly rendered, so selecting a page does not
 * emit the visibility event a headed browser emits. Bring it forward, then deliver that
 * browser event to the real page and query client.
 */
async function returnToPage(page: Page): Promise<void> {
  await page.bringToFront();
  await page.evaluate(() => {
    globalThis.dispatchEvent(new Event('visibilitychange'));
  });
}

type ProductionLocale = 'en' | 'ru' | 'fr';

async function openLocaleClients(browser: Browser): Promise<{
  readonly context: BrowserContext;
  readonly first: Page;
  readonly second: Page;
  readonly firstLocale: Locator;
  readonly current: ProductionLocale;
  readonly advanced: ProductionLocale;
}> {
  const context = await browser.newContext();
  const first = await context.newPage();
  await first.goto('/login');
  const initialRead = first.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/preferences') && response.request().method() === 'GET',
  );
  await signIn(first);
  const initial = await initialRead;
  expect(initial.status()).toBe(200);
  const initialBody = (await initial.json()) as { readonly ui_locale: unknown };
  expect([null, 'en', 'ru', 'fr']).toContain(initialBody.ui_locale);
  const current: ProductionLocale =
    initialBody.ui_locale === 'fr' ? 'fr' : initialBody.ui_locale === 'ru' ? 'ru' : 'en';

  await openPreferences(first);
  const firstLocale = first.locator('select[name="locale"]');
  await expect(firstLocale).toBeEnabled();
  await expect(firstLocale).toHaveValue(current);

  const second = await context.newPage();
  const secondRead = second.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/preferences') && response.request().method() === 'GET',
  );
  await second.goto('/settings');
  const secondInitial = await secondRead;
  expect(secondInitial.status()).toBe(200);
  expect((await secondInitial.json()) as { readonly ui_locale: unknown }).toEqual(initialBody);

  const secondLocale = second.locator('select[name="locale"]');
  await expect(secondLocale).toBeEnabled();
  await expect(secondLocale).toHaveValue(current);

  return {
    context,
    first,
    second,
    firstLocale,
    current,
    advanced: current === 'en' ? 'ru' : 'en',
  };
}

async function saveAccountLocale(page: Page, chosen: ProductionLocale): Promise<void> {
  const address = await openPreferences(page);
  const locale = page.locator('select[name="locale"]');
  await expect(locale).toBeEnabled();
  // Select even the current value: an explicit URL locale must yield to the account.
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/preferences') &&
      response.request().method() === 'PUT' &&
      Object.keys(response.request().postDataJSON() as UpdatePreferencesBody).length === 1 &&
      (response.request().postDataJSON() as UpdatePreferencesBody).ui_locale === chosen,
  );
  const refreshed = page.waitForResponse(async (response) => {
    if (!response.url().endsWith('/api/v1/preferences') || response.request().method() !== 'GET')
      return false;
    return response.headers()['etag'] === (await saved).headers()['etag'];
  });
  await locale.selectOption(chosen);
  expect((await saved).status()).toBe(200);
  expect((await refreshed).status()).toBe(200);
  await expect(locale).toBeEnabled();
  await expect(locale).toHaveValue(chosen);
  await returnFromPreferences(page, address, chosen);
}

/** A second settings tab changes the account language while a form stays open. */
async function saveLocaleInAnotherTab(page: Page, chosen: ProductionLocale): Promise<void> {
  const settings = await page.context().newPage();
  try {
    await settings.goto('/settings');
    await saveAccountLocale(settings, chosen);
  } finally {
    await settings.close();
  }
  await page.bringToFront();
  // Focus refetch is disabled. Deliver a reconnect to the actual query client so
  // the open form observes the updated account preference without unmounting.
  const refreshed = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/preferences') && response.request().method() === 'GET',
  );
  await page.evaluate(() => {
    globalThis.dispatchEvent(new Event('offline'));
    globalThis.dispatchEvent(new Event('online'));
  });
  expect((await refreshed).status()).toBe(200);
  await expect(page.locator('html')).toHaveAttribute('lang', chosen);
}

test.describe.serial('before this instance has an owner', () => {
  // One fresh instance can render the bootstrap screen in every locale before the single
  // owner exists, so the pre-auth surface is graded in all four without needing four
  // instances.
  for (const locale of GRADED_LOCALES) {
    test(`renders the bootstrap screen in ${locale}`, async ({ browser }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(`/setup?locale=${locale}`);

        await expect(page.locator('form button[type="submit"]')).toBeVisible();
        await expectRendersCleanly(page, locale);
      } finally {
        await context.close();
      }
    });
  }
});

test('appearance works with denied storage and follows later system changes', async ({
  browser,
}) => {
  const context = await browser.newContext({ colorScheme: 'dark' });
  await context.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Synthetic storage refusal', 'SecurityError');
      },
    });
  });
  const page = await context.newPage();
  try {
    await page.goto('/?locale=en');
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
    await selectAppearance(page, 'light');
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
    await auditAccessibility(page);
  } finally {
    await context.close();
  }
});

test.describe.serial('owner onboarding', () => {
  // One browser context for the whole flow. Bootstrap, sign-out, and sign-in are steps
  // of a single session's life, so they share the cookie jar and history a person has.
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('the setup screen is accessible, and keyboard order follows the form', async () => {
    const response = await page.goto('/');

    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Set up this instance' })).toBeVisible();
    await expect(page).toHaveURL(/\/setup$/);
    await auditAccessibility(page);

    // The language switcher comes first on every screen, because choosing one is the
    // first step of onboarding and has to be reachable before anything is filled in.
    const expectedOrder = [
      'Language',
      'Username',
      'Password',
      'Confirm password',
      'Setup key',
      'Create owner',
    ];
    const observed: string[] = [];
    for (let step = 0; step < expectedOrder.length; step += 1) {
      await page.keyboard.press('Tab');
      observed.push(await focusedLabel(page));
      expect(await focusIsVisible(page)).toBe(true);
    }

    expect(observed).toEqual(expectedOrder);

    // Choosing a language here, before an owner or a session exists, is the pre-auth
    // device preference. Sign-out keeps non-sensitive device preferences.
    await page.locator('select[name="locale"]').selectOption('en');
  });

  test('the shell carries its security headers and registers no service worker', async () => {
    const response = await page.goto('/setup');
    const headers = response?.headers() ?? {};

    expect(headers['content-security-policy']).toContain("default-src 'none'");
    expect(headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['cache-control']).toBe('no-store');

    const workers = await page.evaluate(async () => ({
      controller: navigator.serviceWorker.controller !== null,
      registrations: (await navigator.serviceWorker.getRegistrations()).length,
    }));
    expect(workers).toEqual({ controller: false, registrations: 0 });
  });

  test('the owner bootstraps through the generated client and reaches onboarding', async () => {
    await page.goto('/setup');

    await page.getByLabel('Username').fill(USERNAME);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByLabel('Confirm password').fill(PASSWORD);
    await page.getByLabel('Setup key').fill(SETUP_SECRET);

    const bootstrap = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/setup/owner') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Create owner' }).click();
    const created = await bootstrap;

    expect(created.status()).toBe(201);
    expect(created.headers()['cache-control']).toBe('no-store');
    // An owner with no space lands on onboarding, which is where the flow continues.
    await expect(page.getByRole('heading', { name: 'Set up your finances' })).toBeVisible();
    await auditAccessibility(page);
  });

  test('the session cookie is the __Host- credential the specification requires', async () => {
    const cookies = await context.cookies();
    const session = cookies.find((cookie) => cookie.name === '__Host-valtally_session');

    expect(session?.httpOnly).toBe(true);
    expect(session?.secure).toBe(true);
    expect(session?.path).toBe('/');
    expect(session?.sameSite).toBe('Lax');
  });

  test('signing out clears client-held state and cannot be walked back into', async () => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem('valtally-e2e-draft', 'left-behind');
      sessionStorage.setItem('valtally-e2e-draft', 'left-behind');
      localStorage.setItem(
        'valtally.account-group.00000000-0000-4000-8000-000000000001.money',
        'false',
      );
      localStorage.setItem(
        'valtally.budget.baseline.00000000-0000-4000-8000-000000000002',
        'payments',
      );
    });

    await page.locator('button[name="sign-out"]').click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    // Everything the session owned is gone; only non-sensitive device choices remain.
    const stored = await page.evaluate(() => ({
      local: Object.keys(localStorage).sort(),
      session: sessionStorage.length,
    }));
    expect(stored.session).toBe(0);
    expect(stored.local).toContain('valtally.locale');
    expect(
      stored.local.filter(
        (key) =>
          ![
            'valtally.locale',
            'valtally.appearance.mode',
            'valtally.appearance.theme',
            'valtally.appearance.layout',
            'valtally.account-group.00000000-0000-4000-8000-000000000001.money',
            'valtally.budget.baseline.00000000-0000-4000-8000-000000000002',
          ].includes(key),
      ),
    ).toEqual([]);
    const displayChoices = () =>
      page.evaluate(() => [
        localStorage.getItem('valtally.account-group.00000000-0000-4000-8000-000000000001.money'),
        localStorage.getItem('valtally.budget.baseline.00000000-0000-4000-8000-000000000002'),
      ]);
    expect(await displayChoices()).toEqual(['false', 'payments']);
    await page.reload();
    expect(await displayChoices()).toEqual(['false', 'payments']);

    const cookies = await context.cookies();
    expect(cookies.some((cookie) => cookie.name === '__Host-valtally_session')).toBe(false);

    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Set up your finances' })).toHaveCount(0);
  });

  test('the sign-in screen is accessible and reports a refused attempt safely', async () => {
    await page.goto('/login');
    await auditAccessibility(page);

    await page.getByLabel('Username').fill(USERNAME);
    await page.getByLabel('Password').fill(WRONG_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toHaveText('That username and password do not match an account.');
    await expectNoRawMessageIdentifier(page);
    await auditAccessibility(page);
  });

  test('the owner signs back in through the generated client', async () => {
    await page.goto('/login');

    const established = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/auth/session') && response.request().method() === 'POST',
    );
    await signIn(page);

    expect((await established).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Set up your finances' })).toBeVisible();
  });

  test('a failed speculative workspace download leaves onboarding available', async () => {
    const list = /\/api\/v1\/spaces(?:\?.*)?$/;
    const workspace = /\/assets\/space-(?!assets-|cache-)[\w-]+\.js$/;
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(list, async (route) => {
      await pending;
      await route.continue();
    });
    await page.route(workspace, (route) => route.abort());
    try {
      const failed = page.waitForEvent('requestfailed', (request) => workspace.test(request.url()));
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await failed;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      release();
      await expect(page.getByRole('heading', { name: 'Set up your finances' })).toBeVisible();
    } finally {
      release();
      await page.unroute(list);
      await page.unroute(workspace);
    }
  });

  test('a failed initial space list never opens onboarding', async () => {
    const listUrl = /\/api\/v1\/spaces(?:\?.*)?$/;
    await page.route(listUrl, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'internal_error',
          correlation_id: 'synthetic-list-failure',
        }),
      });
    });

    try {
      await page.goto('/');

      await expect(page.getByRole('alert')).toHaveText('Cannot reach Valtally. Try again shortly.');
      await expect(page.locator('form[name="space"]')).toHaveCount(0);
    } finally {
      await page.unroute(listUrl);
    }
  });

  test('the closed bootstrap route is no longer reachable from the interface', async () => {
    await page.goto('/setup');

    await expect(page.getByRole('heading', { name: 'Set up this instance' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Set up your finances' })).toBeVisible();
  });
});

test.describe.serial('onboarding under a development pseudolocale', () => {
  // Before the space exists, because onboarding is only reachable until it does. Each
  // locale gets a fresh context and selects itself by explicit request, so neither
  // writes an account preference the later flows would inherit.
  for (const locale of ['en-XA', 'en-XB'] as const) {
    test(`renders onboarding and submits a usable space language in ${locale}`, async ({
      browser,
    }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(`/login?locale=${locale}`);
        await signIn(page);

        await expect(page.locator('form[name="space"]')).toBeVisible();
        await expectRendersCleanly(page, locale);

        const offered = await page
          .locator('select[name="default_locale"] option')
          .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));

        // The interface may run in a pseudolocale; a space's own language may not be one,
        // so the pseudolocale is not on offer here.
        expect(offered).not.toContain(locale);

        // What the form will actually send, which is the only thing the server sees. A
        // single select holding a value none of its options carry does not show empty —
        // the browser reselects the first option — so the screen can read `English` while
        // the component still holds a pseudolocale. Reading the request is the only way
        // to catch that disagreement, and aborting it keeps the one space uncreated.
        let submitted: Record<string, unknown> | undefined;
        await page.route('**/api/v1/spaces', async (route) => {
          if (route.request().method() !== 'POST') {
            await route.fallback();
            return;
          }
          submitted = route.request().postDataJSON() as Record<string, unknown>;
          await route.abort();
        });

        await page.locator('form[name="space"] button[type="submit"]').click();
        await expect.poll(() => submitted).toBeDefined();

        expect(offered).toContain(submitted?.['default_locale']);
        expect(submitted).not.toHaveProperty('name');
      } finally {
        await context.close();
      }
    });
  }
});

test.describe.serial('choosing a language and creating the space', () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('offers only the locales this release ships, before anyone has signed in', async () => {
    await page.goto('/login');
    // The screen resolves the session before it renders the form, so wait for the
    // control rather than reading an empty list from a page that is still loading.
    await expect(page.locator('select[name="locale"]')).toBeVisible();

    const offered = await page
      .locator('select[name="locale"] option')
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));

    // The pseudolocales exist for this suite, and are deliberately not on offer.
    expect(offered).toEqual(['en', 'ru', 'fr']);
  });

  test('switches the whole pre-auth screen into Russian and keeps it', async () => {
    await page.goto('/login');
    await page.locator('select[name="locale"]').selectOption('ru');

    await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
    expect(await documentLocale(page)).toEqual({ lang: 'ru', dir: 'ltr' });
    await expectNoRawMessageIdentifier(page);

    // Chosen before any session existed, and still chosen after a reload.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
  });

  test('signs in and reaches onboarding, still in Russian', async () => {
    await page.goto('/login');
    await signIn(page);

    await expect(page.getByRole('heading', { name: 'Настройка финансов' })).toBeVisible();
    await auditAccessibility(page);
    await expectNoRawMessageIdentifier(page);
  });

  test('keeps entered data when the language changes in the middle of the form', async () => {
    await page.goto('/');

    await page.locator('select[name="base_asset_code"]').selectOption(SPACE.currency);

    await page.locator('select[name="locale"]').selectOption('en');

    await expect(page.getByRole('heading', { name: 'Set up your finances' })).toBeVisible();
    await expect(page.locator('form[name="space"] input[name="name"]')).toHaveCount(0);
    await expect(page.locator('select[name="base_asset_code"]')).toHaveValue(SPACE.currency);
    await expectNoRawMessageIdentifier(page);
  });

  test('the onboarding form is accessible and keyboard order follows it', async () => {
    await page.goto('/');
    await expect(page.locator('form[name="space"]')).toBeVisible();
    await expect(page.locator('select[name="locale"]')).toBeEnabled();
    await auditAccessibility(page);

    const expected = ['Language', 'Reporting currency', 'Timezone', 'Report language'];
    const observed: string[] = [];
    for (let step = 0; step < expected.length; step += 1) {
      await page.keyboard.press('Tab');
      observed.push(await focusedLabel(page));
      expect(await focusIsVisible(page), 'Focus at ' + observed.at(-1)).toBe(true);
    }

    expect(observed).toEqual(expected);
  });

  test('creates one space and revalidates a stale onboarding tab when it returns', async () => {
    await page.goto('/');
    await expect(page.locator('form[name="space"]')).toBeVisible();

    const creator = await context.newPage();
    await creator.goto('/');
    await expect(creator.locator('form[name="space"]')).toBeVisible();

    await creator.locator('select[name="base_asset_code"]').selectOption(SPACE.currency);
    await creator.locator('select[name="timezone"]').selectOption(SPACE.timezone);
    await creator.locator('select[name="default_locale"]').selectOption(SPACE.locale);

    const listUrl = /\/api\/v1\/spaces(?:\?.*)?$/;
    let releaseRefetch = (): void => undefined;
    const heldRefetch = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    let finishRefetch = (): void => undefined;
    const completedRefetch = new Promise<void>((resolve) => {
      finishRefetch = resolve;
    });
    let refetchStarted = false;
    let postCount = 0;
    await creator.route(listUrl, async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        postCount += 1;
        await route.fallback();
        return;
      }
      if (request.method() !== 'GET') {
        await route.fallback();
        return;
      }
      refetchStarted = true;
      await heldRefetch;
      try {
        await route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Internal Server Error',
            status: 500,
            code: 'internal_error',
            correlation_id: 'synthetic-refetch-failure',
          }),
        });
      } finally {
        finishRefetch();
      }
    });

    let staleReads = 0;
    await page.route(listUrl, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      staleReads += 1;
      if (staleReads === 1) {
        await route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Internal Server Error',
            status: 500,
            code: 'internal_error',
            correlation_id: 'synthetic-stale-tab-list-failure',
          }),
        });
        return;
      }
      await route.fallback();
    });

    try {
      const created = creator.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/spaces') && response.request().method() === 'POST',
      );
      await creator.locator('form[name="space"] button[type="submit"]').click();
      expect((await created).status()).toBe(201);
      await expect.poll(() => refetchStarted).toBe(true);

      // The successful creation retires onboarding before the revalidation can answer.
      await expect(creator.locator('form[name="space"]')).toHaveCount(0);
      expect(postCount).toBe(1);

      // The other tab still has a confirmed empty list. If it returns while offline,
      // the focus refetch is paused before any request starts; that uncertainty still
      // cannot leave creation open.
      await context.setOffline(true);
      try {
        expect(await page.evaluate(() => navigator.onLine)).toBe(false);
        await returnToPage(page);
        await expect(page.locator('form[name="space"]')).toHaveCount(0);
        expect(staleReads).toBe(0);
      } finally {
        await context.setOffline(false);
      }

      // Reconnection continues that same real query. Its controlled failure must retain
      // the already-reviewed unavailable state rather than restore stale onboarding.
      expect(await page.evaluate(() => navigator.onLine)).toBe(true);
      await expect.poll(() => staleReads).toBe(1);
      await expect(page.getByRole('alert')).toHaveText('Cannot reach Valtally. Try again shortly.');
      await expect(page.locator('form[name="space"]')).toHaveCount(0);

      // A later successful return retires the stale tab into the existing space too.
      await creator.bringToFront();
      const refreshed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/spaces' &&
          response.request().method() === 'GET',
      );
      await returnToPage(page);
      expect((await refreshed).status()).toBe(200);
      await expect(page.getByRole('link', { name: 'Valtally' })).toBeVisible();
      await expect(page.locator('form[name="space"]')).toHaveCount(0);

      releaseRefetch();
      await completedRefetch;
      await expect(creator.getByRole('link', { name: 'Valtally' })).toBeVisible();
      await expect(creator.locator('form[name="space"]')).toHaveCount(0);
      expect(postCount).toBe(1);
    } finally {
      releaseRefetch();
      if (refetchStarted) {
        await completedRefetch;
      }
      await page.unroute(listUrl);
      await creator.unroute(listUrl);
      await creator.close();
      await page.bringToFront();
    }

    // Creating related objects must not expose a return that abandons the account draft.
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    const firstOperation = page.getByRole('dialog');
    await firstOperation.getByRole('button', { name: 'Create account', exact: true }).click();
    await firstOperation
      .getByLabel('Account name', { exact: true })
      .fill('Synthetic inline account draft');
    await firstOperation
      .locator('[data-searchable-select="create-account-wallet"]')
      .getByRole('combobox')
      .click();
    await firstOperation.getByRole('button', { name: 'Add wallet', exact: true }).click();
    await expect(
      firstOperation.getByRole('button', { name: 'Back to transaction', exact: true }),
    ).toHaveCount(0);
    await expect(
      firstOperation.getByRole('button', { name: 'Back to account', exact: true }),
    ).toHaveCount(1);
    await firstOperation.getByRole('button', { name: 'Back to account', exact: true }).click();
    await expect(firstOperation.getByLabel('Account name', { exact: true })).toHaveValue(
      'Synthetic inline account draft',
    );
    await firstOperation.getByRole('button', { name: 'Back to transaction', exact: true }).click();
    await expect(
      firstOperation.getByRole('button', { name: 'Create account', exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    // The everyday landing view is the real journal; configuration remains reachable.
    await expect(page.getByRole('heading', { name: 'Journal', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Accounts & import', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Accounts', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Opening balances', exact: true })).toHaveCount(0);
    await expect(
      page
        .getByRole('navigation', { name: 'Account setup' })
        .getByRole('button', { name: 'Add account', exact: true }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Import history', exact: true }).click();
    await openSetupPanel(page, 'create');
    await page
      .locator('form[name=account] input[name=name]')
      .fill('Synthetic retained setup draft');
    await openSetupPanel(page, 'imports');
    await expect(page.locator('section[aria-labelledby=import-title]')).toBeVisible();
    await expect(page.locator('form[name=account]')).toBeHidden();
    await openSetupPanel(page, 'create');
    await expect(page.locator('form[name=account] input[name=name]')).toHaveValue(
      'Synthetic retained setup draft',
    );
    await expect(page.locator('[data-setup-panel]')).toHaveCount(2);
    await expect(page.locator('[data-setup-panel=accounts]')).toHaveCount(0);
    await expect(page.locator('[data-setup-panel=transfers]')).toHaveCount(0);
    await page.goto('/?view=setup&panel=transfers&locale=en');
    await expect(page.locator('[data-setup-panel=create]')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('select[name="transfer_source_account"]')).toHaveCount(0);
    // The preserved setup view retains the space settings and configuration tools.
    await expect(page.getByRole('link', { name: 'Valtally' })).toBeVisible();
    await expectSetupSpace(page, SPACE.timezone);
    await auditAccessibility(page);
    await expectNoRawMessageIdentifier(page);
  });

  test('the three settings survive a reload, each still what it was chosen as', async () => {
    await page.reload();

    await expect(page.getByRole('link', { name: 'Valtally' })).toBeVisible();
    await expectSetupSpace(page, SPACE.timezone);
    // The interface is English because that is what the switcher was last set to, while
    // the space's own language stayed Russian. They are separate settings.
    expect((await documentLocale(page)).lang).toBe('en');
  });

  test('creates and reads a generic liability account with one stable retry identity', async () => {
    await saveAccountLocale(page, 'en');
    await page.goto('/?view=setup');
    await openSetupPanel(page, 'create');
    const form = page.locator('form[name="account"]');
    await expect(form).toBeVisible();
    await expect(page.locator('section[aria-labelledby="accounts-title"]')).toBeHidden();

    await form.getByText('Additional settings', { exact: true }).click();
    const group = form.locator('select[name="account_group"]');
    expect(await optionValues(group)).toEqual([
      'money',
      'receivables',
      'liabilities',
      'investments',
      'property',
    ]);
    await group.selectOption('money');
    expect(await optionValues(form.locator('select[name="account_type"]'))).toEqual([
      'generic',
      'cash',
      'bank',
    ]);
    await group.selectOption('liabilities');
    await expect(form.locator('select[name="accounting_role"]')).toHaveCount(0);

    // Every new account message follows the active interface locale without disturbing
    // what was entered. Returning to English keeps the assertions below independent of
    // the language chosen for the space itself.
    await form.locator('input[name="name"]').fill('Synthetic liability');
    await saveLocaleInAnotherTab(page, 'ru');
    await expectRendersCleanly(page, 'ru');
    await expect(form.locator('input[name="name"]')).toHaveValue('Synthetic liability');
    await saveLocaleInAnotherTab(page, 'en');
    await expectRendersCleanly(page, 'en');

    // Server field issues are attached to the corresponding control and are not left as
    // an alert differentiated only by colour.
    await form.locator('input[name="name"]').fill('');
    const rejected = page.waitForResponse(
      (response) =>
        /\/api\/v1\/spaces\/[0-9a-f-]+\/accounts$/.test(response.url()) &&
        response.request().method() === 'POST',
    );
    await form.getByRole('button', { name: 'Create account' }).click();
    expect((await rejected).status()).toBe(422);
    await expect(form.locator('input[name="name"]')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('Give the account a name of up to 80 characters.')).toBeVisible();
    await auditAccessibility(page);

    await form.locator('input[name="name"]').fill('Synthetic liability');
    await group.selectOption('liabilities');

    const accountCollection = /\/api\/v1\/spaces\/[0-9a-f-]+\/accounts$/;
    const accountDetail = /\/api\/v1\/spaces\/[0-9a-f-]+\/accounts\/[0-9a-f-]+$/;
    const retryKeyDigests: string[] = [];
    let submitted: Record<string, unknown> | undefined;
    await page.route(accountCollection, async (route) => {
      const request = route.request();
      if (request.method() !== 'POST') {
        await route.fallback();
        return;
      }
      const key = request.headers()['idempotency-key'];
      if (key === undefined || key.length === 0) {
        throw new Error('account command omitted its idempotency key');
      }
      retryKeyDigests.push(createHash('sha256').update(key).digest('hex'));
      submitted = request.postDataJSON() as Record<string, unknown>;
      if (retryKeyDigests.length === 1) {
        await route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'idempotency_conflict',
            correlation_id: 'synthetic-account-conflict',
          }),
        });
        return;
      }
      if (retryKeyDigests.length === 2) {
        const committed = await route.fetch();
        expect(committed.status()).toBe(201);
        // The server committed, but the caller cannot know that from this response.
        // Its next attempt must use the same key and replay the one durable result.
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Service Unavailable',
            status: 503,
            code: 'internal_error',
            correlation_id: 'synthetic-account-uncertain-commit',
          }),
        });
        return;
      }
      await route.fallback();
    });
    let detailReads = 0;
    await page.route(accountDetail, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      detailReads += 1;
      if (detailReads === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Service Unavailable',
            status: 503,
            code: 'internal_error',
            correlation_id: 'synthetic-account-read-retry',
          }),
        });
        return;
      }
      await route.fallback();
    });

    try {
      await form.getByRole('button', { name: 'Create account' }).click();
      await expect(page.getByRole('alert')).toHaveText(
        'This retry key was already used for a different request. Try again with a new key.',
      );

      await form.getByRole('button', { name: 'Create account' }).click();
      await expect(page.getByRole('alert')).toHaveText(
        'The request could not be completed. Try again. If it keeps failing, contact the person who manages this instance.',
      );

      const createdPromise = page.waitForResponse(
        (response) =>
          accountCollection.test(response.url()) && response.request().method() === 'POST',
      );
      const readPromise = page.waitForResponse(
        (response) => accountDetail.test(response.url()) && response.request().method() === 'GET',
      );
      await page.getByRole('button', { name: 'Try again', exact: true }).click();
      const created = await createdPromise;
      const failedRead = await readPromise;

      expect(created.status()).toBe(201);
      expect(failedRead.status()).toBe(503);
      expect(retryKeyDigests).toHaveLength(3);
      expect(retryKeyDigests[0]).not.toBe(retryKeyDigests[1]);
      expect(retryKeyDigests[2]).toBe(retryKeyDigests[1]);
      expect(submitted).toMatchObject({
        name: 'Synthetic liability',
        account_type: 'generic',
        accounting_role: 'liability',
        asset_policy: { kind: 'single_asset' },
      });

      // A transient read-back failure never reopens the mutation form. The explicit
      // retry performs only GET and recovers the account that the server committed.
      await expect(form).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Reload account' })).toBeVisible();
      const retryReadPromise = page.waitForResponse(
        (response) => accountDetail.test(response.url()) && response.request().method() === 'GET',
      );
      await page.getByRole('button', { name: 'Reload account' }).click();
      const read = await retryReadPromise;
      expect(read.status()).toBe(200);
      expect(detailReads).toBe(2);
      expect(retryKeyDigests).toHaveLength(3);
      const readBody = (await read.json()) as { readonly id: string };
      const createBody = (await created.json()) as { readonly account_id: string };
      expect(readBody.id).toBe(createBody.account_id);

      await expect(page).toHaveURL(/view=accounts/);
      await expect(page.getByText('Synthetic liability', { exact: true })).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: 'Account created' })).toBeVisible();
      await expect(form).toHaveCount(0);
      expect(retryKeyDigests).toHaveLength(3);
      await expectRendersCleanly(page, 'en');
    } finally {
      await page.unroute(accountCollection);
      await page.unroute(accountDetail);
    }
  });

  test('edits the stored opening in account settings and preserves one history entry', async () => {
    await saveAccountLocale(page, 'ru');
    await page.goto('/?view=accounts&locale=ru');
    await page.locator('[data-management-page]').getByRole('searchbox').fill('Synthetic liability');
    await expect(page.getByRole('link', { name: 'Начальные остатки', exact: true })).toHaveCount(0);
    const row = page.locator('[class*="managementRow"]').filter({ hasText: 'Synthetic liability' });
    for (const quantity of ['12,34', '25,67', '0', '8,90']) {
      await row.getByRole('button', { name: 'Изменить', exact: true }).click();
      const field = page.locator('input[name="opening_quantity"]');
      await expect(field).toBeEnabled();
      await field.fill(quantity);
      await page.locator('input[name="opening_date"]').fill('19/08/2026');
      await page.getByRole('button', { name: 'Сохранить счёт', exact: true }).click();
      await expect(field).toHaveCount(0);
      await row.getByRole('button', { name: 'Изменить', exact: true }).click();
      await expect(field).toHaveValue(
        quantity === '0' ? '0' : quantity.replace(/0$/, '').replace(/,$/, ''),
      );
      await expect(page.locator('input[name="opening_date"]')).toHaveValue('19/08/2026');
      await page.getByRole('button', { name: 'Счета и кошельки', exact: true }).click();
    }
    await page.reload();
    await page.locator('[data-management-page]').getByRole('searchbox').fill('Synthetic liability');
    await row.getByRole('button', { name: 'Изменить', exact: true }).click();
    await expect(page.locator('input[name="opening_quantity"]')).toHaveValue('8,9');
    await auditAccessibility(page);
  });

  test('reloads an opening created by another session before retrying an account save', async () => {
    await saveAccountLocale(page, 'en');
    const balancePath = /\/api\/v1\/spaces\/[0-9a-f-]+\/accounts\/[0-9a-f-]+\/balance$/;
    let hideOpening = true;
    await page.route(balancePath, async (route) => {
      const response = await route.fetch();
      const data = (await response.json()) as { opening: unknown };
      if (hideOpening) {
        data.opening = null;
      }
      await route.fulfill({ response, json: data });
    });
    try {
      await page.goto('/?view=accounts&locale=en');
      await page
        .locator('[data-management-page]')
        .getByRole('searchbox')
        .fill('Synthetic liability');
      const row = page
        .locator('[class*="managementRow"]')
        .filter({ hasText: 'Synthetic liability' });
      await row.getByRole('button', { name: 'Edit', exact: true }).click();
      await page.getByRole('button', { name: 'Account transactions', exact: true }).click();
      await page.getByRole('button', { name: 'Back to account details', exact: true }).click();
      const field = page.locator('input[name="opening_quantity"]');
      await expect(field).toHaveValue('0');
      await field.fill('10');
      await page.getByRole('button', { name: 'Save account', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Reload saved account' })).toBeVisible();
      hideOpening = false;
      await page.getByRole('button', { name: 'Reload saved account' }).click();
      await expect(field).toHaveValue('8.9');
      await field.fill('10');
      // The ID stays the same. Hide the old amount during the read and after a failure.
      const balances = /\/account-balances\?/;
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      await page.route(balances, async (route) => {
        await held;
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          json: { code: 'internal_error', correlation_id: 'synthetic-balance-retry' },
        });
      });
      try {
        const refreshing = page.waitForRequest(balances);
        await page.getByRole('button', { name: 'Save account', exact: true }).click();
        await expect(field).toHaveCount(0);
        await refreshing;
        await expect(row).toHaveCount(0);
        release();
        await expect(page.getByRole('alert')).toBeVisible();
        await expect(row).toHaveCount(0);
      } finally {
        release();
        await page.unroute(balances);
      }
      await page.getByRole('button', { name: 'Try again', exact: true }).click();
      await expect(row).toContainText('10.00');
      await expect(page.getByRole('alert')).toHaveCount(0);
    } finally {
      await page.unroute(balancePath);
    }
  });

  test('keeps truthful role choice keyboard-visible in a narrow bidi layout', async () => {
    await page.setViewportSize({ width: 320, height: 720 });
    try {
      await page.goto('/?view=setup&locale=en-XB');
      await openSetupPanel(page, 'create');
      const form = page.locator('form[name="account"]');
      const group = form.locator('select[name="account_group"]');
      await expect(group).toBeVisible();
      await group.selectOption('liabilities');
      await expect(form.locator('[data-choice-summary="currency"]')).toHaveAttribute(
        'aria-disabled',
        'false',
      );
      await group.focus();
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate(
          () => (document.activeElement as HTMLElement | null)?.dataset['choiceSummary'],
        ),
      ).toBe('create-account-wallet');
      expect(await focusIsVisible(page)).toBe(true);
      await group.selectOption('money');
      await expect(form.locator('select[name="accounting_role"]')).toHaveCount(0);
      await expectRendersCleanly(page, 'en-XB');
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test('offers no way to create a second space once one exists', async () => {
    await page.goto('/');
    await expect(page.locator('form[name="space"]')).toHaveCount(0);

    await page.goto('/settings');
    await expect(page.locator('form[name="space"]')).toHaveCount(0);
  });
});

test.describe.serial('changing the space settings', () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext();
    page = await context.newPage();
    await page.goto('/login?locale=en');
    await signIn(page);
  });

  test.afterAll(async () => {
    await context.close();
  });

  test('a failed detail read never renders inert settings controls', async () => {
    const detailUrl = /\/api\/v1\/spaces\/[0-9a-f-]+$/;
    await page.route(detailUrl, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'internal_error',
          correlation_id: 'synthetic-detail-failure',
        }),
      });
    });

    try {
      await page.goto('/settings?locale=en');

      await expect(page.getByRole('alert')).toHaveText('Cannot reach Valtally. Try again shortly.');
      await expect(page.locator('form[name="space-settings"]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Save settings' })).toHaveCount(0);
    } finally {
      await page.unroute(detailUrl);
    }
  });

  test('edits the timezone without submitting a legacy name through the generated client', async () => {
    await page.goto('/settings');
    await auditAccessibility(page);

    await expect(page.locator('form[name="space-settings"] input[name="name"]')).toHaveCount(0);
    await page
      .locator('form[name="space-settings"] select[name="timezone"]')
      .selectOption(UPDATED.timezone);

    const saved = page.waitForResponse(
      (response) =>
        /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
        response.request().method() === 'PATCH',
    );
    await page.locator('form[name="space-settings"] button[type="submit"]').click();
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).not.toHaveProperty('name');

    await expectNoRawMessageIdentifier(page);
  });

  test('leaves the reporting asset and the space language exactly as they were', async () => {
    await page.goto('/?view=setup');

    await expect(page.getByRole('link', { name: 'Valtally' })).toBeVisible();
    await expectSetupSpace(page, UPDATED.timezone);
    await expect(page.locator('form[name="space-settings"]')).toHaveCount(0);
  });

  test('changes the space language without moving the interface language', async () => {
    await page.goto('/settings');
    await page
      .locator('form[name="space-settings"] select[name="default_locale"]')
      .selectOption('en');
    const saved = page.waitForResponse(
      (response) =>
        /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
        response.request().method() === 'PATCH',
    );
    await page.locator('form[name="space-settings"] button[type="submit"]').click();
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({ default_locale: 'en' });
    await expect(page.getByRole('status').filter({ hasText: 'Settings saved.' })).toBeVisible();

    await page.goto('/settings');
    await expect(
      page.locator('form[name="space-settings"] select[name="default_locale"]'),
    ).toHaveValue('en');
    // The interface stayed English because that is a separate setting on the account,
    // not something the space's own language decides.
    expect((await documentLocale(page)).lang).toBe('en');
  });

  test('the settings survive a reload', async () => {
    await page.reload();

    await expect(page.locator('form[name="space-settings"] input[name="name"]')).toHaveCount(0);
    await expect(page.locator('form[name="space-settings"] select[name="timezone"]')).toHaveValue(
      UPDATED.timezone,
    );
  });

  test('keeps the currency draft precondition through a background space refresh', async () => {
    await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const spaces = (await (await fetch('/api/v1/spaces')).json()) as { spaces: { id: string }[] };
      const response = await fetch(`/api/v1/spaces/${spaces.spaces[0]!.id}/accounts`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Valtally-Csrf': session.csrf_token,
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          name: 'Synthetic settings USD',
          account_type: 'generic',
          accounting_role: 'asset',
          asset_policy: {
            kind: 'single_asset',
            asset: {
              code: 'USD',
              kind: 'fiat',
              decimal_places: 2,
              display_precision: 2,
              network: null,
              contract_address: null,
            },
          },
        }),
      });
      if (response.status !== 201)
        throw new Error(`synthetic settings currency setup failed: ${response.status}`);
    });
    const detailUrl = /\/api\/v1\/spaces\/[0-9a-f-]+$/;
    let refreshed = false;
    let initialTag = '';
    let submittedTag: string | undefined;
    await page.route(detailUrl, async (route) => {
      if (route.request().method() === 'PATCH') {
        submittedTag = route.request().headers()['if-match'];
        await route.fulfill({
          status: 412,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            code: 'precondition_failed',
            correlation_id: 'synthetic-currency-conflict',
          }),
        });
        return;
      }
      const response = await route.fetch();
      initialTag ||= response.headers()['etag'] ?? '';
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          etag: refreshed ? '"synthetic-new-version"' : initialTag,
        },
      });
    });
    try {
      await page.goto('/settings?locale=en');
      const choice = page.locator('[data-choice-summary="base_asset_id"]');
      await expect(choice).toHaveAttribute('aria-disabled', 'false');
      const original = await choice.getAttribute('data-selected-id');
      await choice.click();
      const other = await choice
        .locator('..')
        .locator('[data-option-id]')
        .evaluateAll(
          (options, value) =>
            options
              .map((option) => option.getAttribute('data-option-id'))
              .find((id) => id !== value),
          original,
        );
      expect(other).toBeTruthy();
      await selectSearchable(page, 'base_asset_id', other!);
      refreshed = true;
      const reread = page.waitForResponse(
        (response) =>
          detailUrl.test(new URL(response.url()).pathname) && response.request().method() === 'GET',
      );
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await reread;
      await page.getByRole('button', { name: 'Save primary currency', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Reload currencies', exact: true }),
      ).toBeVisible();
      expect(submittedTag).toBe(initialTag);
      await expect(choice).toHaveAttribute('data-selected-id', other!);
      await page.getByRole('button', { name: 'Reload currencies', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Save primary currency', exact: true }),
      ).toBeEnabled();
      await page.getByRole('button', { name: 'Save primary currency', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Reload currencies', exact: true }),
      ).toBeVisible();
      expect(submittedTag).toBe('"synthetic-new-version"');
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
      await page.goto('/settings?locale=en');
    }
  });

  test('lists every added currency and persists an exact manual rate across reload', async () => {
    const responsePromise = page.waitForResponse((response) =>
      /\/api\/v1\/spaces\/[0-9a-f-]+\/valuation$/.test(new URL(response.url()).pathname),
    );
    await page.goto('/settings/exchange-rates?locale=en');
    const response = await responsePromise;
    const data = (await response.json()) as {
      asset: { id: string };
      rates: {
        asset: {
          id: string;
          code: string;
          display_name: string | null;
          short_designation: string | null;
        };
      }[];
    };
    const row = data.rates.find((row) => row.asset.id !== data.asset.id)!;
    expect(row).toBeTruthy();
    const table = page.getByRole('table', { name: 'Exchange rates', exact: true });
    await expect(table.getByRole('row')).toHaveCount(data.rates.length + 1);
    for (const item of data.rates)
      await expect(
        table.getByRole('rowheader', {
          name: item.asset.display_name ?? item.asset.short_designation ?? item.asset.code,
          exact: true,
        }),
      ).toBeVisible();
    const rateRow = table.getByRole('row', {
      name: row.asset.display_name ?? row.asset.short_designation ?? row.asset.code,
      exact: true,
    });
    try {
      await rateRow
        .getByRole('combobox', { name: 'Rate source', exact: true })
        .selectOption('automatic');
      const systemSave = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith(`/assets/${row.asset.id}/rate`),
      );
      await rateRow.getByRole('button', { name: 'Save rate settings', exact: true }).click();
      expect((await systemSave).status()).toBe(200);
      await expect(
        page.getByRole('status').filter({ hasText: 'Rate settings saved.' }),
      ).toBeVisible();
      await page.reload();
      await expect(rateRow.getByRole('combobox', { name: 'Rate source', exact: true })).toHaveValue(
        'automatic',
      );
      await rateRow
        .getByRole('combobox', { name: 'Rate source', exact: true })
        .selectOption('manual');
      await rateRow.locator('input[name="rate"]').fill('0.912345678901234567890123456789');
      await rateRow.getByRole('button', { name: 'Save rate settings', exact: true }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'Rate settings saved.' }),
      ).toBeVisible();
      await page.reload();
      await expect(rateRow.getByRole('combobox', { name: 'Rate source', exact: true })).toHaveValue(
        'manual',
      );
      await expect(rateRow.locator('input[name="rate"]')).toHaveValue(
        '0.912345678901234567890123456789',
      );
      await expect(rateRow.getByText(/1 .* = 0\.912345678901234567890123456789 /)).toBeVisible();
    } finally {
      await rateRow
        .getByRole('combobox', { name: 'Rate source', exact: true })
        .selectOption('automatic');
      await rateRow.getByRole('button', { name: 'Save rate settings', exact: true }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'Rate settings saved.' }),
      ).toBeVisible();
    }
  });

  test('saves the primary currency from Settings and preserves other space settings', async () => {
    await page.goto('/settings?locale=en');
    const choice = page.locator('[data-choice-summary="base_asset_id"]');
    await expect(choice).toHaveAttribute('aria-disabled', 'false');
    const original = await choice.getAttribute('data-selected-id');
    await choice.click();
    const other = await choice
      .locator('..')
      .locator('[data-option-id]')
      .evaluateAll(
        (options, current) =>
          options
            .map((option) => option.getAttribute('data-option-id'))
            .find((value) => value !== current),
        original,
      );
    expect(other).toBeTruthy();
    try {
      await selectSearchable(page, 'base_asset_id', other!);
      const saved = page.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'PATCH',
      );
      await page.getByRole('button', { name: 'Save primary currency', exact: true }).click();
      const response = await saved;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toEqual({ base_asset_id: other });
      expect(response.request().headers()['if-match']).toBeTruthy();
      await expect(
        page.getByRole('status').filter({ hasText: 'Primary currency saved.' }),
      ).toBeVisible();
      await page.reload();
      await expect(choice).toHaveAttribute('data-selected-id', other!);
      await page.goto('/settings?locale=en');
      await expect(choice).toHaveAttribute('data-selected-id', other!);
      await expect(page.locator('form[name="space-settings"] input[name="name"]')).toHaveCount(0);
      await expect(page.locator('select[name="timezone"]')).toHaveValue(UPDATED.timezone);
    } finally {
      await page.goto('/settings?locale=en');
      await expect(choice).toHaveAttribute('aria-disabled', 'false');
      if ((await choice.getAttribute('data-selected-id')) !== original) {
        await selectSearchable(page, 'base_asset_id', original!);
        await page.getByRole('button', { name: 'Save primary currency', exact: true }).click();
        await expect(
          page.getByRole('status').filter({ hasText: 'Primary currency saved.' }),
        ).toBeVisible();
      }
    }
  });

  test('discloses a PAT without reauthentication, copies, dismisses, lists, and revokes it', async () => {
    await page.context().grantPermissions(['clipboard-write']);
    await page.goto('/settings?locale=en#connections');
    const section = page.getByRole('region', { name: 'Personal access tokens' });
    await expect(section).toBeVisible();
    await expect(section.getByText('Financial space ID', { exact: true })).toBeVisible();
    await expect(section.getByText(/For an MCP agent that supports Bearer tokens/)).toBeVisible();
    await expect(section.getByLabel('Current password')).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Verify password' })).toHaveCount(0);

    const issued = page.waitForResponse(
      (response) =>
        /\/api\/v1\/spaces\/[0-9a-f-]+\/personal-access-tokens$/.test(
          new URL(response.url()).pathname,
        ) && response.request().method() === 'POST',
    );
    const createToken = section.getByRole('button', { name: 'Create token' });
    await createToken.focus();
    await expect(createToken).toBeFocused();
    await page.keyboard.press('Enter');
    expect((await issued).status()).toBe(201);
    const secret = section.getByRole('region', { name: 'New personal access token' });
    await expect(secret).toBeVisible();
    await expect(secret).toBeFocused();

    const copyToken = section.getByRole('button', { name: 'Copy token' });
    await page.keyboard.press('Tab');
    await expect(copyToken).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(section.getByRole('status')).toContainText('Token copied.');
    const dismissToken = section.getByRole('button', { name: 'Dismiss token' });
    await page.keyboard.press('Tab');
    await expect(dismissToken).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(secret).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Create token' })).toBeFocused();

    const storage = await page.evaluate(() => {
      const values = (source: Storage): string[] =>
        Array.from({ length: source.length }, (_, index) => {
          const key = source.key(index);
          return key === null ? '' : (source.getItem(key) ?? '');
        });
      return { local: values(localStorage), session: values(sessionStorage) };
    });
    expect(storage.local.some((value) => value.includes('vlt_pat_1.'))).toBe(false);
    expect(storage.session.some((value) => value.includes('vlt_pat_1.'))).toBe(false);

    await page.reload();
    const reloaded = page.getByRole('region', { name: 'Personal access tokens' });
    await expect(reloaded.getByRole('region', { name: 'New personal access token' })).toHaveCount(
      0,
    );
    await expect(reloaded.getByRole('listitem')).toHaveCount(1);
    await expect(reloaded.getByText('Active', { exact: true })).toHaveCount(0);
    await expect(reloaded.getByText('Revoked', { exact: true })).toHaveCount(0);
    const revoked = page.waitForResponse(
      (response) =>
        /\/api\/v1\/spaces\/[0-9a-f-]+\/personal-access-tokens\/[0-9a-f-]+$/.test(
          new URL(response.url()).pathname,
        ) && response.request().method() === 'DELETE',
    );
    await reloaded.locator('button[name="revoke-personal-access-token"]').click();
    expect((await revoked).status()).toBe(204);
    await expect(reloaded.getByText('Revoked')).toBeVisible();
    await auditAccessibility(page);
  });

  test('selects the transient PAT when clipboard access is missing or denied', async () => {
    for (const clipboardMode of ['missing', 'rejected'] as const) {
      const clipboardPage = await context.newPage();
      await clipboardPage.addInitScript((mode) => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value:
            mode === 'missing'
              ? undefined
              : { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
        });
      }, clipboardMode);

      try {
        await clipboardPage.setViewportSize({ width: 320, height: 900 });
        await clipboardPage.goto('/settings?locale=en#connections');
        const section = clipboardPage.getByRole('region', { name: 'Personal access tokens' });
        await section.getByRole('button', { name: 'Create token' }).click();
        const disclosure = section.getByRole('region', { name: 'New personal access token' });
        await expect(disclosure).toBeVisible();
        await disclosure.getByRole('button', { name: 'Copy token' }).click();
        await expect(disclosure.getByRole('alert')).toHaveText(
          'The token could not be copied. Select it and copy it manually.',
        );

        const control = disclosure.locator('input[name="personal-access-token-credential"]');
        const selection = await control.evaluate((element) => {
          const input = element as HTMLInputElement;
          return {
            focused: document.activeElement === input,
            complete: input.selectionStart === 0 && input.selectionEnd === input.value.length,
          };
        });
        expect(selection).toEqual({ focused: true, complete: true });
        await expectNothingClipped(clipboardPage);
        await disclosure.getByRole('button', { name: 'Dismiss token' }).click();
      } finally {
        await clipboardPage.close();
      }
    }
  });

  test('navigates every PAT metadata page and can revoke an older-page token', async () => {
    const firstId = randomUUID();
    const firstPeerId = randomUUID();
    const secondId = randomUUID();
    const patUrl =
      /\/api\/v1\/spaces\/[0-9a-f-]+\/personal-access-tokens(?:\/[0-9a-f-]+)?(?:\?.*)?$/;
    const metadata = (id: string) => ({
      id,
      financial_space_id: randomUUID(),
      prefix: randomBytes(12).toString('base64url'),
      scopes: ['space:read'],
      expires_at: null,
      last_used_at: null,
      revoked_at: null,
      created_at: new Date().toISOString(),
    });
    let olderRevoked = false;
    let firstPageReads = 0;
    await page.route(patUrl, async (route) => {
      const request = route.request();
      if (request.method() === 'DELETE') {
        olderRevoked = true;
        await route.fulfill({ status: 204, body: '' });
        return;
      }
      if (request.method() !== 'GET') {
        await route.fallback();
        return;
      }
      const cursor = new URL(request.url()).searchParams.get('cursor');
      if (cursor === null) firstPageReads += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          cursor === null
            ? {
                personal_access_tokens: [metadata(firstId), metadata(firstPeerId)],
                next_cursor: firstPeerId,
              }
            : { personal_access_tokens: [metadata(secondId)], next_cursor: null },
        ),
      });
    });

    try {
      await page.goto('/settings?locale=en#connections');
      // The shared page may already be at this fragment; establish a fresh read after
      // installing the paging fixture instead of retaining the previous screen's cache.
      await page.reload();
      const section = page.getByRole('region', { name: 'Personal access tokens' });
      await expect.poll(() => firstPageReads).toBeGreaterThan(0);
      await expect(section.getByRole('listitem')).toHaveCount(2);
      const revokeLabels = await section
        .getByRole('listitem')
        .getByRole('button')
        .evaluateAll((buttons) => {
          const labels = buttons.map((button) => {
            const references = (button.getAttribute('aria-labelledby') ?? '')
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .map((id) => document.getElementById(id));
            return {
              text: references.map((node) => node?.textContent?.trim() ?? '').join(' '),
              isolated: references.some((node) => node?.tagName === 'BDI'),
            };
          });
          return {
            count: labels.length === 2,
            localized: labels.every(({ text }) => text.startsWith('Revoke token ')),
            distinct: new Set(labels.map(({ text }) => text)).size === labels.length,
            isolated: labels.every((label) => label.isolated),
          };
        });
      expect(revokeLabels).toEqual({
        count: true,
        localized: true,
        distinct: true,
        isolated: true,
      });
      await section.getByRole('button', { name: 'Next page' }).click();
      await expect(section.getByRole('button', { name: 'Previous page' })).toBeVisible();
      await section.locator('button[name="revoke-personal-access-token"]').click();
      await expect.poll(() => olderRevoked).toBe(true);
      await section.getByRole('button', { name: 'Previous page' }).click();
      await expect(section.getByRole('listitem')).toHaveCount(2);
    } finally {
      await page.unroute(patUrl);
    }
  });

  test('explains when the session ends during token issue', async () => {
    await page.goto('/settings?locale=en#connections');
    await page.route('**/api/v1/spaces/*/personal-access-tokens', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 401,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          code: 'authentication_required',
          correlation_id: 'synthetic-ended-session',
        }),
      });
    });
    try {
      const section = page.getByRole('region', { name: 'Personal access tokens' });
      await section.getByRole('button', { name: 'Create token' }).click();
      await expect(section.getByRole('alert')).toHaveText(
        'Your session ended. Sign in and try again.',
      );
    } finally {
      await page.unroute('**/api/v1/spaces/*/personal-access-tokens');
    }
  });

  test('binds an offline tab draft to its original ETag until conflict recovery', async () => {
    const other = await context.newPage();
    const network = await context.newCDPSession(other);
    let captureConflictRefresh = false;
    let resolveConflictRefresh: ((response: Response) => void) | undefined;
    const conflictRefresh = new Promise<Response>((resolve) => {
      resolveConflictRefresh = resolve;
    });
    const observeConflictRefresh = (response: Response): void => {
      if (
        captureConflictRefresh &&
        /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
        response.request().method() === 'GET'
      ) {
        captureConflictRefresh = false;
        resolveConflictRefresh?.(response);
      }
    };
    other.on('response', observeConflictRefresh);
    let offline = false;
    try {
      const firstRead = page.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'GET',
      );
      await page.goto('/settings');
      expect((await firstRead).status()).toBe(200);

      const otherRead = other.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'GET',
      );
      await other.goto('/settings');
      const original = await otherRead;
      const originalTag = original.headers()['etag'];
      expect(originalTag).toMatch(/^"[0-9]+"$/);
      await expect(page.locator('form[name="space-settings"]')).toBeVisible();
      await expect(other.locator('form[name="space-settings"]')).toBeVisible();

      await other
        .locator('form[name="space-settings"] select[name="timezone"]')
        .selectOption(CONFLICT.draft);
      await page
        .locator('form[name="space-settings"] select[name="timezone"]')
        .selectOption(CONFLICT.timezone);

      await network.send('Network.enable');
      await network.send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      });
      offline = true;
      await expect.poll(() => other.evaluate(() => navigator.onLine)).toBe(false);

      const firstSave = page.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'PATCH',
      );
      await page.locator('form[name="space-settings"] button[type="submit"]').click();
      const advanced = await firstSave;
      expect(advanced.status()).toBe(200);
      const advancedTag = advanced.headers()['etag'];
      expect(advancedTag).toMatch(/^"[0-9]+"$/);
      expect(advancedTag).not.toBe(originalTag);

      const reconnectRead = other.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'GET',
      );
      await network.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      offline = false;
      const reconnected = await reconnectRead;
      expect(reconnected.status()).toBe(200);
      expect(reconnected.headers()['etag']).toBe(advancedTag);
      await reconnected.finished();

      await network.send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      });
      offline = true;
      await expect.poll(() => other.evaluate(() => navigator.onLine)).toBe(false);

      const appliedBoundaryRead = other.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'GET',
      );
      await network.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      offline = false;
      const appliedBoundary = await appliedBoundaryRead;
      expect(appliedBoundary.status()).toBe(200);
      expect(appliedBoundary.headers()['etag']).toBe(advancedTag);
      await appliedBoundary.finished();

      await expect(
        other.locator('form[name="space-settings"] select[name="timezone"]'),
      ).toHaveValue(CONFLICT.draft);

      const staleSave = other.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'PATCH',
      );
      captureConflictRefresh = true;
      await other.locator('form[name="space-settings"] button[type="submit"]').click();
      const rejected = await staleSave;
      expect(rejected.request().headers()['if-match']).toBe(originalTag);
      expect(rejected.status()).toBe(412);

      const refreshed = await conflictRefresh;
      expect(refreshed.status()).toBe(200);
      const refreshedTag = refreshed.headers()['etag'];
      expect(refreshedTag).toBe(advancedTag);
      await refreshed.finished();

      await expect(other.getByRole('alert')).toHaveText(
        'This changed since you opened it. Review the current values and try again.',
      );

      const current = other.getByRole('region', { name: 'Current saved settings' });
      await expect(current.getByText(CONFLICT.timezone, { exact: true })).toBeVisible();
      await expect(
        other.locator('form[name="space-settings"] select[name="timezone"]'),
      ).toHaveValue(CONFLICT.draft);

      await page.reload();
      await expect(page.locator('form[name="space-settings"] select[name="timezone"]')).toHaveValue(
        CONFLICT.timezone,
      );

      const retry = other.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'PATCH',
      );
      await other.locator('form[name="space-settings"] button[type="submit"]').click();
      const retried = await retry;
      expect(retried.request().headers()['if-match']).toBe(refreshedTag);
      expect(retried.status()).toBe(200);
      const retriedTag = retried.headers()['etag'];
      expect(retriedTag).toMatch(/^"[0-9]+"$/);
      expect(retriedTag).not.toBe(refreshedTag);
      await retried.finished();
      await expect(other.getByRole('status').filter({ hasText: 'Settings saved.' })).toHaveText(
        'Settings saved.',
      );
      await expect(current).toBeHidden();

      await other
        .locator('form[name="space-settings"] select[name="timezone"]')
        .selectOption(CONFLICT.confirmed);
      const followUp = other.waitForResponse(
        (response) =>
          /\/api\/v1\/spaces\/[0-9a-f-]+$/.test(new URL(response.url()).pathname) &&
          response.request().method() === 'PATCH',
      );
      await other.locator('form[name="space-settings"] button[type="submit"]').click();
      const followedUp = await followUp;
      expect(followedUp.request().headers()['if-match']).toBe(retriedTag);
      expect(followedUp.status()).toBe(200);
    } finally {
      other.off('response', observeConflictRefresh);
      if (offline) {
        await network.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      }
      await network.detach();
      await other.close();
    }
  });
});

test.describe('interface locale persistence and account ordering', () => {
  for (const [requested, locale] of [
    ['ru-RU', 'ru'],
    ['fr-FR', 'fr'],
  ] as const)
    test(`remembers supported regional request ${requested} by its canonical offered locale`, async ({
      browser,
    }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(`/login?locale=${requested}`);

        await expectRendersCleanly(page, locale);
        expect(await page.evaluate(() => localStorage.getItem('valtally.locale'))).toBe(locale);
      } finally {
        await context.close();
      }
    });

  test('a manual choice clears explicit-request precedence through reload before sign-in', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto('/login?locale=ru-RU&language-test=keep#language-test');
      await expectRendersCleanly(page, 'ru');
      await page.locator('input[name="username"]').fill('synthetic-language-draft');

      await page.locator('select[name="locale"]').selectOption('en');

      await expectRendersCleanly(page, 'en');
      expect(await page.evaluate(() => localStorage.getItem('valtally.locale'))).toBe('en');
      await expect(page.locator('input[name="username"]')).toHaveValue('synthetic-language-draft');
      await expect.poll(() => new URL(page.url()).searchParams.has('locale')).toBe(false);
      expect(new URL(page.url()).searchParams.get('language-test')).toBe('keep');
      expect(new URL(page.url()).hash).toBe('#language-test');
      await page.reload();
      await expectRendersCleanly(page, 'en');
      expect(await page.evaluate(() => localStorage.getItem('valtally.locale'))).toBe('en');
    } finally {
      await context.close();
    }
  });

  for (const requested of ['not_a_locale', 'de-DE']) {
    test(`does not persist the fallback for unsupported request ${requested}`, async ({
      browser,
    }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(`/login?locale=${requested}`);

        await expectRendersCleanly(page, 'en');
        expect(await page.evaluate(() => localStorage.getItem('valtally.locale'))).toBeNull();
      } finally {
        await context.close();
      }
    });
  }

  test('uses a pre-auth device choice immediately, then waits for the account read', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      localStorage.setItem('valtally.locale', 'ru');
    });
    const page = await context.newPage();
    const preferencesUrl = '**/api/v1/preferences';
    let releaseRead: (() => void) | undefined;
    const heldRead = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let markStarted: (() => void) | undefined;
    const readStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let markCompleted: (() => void) | undefined;
    const readCompleted = new Promise<void>((resolve) => {
      markCompleted = resolve;
    });
    let intercepted = false;

    await page.route(preferencesUrl, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      intercepted = true;
      markStarted?.();
      await heldRead;
      try {
        await route.fallback();
      } finally {
        markCompleted?.();
      }
    });

    try {
      await page.goto('/login');
      await expectRendersCleanly(page, 'ru');
      await signIn(page);
      await openPreferences(page);
      await readStarted;

      await expect(page.locator('select[name="locale"]')).toBeDisabled();
      await expect(page.locator('form[name="space-settings"]')).toBeVisible();
      expect(await documentLocale(page)).toEqual({ lang: 'ru', dir: 'ltr' });

      releaseRead?.();
      await readCompleted;
      await expectRendersCleanly(page, 'en');
      await expect(page.locator('select[name="locale"]')).toBeEnabled();
    } finally {
      releaseRead?.();
      if (intercepted) {
        await readCompleted;
      }
      await page.unroute(preferencesUrl);
      await context.close();
    }
  });

  test('holds the applied locale and admits only one account write at a time', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const preferencesUrl = '**/api/v1/preferences';
    let releaseWrite: (() => void) | undefined;
    const heldWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let markStarted: (() => void) | undefined;
    const writeStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let markCompleted: (() => void) | undefined;
    const writeCompleted = new Promise<void>((resolve) => {
      markCompleted = resolve;
    });
    let writes = 0;
    let intercepted = false;

    try {
      await page.goto('/login?locale=en-XA');
      await signIn(page);
      await openPreferences(page);
      await expect(page.locator('select[name="locale"]')).toBeEnabled();
      await expectRendersCleanly(page, 'en-XA');

      await page.route(preferencesUrl, async (route) => {
        if (route.request().method() !== 'PUT') {
          await route.fallback();
          return;
        }
        writes += 1;
        if (writes !== 1) {
          await route.fallback();
          return;
        }
        intercepted = true;
        markStarted?.();
        await heldWrite;
        try {
          await route.fallback();
        } finally {
          markCompleted?.();
        }
      });

      const saved = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'PUT',
      );
      const locale = page.locator('select[name="locale"]');
      await locale.selectOption('ru');
      await writeStarted;

      const disabledDuringWrite = await locale.isDisabled();
      // A disabled control normally blocks this second choice. Temporarily removing only
      // the DOM attribute models the same-tick event React can receive before it paints
      // `disabled`; the synchronous write guard must remain the source of truth.
      await locale.evaluate((element) => {
        element.removeAttribute('disabled');
      });
      await locale.selectOption('en');
      await expect.poll(() => writes).toBe(1);
      await locale.evaluate((element) => {
        element.setAttribute('disabled', '');
      });
      await expectRendersCleanly(page, 'en-XA');
      expect(await page.evaluate(() => localStorage.getItem('valtally.locale'))).toBe('en-XA');

      const refreshed = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'GET',
      );
      releaseWrite?.();
      expect((await saved).status()).toBe(200);
      await writeCompleted;
      expect((await refreshed).status()).toBe(200);

      await expectRendersCleanly(page, 'ru');
      expect(await page.evaluate(() => localStorage.getItem('valtally.locale'))).toBe('ru');
      await expect(locale).toBeEnabled();
      expect(writes).toBe(1);
      expect(disabledDuringWrite).toBe(true);
    } finally {
      releaseWrite?.();
      if (intercepted) {
        await writeCompleted;
      }
      await page.unroute(preferencesUrl);
      await context.close();
    }
  });

  test('keeps a stale preference gated through a real 412 refresh', async ({ browser }) => {
    const { context, first, second, firstLocale, current, advanced } =
      await openLocaleClients(browser);
    const preferencesUrl = '**/api/v1/preferences';
    let holdRefresh = false;
    let releaseRefresh: (() => void) | undefined;
    const heldRefresh = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let markRefreshStarted: (() => void) | undefined;
    const refreshStarted = new Promise<void>((resolve) => {
      markRefreshStarted = resolve;
    });
    let markRefreshCompleted: (() => void) | undefined;
    const refreshCompleted = new Promise<void>((resolve) => {
      markRefreshCompleted = resolve;
    });
    let intercepted = false;
    const writeTags: string[] = [];
    const observeWrites = (request: Request): void => {
      if (request.url().endsWith('/api/v1/preferences') && request.method() === 'PUT') {
        writeTags.push(request.headers()['if-match'] ?? '');
      }
    };
    first.on('request', observeWrites);

    await first.route(preferencesUrl, async (route) => {
      if (route.request().method() !== 'GET' || !holdRefresh) {
        await route.fallback();
        return;
      }
      intercepted = true;
      markRefreshStarted?.();
      await heldRefresh;
      try {
        await route.fallback();
      } finally {
        markRefreshCompleted?.();
      }
    });

    try {
      // Both pages read the same version above. The second page advances the real row,
      // leaving the first page's generated-client ETag stale.
      await saveAccountLocale(second, advanced);
      const storedBefore = await first.evaluate(() => localStorage.getItem('valtally.locale'));

      holdRefresh = true;
      const rejected = first.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'PUT',
      );
      await firstLocale.selectOption(advanced);
      expect((await rejected).status()).toBe(412);
      await refreshStarted;

      await expect(firstLocale).toBeDisabled();
      await expect(firstLocale).toHaveValue(current);
      await expect(first.getByRole('alert')).toHaveText(
        current === 'en'
          ? 'This changed since you opened it. Review the current values and try again.'
          : 'Данные изменились после открытия страницы. Проверьте текущие значения и попробуйте снова.',
      );
      expect(await documentLocale(first)).toEqual({ lang: current, dir: 'ltr' });
      expect(await first.evaluate(() => localStorage.getItem('valtally.locale'))).toBe(
        storedBefore,
      );

      // Disabled normally blocks this event. Removing only that painted attribute proves
      // the synchronous guard also refuses a second PUT while revalidation is unsettled.
      await firstLocale.evaluate((element) => {
        element.removeAttribute('disabled');
      });
      await firstLocale.selectOption(advanced);
      await expect.poll(() => writeTags).toHaveLength(1);
      await firstLocale.evaluate((element) => {
        element.setAttribute('disabled', '');
      });

      const refreshed = first.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'GET',
      );
      holdRefresh = false;
      releaseRefresh?.();
      const currentRead = await refreshed;
      await refreshCompleted;
      expect(currentRead.status()).toBe(200);
      const freshTag = currentRead.headers()['etag'];
      expect(freshTag).toMatch(/^"[0-9]+"$/);

      await expect(firstLocale).toBeEnabled();
      await expect(firstLocale).toHaveValue(advanced);
      await expect.poll(() => documentLocale(first)).toEqual({ lang: advanced, dir: 'ltr' });

      const saved = first.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'PUT',
      );
      const savedRefresh = first.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'GET',
      );
      await firstLocale.selectOption(current);
      const accepted = await saved;
      expect(accepted.request().headers()['if-match']).toBe(freshTag);
      expect(accepted.status()).toBe(200);
      expect((await savedRefresh).status()).toBe(200);
      await expect(firstLocale).toBeEnabled();
      await expect(firstLocale).toHaveValue(current);
      expect(writeTags).toHaveLength(2);
    } finally {
      releaseRefresh?.();
      if (intercepted) {
        await refreshCompleted;
      }
      first.off('request', observeWrites);
      await first.unroute(preferencesUrl);
      await context.close();
    }
  });

  test('fails closed when the refresh after a real 412 fails', async ({ browser }) => {
    const { context, first, second, firstLocale, current, advanced } =
      await openLocaleClients(browser);
    const preferencesUrl = '**/api/v1/preferences';
    let failRefresh = false;
    let firstWrites = 0;
    const observeWrites = (request: Request): void => {
      if (request.url().endsWith('/api/v1/preferences') && request.method() === 'PUT') {
        firstWrites += 1;
      }
    };
    first.on('request', observeWrites);

    await first.route(preferencesUrl, async (route) => {
      if (route.request().method() !== 'GET' || !failRefresh) {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'internal_error',
          correlation_id: 'synthetic-post-412-preference-refresh-failure',
        }),
      });
    });

    try {
      await saveAccountLocale(second, advanced);
      const storedBefore = await first.evaluate(() => localStorage.getItem('valtally.locale'));
      failRefresh = true;

      const rejected = first.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'PUT',
      );
      const failedRefresh = first.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'GET',
      );
      await firstLocale.selectOption(advanced);
      expect((await rejected).status()).toBe(412);
      expect((await failedRefresh).status()).toBe(500);

      await expect(first.getByRole('alert')).toHaveText(
        current === 'en'
          ? 'The request could not be completed. Try again. If it keeps failing, contact the person who manages this instance.'
          : 'Не удалось выполнить запрос. Повторите попытку. Если ошибка сохраняется, обратитесь к администратору приложения.',
      );
      await expect(firstLocale).toBeDisabled();
      await expect(firstLocale).toHaveValue(current);
      expect(await documentLocale(first)).toEqual({ lang: current, dir: 'ltr' });
      expect(await first.evaluate(() => localStorage.getItem('valtally.locale'))).toBe(
        storedBefore,
      );
      expect(firstWrites).toBe(1);
    } finally {
      first.off('request', observeWrites);
      await first.unroute(preferencesUrl);
      await context.close();
    }
  });

  test('keeps the prior locale and announces a localized account-write failure', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const preferencesUrl = '**/api/v1/preferences';
    await page.route(preferencesUrl, async (route) => {
      if (route.request().method() !== 'PUT') {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'internal_error',
          correlation_id: 'synthetic-preference-write-failure',
        }),
      });
    });

    try {
      await page.goto('/login?locale=ru');
      await signIn(page);
      await openPreferences(page);
      await expect(page.locator('select[name="locale"]')).toBeEnabled();
      await expectRendersCleanly(page, 'ru');

      const rejected = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/v1/preferences') && response.request().method() === 'PUT',
      );
      await page.locator('select[name="locale"]').selectOption('en');
      expect((await rejected).status()).toBe(500);

      await expect(page.getByRole('alert')).toHaveText(
        'Не удалось выполнить запрос. Повторите попытку. Если ошибка сохраняется, обратитесь к администратору приложения.',
      );
      await expectRendersCleanly(page, 'ru');
      expect(await page.evaluate(() => localStorage.getItem('valtally.locale'))).toBe('ru');
      await expect(page.locator('select[name="locale"]')).toBeEnabled();
    } finally {
      await page.unroute(preferencesUrl);
      await context.close();
    }
  });

  test('disables account choice and announces a localized preference-read failure', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const preferencesUrl = '**/api/v1/preferences';
    await page.route(preferencesUrl, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'internal_error',
          correlation_id: 'synthetic-preference-read-failure',
        }),
      });
    });

    try {
      await page.goto('/login?locale=en');
      await signIn(page);
      await openPreferences(page);

      await expect(page.locator('select[name="locale"]')).toBeDisabled();
      await expect(page.getByRole('alert')).toHaveText(
        'The request could not be completed. Try again. If it keeps failing, contact the person who manages this instance.',
      );
      await auditAccessibility(page);
    } finally {
      await page.unroute(preferencesUrl);
      await context.close();
    }
  });
});

test.describe('legacy space labels remain hidden at a narrow viewport', () => {
  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto('/login?locale=en');
      await signIn(page);
      const status = await page.evaluate(async (name) => {
        const session = (await (await fetch('/api/v1/auth/session')).json()) as {
          csrf_token: string;
        };
        const spaces = (await (await fetch('/api/v1/spaces')).json()) as {
          spaces: { id: string }[];
        };
        const url = `/api/v1/spaces/${spaces.spaces[0]!.id}`;
        const current = await fetch(url);
        const response = await fetch(url, {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            'x-valtally-csrf': session.csrf_token,
            'if-match': current.headers.get('etag')!,
          },
          body: JSON.stringify({ name }),
        });
        return response.status;
      }, MAX_MIXED_SPACE_NAME);
      expect(status).toBe(200);
    } finally {
      await context.close();
    }
  });

  for (const locale of ['en', 'en-XB'] as const) {
    test(`hides legacy names across the signed-in routes in ${locale}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 320, height: 720 } });
      const page = await context.newPage();
      try {
        await page.goto(`/login?locale=${locale}`);
        await signIn(page);
        for (const route of ['/?view=setup', '/settings', '/settings/exchange-rates', '/']) {
          await page.goto(`${route}${route.includes('?') ? '&' : '?'}locale=${locale}`);
          await expect(
            page.getByRole('link', { name: BRAND_NAMES[locale], exact: true }),
          ).toBeVisible();
          await expect(page.getByText(MAX_MIXED_SPACE_NAME, { exact: true })).toHaveCount(0);
          await expect(page.locator('form[name="space-settings"] input[name="name"]')).toHaveCount(
            0,
          );
          const layout = await page.evaluate(() => ({
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
          }));
          expect.soft(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
          expect.soft(await documentLocale(page)).toEqual({
            lang: locale,
            dir: locale === 'en-XB' ? 'rtl' : 'ltr',
          });
          await expectNoRawMessageIdentifier(page);
          await auditAccessibility(page);
        }
      } finally {
        await context.close();
      }
    });
  }
});

test.describe.serial('the whole signed-in surface in every locale', () => {
  for (const locale of GRADED_LOCALES) {
    test(`signs in, reads the shell and settings, and signs out in ${locale}`, async ({
      browser,
    }) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(`/login?locale=${locale}`);
        await expectRendersCleanly(page, locale);

        await signIn(page);
        await expect(
          page.getByRole('link', { name: BRAND_NAMES[locale], exact: true }),
        ).toBeVisible();
        await page.goto(`/?view=setup&locale=${locale}`);
        await openSetupPanel(page, 'create');
        const accountForm = page.locator('form[name="account"]');
        await expect(accountForm).toBeVisible();
        const accountGroup = accountForm.locator('select[name="account_group"]');
        expect(await optionValues(accountGroup)).toEqual([
          'money',
          'receivables',
          'liabilities',
          'investments',
          'property',
        ]);
        await expect(accountGroup).toBeVisible();
        await accountGroup.selectOption('liabilities');
        await expect(accountForm.locator('select[name="accounting_role"]')).toHaveCount(0);
        await expect(page.locator('section[aria-labelledby="accounts-title"]')).toBeHidden();
        await expect(page.locator('[data-setup-panel=accounts]')).toHaveCount(0);
        await expectRendersCleanly(page, locale);

        await page.goto(`/settings?locale=${locale}`);
        await expect(page.locator('form[name="space-settings"]')).toBeVisible();
        await page.locator('a[href$="#connections"]').click();
        await expect(page.locator('form[name="pat-reauthentication"]')).toHaveCount(0);
        await expectRendersCleanly(page, locale);

        await page.locator('a[href$="#access"]').click();
        await page.locator('button[name="sign-out"]').click();
        await expect(page.locator('input[name="username"]')).toBeVisible();
        await expectRendersCleanly(page, locale);
      } finally {
        await context.close();
      }
    });
  }
});

test('resolves a bounded import through locale changes, lost responses, correction and cancellation', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let release = () => {};
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    await page.goto('/?view=setup');
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const spaces = (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { id: string; base_asset: { code: string; id: string } }[];
      };
      const space = spaces.spaces[0]!;
      const root = `/api/v1/spaces/${space.id}/imports`;
      const send = async (url: string, body: unknown, etag?: string) => {
        const result = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
            ...(etag === undefined ? {} : { 'if-match': etag }),
          },
          body: JSON.stringify(body),
        });
        if (!result.ok) throw new Error('synthetic browser staging setup failed');
        return (await result.json()) as { id: string; etag: string };
      };
      let draft = await send(root, {
        files: [{ file_handle: 'f1', file_sha256: 'b'.repeat(64), row_count: 201, bytes: 60000 }],
      });
      const rows = Array.from({ length: 201 }, (_, index) => ({
        file_handle: 'f1',
        file_sha256: 'b'.repeat(64),
        record: index + 1,
        effective_date: '2020-01-01',
        operation: 'expense',
        source_account: 'Synthetic browser import account',
        source_currency: space.base_asset.code,
        source_quantity: '1.23',
        destination: null,
        category: { name: 'Synthetic import category', direction: 'expense' },
        tag: `Synthetic single tag ${String(index)}`,
        comment: 'Synthetic browser provenance',
        provenance: {
          reporting_quantity: '1.23',
          reporting_currency: space.base_asset.code,
          advisory_rate: null,
          source_precision: 2,
          comparison_precision: 2,
          system_category: 'Synthetic source',
          transfer_category: null,
        },
        warnings: [],
      }));
      draft = await send(
        `${root}/${draft.id}/candidates`,
        { offset: 0, candidates: rows.slice(0, 200) },
        draft.etag,
      );
      draft = await send(
        `${root}/${draft.id}/candidates`,
        { offset: 200, candidates: rows.slice(200) },
        draft.etag,
      );
      draft = await send(`${root}/${draft.id}/finalize`, {}, draft.etag);
      return { id: draft.id, root, assetId: space.base_asset.id };
    });
    const panel = page.locator('section[aria-labelledby="import-title"]');
    await openSetupPanel(page, 'imports');
    await panel.locator('button[name="import-refresh"]').click();
    await panel.locator(`button[name="import-open"][value="${seed.id}"]`).click();
    await expect(panel.locator('button[name="import-edit"]').first()).toBeEnabled();
    await panel.locator('button[name="import-edit"]').first().click();
    const mode = panel.locator('select[name="import-mode"]');
    await expect(mode).toHaveValue('');
    await mode.selectOption('new');
    await panel.locator('input[name="import-code"]').fill('SYN');
    await panel.locator('select[name="import-kind"]').selectOption('crypto');
    await panel.locator('input[name="import-precision"]').fill('2');
    await panel.locator('input[name="import-display"]').fill('2');
    const cryptoWrite = page.waitForResponse(
      (response) => response.url().endsWith(`${seed.root}/${seed.id}/decisions`),
      { timeout: 5000 },
    );
    await panel.locator('button[name="import-confirm"]').click();
    expect((await cryptoWrite).status()).toBe(200);
    await expect(mode).toBeEnabled();
    await mode.selectOption('existing');
    await panel.locator('select[name="import-target"]').selectOption(seed.assetId);
    let markRead = () => {};
    const readStarted = new Promise<void>((resolve) => {
      markRead = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let hold = true;
    await page.route(`**${seed.root}/${seed.id}`, async (route) => {
      if (hold) {
        hold = false;
        markRead();
        await barrier;
      }
      await route.continue();
    });
    await panel.locator('button[name="import-confirm"]').click();
    await readStarted;
    await expect(mode).toBeDisabled();
    await expect(panel.locator('button[name="import-cancel"]')).toBeDisabled();
    await expect(panel.locator('button[name="import-proposals-next"]')).toBeDisabled();
    release();
    await expect(mode).toBeEnabled();
    await page.unroute(`**${seed.root}/${seed.id}`);
    await panel.locator('button[name="import-edit"]').nth(1).click();
    await mode.selectOption('new');
    await panel.locator('input[name="import-name"]').fill('Synthetic corrected browser account');
    await panel.locator('select[name="import-role"]').selectOption('liability');
    await panel.locator('select[name="import-opening"]').selectOption('amount');
    await panel.locator('input[name="import-quantity"]').fill('12.34');
    await panel.locator('input[name="import-date"]').fill('01/01/2020');
    await saveLocaleInAnotherTab(page, 'ru');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(panel.locator('input[name="import-name"]')).toHaveValue(
      'Synthetic corrected browser account',
    );
    await expect(panel.locator('input[name="import-quantity"]')).toHaveValue('12,34');
    let drop = true;
    const decisions: (string | undefined)[] = [];
    await page.route(`**${seed.root}/${seed.id}/decisions`, async (route) => {
      decisions.push(route.request().headers()['idempotency-key']);
      if (decisions.length === 2)
        return route.fulfill({ status: 404, json: { code: 'not_found' } });
      if (drop) {
        drop = false;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort('failed');
      } else await route.continue();
    });
    await panel.locator('button[name="import-confirm"]').click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(mode).toBeDisabled();
    const retry = panel.getByRole('button', { name: 'Повторить ту же операцию с черновиком' });
    await retry.click();
    await expect.poll(() => decisions.length).toBe(2);
    await expect(retry).toBeEnabled();
    await expect(panel.locator('input[name="import-name"]')).toHaveValue(
      'Synthetic corrected browser account',
    );
    await retry.click();
    await expect(mode).toBeEnabled();
    expect(decisions[0]).toBeTruthy();
    expect(decisions).toEqual(Array(3).fill(decisions[0]));
    await expect(panel.locator('input[name="import-name"]')).toHaveValue(
      'Synthetic corrected browser account',
    );
    await page.unroute(`**${seed.root}/${seed.id}/decisions`);
    await panel.locator('input[name="import-name"]').fill('Synthetic second correction');
    await panel.locator('button[name="import-confirm"]').click();
    await expect(mode).toBeEnabled();
    const sourceDisclosure = panel.locator('details').filter({
      has: page.locator('button[name="import-candidates-next"]'),
    });
    if ((await sourceDisclosure.getAttribute('open')) === null)
      await sourceDisclosure.locator(':scope > summary').click();
    await panel.locator('button[name="import-candidates-next"]').click();
    await expect(sourceDisclosure.locator('ol')).not.toHaveAttribute('start', '1');
    await panel.locator('button[name="import-proposals-next"]').click();
    await expect(panel.locator('button[name="import-proposals-first"]')).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await auditAccessibility(page);
    await expectNothingClipped(page);
    for (const locale of ['en-XA', 'en-XB']) {
      await page.goto(`/?view=setup&locale=${locale}`);
      await openSetupPanel(page, 'imports');
      await panel.locator('button[name="import-refresh"]').click();
      await panel.locator(`button[name="import-open"][value="${seed.id}"]`).click();
      await panel.locator('button[name="import-edit"]').nth(1).click();
      await expectRendersCleanly(page, locale);
    }
    const draftActions = panel.locator('details').filter({
      has: page.locator('button[name="import-clone"]'),
    });
    if ((await draftActions.getAttribute('open')) === null)
      await draftActions.locator(':scope > summary').click();
    await panel.locator('button[name="import-clone"]').click();
    await expect(panel.locator('button[name="import-cancel"]')).toBeEnabled();
    const clonedDraft = panel.locator('button[name="import-open"][aria-pressed="true"]');
    await expect(clonedDraft).not.toHaveAttribute('value', seed.id);
    const clonedId = await clonedDraft.getAttribute('value');
    const cancelKeys: (string | undefined)[] = [];
    await page.route(`**${seed.root}/${clonedId}/cancel`, async (route) => {
      cancelKeys.push(route.request().headers()['idempotency-key']);
      if (cancelKeys.length === 1)
        return route.fulfill({ status: 404, json: { code: 'not_found' } });
      return route.continue();
    });
    await panel.locator('button[name="import-cancel"]').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const confirmDeletion = panel.locator('button[name="import-delete-confirm"]');
    await confirmDeletion.click();
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
    await confirmDeletion.click();
    await expect.poll(() => cancelKeys.length).toBe(2);
    expect(cancelKeys[0]).toBeTruthy();
    expect(cancelKeys[1]).toBe(cancelKeys[0]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(panel.locator('button[name="import-cancel"]')).toHaveCount(0);
    await expect(panel.locator(`button[name="import-open"][value="${clonedId}"]`)).toHaveCount(0);
    await expect(panel.locator(`button[name="import-open"][value="${seed.id}"]`)).toBeVisible();
    await expect(sourceDisclosure.locator('ol > li')).toHaveCount(0);
    await expect(panel.locator('button[name="import-edit"]')).toHaveCount(0);
  } finally {
    release();
    await context.close();
  }
});

test('previews an atomic import in all locales and recovers a lost committed response before exact refresh', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let releaseOldPage = () => {};
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.goto('/?view=setup&locale=en');
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const { spaces } = (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { id: string; base_asset: { id: string; code: string } }[];
      };
      const space = spaces[0]!;
      const root = `/api/v1/spaces/${space.id}/imports`;
      const send = async (url: string, body: unknown, etag?: string) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
            ...(etag === undefined ? {} : { 'if-match': etag }),
          },
          body: JSON.stringify(body),
        });
        if (response.status >= 400) throw new Error('synthetic promotion browser setup failed');
        return (await response.json()) as { id: string; etag: string };
      };
      let draft = await send(root, {
        files: [{ file_handle: 'f1', file_sha256: 'c'.repeat(64), row_count: 1, bytes: 200 }],
      });
      draft = await send(
        `${root}/${draft.id}/candidates`,
        {
          offset: 0,
          candidates: [
            {
              file_handle: 'f1',
              file_sha256: 'c'.repeat(64),
              record: 1,
              effective_date: '2020-01-01',
              operation: 'expense',
              source_account: 'Synthetic promotion browser account',
              source_currency: space.base_asset.code,
              source_quantity: '1',
              destination: null,
              category: { name: 'Synthetic promotion browser category', direction: 'expense' },
              tag: null,
              comment: '',
              provenance: {
                reporting_quantity: '1',
                reporting_currency: space.base_asset.code,
                advisory_rate: null,
                source_precision: 0,
                comparison_precision: 0,
                system_category: 'Synthetic category',
                transfer_category: null,
              },
              warnings: [],
            },
          ],
        },
        draft.etag,
      );
      draft = await send(`${root}/${draft.id}/finalize`, {}, draft.etag);
      const { proposals } = (await (await fetch(`${root}/${draft.id}/proposals`)).json()) as {
        proposals: { id: string; kind: string }[];
      };
      for (const proposal of proposals) {
        const decision =
          proposal.kind === 'asset'
            ? { kind: 'existing_asset', id: space.base_asset.id, confirm_warnings: true }
            : proposal.kind === 'account'
              ? {
                  kind: 'new_account',
                  name: 'Synthetic promotion browser account',
                  role: 'liability',
                  opening: { mode: 'amount', quantity: '100', effective_date: '2020-01-01' },
                  confirm_warnings: true,
                }
              : {
                  kind: 'new_category',
                  name: 'Synthetic promotion browser category',
                  confirm_warnings: true,
                };
        draft = await send(
          `${root}/${draft.id}/decisions`,
          { proposal_id: proposal.id, decision },
          draft.etag,
        );
      }
      const current = (await (
        await fetch(`/api/v1/spaces/${space.id}/accounts?limit=200`)
      ).json()) as { accounts: Record<string, unknown>[] };
      return { id: draft.id, root, anchor: current.accounts[0]! };
    });
    const panel = page.locator('section[aria-labelledby="import-title"]');
    for (const locale of ['ru', 'en-XA', 'en-XB', 'en']) {
      await page.goto(`/?view=setup&locale=${locale}`);
      await openSetupPanel(page, 'imports');
      await panel.locator('button[name="import-refresh"]').click();
      await panel.locator(`button[name="import-open"][value="${seed.id}"]`).click();
      await panel.locator('button[name="import-preview"]').click();
      await expect(panel.locator('button[name="import-promote"]')).toBeEnabled();
      await expect(panel.locator('button[name="import-cancel"]')).toBeDisabled();
      await page.setViewportSize({ width: 390, height: 844 });
      await waitForMobileNavigation(page);
      await expectRendersCleanly(page, locale);
    }
    // Controlled synthetic pages exercise the real generated client and React state;
    // promotion itself still crosses the deployed API and PostgreSQL boundary.
    const anchor = seed.anchor;
    const accountRows: Record<string, unknown>[] = [
      anchor,
      ...Array.from({ length: 200 }, (_, i) => ({
        ...pagedAccount(i + 1),
        archived: false,
        wallet_id: null,
        account_group: 'liabilities',
      })),
    ];
    const asset = (anchor['asset_policy'] as { asset: Record<string, unknown> }).asset;
    const transactionRows = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `31000000-0000-4000-8000-${String(count - i).padStart(12, '0')}`,
        revision_id: `32000000-0000-4000-8000-${String(count - i).padStart(12, '0')}`,
        kind: 'expense',
        effective_date: '2020-01-01',
        account_id: anchor['id'],
        category: pagedCategory(1),
        asset,
        quantity: '1',
        ledger_version: String(count - i),
      }));
    let promoted = false,
      firstReadAfterPromotion = false,
      holdAccountRefresh = true;
    const accountCursors: (string | null)[] = [];
    let oldPageStarted!: () => void;
    const oldStarted = new Promise<void>((resolve) => {
      oldPageStarted = resolve;
    });
    const oldPage = new Promise<void>((resolve) => {
      releaseOldPage = resolve;
    });
    const collections = /\/api\/v1\/spaces\/[0-9a-f-]+\/(accounts|transactions)(?:\?.*)?$/;
    await page.route(collections, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const parsed = new URL(route.request().url());
      const kind = parsed.pathname.split('/').at(-1)!;
      const cursor = parsed.searchParams.get('cursor');
      if (kind === 'accounts') accountCursors.push(cursor);
      const rows =
        kind === 'accounts'
          ? parsed.searchParams.get('state') === 'archived'
            ? []
            : accountRows
          : transactionRows(promoted ? 202 : 201);
      if (kind === 'accounts' && promoted && cursor === null && holdAccountRefresh) {
        holdAccountRefresh = false;
        oldPageStarted();
        await oldPage;
      }
      if (promoted && kind === 'transactions' && cursor === null) firstReadAfterPromotion = true;
      const offset = cursor === null ? 0 : rows.findIndex((row) => row['id'] === cursor) + 1;
      const selected = rows.slice(offset, offset + 200);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          [kind]: selected,
          next_cursor: offset + selected.length < rows.length ? selected.at(-1)!['id'] : null,
        }),
      });
    });
    await page.goto('/?view=setup&locale=en');
    await page.setViewportSize({ width: 1280, height: 900 });
    const accountDraft = page.locator('form[name=account] input[name=name]');
    await accountDraft.fill('Synthetic retained import draft');
    await page.route(/\/api\/v1\/spaces\/[0-9a-f-]+\/account-balances(?:\?.*)?$/, async (route) => {
      const ids = new URL(route.request().url()).searchParams.get('account_ids')?.split(',') ?? [];
      await route.fulfill({
        json: {
          balances: ids.map((id) => {
            const account = accountRows.find((row) => row['id'] === id)!;
            return {
              account_id: id,
              asset: (account['asset_policy'] as { asset: unknown }).asset,
              accounting_role: account['accounting_role'],
              quantity: '0',
              natural_quantity: '0',
              presentation: 'ledger',
              posting_sign_convention: 'debit_positive',
              ledger_version: '0',
            };
          }),
        },
      });
    });
    await openSetupPanel(page, 'imports');
    await panel.locator('button[name="import-refresh"]').click();
    await panel.locator(`button[name="import-open"][value="${seed.id}"]`).click();
    await panel.locator('button[name="import-preview"]').click();
    let lost = false;
    let refused = false;
    const commits: { key: string | undefined; etag: string | undefined; body: string | null }[] =
      [];
    await page.route(`**${seed.root}/${seed.id}/promotion/commit`, async (route) => {
      const request = route.request();
      commits.push({
        key: request.headers()['idempotency-key'],
        etag: request.headers()['if-match'],
        body: request.postData(),
      });
      if (!lost) {
        lost = true;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        promoted = true;
        await route.abort('failed');
      } else if (!refused) {
        refused = true;
        // A disabled module rejects a replay before the inventory refresh reaches this tab.
        await route.fulfill({ status: 404, json: { code: 'not_found' } });
      } else await route.continue();
    });
    await panel.locator('button[name="import-promote"]').focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('button', { name: 'Recover this import' })).toBeEnabled();
    await expect(panel.locator('button[name="import-cancel"]')).toBeDisabled();
    await panel.getByRole('button', { name: 'Recover this import' }).click();
    await expect.poll(() => refused).toBe(true);
    await panel.getByRole('button', { name: 'Recover this import' }).click();
    await oldStarted;
    expect(commits).toHaveLength(3);
    expect(commits[2]).toEqual(commits[0]);
    expect(commits[1]).toEqual(commits[0]);
    await expect.poll(() => firstReadAfterPromotion).toBe(true);
    await expect(accountDraft).toBeDisabled();
    await expect(
      panel.getByText('Import complete. Balances and transactions are up to date.'),
    ).toHaveCount(0);
    releaseOldPage();
    await expect(
      panel.getByText('Import complete. Balances and transactions are up to date.'),
    ).toBeVisible();
    // The retained draft survives the import refresh, including while its panel is hidden.
    await expect(accountDraft).toBeEnabled();
    await expect(accountDraft).toHaveValue('Synthetic retained import draft');
    await panel.getByRole('link', { name: 'View current finances' }).click();
    await expect(page).toHaveURL(/view=accounts/);
    await expect(page.locator('[data-management-page] [class*=managementRow]')).toHaveCount(201);
    expect(accountCursors).toContain(String(accountRows[199]!['id']));
    await expect(page.locator('#current-transfers-title')).toHaveCount(0);
    await auditAccessibility(page);
    await expectNothingClipped(page);
  } finally {
    releaseOldPage();
    await context.close();
  }
});

test('journal daily journey uses 12,000 persisted operations, exact metadata and FX with safe save recovery', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.setDefaultTimeout(15_000);
  let releaseSameKey = () => {};
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const spaces = (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { id: string; base_asset: { id: string; code: string } }[];
      };
      const space = spaces.spaces[0]!;
      const root = `/api/v1/spaces/${space.id}`;
      const send = async (url: string, body: unknown, etag?: string, key?: string) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': key ?? crypto.randomUUID(),
            ...(etag ? { 'if-match': etag } : {}),
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const failure = (await response.json()) as { code?: string };
          throw new Error(
            `synthetic journal setup failed: ${response.status} ${url.split('/').at(-1)} ${failure.code ?? ''}`,
          );
        }
        return (await response.json()) as {
          id: string;
          etag: string;
          receipt: string;
          account_id: string;
        };
      };
      await send(`${root}/categories`, { name: 'Synthetic daily income', direction: 'income' });
      let draft = await send(`${root}/imports`, {
        files: [
          { file_handle: 'f1', file_sha256: 'c'.repeat(64), row_count: 1, bytes: 200 },
          { file_handle: 'f2', file_sha256: 'd'.repeat(64), row_count: 12000, bytes: 6000000 },
        ],
      });
      // Extend the preceding synthetic import with its unchanged source and mapping
      // assumptions. This also proves later manual operations survive the extension.
      for (let offset = 0; offset < 12001; offset += 200) {
        const candidates = Array.from({ length: Math.min(200, 12001 - offset) }, (_, index) => {
          const position = offset + index;
          return position === 0
            ? {
                file_handle: 'f1',
                file_sha256: 'c'.repeat(64),
                record: 1,
                effective_date: '2020-01-01',
                operation: 'expense',
                source_account: 'Synthetic promotion browser account',
                source_currency: space.base_asset.code,
                source_quantity: '1',
                destination: null,
                category: { name: 'Synthetic promotion browser category', direction: 'expense' },
                tag: null,
                comment: '',
                provenance: {
                  reporting_quantity: '1',
                  reporting_currency: space.base_asset.code,
                  advisory_rate: null,
                  source_precision: 0,
                  comparison_precision: 0,
                  system_category: 'Synthetic category',
                  transfer_category: null,
                },
                warnings: [],
              }
            : {
                file_handle: 'f2',
                file_sha256: 'd'.repeat(64),
                record: position,
                effective_date: position === 1 ? '2019-01-02' : '2021-01-02',
                operation: 'expense',
                source_account: 'Synthetic journal wallet',
                source_currency: space.base_asset.code,
                source_quantity: '1',
                destination: null,
                category: { name: 'Synthetic journal category', direction: 'expense' },
                tag:
                  position === 2
                    ? 'Travel, work'
                    : position === 3
                      ? ' exact tag '
                      : position === 4
                        ? 'Synthetic long imported tag '.repeat(4)
                        : 'Synthetic history tag',
                comment:
                  position === 1
                    ? 'Synthetic older journal operation'
                    : 'Synthetic bulk journal operation',
                provenance: {
                  reporting_quantity: '1',
                  reporting_currency: space.base_asset.code,
                  advisory_rate: null,
                  source_precision: 0,
                  comparison_precision: 0,
                  system_category: 'Synthetic journal',
                  transfer_category: null,
                },
                warnings: [],
              };
        });
        draft = await send(
          `${root}/imports/${draft.id}/candidates`,
          { offset, candidates },
          draft.etag,
        );
      }
      draft = await send(`${root}/imports/${draft.id}/finalize`, {}, draft.etag);
      const { proposals } = (await (
        await fetch(`${root}/imports/${draft.id}/proposals`)
      ).json()) as { proposals: { id: string; kind: string; source_name: string }[] };
      for (const proposal of proposals) {
        const decision =
          proposal.source_name === 'Synthetic promotion browser account'
            ? {
                kind: 'new_account',
                name: 'Synthetic promotion browser account',
                role: 'liability',
                opening: { mode: 'amount', quantity: '100', effective_date: '2020-01-01' },
                confirm_warnings: true,
              }
            : proposal.source_name === 'Synthetic promotion browser category'
              ? {
                  kind: 'new_category',
                  name: 'Synthetic promotion browser category',
                  confirm_warnings: true,
                }
              : proposal.kind === 'asset'
                ? { kind: 'existing_asset', id: space.base_asset.id, confirm_warnings: true }
                : proposal.kind === 'account'
                  ? {
                      kind: 'new_account',
                      name: 'Synthetic journal wallet',
                      role: 'asset',
                      opening: { mode: 'none' },
                      confirm_warnings: true,
                    }
                  : proposal.kind === 'tag'
                    ? { kind: 'new_tag', name: proposal.source_name, confirm_warnings: true }
                    : {
                        kind: 'new_category',
                        name: 'Synthetic journal category',
                        confirm_warnings: true,
                      };
        draft = await send(
          `${root}/imports/${draft.id}/decisions`,
          { proposal_id: proposal.id, decision },
          draft.etag,
        );
      }
      const promotionKey = crypto.randomUUID();
      const preview = await send(
        `${root}/imports/${draft.id}/promotion/preview`,
        {},
        draft.etag,
        promotionKey,
      );
      await send(
        `${root}/imports/${draft.id}/promotion/commit`,
        { receipt: preview.receipt },
        draft.etag,
        promotionKey,
      );
      await send(`${root}/accounts`, {
        name: 'Synthetic daily transfer destination',
        account_type: 'bank',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      });
      await send(`${root}/accounts`, {
        name: 'Synthetic journal dollars',
        account_type: 'bank',
        accounting_role: 'asset',
        asset_policy: {
          kind: 'single_asset',
          asset: {
            code: 'USD',
            kind: 'fiat',
            decimal_places: 2,
            display_precision: 2,
            network: null,
            contract_address: null,
          },
        },
      });
      const euro = await send(`${root}/accounts`, {
        name: 'Synthetic euro reserve',
        account_type: 'bank',
        accounting_role: 'asset',
        asset_policy: {
          kind: 'single_asset',
          asset: {
            code: 'EUR',
            kind: 'fiat',
            decimal_places: 2,
            display_precision: 2,
            network: null,
            contract_address: null,
          },
        },
      });
      const euroAccount = (await (await fetch(`${root}/accounts/${euro.account_id}`)).json()) as {
        asset_policy: { asset: { id: string } };
      };
      const openingCommand = {
        amount: { asset_id: euroAccount.asset_policy.asset.id, quantity: '40' },
        effective_date: '2023-01-01',
      };
      const openingPreview = await send(
        `${root}/accounts/${euro.account_id}/opening/preview`,
        openingCommand,
      );
      await send(`${root}/accounts/${euro.account_id}/opening/commit`, {
        command: openingCommand,
        receipt: openingPreview.receipt,
      });
      return { spaceId: space.id };
    });
    const batches: number[] = [];
    let singleBalances = 0;
    const countBalances = (response: Response) => {
      const url = new URL(response.url());
      if (response.request().method() !== 'GET' || response.status() !== 200) return;
      if (url.pathname.endsWith('/account-balances'))
        batches.push(url.searchParams.get('account_ids')!.split(',').length);
      if (/\/accounts\/[^/]+\/balance$/.test(url.pathname)) singleBalances++;
    };
    page.on('response', countBalances);
    const warmedCategories = Promise.all(
      ['expense', 'income'].map((kind) =>
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname === `/api/v1/spaces/${seed.spaceId}/entry-choices` &&
            url.searchParams.get('kind') === kind &&
            !url.searchParams.get('search') &&
            !url.searchParams.has('cursor') &&
            response.status() === 200
          );
        }),
      ),
    );
    await page.goto(`/?locale=en&space=${seed.spaceId}&period=all`);
    await warmedCategories;
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Journal', exact: true })).toBeVisible();
    await expect(page.locator('[data-journal-operation]')).toHaveCount(50);
    await expect(page.locator('form[name="account"]')).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.getByText('Loading…', { exact: true })).toHaveCount(0);
    expect(batches).toHaveLength(0);
    await openAccountPicker(page);
    await expect.poll(() => batches.length).toBe(1);
    expect(batches[0]).toBeGreaterThan(0);
    expect(batches[0]).toBeLessThanOrEqual(50);
    expect(singleBalances).toBe(0);
    await page.keyboard.press('Escape');
    page.off('response', countBalances);
    // The localized adaptive journey retains preview and navigation behavior.
    await saveAccountLocale(page, 'ru');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    await selectAppearance(page, 'light');
    await expect(page.locator('[class*=journalLoading]')).toHaveCount(0);
    await selectAppearance(page, 'dark');
    await selectAppearance(page, 'light');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Добавить операцию', exact: true }).click();
    const captureDrawer = page.locator('dialog, [data-management-page]');
    const amountBeforeAccount = await captureDrawer
      .locator('input[name="entry-amount"]')
      .boundingBox();
    await selectEntryAccount(captureDrawer, 'entry-source', 'Synthetic journal wallet');
    await expect
      .poll(() => captureDrawer.locator('input[name="entry-amount"]').boundingBox())
      .toEqual(amountBeforeAccount);
    await expect
      .poll(() =>
        captureDrawer
          .locator('[data-drawer-body]')
          .evaluate((n) => n.scrollHeight - n.clientHeight),
      )
      .toBe(0);
    await expect(page.locator('html')).toHaveCSS('overflow', 'hidden');
    const calculatorAmount = captureDrawer.locator('input[name="entry-amount"]');
    await calculatorAmount.fill('1 150,11-251.12');
    await calculatorAmount.press('Enter');
    await expect(calculatorAmount).toHaveValue('898,99');
    await expect(calculatorAmount).toBeFocused();
    await expect(captureDrawer).toBeVisible();
    await calculatorAmount.fill('1/0');
    await calculatorAmount.press('Enter');
    await expect(calculatorAmount).toHaveValue('1/0');
    await expect(calculatorAmount).toHaveAttribute('aria-invalid', 'true');
    await calculatorAmount.fill('898.99');
    await calculatorAmount.press('Tab');
    await expect(calculatorAmount).toHaveValue('898,99');
    await expect(calculatorAmount).toHaveAttribute('aria-invalid', 'false');
    await calculatorAmount.fill('2.00+0,35');
    await calculatorAmount.press('Tab');
    await expect(calculatorAmount).toHaveValue('2,35');
    const captureCategory = captureDrawer.getByRole('combobox', { name: 'Категория', exact: true });
    await chooseEntry(captureCategory, { label: 'Synthetic journal category' });
    await expect(captureDrawer.locator('button[type="submit"]')).toBeEnabled();
    const expenseMode = captureDrawer.getByRole('button', { name: 'Расход', exact: true });
    const incomeMode = captureDrawer.getByRole('button', { name: 'Доход', exact: true });
    await respondToConfirmation(page, () => expenseMode.click(), null);
    await expect(captureCategory).toHaveValue('Synthetic journal category');
    await respondToConfirmation(page, () => incomeMode.click(), null);
    await expect(incomeMode).toHaveAttribute('aria-pressed', 'true');
    await expect(captureCategory).toHaveValue('');
    await expect(calculatorAmount).toHaveValue('2,35');
    await expect(captureDrawer.locator('[data-choice-summary="entry-source"]')).toHaveValue(
      'Synthetic journal wallet',
    );
    const discardRussian = await transactionConfirmation('ru', 'discard');
    await respondToConfirmation(page, () => page.keyboard.press('Escape'), discardRussian, false);
    await expect(captureDrawer).toBeVisible();
    await expect(calculatorAmount).toHaveValue('2,35');
    await respondToConfirmation(page, () => page.keyboard.press('Escape'), discardRussian);
    await expect(captureDrawer).toHaveCount(0);
    await page
      .getByRole('navigation')
      .filter({ has: page.locator('a[href="/settings"]') })
      .getByRole('button')
      .first()
      .click();
    await expect(page.locator('section[aria-labelledby="overview-recent"] ul button')).toHaveCount(
      5,
    );
    await page
      .getByRole('navigation')
      .filter({ has: page.locator('a[href="/settings"]') })
      .getByRole('button')
      .nth(1)
      .click();
    await saveAccountLocale(page, 'en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    // The sample ledger spans several prior years. Home and settings visits may
    // discard filters while URL persistence is off, and the default is this month.
    const journalAddress = `/?locale=en&space=${seed.spaceId}&period=all`;
    await page.goto('/settings#features');
    await revealSections(page.getByRole('navigation', { name: 'Settings sections' }));
    await page.getByRole('link', { name: 'Features', exact: true }).click();
    const rememberFilters = page.getByRole('checkbox', {
      name: 'Remember journal filters in the address',
      exact: true,
    });
    const quickUndo = page.getByRole('checkbox', {
      name: 'Undo after deleting an entry',
      exact: true,
    });
    await expect(rememberFilters).toHaveCount(0);
    await expect(quickUndo).toHaveCount(0);
    // These retained preferences remain API-compatible after their settings controls were removed.
    const retainedPreferences = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as GetSession200;
      const current = await fetch('/api/v1/preferences');
      const before = (await current.json()) as GetPreferences200;
      const updated = await fetch('/api/v1/preferences', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          'x-valtally-csrf': session.csrf_token,
          'if-match': current.headers.get('etag')!,
        },
        body: JSON.stringify({
          ui_locale: before.ui_locale,
          journal_url_state: true,
          quick_undo: true,
        }),
      });
      return { before, status: updated.status, after: (await updated.json()) as GetPreferences200 };
    });
    expect(retainedPreferences.before).toMatchObject({
      journal_url_state: false,
      quick_undo: false,
    });
    expect(retainedPreferences.status).toBe(200);
    expect(retainedPreferences.after).toMatchObject({ journal_url_state: true, quick_undo: true });
    await page.reload();
    const categoryAppearance = page.getByRole('checkbox', {
      name: 'Category colors and display order',
      exact: true,
    });
    await expect(categoryAppearance).not.toBeChecked();
    await categoryAppearance.click();
    await expect(categoryAppearance).toBeChecked();
    await expect(categoryAppearance).toBeEnabled();
    await expect(categoryAppearance).toBeEnabled();
    await page.goto(journalAddress);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.locator('[class*=layout] > aside')).toHaveCount(0);
    const journalColumns = page
      .locator('[data-daily-journal] details')
      .filter({ has: page.locator('[data-column-choice="comment"]') });
    await journalColumns.locator('summary').click();
    await journalColumns.locator('[data-column-choice="comment"] input').check();
    await journalColumns.locator('[data-column-choice="type"] input').check();
    await page.keyboard.press('Escape');
    const accountPicker = await openAccountPicker(page);
    const accountSearch = accountPicker.getByRole('searchbox', {
      name: 'Find an account',
      exact: true,
    });
    await expect(accountSearch).toBeFocused();
    await accountSearch.fill('Synthetic missing account');
    await expect(accountPicker.getByText('No matching choices.', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(accountPicker).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Filter: Accounts', exact: true })).toBeFocused();
    await openAccountPicker(page);
    await expect(accountSearch).toBeFocused();
    await page.keyboard.press('Escape');
    await selectJournalAccount(page, 'Synthetic journal wallet');
    await page.getByLabel('Search history', { exact: true }).fill('older journal');
    await expect(page).toHaveURL(/search=older(?:\+|%20)journal/);
    const bookmarkedJournal = page.url();
    const selection = new URL(bookmarkedJournal).searchParams;
    expect(selection.get('period')).toBe('all');
    expect(selection.has('from') || selection.has('to')).toBe(false);
    await page.reload();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue('older journal');
    await page.getByLabel('Search history', { exact: true }).fill('Synthetic URL change');
    await page.goBack();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue('older journal');
    await page.goForward();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue(
      'Synthetic URL change',
    );
    await page.goto(bookmarkedJournal);

    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
    await page.locator('[data-journal-operation] button[aria-describedby]').click();
    const drawer = page.locator('dialog, [data-management-page]');
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await expect(drawer.getByLabel('Comment', { exact: true })).toHaveValue(
      'Synthetic older journal operation',
    );
    await expect(drawer.getByRole('button', { name: 'Delete entry…', exact: true })).toBeVisible();
    await expect(drawer.getByRole('combobox', { name: 'Category', exact: true })).toHaveValue(
      'Synthetic journal category',
    );
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic unsaved draft');
    const historyRoute = new RegExp(`/spaces/${seed.spaceId}/journal/[^/]+/history`);
    await page.route(historyRoute, async (route) => {
      const response = await route.fetch();
      const data = (await response.json()) as {
        current_revision_id: string;
        revisions: { revision_id: string; state: string; action: string }[];
      };
      data.revisions = data.revisions.map((revision) =>
        revision.revision_id === data.current_revision_id
          ? { ...revision, state: 'deleted', action: 'delete' }
          : revision,
      );
      await route.fulfill({ response, json: data });
    });
    const backgroundRead = page.waitForResponse(historyRoute);
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await backgroundRead;
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await expect(drawer.getByLabel('Comment', { exact: true })).toHaveValue(
      'Synthetic unsaved draft',
    );
    await page.unroute(historyRoute);
    const restoredRead = page.waitForResponse(historyRoute);
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await restoredRead;
    const discardForDetails = await transactionConfirmation('en', 'details');
    await respondToConfirmation(
      page,
      () => drawer.getByRole('button', { name: 'Transaction details', exact: true }).click(),
      discardForDetails,
      false,
    );
    await expect(drawer.getByLabel('Comment', { exact: true })).toHaveValue(
      'Synthetic unsaved draft',
    );
    await respondToConfirmation(
      page,
      () => drawer.getByRole('button', { name: 'Transaction details', exact: true }).click(),
      discardForDetails,
    );
    await expect(
      drawer.getByText('Synthetic older journal operation', { exact: true }),
    ).toBeVisible();
    await expect(drawer.getByText('Synthetic history tag', { exact: true })).toBeVisible();
    await expect(drawer.getByText('Synthetic journal category', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(page.locator('[data-journal-operation] button[aria-describedby]')).toBeFocused();
    // The normal centered editor exposes only opted-in bulk metadata fields.
    await page
      .getByRole('checkbox', { name: 'Select transactions on this page', exact: true })
      .check();
    await page.getByRole('button', { name: 'Delete selected (1)…', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Delete selected transactions', exact: true }),
    ).toBeVisible();
    await expect(
      drawer.getByRole('button', { name: 'Delete selected (1)', exact: true }),
    ).toBeVisible();
    // Dismissing the confirmation must leave the operation intact.
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
    await page
      .getByRole('checkbox', { name: 'Select transactions on this page', exact: true })
      .check();
    await page.getByRole('button', { name: 'Edit selected (1)', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Edit selected transactions', exact: true }),
    ).toBeVisible();
    for (const label of ['Amount', 'Date', 'Account']) {
      await expect(drawer.getByLabel(label, { exact: true })).toBeDisabled();
    }
    await expect(drawer.getByRole('combobox', { name: 'Add tags', exact: true })).toBeEnabled();
    await expect(drawer.getByRole('combobox', { name: 'Remove tags', exact: true })).toBeEnabled();
    await expect(
      drawer.getByRole('button', { name: 'Apply to selected', exact: true }),
    ).toBeDisabled();
    await drawer.getByRole('checkbox', { name: 'Change category', exact: true }).check();
    await expect(drawer.getByRole('combobox', { name: 'Category', exact: true })).toBeEnabled();
    await drawer.getByRole('checkbox', { name: 'Change comment', exact: true }).check();
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic optional bulk comment');
    // A checked but unset category cannot accidentally clear the original category.
    await expect(
      drawer.getByRole('button', { name: 'Apply to selected', exact: true }),
    ).toBeDisabled();
    await drawer.getByRole('checkbox', { name: 'Change category', exact: true }).uncheck();
    await expect(
      drawer.getByRole('button', { name: 'Apply to selected', exact: true }),
    ).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    let releaseOldSearch!: () => void;
    let oldSearchStarted!: () => void;
    let oldSearchFinished!: () => void;
    const oldStarted = new Promise<void>((resolve) => {
      oldSearchStarted = resolve;
    });
    const oldFinished = new Promise<void>((resolve) => {
      oldSearchFinished = resolve;
    });
    const heldSearch = new Promise<void>((resolve) => {
      releaseOldSearch = resolve;
    });
    await page.route(`**/spaces/${seed.spaceId}/journal?**`, async (route) => {
      if (
        new URL(route.request().url()).searchParams.get('search') !==
        'Synthetic bulk journal operation'
      )
        return route.continue();
      const response = await route.fetch();
      oldSearchStarted();
      await heldSearch;
      await route.fulfill({ response });
      oldSearchFinished();
    });
    try {
      await page
        .getByLabel('Search history', { exact: true })
        .fill('Synthetic bulk journal operation');
      await oldStarted;
      await page.getByLabel('Search history', { exact: true }).fill('older journal');
      await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
      releaseOldSearch();
      await oldFinished;
      await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
      await expect(page.locator('[data-journal-operation]')).toContainText(
        'Synthetic older journal operation',
      );
    } finally {
      releaseOldSearch();
      await page.unroute(`**/spaces/${seed.spaceId}/journal?**`);
    }
    const journalFilters = page.getByRole('button', { name: 'Filters', exact: true });
    await expect(journalFilters).toHaveAttribute('aria-expanded', 'false');
    await journalFilters.focus();
    await journalFilters.press('Space');
    await openJournalColumn(page, 'Type');
    await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('income');
    await page.keyboard.press('Escape');
    await journalFilters.press('Enter');
    await expect(page.locator('[data-filter-chip]')).toHaveCount(3);
    await expect(page.locator('[data-filter-chip="type"]')).toHaveText('Type: Income');
    await page.setViewportSize({ width: 390, height: 844 });
    await openJournalColumn(page, 'Type');
    await expect(page.getByRole('combobox', { name: 'Type', exact: true })).toHaveValue('income');
    await page.keyboard.press('Escape');
    await openJournalColumn(page, 'Date');
    await page.getByLabel('Date order', { exact: true }).selectOption('asc');
    await page.keyboard.press('Escape');
    await page
      .locator('[class*="activeFilters"]')
      .getByRole('button', { name: 'Clear all', exact: true })
      .click();
    await expect(journalFilters).toBeFocused();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue('');
    await openJournalColumn(page, 'Type');
    await expect(page.getByRole('combobox', { name: 'Type', exact: true })).toHaveValue('');
    await page.keyboard.press('Escape');
    await openJournalColumn(page, 'Date');
    await expect(page.getByLabel('Date order', { exact: true })).toHaveValue('asc');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-active-filters]')).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await selectJournalAccount(page, 'Synthetic journal wallet');
    await page.getByLabel('Search history', { exact: true }).fill('');
    await expect(page.locator('[data-journal-operation]').first()).toContainText(
      'Synthetic older journal operation',
    );
    await openJournalColumn(page, 'Date');
    await page.getByLabel('Date order', { exact: true }).selectOption('desc');
    await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('custom');
    await page.getByLabel('From date', { exact: true }).fill('01/01/2019');
    await page.getByLabel('To date', { exact: true }).fill('31/12/2019');
    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Next period', exact: true }).click();
    await expect(page.locator('[data-journal-operation]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Previous period', exact: true }).click();
    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
    await openJournalColumn(page, 'Date');
    await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('all');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.locator('[data-journal-operation]')).toHaveCount(50);
    await auditAccessibility(page);
    await expectNothingClipped(page);
    let sameStarted = false;
    let sameFinished = false;
    const heldSameKey = new Promise<void>((resolve) => {
      releaseSameKey = resolve;
    });
    let interceptSameKey = true;
    await page.route(`**/spaces/${seed.spaceId}/journal?**`, async (route) => {
      if (!interceptSameKey) return route.continue();
      interceptSameKey = false;
      const response = await route.fetch();
      sameStarted = true;
      await heldSameKey;
      await route.fulfill({ response });
      sameFinished = true;
    });
    // Hold the initial request after a reload: the post-save read uses this same key.
    await page.reload();
    await expect.poll(() => sameStarted).toBe(true);
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await selectEntryAccount(drawer, 'entry-source', 'Synthetic journal wallet');
    await drawer.getByLabel('Date', { exact: true }).fill('04/03/2022');
    await drawer.locator('input[name="entry-amount"]').fill('2.35');
    await chooseEntry(drawer.getByRole('combobox', { name: 'Category', exact: true }), {
      label: 'Synthetic journal category',
    });
    await createEntryTag(drawer, ' Synthetic, daily tag ');
    for (const name of ['Travel, work', ' exact tag ', 'Synthetic long imported tag '.repeat(4)]) {
      await chooseEntry(drawer.getByRole('combobox', { name: 'Tags', exact: true }), {
        label: name,
      });
    }
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic corrected journal expense');
    await drawer.evaluate((element) => element.scrollTo(0, 0));
    // One click checks and commits; a refused receipt requires an explicit new attempt.
    let staleCommits = 0;
    await page.route(`**/spaces/${seed.spaceId}/transactions/commit`, async (route) => {
      staleCommits += 1;
      await route.fulfill({
        status: 422,
        contentType: 'application/problem+json',
        body: JSON.stringify({ code: 'preview_receipt_stale' }),
      });
    });
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(drawer.getByRole('alert')).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    const entryBounds = (await drawer.boundingBox())!;
    const viewport = page.viewportSize()!;
    // The root layout box excludes the space reserved by scrollbar-gutter: stable.
    const contentWidth = (await page.locator('html').boundingBox())!.width;
    expect(Math.abs(entryBounds.x + entryBounds.width / 2 - contentWidth / 2)).toBeLessThan(2);
    expect(Math.abs(entryBounds.y + entryBounds.height / 2 - viewport.height / 2)).toBeLessThan(2);
    expect(entryBounds.height).toBeLessThan(viewport.height);
    expect(staleCommits).toBe(1);
    await page.unroute(`**/spaces/${seed.spaceId}/transactions/commit`);
    let commits = 0;
    const keys: string[] = [];
    const bodies: (string | null)[] = [];
    await page.route(`**/spaces/${seed.spaceId}/transactions/commit`, async (route) => {
      commits += 1;
      keys.push(route.request().headers()['idempotency-key'] ?? '');
      bodies.push(route.request().postData());
      if (commits === 1) {
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        await route.abort('failed');
      } else await route.continue();
    });
    await drawer.getByRole('button', { name: 'Add', exact: true }).dblclick();
    await expect(
      drawer.getByRole('button', { name: 'Retry same save', exact: true }),
    ).toBeVisible();
    expect(commits).toBe(1);
    const unresolvedAddress = page.url();
    // The drawer must retain the exact attempt even when browser navigation bypasses Close.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          window.addEventListener('popstate', () => resolve(), { once: true });
          history.back();
        }),
    );
    await expect(page).toHaveURL(unresolvedAddress);
    await expect(
      drawer.getByRole('button', { name: 'Retry same save', exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      }),
    ).toBe(true);
    await drawer.getByRole('button', { name: 'Retry same save', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    expect(commits).toBe(2);
    expect(keys[0]).toBe(keys[1]);
    expect(bodies[0]).toBe(bodies[1]);
    const summaryCards = page.locator('[data-workspace-region="summary"] [data-metric]');
    await expect(summaryCards).toHaveCount(3);
    const totalsAfterSave = await summaryCards.allTextContents();
    await expect(page.locator('[data-workspace-region="journal"]')).toContainText(
      'Synthetic corrected journal expense',
    );
    releaseSameKey();
    await expect.poll(() => sameFinished).toBe(true);
    await expect(page.locator('[data-workspace-region="journal"]')).toContainText(
      'Synthetic corrected journal expense',
    );
    await expect(summaryCards).toHaveText(totalsAfterSave);
    await page.unroute(`**/spaces/${seed.spaceId}/journal?**`);

    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    if ((await journalFilters.getAttribute('aria-expanded')) !== 'true')
      await journalFilters.click();
    await openJournalColumn(page, 'Tags');
    const tagFilter = page.locator('[data-searchable-select="journal-tag"]');
    await tagFilter.getByRole('combobox').click();
    const tagSearch = tagFilter.getByRole('combobox', { name: 'Tags', exact: true });
    await expect(tagSearch).toBeFocused();
    await tagSearch.fill('Synthetic, daily tag');
    await tagFilter.getByRole('option', { name: 'Synthetic, daily tag', exact: true }).click();
    await expect(tagFilter.getByRole('combobox')).toHaveValue(' Synthetic, daily tag ');
    await tagFilter.getByRole('combobox').click();
    await tagFilter.getByRole('option', { name: 'All tags', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.unroute(`**/spaces/${seed.spaceId}/transactions/commit`);
    await selectJournalAccount(page, 'Synthetic journal wallet');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await drawer.getByRole('button', { name: 'Transfer', exact: true }).click();
    await drawer.getByLabel('Date', { exact: true }).fill('05/03/2022');
    await selectEntryAccount(drawer, 'entry-destination', 'Synthetic journal dollars');
    await drawer.locator('input[name="entry-amount"]').fill('3.21');
    await drawer.locator('input[name="entry-received"]').fill('1.23');
    await createEntryTag(drawer, ' Synthetic, FX tag ');
    for (const name of ['Travel, work', ' exact tag ', 'Synthetic long imported tag '.repeat(4)]) {
      await chooseEntry(drawer.getByRole('combobox', { name: 'Tags', exact: true }), {
        label: name,
      });
    }
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic journal FX');
    let transferCommits = 0;
    let failRefresh = false;
    await page.route(`**/spaces/${seed.spaceId}/transfers/commit`, async (route) => {
      transferCommits += 1;
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      failRefresh = true;
      await route.fulfill({ response });
    });
    await page.route(`**/spaces/${seed.spaceId}/journal?**`, async (route) => {
      if (failRefresh)
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({ code: 'service_unavailable' }),
        });
      else await route.continue();
    });
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      drawer.getByText('Transaction saved. History could not be refreshed. Try loading it again.', {
        exact: true,
      }),
    ).toBeVisible();
    expect(transferCommits).toBe(1);
    await expect(drawer.getByRole('button', { name: /^(Close|Back to journal)$/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeVisible();
    failRefresh = false;
    await drawer.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('');
    await expect(drawer.locator('input[name="entry-received"]')).toHaveValue('');
    expect(transferCommits).toBe(1);
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await page.unroute(`**/spaces/${seed.spaceId}/journal?**`);
    await page.unroute(`**/spaces/${seed.spaceId}/transfers/commit`);
    await page.reload();
    await page.getByLabel('Search history', { exact: true }).fill('Synthetic journal FX');
    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
    await expect(page.locator('[data-journal-operation]')).toContainText(/USD\s*1.23/);
    const check = await page.evaluate(async (spaceId) => {
      const response = await fetch(
        `/api/v1/spaces/${spaceId}/journal?search=Synthetic%20corrected%20journal%20expense`,
      );
      const body = (await response.json()) as { operations: { comment: string; tags: string[] }[] };
      return {
        status: response.status,
        count: body.operations.length,
        tags: body.operations[0]?.tags,
      };
    }, seed.spaceId);
    expect(check.status).toBe(200);
    expect(check.count).toBe(1);
    expect(check.tags?.toSorted()).toEqual(
      [
        ' Synthetic, daily tag ',
        'Travel, work',
        ' exact tag ',
        'Synthetic long imported tag '.repeat(4),
      ].toSorted(),
    );
    const exactTags = await page.evaluate(async (spaceId) => {
      const root = `/api/v1/spaces/${spaceId}`;
      const tags = (await (await fetch(`${root}/tags?limit=50`)).json()) as {
        tags: { id: string; name: string }[];
      };
      const names = ['Travel, work', ' exact tag ', 'Synthetic long imported tag '.repeat(4)];
      const checks = [];
      for (const name of names) {
        const tag = tags.tags.find((value) => value.name === name)!;
        const result = (await (await fetch(`${root}/journal?tag_id=${tag.id}`)).json()) as {
          operations: { comment: string; tags: string[] }[];
        };
        const saved = result.operations.filter((operation) =>
          ['Synthetic corrected journal expense', 'Synthetic journal FX'].includes(
            operation.comment,
          ),
        );
        checks.push(
          saved.length === 2 &&
            saved.every((operation) => names.every((name) => operation.tags.includes(name))),
        );
      }
      return checks;
    }, seed.spaceId);
    expect(exactTags).toEqual([true, true, true]);
    await selectJournalAccount(page, 'Synthetic journal wallet');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await drawer.getByRole('button', { name: 'Income', exact: true }).click();
    await drawer.getByLabel('Date', { exact: true }).fill('06/03/2022');
    await drawer.locator('input[name="entry-amount"]').fill('4.56');
    await expect(drawer.getByText('Create category', { exact: true })).toHaveCount(0);
    await chooseEntry(drawer.getByRole('combobox', { name: 'Category', exact: true }), {
      label: 'Synthetic daily income',
    });
    await expect(drawer.getByRole('combobox', { name: 'Category', exact: true })).not.toHaveValue(
      '',
    );
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic journal income');
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    if ((await journalFilters.getAttribute('aria-expanded')) !== 'true')
      await journalFilters.click();
    await openJournalColumn(page, 'Transaction');
    const categoryFilter = page.locator('[data-searchable-select="journal-category"]');
    await categoryFilter.getByRole('combobox').click();
    const categorySearch = categoryFilter.getByRole('combobox', {
      name: 'Category',
      exact: true,
    });
    await expect(categorySearch).toBeFocused();
    await categorySearch.fill('Synthetic daily income');
    await categoryFilter
      .getByRole('option', { name: 'Synthetic daily income', exact: true })
      .click();
    await expect(categoryFilter.getByRole('combobox')).toHaveValue('Synthetic daily income');
    await categoryFilter.getByRole('combobox').click();
    await categoryFilter.getByRole('option', { name: 'All categories', exact: true }).click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await drawer.getByRole('button', { name: 'Transfer', exact: true }).click();
    await drawer.getByLabel('Date', { exact: true }).fill('07/03/2022');
    await selectEntryAccount(drawer, 'entry-destination', 'Synthetic daily transfer destination');
    await drawer.locator('input[name="entry-amount"]').fill('0.11');
    await expect(drawer.locator('input[name="entry-received"]')).toHaveCount(0);
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic same asset journal');
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    // Closing an unsubmitted draft has no financial effect.
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await drawer.locator('input[name="entry-amount"]').fill('9.99');
    await chooseEntry(drawer.getByRole('combobox', { name: 'Category', exact: true }), {
      label: 'Synthetic journal category',
    });
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic cancelled journal');
    await expect(drawer.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
    await respondToConfirmation(
      page,
      () => page.keyboard.press('Escape'),
      await transactionConfirmation('en', 'discard'),
    );
    await expect(drawer).toHaveCount(0);
    const persisted = await page.evaluate(async (spaceId) => {
      const root = `/api/v1/spaces/${spaceId}`;
      const accounts = (await (await fetch(`${root}/accounts`)).json()) as {
        accounts: { id: string; name: string }[];
      };
      const account = accounts.accounts.find((value) => value.name === 'Synthetic journal wallet')!;
      const period = (await (
        await fetch(`${root}/journal?account_id=${account.id}&from=2022-01-01&to=2022-12-31`)
      ).json()) as {
        summary: {
          opening: string;
          closing: string;
          change: string;
          income: string;
          expense: string;
        }[];
        operations: unknown[];
      };
      const cancelled = (await (
        await fetch(`${root}/journal?search=Synthetic%20cancelled%20journal`)
      ).json()) as { operations: unknown[] };
      return {
        summary: period.summary.map(({ opening, closing, change, income, expense }) => ({
          opening,
          closing,
          change,
          income,
          expense,
        })),
        operations: period.operations.length,
        cancelled: cancelled.operations.length,
      };
    }, seed.spaceId);
    expect(persisted).toEqual({
      summary: [
        {
          opening: '-12000',
          closing: '-12001.11',
          change: '-1.11',
          income: '4.56',
          expense: '2.35',
        },
      ],
      operations: 4,
      cancelled: 0,
    });
    // Correct through the everyday drawer; another writer wins while this draft
    // stays open, then explicit reload/review preserves the typed amount.
    await page.goto(journalAddress);
    await page
      .getByLabel('Search history', { exact: true })
      .fill('Synthetic corrected journal expense');
    const correctionTable = page.locator('[data-workspace-region="journal"]');
    await expect(correctionTable.locator('[data-journal-operation]')).toHaveCount(1);
    await correctionTable
      .locator('[data-journal-operation] button[aria-describedby]')
      .first()
      .click();
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('2.35');
    await drawer.locator('input[name="entry-amount"]').fill('3.21');
    const correctionIdentity = await page.evaluate(async (spaceId) => {
      const root = `/api/v1/spaces/${spaceId}`;
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const page = (await (
        await fetch(`${root}/journal?search=Synthetic%20corrected%20journal%20expense`)
      ).json()) as {
        operations: {
          id: string;
          revision_id: string;
          kind: 'expense';
          category: { id: string };
          effective_date: string;
          legs: { account_id: string; asset: { id: string } }[];
        }[];
      };
      const entry = page.operations[0]!;
      const leg = entry.legs[0]!;
      const command = {
        entry_id: entry.id,
        expected_revision_id: entry.revision_id,
        action: 'edit',
        transaction: {
          direction: 'expense',
          category_id: entry.category.id,
          account_id: leg.account_id,
          amount: { asset_id: leg.asset.id, quantity: '5' },
          effective_date: entry.effective_date,
        },
      };
      const send = async (action: string, body: unknown) => {
        const result = await fetch(`${root}/journal/corrections/${action}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        if (!result.ok) throw new Error('synthetic parallel correction failed');
        return result.json() as Promise<{ receipt: string }>;
      };
      const preview = await send('preview', command);
      await send('commit', { command, receipt: preview.receipt });
      return { id: entry.id, original: entry.revision_id };
    }, seed.spaceId);
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer.getByRole('alert')).toContainText('Your draft is kept');
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('3.21');
    const currentHistoryPath = `**/spaces/${seed.spaceId}/journal/${correctionIdentity.id}/history?limit=1`;
    let releaseCurrent!: () => void;
    const currentBarrier = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    await page.route(currentHistoryPath, async (route) => {
      const response = await route.fetch();
      await currentBarrier;
      await route.fulfill({ response });
    });
    try {
      const reloadCurrent = drawer.getByRole('button', {
        name: 'Load current revision for review',
        exact: true,
      });
      await reloadCurrent.click();
      await expect(reloadCurrent).toBeDisabled();
      await expect(drawer.locator('input[name="entry-amount"]')).toBeDisabled();
      releaseCurrent();
      await expect(
        drawer.getByRole('heading', { name: 'Current revision for comparison', exact: true }),
      ).toBeVisible();
    } finally {
      releaseCurrent();
      await page.unroute(currentHistoryPath);
    }
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('3.21');
    await expect(
      drawer.getByRole('button', { name: 'Review transaction', exact: true }),
    ).toHaveCount(0);
    const correctionCommitRoute = `**/spaces/${seed.spaceId}/journal/corrections/commit`;
    const correctionAttempts: { key: string; body: unknown }[] = [];
    let failCorrectionRefresh = false;
    await page.route(correctionCommitRoute, async (route) => {
      correctionAttempts.push({
        key: route.request().headers()['idempotency-key'] ?? '',
        body: route.request().postDataJSON(),
      });
      if (correctionAttempts.length === 1) {
        await route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          body: JSON.stringify({ code: 'preview_receipt_stale' }),
        });
        return;
      }
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      if (correctionAttempts.length === 2) await route.abort('failed');
      else {
        failCorrectionRefresh = true;
        await route.fulfill({ response });
      }
    });
    const correctionReadRoute = `**/spaces/${seed.spaceId}/journal?**`;
    await page.route(correctionReadRoute, async (route) => {
      if (failCorrectionRefresh)
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({ code: 'service_unavailable' }),
        });
      else await route.continue();
    });
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer.getByRole('alert')).toContainText('Try again');
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('3.21');
    await expect(drawer.locator('input[name="entry-amount"]')).toBeEnabled();
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer.locator('input[name="entry-amount"]')).toBeDisabled();
    await drawer.getByRole('button', { name: 'Retry same save', exact: true }).click();
    await expect(
      drawer.getByText('Transaction saved. History could not be refreshed. Try loading it again.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    failCorrectionRefresh = false;
    await drawer.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(drawer).not.toBeVisible();
    expect(correctionAttempts).toHaveLength(3);
    expect(correctionAttempts[1]!.key).not.toBe(correctionAttempts[0]!.key);
    expect(correctionAttempts[2]).toEqual(correctionAttempts[1]);
    await page.unroute(correctionCommitRoute);
    await page.unroute(correctionReadRoute);
    await page.reload();
    await page
      .getByLabel('Search history', { exact: true })
      .fill('Synthetic corrected journal expense');
    await expect(correctionTable.locator('[data-journal-operation]')).toHaveCount(1);
    await correctionTable
      .locator('[data-journal-operation] button[aria-describedby]')
      .first()
      .click();
    await drawer.getByRole('button', { name: 'Transaction details', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Revision history', exact: true }),
    ).toBeVisible();
    const firstRevision = drawer.getByRole('listitem').filter({ hasText: /^Revision 1:/ });
    await firstRevision
      .getByRole('button', { name: 'Restore this revision…', exact: true })
      .click();
    await drawer.getByRole('button', { name: 'Confirm restoration', exact: true }).click();
    await expect(drawer.getByText('Transaction saved.', { exact: true })).toBeVisible();
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await correctionTable
      .locator('[data-journal-operation] button[aria-describedby]')
      .first()
      .click();
    await drawer.getByRole('button', { name: 'Transaction details', exact: true }).click();
    await drawer.getByRole('button', { name: 'Delete entry…', exact: true }).click();
    await expect(
      drawer.getByText(
        'Delete this entry from current balances? Its history stays available, and you can restore it later.',
        { exact: true },
      ),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Confirm deletion', exact: true }).click();
    await expect(drawer.getByText('Transaction saved.', { exact: true })).toBeVisible();
    await drawer.getByRole('button', { name: 'Undo deletion…', exact: true }).click();
    await drawer.getByRole('button', { name: 'Confirm restoration', exact: true }).click();
    await expect(drawer.getByText('Transaction saved.', { exact: true })).toBeVisible();
    await expect(correctionTable.locator('[data-journal-operation]')).toHaveCount(1);
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await correctionTable
      .locator('[data-journal-operation] button[aria-describedby]')
      .first()
      .click();
    await drawer.getByRole('button', { name: 'Transaction details', exact: true }).click();
    await drawer.getByRole('button', { name: 'Delete entry…', exact: true }).click();
    await drawer.getByRole('button', { name: 'Confirm deletion', exact: true }).click();
    await expect(drawer.getByText('Transaction saved.', { exact: true })).toBeVisible();

    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(correctionTable.locator('[data-journal-operation]')).toHaveCount(0);
    if ((await journalFilters.getAttribute('aria-expanded')) !== 'true')
      await journalFilters.click();
    await page.getByRole('combobox', { name: 'Entry state', exact: true }).selectOption('deleted');
    await expect(correctionTable.locator('[data-journal-operation]')).toHaveCount(1);
    await correctionTable
      .locator('[data-journal-operation] button[aria-describedby]')
      .first()
      .click();
    await expect(drawer.getByRole('button', { name: 'Edit entry', exact: true })).toHaveCount(0);
    await firstRevision
      .getByRole('button', { name: 'Restore this revision…', exact: true })
      .click();
    await drawer.getByRole('button', { name: 'Confirm restoration', exact: true }).click();
    await expect(drawer.getByText('Transaction saved.', { exact: true })).toBeVisible();
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    const corrected = await page.evaluate(
      async ({ spaceId, id }) => {
        const result = await fetch(`/api/v1/spaces/${spaceId}/journal/${id}/history`);
        return result.json() as Promise<{
          current_revision_id: string;
          revisions: {
            revision_id: string;
            action: 'create' | 'edit' | 'delete' | 'restore';
            tags: { id: string; name: string }[];
            comment: string;
            legs: { quantity: string }[];
          }[];
        }>;
      },
      { spaceId: seed.spaceId, id: correctionIdentity.id },
    );
    expect(corrected.revisions.map((revision) => revision.action)).toEqual([
      'restore',
      'delete',
      'restore',
      'delete',
      'restore',
      'edit',
      'edit',
      'create',
    ]);
    expect(corrected.revisions[0]?.legs[0]?.quantity).toBe('-2.35');
    expect(corrected.revisions[0]?.tags).toEqual(corrected.revisions.at(-1)?.tags);
    expect(corrected.revisions[0]?.comment).toBe(corrected.revisions.at(-1)?.comment);
    expect(corrected.revisions.at(-1)?.revision_id).toBe(correctionIdentity.original);

    // A full replacement must expose concurrent category/tag changes beside the
    // retained draft before the user accepts the new expected revision.
    await page.getByRole('combobox', { name: 'Entry state', exact: true }).selectOption('posted');
    for (const conflict of ['category', 'tags', 'empty-tags'] as const) {
      await expect(correctionTable.locator('[data-journal-operation]')).toHaveCount(1);
      await correctionTable
        .locator('[data-journal-operation] button[aria-describedby]')
        .first()
        .click();
      await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
      const draftCategory = drawer.getByRole('combobox', { name: 'Category', exact: true });
      const draftCategoryId = await draftCategory.getAttribute('data-selected-id');
      const draftCategoryName = await draftCategory.inputValue();
      const correctedAmount = drawer.locator('input[name="entry-amount"]');
      await correctedAmount.fill('3.21+0.01');
      await correctedAmount.press('Enter');
      await expect(correctedAmount).toHaveValue('3.22');
      await expect(drawer).toBeVisible();

      if (conflict !== 'category') {
        await createEntryTag(drawer, ` Dirty, draft tag ${conflict} `);
      }
      const draftTagList = drawer.locator('ul').filter({
        has: page.getByRole('button', { name: 'Remove tag', exact: true }),
      });
      await expect(draftTagList).toHaveCount(1);
      const draftNames = await draftTagList.locator('li > bdi').allTextContents();
      expect(draftNames.length).toBeGreaterThan(0);
      const competing = await page.evaluate(
        async ({ spaceId, conflict }) => {
          const root = `/api/v1/spaces/${spaceId}`;
          const session = (await (await fetch('/api/v1/auth/session')).json()) as {
            csrf_token: string;
          };
          const send = async <T>(path: string, body: unknown) => {
            const response = await fetch(`${root}/${path}`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'X-Valtally-Csrf': session.csrf_token,
                'idempotency-key': crypto.randomUUID(),
              },
              body: JSON.stringify(body),
            });
            if (!response.ok) throw new Error('synthetic metadata correction failed');
            return response.json() as Promise<T>;
          };
          const history = (await (
            await fetch(`${root}/journal?search=Synthetic%20corrected%20journal%20expense`)
          ).json()) as ListJournal200;
          const entry = history.operations[0]!;
          const revisions = (await (
            await fetch(`${root}/journal/${entry.id}/history?limit=1`)
          ).json()) as ListJournalHistory200;
          const baseline = revisions.revisions[0]!;
          const category =
            conflict === 'category'
              ? await send<Category>('categories', {
                  name: 'Concurrent category only',
                  direction: 'expense',
                })
              : entry.category!;
          const allTags = (await (await fetch(`${root}/tags?limit=50`)).json()) as ListTags200;
          const currentTags =
            conflict === 'category'
              ? baseline.tags
              : conflict === 'empty-tags'
                ? []
                : allTags.tags.filter((tag: { name: string }) =>
                    [' exact tag ', 'Synthetic long imported tag '.repeat(4)].includes(tag.name),
                  );
          if (conflict === 'tags' && currentTags.length !== 2)
            throw new Error('synthetic tags missing');
          const leg = entry.legs[0]!;
          const command = {
            entry_id: entry.id,
            expected_revision_id: entry.revision_id,
            action: 'edit',
            transaction: {
              direction: 'expense',
              category_id: category.id,
              account_id: leg.account_id,
              amount: { asset_id: leg.asset.id, quantity: leg.quantity.replace(/^-/, '') },
              effective_date: entry.effective_date,
              ...(conflict === 'category'
                ? {}
                : { tag_ids: currentTags.map((tag: { id: string }) => tag.id) }),
            },
          };
          const preview = await send<PreviewJournalCorrection200>(
            'journal/corrections/preview',
            command,
          );
          await send('journal/corrections/commit', { command, receipt: preview.receipt });
          return { id: entry.id, category, tags: currentTags, baseline };
        },
        { spaceId: seed.spaceId, conflict },
      );
      await drawer.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(drawer.getByRole('alert')).toContainText('Your draft is kept');
      await drawer
        .getByRole('button', { name: 'Load current revision for review', exact: true })
        .click();
      const comparison = drawer.getByRole('region', {
        name: 'Current revision for comparison',
        exact: true,
      });
      await expect(comparison).toBeVisible();
      const currentCategory = comparison
        .locator('dt')
        .filter({ hasText: /^Category$/ })
        .locator('xpath=following-sibling::dd[1]');
      const currentTags = comparison
        .locator('dt')
        .filter({ hasText: /^Tags$/ })
        .locator('xpath=following-sibling::dd[1]');
      await expect(currentCategory).toBeVisible();
      expect(await currentCategory.locator('bdi').textContent()).toBe(competing.category.name);
      await expect(currentTags).toBeVisible();
      expect(await currentTags.locator('bdi').allTextContents()).toEqual(
        competing.tags.map((tag: { name: string }) => tag.name),
      );
      if (conflict === 'empty-tags') await expect(currentTags).toHaveText('No tags');
      await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('3.22');
      await expect(draftCategory).toHaveAttribute('data-selected-id', draftCategoryId!);
      expect(await draftCategory.inputValue()).toBe(draftCategoryName);
      expect(await draftTagList.locator('li > bdi').allTextContents()).toEqual(draftNames);
      await drawer.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(drawer).not.toBeVisible();
      const saved = await page.evaluate(
        async ({ spaceId, id }) => {
          const response = await fetch(`/api/v1/spaces/${spaceId}/journal/${id}/history?limit=1`);
          return ((await response.json()) as ListJournalHistory200).revisions[0]!;
        },
        { spaceId: seed.spaceId, id: competing.id },
      );
      expect(saved.category_id).toBe(draftCategoryId);
      expect(saved.legs[0]!.quantity).toBe('-3.22');
      expect(saved.comment).toBe(competing.baseline.comment);
      expect(saved.tags.map((tag: { name: string }) => tag.name).sort()).toEqual(
        [...new Set(draftNames)].sort(),
      );
      for (const tag of competing.baseline.tags) {
        expect(saved.tags).toContainEqual(tag);
      }
    }

    await page.goto(journalAddress);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const journalTable = page.locator('[data-workspace-region="journal"]');
    await expect(journalTable.locator('[data-journal-operation]')).toHaveCount(50);
    await expect(page.getByRole('combobox', { name: 'Summary asset', exact: true })).toHaveCount(0);
    await expect(page.locator('[data-metric="closing"] [data-asset-id]')).toHaveCount(1);
    await expect(page.getByText('Loading…', { exact: true })).toHaveCount(0);
    await auditAccessibility(page);
    await expectNothingClipped(page);
    const journalBox = await journalTable.boundingBox();
    expect(journalBox!.y).toBeLessThanOrEqual(500);
    for (const kind of ['Opening balance', 'Income', 'Expense', 'Transfer'])
      await expect(
        journalTable.locator('table').getByText(kind, { exact: true }).first(),
      ).toBeVisible();
    // The main row button activates the existing editor; disclosure and selection stay separate.
    await journalTable
      .locator('[data-journal-operation]')
      .first()
      .locator('button[aria-describedby]')
      .click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(
      journalTable.locator('[data-journal-operation] button[aria-describedby]').first(),
    ).toBeFocused();
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await selectEntryAccount(drawer, 'entry-source', 'Synthetic journal wallet');
    await drawer.locator('input[name="entry-amount"]').fill('2.35');
    await chooseEntry(drawer.getByRole('combobox', { name: 'Category', exact: true }), {
      label: 'Synthetic journal category',
    });
    await createEntryTag(drawer, ' Synthetic, daily tag ');
    for (const name of ['Travel, work', ' exact tag ', 'Synthetic long imported tag '.repeat(4)]) {
      await chooseEntry(drawer.getByRole('combobox', { name: 'Tags', exact: true }), {
        label: name,
      });
    }
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic example expense');
    await expect(drawer.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    await auditAccessibility(page);
    await expectNothingClipped(page);
    await respondToConfirmation(
      page,
      () => page.keyboard.press('Escape'),
      await transactionConfirmation('en', 'discard'),
    );
    await expect(drawer).toHaveCount(0);
    // Personal setup uses the same real imported synthetic history and three units.
    const personal = await page.evaluate(async (spaceId) => {
      const root = `/api/v1/spaces/${spaceId}`;
      const accounts = (await (await fetch(`${root}/accounts?limit=50`)).json()) as {
        accounts: { id: string; name: string; asset_policy: { asset: { id: string } } }[];
      };
      const wallet = accounts.accounts.find((a) => a.name === 'Synthetic journal wallet')!;
      const assets = (await (await fetch(`${root}/assets`)).json()) as {
        assets: { id: string; code: string; presentation_version?: number }[];
      };
      const asset = assets.assets.find((a) => a.id === wallet.asset_policy.asset.id)!;
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const labels = await fetch(`${root}/assets/${asset.id}/presentation`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Valtally-Csrf': session.csrf_token,
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          expected_version: asset.presentation_version ?? 1,
          display_name: 'Synthetic household currency',
          short_designation: 'HCU',
        }),
      });
      if (!labels.ok) throw new Error('Synthetic label fixture unavailable');
      const summary = (await (await fetch(`${root}/journal`)).json()) as ListJournal200;
      return {
        wallet,
        asset: assets.assets.find((a) => a.id === wallet.asset_policy.asset.id)!,
        totals: summary.summary.map((row) => ({ id: row.asset.id, closing: row.closing })),
      };
    }, seed.spaceId);
    await openAccountManagement(page);
    await expect(drawer.getByRole('button', { name: 'Currencies', exact: true })).toHaveCount(0);
    await drawer
      .locator('[class*="managementRow"]')
      .filter({ hasText: 'Synthetic journal wallet' })
      .getByRole('button', { name: 'Edit', exact: true })
      .click();
    await expect(drawer.getByRole('button', { name: 'Currency labels', exact: true })).toHaveCount(
      0,
    );
    await expect(drawer.getByRole('combobox', { name: 'Currency', exact: true })).toHaveCount(0);
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveCount(0);
    await expect(drawer).toContainText('HCU');
    await drawer.getByRole('button', { name: 'Accounts & wallets', exact: true }).click();
    const managedWallet = drawer
      .locator('div')
      .filter({ has: page.locator('bdi', { hasText: /^Synthetic journal wallet$/ }) })
      .filter({ has: page.getByRole('button', { name: 'Edit', exact: true }) })
      .last();
    await expect(managedWallet).toContainText('HCU');
    await expect(managedWallet.getByRole('button', { name: 'Archive', exact: true })).toHaveCount(
      0,
    );
    await managedWallet.getByRole('button', { name: 'Edit', exact: true }).click();
    await drawer.locator('summary').filter({ hasText: 'Archive or delete account' }).click();
    await drawer.getByRole('button', { name: 'Archive', exact: true }).click();
    await drawer
      .getByRole('region', { name: 'Archive', exact: true })
      .getByRole('button', { name: 'Archive', exact: true })
      .click();
    await expect(drawer.getByText('Synthetic journal wallet', { exact: true })).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Archived', exact: true }).click();
    await expect(drawer.getByText('Synthetic journal wallet', { exact: true })).toBeVisible();
    await expect(drawer).toContainText('HCU');
    await expect(drawer.getByText('Loading…', { exact: true })).toHaveCount(0);
    await auditAccessibility(page);
    await expectNothingClipped(page);
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBeNull();
    await openAccountPicker(page);
    await expect(
      page.locator('[data-account-picker] button').filter({ hasText: 'Synthetic journal wallet' }),
    ).toHaveCount(0);
    await expect(
      page.getByText('Totals include active and archived accounts.', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Archived \(1\):/)).toBeHidden();
    await expect(page.getByText('More about this summary', { exact: true })).toHaveCount(0);
    const afterArchive = await page.evaluate(async (spaceId) => {
      const summary = (await (
        await fetch(`/api/v1/spaces/${spaceId}/journal`)
      ).json()) as ListJournal200;
      return summary.summary.map((row) => ({ id: row.asset.id, closing: row.closing }));
    }, seed.spaceId);
    expect(afterArchive).toEqual(personal.totals);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await drawer.locator('[data-searchable-select="entry-source"]').getByRole('combobox').click();
    await expect(
      drawer.locator(
        `[data-searchable-select="entry-source"] [data-option-id="${personal.wallet.id}"]`,
      ),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page
      .getByLabel('Search history', { exact: true })
      .fill('Synthetic corrected journal expense');
    await page.locator('[data-journal-operation] button[aria-describedby]').first().click();
    await expect(drawer).toContainText('HCU');
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await expect(
      drawer.locator('[data-searchable-select="entry-source"] [role="combobox"]'),
    ).toHaveAttribute('data-selected-id', personal.wallet.id);
    await expect(drawer.locator('[name="entry-amount"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    const newSource = drawer.locator('[data-searchable-select="entry-source"]');
    await newSource.getByRole('combobox').click();
    await expect(newSource.getByRole('listbox')).toHaveAttribute('aria-busy', 'false');
    await expect(newSource.locator(`[data-option-id="${personal.wallet.id}"]`)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByLabel('Search history', { exact: true }).fill('');
    await openAccountManagement(page);
    await drawer.getByRole('button', { name: 'Archived', exact: true }).click();
    await drawer.getByRole('button', { name: 'Edit', exact: true }).click();
    await drawer.locator('summary').filter({ hasText: 'Archive or delete account' }).click();
    await drawer.getByRole('button', { name: 'Unarchive', exact: true }).click();
    await drawer
      .getByRole('region', { name: 'Unarchive', exact: true })
      .getByRole('button', { name: 'Unarchive', exact: true })
      .click();
    await expect(drawer.getByText('Synthetic journal wallet', { exact: true })).toHaveCount(0);
    await expect(drawer.getByRole('button', { name: 'Active', exact: true })).toBeEnabled();
    await drawer.getByRole('button', { name: 'Active', exact: true }).click();
    await expect(drawer.getByText('Synthetic journal wallet', { exact: true })).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBeNull();
    await openAccountPicker(page);
    await expect(
      page.locator('[data-account-picker] button').filter({ hasText: 'Synthetic journal wallet' }),
    ).toBeVisible();
    await openAccountManagement(page);
    await drawer
      .getByLabel('Find a service, wallet, account or currency', { exact: true })
      .fill('Synthetic journal wallet');
    await drawer.getByRole('button', { name: 'Edit', exact: true }).click();
    await drawer.getByLabel('Account name', { exact: true }).fill('Synthetic organized wallet');
    if (!(await drawer.getByLabel('Account label (for filtering)', { exact: true }).isVisible()))
      await drawer.getByText('Additional settings', { exact: true }).click();
    await drawer.getByLabel('Account label (for filtering)', { exact: true }).fill('Trips');
    await drawer.getByLabel('Account group', { exact: true }).selectOption('investments');
    await expect(
      drawer.getByLabel('Account group', { exact: true }).locator('option[value=liabilities]'),
    ).toBeDisabled();
    await drawer.getByLabel('Favorite', { exact: true }).check();
    await page.evaluate(
      async ({ spaceId, accountId }) => {
        const root = `/api/v1/spaces/${spaceId}/accounts/${accountId}`;
        const session = (await (await fetch('/api/v1/auth/session')).json()) as {
          csrf_token: string;
        };
        const account = (await (await fetch(root)).json()) as { version: number; name: string };
        const result = await fetch(`${root}/organization`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            expected_version: account.version,
            name: account.name,
            group_name: 'Concurrent group',
            favorite: false,
          }),
        });
        if (result.status !== 200) throw new Error('synthetic concurrent organization failed');
      },
      { spaceId: seed.spaceId, accountId: personal.wallet.id },
    );
    await drawer.getByRole('button', { name: 'Save account', exact: true }).click();
    await expect(
      drawer.getByRole('button', { name: 'Reload saved account', exact: true }),
    ).toBeVisible();
    await expect(drawer.getByLabel('Account name', { exact: true })).toHaveValue(
      'Synthetic organized wallet',
    );
    await drawer.getByRole('button', { name: 'Reload saved account', exact: true }).click();
    await expect(drawer.getByLabel('Account label (for filtering)', { exact: true })).toHaveValue(
      'Concurrent group',
    );
    await drawer.getByLabel('Account name', { exact: true }).fill('Synthetic organized wallet');
    if (!(await drawer.getByLabel('Account label (for filtering)', { exact: true }).isVisible()))
      await drawer.getByText('Additional settings', { exact: true }).click();
    await drawer.getByLabel('Account label (for filtering)', { exact: true }).fill('Trips');
    await drawer.getByLabel('Account group', { exact: true }).selectOption('investments');
    await drawer.getByLabel('Favorite', { exact: true }).check();
    await drawer.getByRole('button', { name: 'Save account', exact: true }).click();
    await expect(drawer.getByRole('button', { name: 'Save account', exact: true })).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await openAccountPicker(page);
    await page.getByLabel('Favorites only', { exact: true }).check();
    await page.getByLabel('Filter by label', { exact: true }).fill('Trips');
    await expect(
      page
        .locator('[data-account-picker] button')
        .filter({ hasText: 'Synthetic organized wallet' }),
    ).toBeVisible();
    await page.getByLabel('Filter by label', { exact: true }).fill('');
    await page.getByLabel('Favorites only', { exact: true }).uncheck();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await selectEntryAccount(drawer, 'entry-source', personal.wallet.id);
    await expect(drawer.locator('[data-choice-summary="entry-source"]')).toBeFocused();
    await drawer.locator('input[name="entry-amount"]').fill('0.17');
    await drawer
      .getByRole('combobox', { name: 'Category', exact: true })
      .fill('Synthetic journal category');
    await expect(
      drawer
        .getByRole('listbox', { name: 'Category', exact: true })
        .getByRole('option')
        .filter({ hasText: /^Synthetic journal category$/ }),
    ).toHaveCount(1);
    await drawer.getByRole('combobox', { name: 'Category', exact: true }).focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(drawer.getByRole('combobox', { name: 'Category', exact: true })).not.toHaveValue(
      '',
    );
    await chooseEntry(drawer.getByRole('combobox', { name: 'Tags', exact: true }), {
      label: 'Travel, work',
    });
    await expect(drawer.getByText('Loading…', { exact: true })).toHaveCount(0);
    const anotherKeys: string[] = [];
    const anotherEntries = new Set<string>();
    await page.route(`**/spaces/${seed.spaceId}/transactions/commit`, async (route) => {
      anotherKeys.push(route.request().headers()['idempotency-key'] ?? '');
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      const result = (await response.json()) as { journal_entry_id: string };
      anotherEntries.add(result.journal_entry_id);
      if (anotherKeys.length === 1) await route.abort('failed');
      else await route.fulfill({ response });
    });
    const saveAnother = drawer.getByRole('button', { name: 'Add', exact: true });
    const saveBox = await saveAnother.boundingBox();
    expect(saveBox!.y + saveBox!.height).toBeLessThanOrEqual(1000);
    await expect(
      drawer.getByRole('button', { name: 'Review transaction', exact: true }),
    ).toHaveCount(0);
    await saveAnother.click();
    await expect(
      drawer.getByRole('button', { name: 'Retry same save', exact: true }),
    ).toBeVisible();
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('0.17');
    await expect(drawer.locator('input[name="entry-amount"]')).toBeDisabled();
    await drawer.getByRole('button', { name: 'Retry same save', exact: true }).click();
    expect(anotherKeys).toHaveLength(2);
    expect(anotherKeys[0]).toBe(anotherKeys[1]);
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    await expect(drawer.locator('input[name="entry-amount"]')).toBeEnabled();
    await expect(drawer.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    await expect(drawer.locator('input[name="entry-amount"]')).toBeFocused();
    await expect(
      drawer.locator('[data-searchable-select="entry-source"] [role="combobox"]'),
    ).toHaveAttribute('data-selected-id', personal.wallet.id);
    await expect(drawer.getByRole('combobox', { name: 'Category', exact: true })).not.toHaveValue(
      '',
    );
    await expect(drawer.getByRole('button', { name: 'Save transaction', exact: true })).toHaveCount(
      0,
    );
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('');
    await expect(drawer.locator('ul').getByText('Travel, work', { exact: true })).toBeVisible();
    await drawer.locator('input[name="entry-amount"]').fill('0.18');
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('');
    expect(anotherKeys).toHaveLength(3);
    expect(anotherKeys[2]).not.toBe(anotherKeys[0]);
    expect(anotherEntries.size).toBe(2);
    await page.unroute(`**/spaces/${seed.spaceId}/transactions/commit`);
    const repeated = await page.evaluate(
      async ({ spaceId, ids }) => {
        const journal = (await (
          await fetch(`/api/v1/spaces/${spaceId}/journal?limit=50`)
        ).json()) as ListJournal200;
        return journal.operations
          .filter((row) => ids.includes(row.id))
          .map((row) => ({ id: row.id, quantities: row.legs.map((leg) => leg.quantity) }));
      },
      { spaceId: seed.spaceId, ids: [...anotherEntries] },
    );
    expect(repeated).toHaveLength(2);
    expect(repeated.flatMap((row) => row.quantities)).toEqual(
      expect.arrayContaining(['-0.17', '-0.18']),
    );
    await drawer.getByRole('combobox', { name: 'Category', exact: true }).click();
    await expect(drawer.getByRole('group', { name: 'Recent', exact: true })).toHaveCount(1);
    await expect(drawer.getByRole('combobox', { name: 'Category', exact: true })).toHaveValue('');
    await expect(
      drawer.getByRole('listbox', { name: 'Category', exact: true }).getByRole('option').first(),
    ).toHaveText('Synthetic journal category');
    await page.keyboard.press('Escape');
    await drawer
      .locator('li')
      .filter({ hasText: 'Travel, work' })
      .getByRole('button', { name: 'Remove tag', exact: true })
      .click();
    await drawer.getByRole('combobox', { name: 'Tags', exact: true }).click();
    await expect(drawer.getByRole('group', { name: 'Recent', exact: true })).toBeVisible();
    await expect(drawer.getByRole('group', { name: 'Frequent', exact: true })).toBeVisible();
    await expect(drawer.getByRole('combobox', { name: 'Tags', exact: true })).toHaveValue('');
    await auditAccessibility(page);
    await page.keyboard.press('Tab');
    await expect(drawer.getByRole('combobox', { name: 'Tags', exact: true })).not.toBeFocused();
    await expect(drawer.getByRole('listbox', { name: 'Tags', exact: true })).toHaveCount(0);
    await drawer.getByRole('combobox', { name: 'Tags', exact: true }).click();
    await page.keyboard.press('ArrowDown');
    await expect(drawer.getByRole('combobox', { name: 'Tags', exact: true })).toHaveAttribute(
      'aria-activedescendant',
      /.+/,
    );
    await page.keyboard.press('Escape');
    await expect(drawer.getByRole('combobox', { name: 'Tags', exact: true })).toBeFocused();
    await respondToConfirmation(
      page,
      () => page.keyboard.press('Escape'),
      await transactionConfirmation('en', 'discard'),
    );
    await expect(drawer).toHaveCount(0);
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await expect(
      drawer.locator('[data-searchable-select="entry-source"] [role="combobox"]'),
    ).toHaveAttribute('data-selected-id', personal.wallet.id);
    await expect(drawer.locator('input[name="entry-amount"]')).toBeFocused();
    await auditAccessibility(page);
    await expectNothingClipped(page);
    await page.keyboard.press('Escape');
    // The actual bundled declarations alter tokens and DOM placement without replacing drafts.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await selectAppearance(page, 'system');
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
    await selectAppearance(page, 'dark');
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
    const appearanceAddress = await openPreferences(page);
    await page.getByText('Theme & layout', { exact: true }).click();
    await page.getByLabel('Color theme', { exact: true }).selectOption('indigo');
    await expect
      .poll(() =>
        page
          .locator('html')
          .evaluate((node) => getComputedStyle(node).getPropertyValue('--accent').trim()),
      )
      .toBe('#bbb6ff');
    await page.getByLabel('Workspace layout', { exact: true }).selectOption('summary-first');
    await returnFromPreferences(page, appearanceAddress);
    await expect
      .poll(() =>
        page
          .locator('[data-workspace-region]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-workspace-region'))),
      )
      .toEqual(['summary', 'filters', 'journal']);
    await expect(page.locator('[class*=layout] > aside')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Filter: Accounts', exact: true })).toBeVisible();
    await auditAccessibility(page);
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await drawer.locator('input[name="entry-amount"]').fill('123.45');
    await chooseEntry(drawer.getByRole('combobox', { name: 'Category', exact: true }), {
      label: 'Synthetic journal category',
    });

    const appearanceComment = '  Synthetic, retained appearance comment '.repeat(8) + '  ';
    await drawer.locator('textarea').fill(appearanceComment);
    await chooseEntry(drawer.getByRole('combobox', { name: 'Tags', exact: true }), {
      label: 'Synthetic history tag',
    });
    await drawer.locator('input[name="entry-date"]').fill('02/01/2020');

    await drawer.evaluate((node) => node.setAttribute('data-synthetic-retained-draft', 'yes'));
    // Application preferences belong to the shell, never to a transaction dialog.
    await expect(drawer.locator('[data-preferences]')).toHaveCount(0);
    await expect(page.locator('[data-preferences]')).toHaveCount(0);
    const stableBounds = await drawer.boundingBox();
    const stableAction = await drawer.locator('button[type="submit"]').boundingBox();
    const categoryChoice = drawer.getByRole('combobox', { name: 'Category', exact: true });
    await categoryChoice.click();
    await expect(drawer.getByRole('listbox')).toBeVisible();
    await expect.poll(() => drawer.boundingBox()).toEqual(stableBounds);
    await expect
      .poll(() => drawer.locator('button[type="submit"]').boundingBox())
      .toEqual(stableAction);
    await categoryChoice.press('ArrowDown');
    await categoryChoice.press('Escape');
    await expect(drawer).toBeVisible();
    await expect(categoryChoice).toBeFocused();
    await expect(drawer.getByRole('listbox')).toHaveCount(0);
    await expect(categoryChoice).toHaveValue('Synthetic journal category');
    // A long picker is one scrollable list, including appended pages and retry.
    await expect(drawer.getByRole('button', { name: 'Add category', exact: true })).toHaveCount(0);
    const pickerPath = `**/spaces/${seed.spaceId}/entry-choices?**`;
    const syntheticChoices = Array.from({ length: 75 }, (_, index) => ({
      id: randomUUID(),
      name: `Synthetic picker ${index.toString().padStart(2, '0')}`,
    }));
    let failNextPage = true;
    await page.route(pickerPath, async (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('kind') !== 'expense' || !params.get('search')?.startsWith('Synthetic picker'))
        return route.continue();
      const offset = Number(params.get('cursor') ?? 0);
      if (offset === 30 && failNextPage) {
        failNextPage = false;
        return route.fulfill({ status: 503, json: { code: 'service_unavailable' } });
      }
      const choices = syntheticChoices.filter((choice) =>
        choice.name.includes(params.get('search')!),
      );
      await route.fulfill({
        json: {
          recent: choices.slice(0, 2),
          frequent: [],
          matches: choices.slice(2 + offset, 32 + offset),
          next_cursor: choices.length > 32 + offset ? String(offset + 30) : null,
        },
      });
    });
    try {
      await categoryChoice.fill('Synthetic picker');
      const list = drawer.getByRole('listbox', { name: 'Category', exact: true });
      await expect(list.getByRole('option')).toHaveCount(32);
      await expect(drawer.getByRole('button', { name: /^(Next|Previous) page$/ })).toHaveCount(0);
      const body = drawer.locator('[data-drawer-body]');
      const bodyScroll = await body.evaluate((node) => node.scrollTop);
      const popupBounds = await list.locator('..').boundingBox();
      await list.getByRole('option').first().hover();
      await page.mouse.wheel(0, 240);
      await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(150);
      await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBe(bodyScroll);
      await expect.poll(() => list.locator('..').boundingBox()).toEqual(popupBounds);
      // Trigger another render after wheel movement: the hovered row must not pull it back.
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBeGreaterThan(150);
      await list.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await expect(drawer.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
      await expect(list.getByRole('option')).toHaveCount(32);
      await drawer.getByRole('button', { name: 'Try again', exact: true }).click();
      await expect(list.getByRole('option')).toHaveCount(62);
      await list.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await expect(list.getByRole('option')).toHaveCount(75);
      await expect(
        list.getByRole('option', { name: 'Synthetic picker 00', exact: true }),
      ).toHaveCount(1);
      await categoryChoice.fill('Synthetic picker 74');
      await expect(list.getByRole('option')).toHaveCount(1);
      await categoryChoice.press('ArrowDown');
      await categoryChoice.press('Enter');
      await expect(categoryChoice).toHaveValue('Synthetic picker 74');
      await categoryChoice.click();
      await categoryChoice.fill('Synthetic picker absent');
      await expect(
        drawer
          .getByRole('listbox', { name: 'Category', exact: true })
          .locator('..')
          .getByText('No matching choices.', { exact: true }),
      ).toBeVisible();
      await categoryChoice.press('Escape');
      await expect(categoryChoice).toHaveValue('Synthetic picker 74');
      await expect(categoryChoice).toBeFocused();
      await expect(drawer).toBeVisible();
    } finally {
      await page.unroute(pickerPath);
    }
    await chooseEntry(categoryChoice, { label: 'Synthetic journal category' });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(drawer).toHaveAttribute('data-synthetic-retained-draft', 'yes');
    await expect(drawer.locator('textarea')).toHaveValue(appearanceComment);
    await expect(drawer.locator('input[name="entry-date"]')).toHaveValue('02/01/2020');
    await expect(
      drawer.locator('ul').getByText('Synthetic history tag', { exact: true }),
    ).toHaveCount(1);
    await expect(drawer.locator('input[name="entry-amount"]')).toHaveValue('123.45');
    await expect(
      drawer.locator('[data-searchable-select="entry-source"] [role="combobox"]'),
    ).toHaveAttribute('data-selected-id', personal.wallet.id);
    await expect(categoryChoice).toHaveValue('Synthetic journal category');

    const entryAccountPicker = drawer.locator('[data-searchable-select="entry-source"]');
    const accountBounds = await entryAccountPicker.boundingBox();
    const accountSummary = await entryAccountPicker.getByRole('combobox').boundingBox();
    expect(accountBounds).not.toBeNull();
    expect(accountSummary).not.toBeNull();
    expect(accountSummary!.height).toBeLessThanOrEqual(48);
    await entryAccountPicker.getByRole('combobox').click();
    const entryAccountSearch = entryAccountPicker.getByRole('combobox');
    await expect(entryAccountSearch).toBeFocused();
    await entryAccountSearch.fill('wallet');
    // Opening the mobile keyboard can resize the viewport and scroll the form.
    await page.setViewportSize({ width: 390, height: 550 });
    await drawer.locator('[data-drawer-body]').evaluate((node) => {
      node.dispatchEvent(new Event('scroll'));
    });
    await expect(entryAccountPicker.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
    await expect(entryAccountSearch).toHaveValue('wallet');
    await expect(entryAccountSearch).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(entryAccountPicker.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
    await entryAccountSearch.fill('');
    await entryAccountPicker.locator(`[data-option-id="${personal.wallet.id}"]`).click();
    await expect(entryAccountPicker.getByRole('combobox')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(entryAccountPicker.getByRole('combobox')).toBeFocused();
    await entryAccountPicker.getByRole('combobox').click();
    await expect(entryAccountSearch).toBeFocused();
    await entryAccountSearch.press('Escape');
    await expect(entryAccountPicker.getByRole('combobox')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(drawer).toBeVisible();
    await categoryChoice.click();
    await expect(drawer.getByRole('listbox')).toBeVisible();
    const categoryPopup = await drawer.getByRole('listbox').locator('..').boundingBox();
    const formBody = await drawer.locator('[data-drawer-body]').boundingBox();
    expect(categoryPopup).not.toBeNull();
    expect(formBody).not.toBeNull();
    expect(categoryPopup!.width).toBeGreaterThanOrEqual(formBody!.width - 1);
    await categoryChoice.press('Escape');

    const tagChoice = drawer.getByRole('combobox', { name: 'Tags', exact: true });
    await tagChoice.scrollIntoViewIfNeeded();
    const narrowBounds = await drawer.boundingBox();
    const narrowAction = await drawer.locator('button[type="submit"]').boundingBox();
    await tagChoice.click();
    await expect(drawer.getByRole('listbox')).toBeVisible();
    await expect.poll(() => drawer.boundingBox()).toEqual(narrowBounds);
    await expect
      .poll(() => drawer.locator('button[type="submit"]').boundingBox())
      .toEqual(narrowAction);
    await tagChoice.fill('Synthetic nonexistent choice for anchoring');
    await expect(
      drawer.getByRole('option', {
        name: 'Create “Synthetic nonexistent choice for anchoring”',
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const field = await tagChoice
          .locator('xpath=ancestor::*[@data-picker-selection][1]')
          .boundingBox();
        const popup = await drawer.getByRole('listbox').locator('..').boundingBox();
        if (!field || !popup) return Infinity;
        return Math.min(
          Math.abs(field.y - popup.y - popup.height - 6),
          Math.abs(popup.y - field.y - field.height - 6),
        );
      })
      .toBeLessThan(2);
    await tagChoice.press('Escape');
    await expect(drawer).toBeVisible();
    await respondToConfirmation(
      page,
      () => page.keyboard.press('Escape'),
      await transactionConfirmation('en', 'discard'),
    );
    await expect(drawer).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add transaction', exact: true })).toBeFocused();
    // Theme/layout/language are grouped in Settings.
    await selectAppearance(page, 'light');
    const preferencesAddress = await openPreferences(page);
    await page.getByText('Theme & layout', { exact: true }).click();
    await saveAppearanceControl(
      page,
      page.getByLabel('Workspace layout', { exact: true }),
      'layout',
      'journal',
    );
    await saveAppearanceControl(
      page,
      page.getByLabel('Color theme', { exact: true }),
      'theme',
      'leaf',
    );
    await saveAccountLocale(page, 'ru');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    await saveAccountLocale(page, 'en');
    await expect(page.locator('[data-preferences]')).toHaveCount(0);
    await returnFromPreferences(page, preferencesAddress);
    await page.getByLabel('Search history', { exact: true }).fill('older journal');
    await selectJournalAccount(page, 'Synthetic organized wallet');
    if ((await journalFilters.getAttribute('aria-expanded')) !== 'true')
      await journalFilters.click();
    await openJournalColumn(page, 'Date');
    await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('month');
    await page.keyboard.press('Escape');
    const unfilteredHome = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname.endsWith('/journal/export') &&
        response.request().method() === 'GET' &&
        url.searchParams.get('limit') === '5' &&
        ['search', 'account_id', 'from'].every((key) => !url.searchParams.has(key))
      );
    });
    await page
      .getByRole('navigation', { name: 'Workspace navigation', exact: true })
      .getByRole('button', { name: 'Home', exact: true })
      .click();
    expect((await unfilteredHome).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    await expect(page.locator('[data-account-picker]')).toHaveCount(0);
    await expect(page.locator('[class*=layout] > aside')).toHaveCount(0);

    const capitalCard = page.locator('section[aria-labelledby="overview-capital"]');
    await expect(
      capitalCard.getByRole('heading', { name: 'Net worth · today', exact: true }),
    ).toBeVisible();
    const capitalHistory = capitalCard.locator(':scope > details');
    await expect(capitalHistory).toHaveCount(1);
    await expect(capitalHistory.locator(':scope > summary')).toHaveText('Capital history');
    await expect(capitalHistory).not.toHaveAttribute('open', '');

    const categoryHeading = page.locator('#overview-categories');
    try {
      await expect(categoryHeading).toHaveText('Spending by category');
      await expect(categoryHeading).toBeVisible();
    } catch (error) {
      const state = await page.evaluate(() => ({
        location: window.location.pathname + window.location.search,
        overview: !!document.querySelector('[data-overview]'),
        headings: [...document.querySelectorAll('h1, h2')].map((heading) => heading.textContent),
        alerts: [...document.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent),
      }));
      throw new Error(`Overview diagnostics: ${JSON.stringify({ ...state, pageErrors })}`, {
        cause: error,
      });
    }
    await expect(page.locator('section[aria-labelledby="overview-recent"] ul button')).toHaveCount(
      5,
    );
    await page
      .getByRole('navigation', { name: 'Workspace navigation', exact: true })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue('older journal');
    await page
      .locator('[class*="activeFilters"]')
      .getByRole('button', { name: 'Clear all', exact: true })
      .click();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue('');
    await expect(page.locator('[data-journal-operation]')).toHaveCount(50);
    await page.evaluate(() => {
      localStorage.setItem('valtally.appearance.mode', 'invalid');
      localStorage.setItem('valtally.appearance.theme', 'url(https://invalid.example)');
      localStorage.setItem('valtally.appearance.layout', 'omit-confirmation');
    });
    await page.reload();
    // Signed-in account settings override even invalid device fallbacks.
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'leaf');
    await expect(page.locator('html')).toHaveAttribute('data-layout', 'journal');
    for (const locale of ['en', 'ru', 'en-XA', 'en-XB'] as const) {
      await page.goto(`/?locale=${locale}&space=${seed.spaceId}&period=all`);
      await expect(page.locator('[data-journal-operation]')).toHaveCount(50);
      await selectAppearance(page, locale === 'en' || locale === 'ru' ? 'dark' : 'light');
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('[data-journal-operation]')).toHaveCount(50);
      await waitForMobileNavigation(page);
      await expectRendersCleanly(page, locale);
      const mobileRows = page.locator(
        '[data-daily-journal] li[data-journal-operation] button[class*="cardTitle"]',
      );
      await expect(mobileRows).toHaveCount(50);
      const finalMobileRow = mobileRows.last();
      await finalMobileRow.focus();
      await expect(finalMobileRow).toBeFocused();
      const rowBounds = await finalMobileRow.boundingBox();
      const navigationBounds = await page
        .getByRole('navigation')
        .filter({ has: page.locator('a[href="/settings"]') })
        .boundingBox();
      expect(rowBounds!.y + rowBounds!.height).toBeLessThanOrEqual(navigationBounds!.y + 1);
      await mobileRows.first().focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('dialog, [data-management-page]')).toBeVisible();
      await auditAccessibility(page);
      await expectNothingClipped(page);
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog, [data-management-page]')).toHaveCount(0);
      // Slow choices and empty results must retain a usable focusable target, not a 2px border.
      let releaseChoices = () => {};
      const choicesGate = new Promise<void>((resolve) => {
        releaseChoices = resolve;
      });
      const choicesPath = `**/spaces/${seed.spaceId}/entry-choices?**`;
      let choiceResponseFetched = false;
      const choicesDeliveries: Promise<void>[] = [];
      if (locale === 'en')
        await page.route(choicesPath, (route) => {
          if (new URL(route.request().url()).searchParams.get('kind') !== 'expense')
            return route.continue();
          const delivery = (async () => {
            const response = await route.fetch();
            choiceResponseFetched = true;
            await choicesGate;
            await route.fulfill({ response });
          })();
          choicesDeliveries.push(delivery);
          return delivery;
        });
      await page.locator('[class*="mobileAction"]').getByRole('button').click();
      await expect(page.locator('dialog, [data-management-page]')).toBeVisible();
      // A new draft focuses its account list first. Dismiss it before using the field below.
      const sourcePicker = drawer.locator('[data-choice-summary="entry-source"]');
      await expect(sourcePicker).toBeFocused();
      await expect(sourcePicker).toHaveAttribute('aria-expanded', 'true');
      await sourcePicker.press('Escape');
      await expect(sourcePicker).toHaveAttribute('aria-expanded', 'false');
      await drawer.locator('[class*="entryCategory"]').getByRole('combobox').click();
      await expect(drawer.getByRole('listbox')).toBeVisible();
      if (locale === 'en') {
        const listbox = drawer.getByRole('listbox');
        const expectUsablePickerTarget = async () => {
          const target = await listbox.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            let left = Math.max(0, rect.left),
              right = Math.min(innerWidth, rect.right);
            let top = Math.max(0, rect.top),
              bottom = Math.min(innerHeight, rect.bottom);
            for (let parent = node.parentElement; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              const bounds = parent.getBoundingClientRect();
              if (style.overflowX !== 'visible') {
                left = Math.max(left, bounds.left);
                right = Math.min(right, bounds.right);
              }
              if (style.overflowY !== 'visible') {
                top = Math.max(top, bounds.top);
                bottom = Math.min(bottom, bounds.bottom);
              }
            }
            return {
              width: right - left,
              height: bottom - top,
              hit: document.elementFromPoint((left + right) / 2, (top + bottom) / 2) === node,
            };
          });
          expect(target.width).toBeGreaterThanOrEqual(24);
          expect(target.height).toBeGreaterThanOrEqual(24);
          expect(target.hit).toBe(true);
        };
        try {
          // Empty search is prewarmed. Use a fresh matching search to exercise a
          // genuinely pending picker request, then assert its bounded arrival.
          await drawer
            .locator('[class*="entryCategory"]')
            .getByRole('combobox')
            .fill('Synthetic journal categ');
          await expect.poll(() => choiceResponseFetched).toBe(true);
          await expect(listbox.locator('..').getByRole('status')).toHaveText('Loading…');
          await expect(listbox.getByRole('option')).toHaveCount(0);
          await expectUsablePickerTarget();
          await drawer.locator('[class*="entryCategory"]').getByRole('combobox').focus();
          await expect(
            drawer.locator('[class*="entryCategory"]').getByRole('combobox'),
          ).toBeFocused();
          await page.keyboard.press('ArrowDown');
          await expectUsablePickerTarget();
          await auditAccessibility(page);
        } finally {
          releaseChoices();
          await Promise.all(choicesDeliveries);
          await page.unroute(choicesPath);
        }
        await expect(listbox.getByRole('option').first()).toBeVisible();
        await drawer
          .locator('[class*="entryCategory"]')
          .getByRole('combobox')
          .fill('synthetic-no-match-9f302a');
        await expect(listbox.locator('..').getByRole('status')).toHaveText('No matching choices.');
        await expect(listbox.getByRole('option')).toHaveCount(0);
        await expectUsablePickerTarget();
        await drawer.locator('[class*="entryCategory"]').getByRole('combobox').focus();
        await expect(
          drawer.locator('[class*="entryCategory"]').getByRole('combobox'),
        ).toBeFocused();
        await auditAccessibility(page);
        await page.keyboard.press('Escape');
        await expect(listbox).toHaveCount(0);
        await expect(
          drawer.locator('[class*="entryCategory"]').getByRole('combobox'),
        ).toBeFocused();
        await drawer.locator('[class*="entryCategory"]').getByRole('combobox').click();
        await expect(listbox).toBeVisible();
      }
      if (locale === 'ru') {
        await expect(
          drawer.getByRole('listbox').getByRole('group', { name: 'Недавние', exact: true }),
        ).toBeVisible();
      }
      await auditAccessibility(page);
      await expectNothingClipped(page);
      await page.keyboard.press('Escape');
      await expect(drawer.getByRole('listbox')).toHaveCount(0);
      await selectEntryAccount(drawer, 'entry-source', personal.wallet.id);
      await drawer.locator('input[name="entry-amount"]').fill(locale === 'ru' ? '0,19' : '0.19');
      await chooseEntry(drawer.locator('[class*="entryCategory"]').getByRole('combobox'), {
        label: 'Synthetic journal category',
      });
      const comment = drawer.locator('textarea');
      await expect(comment).toBeVisible();
      await comment.fill('Synthetic narrow comment '.repeat(20));
      const actions = drawer.locator('button[type="submit"]').locator('..');
      await expect(drawer.locator('button[type="submit"]')).toBeEnabled();
      const checkFocusedControl = async (control: Locator) => {
        await control.focus();
        await expect(control).toBeFocused();
        const controlBox = await control.boundingBox(),
          actionsBox = await actions.boundingBox();
        expect(controlBox!.y).toBeGreaterThanOrEqual(0);
        expect(controlBox!.y + controlBox!.height).toBeLessThanOrEqual(actionsBox!.y + 1);
        expect(actionsBox!.height).toBeLessThan(844 * 0.6);
      };
      await checkFocusedControl(comment);
      await checkFocusedControl(drawer.locator('input[name="entry-amount"]'));
      await checkFocusedControl(drawer.locator('[class*="entryCategory"]').getByRole('combobox'));
      await page.keyboard.press('Escape');
      await auditAccessibility(page);
      await expectNothingClipped(page);
      // Both exact asset inputs remain accessible without creating a layout-only operation.
      const transferMode = drawer.locator('fieldset > div').first().getByRole('button').nth(2);
      await respondToConfirmation(page, () => transferMode.click(), null);
      await expect(transferMode).toHaveAttribute('aria-pressed', 'true');
      await expect(comment).toHaveValue('Synthetic narrow comment '.repeat(20));
      await selectEntryAccount(drawer, 'entry-destination', 'Synthetic journal dollars');
      await drawer.locator('input[name="entry-received"]').fill(locale === 'ru' ? '0,23' : '0.23');
      await expect(drawer.locator('input[name="entry-amount"]')).toHaveAccessibleName(/HCU/);
      await expect(drawer.locator('input[name="entry-received"]')).toHaveAccessibleName(/USD/);
      await checkFocusedControl(comment);
      await auditAccessibility(page);
      await expectNothingClipped(page);
      await respondToConfirmation(
        page,
        () => page.keyboard.press('Escape'),
        await transactionConfirmation(locale, 'discard'),
      );
      await expect(page.locator('dialog, [data-management-page]')).toHaveCount(0);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await saveAccountLocale(page, 'en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await openAccountManagement(page);
    await page
      .getByRole('navigation', { name: 'Manage your finances', exact: true })
      .getByRole('button', { name: 'Categories & tags', exact: true })
      .click();
    for (const [kind, priorName, newName] of [
      ['categories', 'Synthetic journal category', 'Renamed browser category'],
      ['tags', 'Synthetic history tag', 'Renamed browser tag'],
    ] as const) {
      if (kind === 'tags') await drawer.getByRole('button', { name: 'Tags', exact: true }).click();
      await drawer.getByLabel('Find a category or tag', { exact: true }).fill(priorName);
      await drawer.getByRole('button', { name: 'Edit', exact: true }).click();
      await drawer.getByLabel('Name', { exact: true }).fill(newName);
      if (kind === 'categories') {
        await page.evaluate(
          async ({ spaceId, priorName }) => {
            const root = `/api/v1/spaces/${spaceId}/categories`;
            const list = (await (
              await fetch(`${root}?search=${encodeURIComponent(priorName)}`)
            ).json()) as { categories: { id: string; version: number }[] };
            const item = list.categories[0]!;
            const session = (await (await fetch('/api/v1/auth/session')).json()) as {
              csrf_token: string;
            };
            const result = await fetch(`${root}/${item.id}/configuration`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'X-Valtally-Csrf': session.csrf_token,
                'idempotency-key': crypto.randomUUID(),
              },
              body: JSON.stringify({ expected_version: item.version, archived: false }),
            });
            if (result.status !== 200) throw new Error('synthetic reference concurrent update');
          },
          { spaceId: seed.spaceId, priorName },
        );
        await drawer.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(
          drawer.getByRole('button', { name: 'Reload saved reference', exact: true }),
        ).toBeVisible();
        await expect(drawer.getByLabel('Name', { exact: true })).toHaveValue(newName);
        await drawer.getByRole('button', { name: 'Reload saved reference', exact: true }).click();
        await expect(drawer.getByLabel('Name', { exact: true })).toHaveValue(priorName);
        await drawer.getByLabel('Name', { exact: true }).fill(newName);
        const foodIcon = drawer.getByRole('radio', { name: 'Food', exact: true });
        await foodIcon.locator('..').click();
        await expect(foodIcon).toBeChecked();
        await drawer.getByLabel(/^Category color/).fill('#123abc');
        await drawer.getByLabel('Display order (lower first)', { exact: true }).fill('-10');
      } else {
        await expect(drawer.getByRole('group', { name: 'Category icon', exact: true })).toHaveCount(
          0,
        );
      }
      await drawer.getByLabel('Archived', { exact: true }).check();
      await drawer.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(drawer.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
      await drawer.getByLabel('Find a category or tag', { exact: true }).fill(newName);
      await expect(drawer.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
      await drawer.getByRole('combobox', { name: 'Status', exact: true }).selectOption('archived');
      await drawer.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(drawer.getByLabel('Archived', { exact: true })).toBeChecked();
      if (kind === 'categories') {
        await expect(drawer.getByRole('radio', { name: 'Food', exact: true })).toBeChecked();
        await expect(drawer.getByLabel(/^Category color/)).toHaveValue('#123abc');
        await expect(drawer.getByLabel('Display order (lower first)', { exact: true })).toHaveValue(
          '-10',
        );
      }
      await drawer.getByLabel('Archived', { exact: true }).uncheck();
      await drawer.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(drawer.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
      await drawer.getByRole('combobox', { name: 'Status', exact: true }).selectOption('active');
      await expect(drawer.getByText(newName, { exact: true })).toBeVisible();
    }
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    for (const locale of ['en', 'ru', 'en-XA', 'en-XB']) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(`/?locale=${locale}&space=${seed.spaceId}&period=all`);
      await expect(page.locator('[data-journal-operation]')).toHaveCount(50);
      await page.goto(`/?locale=${locale}&view=references`);
      await drawer.locator('input').first().fill('Renamed browser category');
      await drawer
        .locator('[class*="_row_"]')
        .filter({ hasText: 'Renamed browser category' })
        .getByRole('button')
        .click();
      await page.setViewportSize({ width: 390, height: 844 });
      await waitForMobileNavigation(page);
      await expectRendersCleanly(page, locale);
      await auditAccessibility(page);
      const managementNav = drawer
        .locator('nav')
        .filter({ has: page.locator('button[aria-current="page"]') });
      await revealSections(managementNav);
      await managementNav.locator('button[aria-current="page"]').click();
      await expect(drawer.locator('form')).toHaveCount(0);
      await page
        .getByRole('navigation')
        .filter({ has: page.locator('a[href="/settings"]') })
        .getByRole('button')
        .nth(1)
        .click();
      await expect(drawer).toHaveCount(0);
    }
  } finally {
    releaseSameKey();
    await context.close();
  }
});

test('financial setup distinguishes stored roles, opening entries and exact current balances without writes', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const spaces = (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { id: string; base_asset: { id: string; code: string } }[];
      };
      const space = spaces.spaces[0]!;
      const root = `/api/v1/spaces/${space.id}`;
      const send = async (url: string, body: unknown) => {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('synthetic financial review setup failed');
        return (await response.json()) as { account_id: string; id: string; receipt: string };
      };
      const empty = await send(`${root}/accounts`, {
        name: 'Synthetic review no opening',
        account_type: 'generic',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      });
      const debt = await send(`${root}/accounts`, {
        name: 'Synthetic review debt',
        account_type: 'generic',
        accounting_role: 'liability',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      });
      const command = {
        amount: { asset_id: space.base_asset.id, quantity: '123' },
        effective_date: '2026-01-01',
      };
      const preview = await send(`${root}/accounts/${debt.account_id}/opening/preview`, command);
      await send(`${root}/accounts/${debt.account_id}/opening/commit`, {
        command,
        receipt: preview.receipt,
      });
      const category = await send(`${root}/categories`, {
        name: 'Synthetic financial review expense',
        direction: 'expense',
      });
      const expense = {
        account_id: debt.account_id,
        category_id: category.id,
        direction: 'expense',
        amount: { asset_id: space.base_asset.id, quantity: '23' },
        effective_date: '2026-01-02',
        tags: ['Synthetic report tag'],
        comment: 'Synthetic report comment',
      };
      const expensePreview = await send(`${root}/transactions/preview`, expense);
      await send(`${root}/transactions/commit`, {
        command: expense,
        receipt: expensePreview.receipt,
      });
      const tableAccount = await send(`${root}/accounts`, {
        name: 'Synthetic report table account',
        account_type: 'generic',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      });
      for (let index = 1; index <= 10; index++) {
        const tableCategory = await send(`${root}/categories`, {
          name: `Synthetic table ${String(index).padStart(2, '0')}`,
          direction: 'expense',
        });
        const tableCommand = {
          ...expense,
          account_id: tableAccount.account_id,
          category_id: tableCategory.id,
          amount: { asset_id: space.base_asset.id, quantity: String(index) },
          tags: [],
        };
        const tablePreview = await send(`${root}/transactions/preview`, tableCommand);
        await send(`${root}/transactions/commit`, {
          command: tableCommand,
          receipt: tablePreview.receipt,
        });
      }
      const before = (await (
        await fetch(`${root}/journal?account_id=${debt.account_id}`)
      ).json()) as ListJournal200;
      const tagPage = (await (await fetch(`${root}/tags?limit=50`)).json()) as {
        tags: { id: string; name: string }[];
      };
      const matchingTags = (await (
        await fetch(`${root}/tags?search=Synthetic%20report%20tag`)
      ).json()) as { tags: { id: string; name: string }[] };
      const selectedTag = matchingTags.tags.find((tag) => tag.name === 'Synthetic report tag');
      if (!selectedTag) throw new Error('synthetic report tag missing');
      return {
        spaceId: space.id,
        tagPage: tagPage.tags.filter((tag) => tag.id !== selectedTag.id),
        selectedTag,
        emptyId: empty.account_id,
        debtId: debt.account_id,
        assetId: space.base_asset.id,
        code: space.base_asset.code,
        before,
      };
    });
    expect(seed.before.operations.map((operation) => operation.kind).sort()).toEqual([
      'expense',
      'opening',
    ]);
    // Keep the selected tag off the journal's first page to exercise metadata handoff.
    await page.route(`**/api/v1/spaces/${seed.spaceId}/tags?**`, async (route) => {
      await route.fulfill({
        json: new URL(route.request().url()).searchParams.has('cursor')
          ? { tags: [seed.selectedTag], next_cursor: null }
          : { tags: seed.tagPage, next_cursor: seed.selectedTag.id },
      });
    });
    await page.goto('/?locale=en&period=all');
    await openAccountManagement(page);
    const drawer = page.locator('dialog, [data-management-page]');
    await drawer
      .getByLabel('Find a service, wallet, account or currency', { exact: true })
      .fill('Synthetic review no opening');
    await expect(drawer.locator('[class*=managementRow]')).toHaveCount(1);
    const preferenceWrites: Request[] = [];
    let writes = 0;
    page.on('request', (request) => {
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) return;
      if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/v1/preferences')
        preferenceWrites.push(request);
      else writes++;
    });
    await drawer.getByRole('button', { name: 'Edit', exact: true }).click();
    await drawer.locator('summary').filter({ hasText: 'Account details' }).click();
    await expect(drawer.getByText('Asset — funds you own', { exact: true })).toBeVisible();
    await expect(
      drawer.getByText(
        'No opening entry is recorded. This does not confirm that the balance before the imported history was zero.',
        { exact: true },
      ),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Back to accounts', exact: true }).click();
    await drawer
      .getByLabel('Find a service, wallet, account or currency', { exact: true })
      .fill('Synthetic review debt');
    await expect(drawer.locator('[class*=managementRow]')).toHaveCount(1);
    const failingRead = `**/api/v1/spaces/${seed.spaceId}/accounts/${seed.debtId}/balance`;
    await page.route(failingRead, async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: JSON.stringify({ code: 'internal_error' }),
      });
    });
    await drawer.getByRole('button', { name: 'Edit', exact: true }).click();
    const balanceReview = drawer.getByRole('region', { name: 'Current balance', exact: true });
    await expect(balanceReview.getByRole('alert')).toBeVisible();
    await expect(drawer.getByText(/No opening entry is recorded/)).toHaveCount(0);
    await page.unroute(failingRead);
    await balanceReview.getByRole('button', { name: 'Try again', exact: true }).click();
    await drawer.locator('summary').filter({ hasText: 'Account details' }).click();
    await expect(drawer.getByText('Liability — amount owed', { exact: true })).toBeVisible();
    await expect(
      drawer
        .getByRole('heading', { name: 'Current balance', exact: true })
        .locator('xpath=following-sibling::p[1]'),
    ).toContainText('146');
    await expect(
      drawer
        .getByRole('heading', { name: 'Recorded opening', exact: true })
        .locator('xpath=following-sibling::p[1]'),
    ).toContainText('123');
    await expect(drawer.getByText('Opening date: Jan 1, 2026', { exact: true })).toBeVisible();
    expect(writes).toBe(0);
    const after = await page.evaluate(
      async ({ spaceId, debtId }) =>
        (await (
          await fetch(`/api/v1/spaces/${spaceId}/journal?account_id=${debtId}`)
        ).json()) as ListJournal200,
      seed,
    );
    expect(after).toEqual(seed.before);
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await page
      .getByRole('navigation', { name: 'Workspace navigation', exact: true })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await selectJournalAccount(page, 'Synthetic review debt');
    await page
      .getByRole('navigation', { name: 'Workspace navigation', exact: true })
      .getByRole('button', { name: 'Reports', exact: true })
      .click();
    const reportsPage = page.locator('[data-reports-page]');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await reportsPage.getByLabel('Reporting period', { exact: true }).selectOption('all');
    for (const mode of ['dark', 'light']) {
      await selectAppearance(page, mode);
      await reportsPage.getByLabel('Reporting period', { exact: true }).selectOption('all');
      const colors = await reportsPage.evaluate((root) => {
        const select = root.querySelector('select')!;
        const option = select.querySelector('option')!;
        const active = root.querySelector('[class*=tabs] button[aria-pressed="true"]')!;
        return {
          optionBackground: getComputedStyle(option).backgroundColor,
          selectBackground: getComputedStyle(select).backgroundColor,
          optionText: getComputedStyle(option).color,
          selectText: getComputedStyle(select).color,
          activeBackground: getComputedStyle(active).backgroundColor,
        };
      });
      expect(colors.optionBackground).toBe(colors.selectBackground);
      expect(colors.optionText).toBe(colors.selectText);
      expect(colors.activeBackground).toBe('rgba(0, 0, 0, 0)');
      const filterToggle = reportsPage.getByRole('button', { name: /^Filters/ });
      if ((await filterToggle.getAttribute('aria-expanded')) !== 'true') await filterToggle.click();
      const reportAccount = reportsPage
        .locator('[data-searchable-select="report-accounts"]')
        .getByRole('combobox');
      const referenceAppearance = await choiceAppearance(reportAccount);
      expect(referenceAppearance.placeholderColor).not.toBe('rgba(0, 0, 0, 0)');
      await reportAccount.press('Escape');
      const navigation = page.getByRole('navigation', {
        name: 'Workspace navigation',
        exact: true,
      });
      await navigation.getByRole('button', { name: 'Journal', exact: true }).click();
      await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
      const entry = page.getByRole('dialog');
      const accountInput = entry.getByRole('combobox', { name: 'Account', exact: true });
      expect(await choiceAppearance(accountInput)).toEqual(referenceAppearance);
      await accountInput.press('Escape');
      const categoryInput = entry.getByRole('combobox', { name: 'Category', exact: true });
      expect(await choiceAppearance(categoryInput)).toEqual(referenceAppearance);
      await categoryInput.press('Escape');
      await entry.getByRole('button', { name: 'Close', exact: true }).click();
      await navigation.getByRole('button', { name: 'Reports', exact: true }).click();
    }

    await expect(reportsPage.locator('svg[aria-label="Spending"]')).toBeVisible();
    const reportOperation = reportsPage.locator('[class*="operations"] > button').first();
    await expect(reportOperation).toContainText('Synthetic financial review expense');
    await expect(reportOperation).toContainText('Synthetic report comment');
    await expect(reportOperation).toContainText('Synthetic report tag');
    await reportsPage.getByRole('button', { name: 'By tag', exact: true }).click();
    const tagTable = reportsPage.getByRole('table', { name: 'Spending by tag', exact: true });
    await expect(tagTable.locator('tbody tr')).toHaveCount(1);
    await expect(tagTable.locator('tbody tr').first()).toContainText('23');
    const tagDetails = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname.endsWith('/journal') &&
        url.searchParams.get('report_tag_id') === seed.selectedTag.id
      );
    });
    await tagTable.getByRole('button', { name: 'Synthetic report tag', exact: true }).click();
    expect(new URL((await tagDetails).url()).searchParams.get('ledger_version')).toBe(
      seed.before.ledger_version,
    );
    await expect(reportsPage.locator('[class*="operations"] > button')).toHaveCount(1);
    await expect(reportOperation).toContainText('Synthetic financial review expense');
    await reportsPage.getByRole('button', { name: 'By category', exact: true }).click();
    const sector = reportsPage.locator('svg path[role="button"]');
    await reportsPage.locator('svg[aria-label="Spending"]').scrollIntoViewIfNeeded();
    const ringBounds = await reportsPage.locator('svg[aria-label="Spending"]').boundingBox();
    if (!ringBounds) throw new Error('report chart is not laid out');
    await page.mouse.move(
      ringBounds.x + ringBounds.width * 0.88,
      ringBounds.y + ringBounds.height / 2,
    );
    await expect(reportsPage.getByRole('tooltip')).toContainText(
      'Synthetic financial review expense',
    );
    await expect(reportsPage.getByRole('tooltip')).toContainText('23');
    await sector.first().focus();
    await expect(reportsPage.getByRole('tooltip')).toBeVisible();
    await reportsPage.getByLabel('Display', { exact: true }).selectOption('table');
    const categoryTable = reportsPage.getByRole('table', { name: 'Category totals', exact: true });
    await expect(categoryTable.locator('tbody tr')).toHaveCount(1);
    await expect(categoryTable.locator('tfoot')).toContainText('23');
    await reportsPage.getByLabel('Sort categories', { exact: true }).selectOption('name');
    await reportsPage
      .getByLabel('Find a category in this report', { exact: true })
      .fill('not a matching category');
    await expect(categoryTable.locator('tbody tr')).toHaveCount(0);
    await expect(categoryTable.locator('tfoot')).toContainText('23');
    await reportsPage
      .getByLabel('Find a category in this report', { exact: true })
      .fill('financial review');
    await categoryTable
      .getByRole('button', { name: 'Synthetic financial review expense', exact: true })
      .click();
    await expect(
      reportsPage.getByRole('button', { name: 'Clear selection', exact: true }),
    ).toBeVisible();
    await reportsPage.getByLabel('Display', { exact: true }).selectOption('chart');
    const reportFilters = reportsPage.getByRole('button', { name: /^Filters/ });
    if ((await reportFilters.getAttribute('aria-expanded')) !== 'true') await reportFilters.click();
    await expect(reportsPage.locator('[data-choice-summary="household-owner"]')).toBeVisible();
    await expect(reportsPage.locator('[data-choice-summary="household-field"]')).toBeVisible();
    await expect(reportsPage.locator('dl')).toContainText('23');
    await expect(page).toHaveURL(/view=reports/);
    const reportTags = reportsPage.locator('[data-searchable-select="report-tags"]');
    await reportTags.getByRole('combobox').click();
    await expect(reportTags.getByRole('listbox')).toHaveAttribute('aria-busy', 'false');
    const firstTagIds = await reportTags
      .getByRole('option')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-option-id')));
    await reportTags.getByRole('listbox').evaluate((list) => {
      list.scrollTop = list.scrollHeight;
    });
    await expect(
      reportTags.getByRole('option', { name: 'Synthetic report tag', exact: true }),
    ).toBeVisible();
    expect(
      await reportTags
        .getByRole('option')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-option-id'))),
    ).toEqual(expect.arrayContaining(firstTagIds));
    await expect(reportTags.getByRole('button', { name: 'Next page', exact: true })).toHaveCount(0);
    await reportTags.getByRole('option', { name: 'Synthetic report tag', exact: true }).click();
    await selectSearchable(reportsPage, 'report-category', 'Synthetic financial review expense');
    await selectSearchable(reportsPage, 'report-currency', seed.assetId);
    await expect(reportsPage.locator('[data-metric="net"] dd')).toHaveText(/^-.+\s23\.00$/u);
    await reportsPage.locator('svg path[role="button"]').first().focus();
    await page.keyboard.press('Enter');
    await expect(reportsPage).toBeVisible();
    await expect(
      reportsPage.getByRole('button', { name: 'View in journal', exact: true }),
    ).toHaveCount(0);
    await expect(reportsPage.getByRole('button', { name: 'Journal', exact: true })).toHaveCount(0);
    await expect(reportsPage.locator('[class*="operations"] > button')).toHaveCount(1);
    await expect(reportsPage.locator('[data-choice-summary="report-tags"]')).toHaveValue(
      'Synthetic report tag',
    );
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await expect(reportsPage).toHaveCount(0);
    await expect(
      page
        .locator('[data-journal-column="accounts"]')
        .filter({ hasText: 'Synthetic review debt' })
        .first(),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Reports', exact: true }).click();
    const restoredReportFilters = reportsPage.getByRole('button', { name: /^Filters/ });
    if ((await restoredReportFilters.getAttribute('aria-expanded')) !== 'true')
      await restoredReportFilters.click();
    await selectSearchable(reportsPage, 'report-category', '');
    await selectSearchable(reportsPage, 'report-tags', '');
    await reportsPage.getByLabel('Reporting period', { exact: true }).selectOption('all');
    await reportsPage.getByRole('button', { name: 'Cash flow', exact: true }).click();
    await reportsPage.getByLabel('Display', { exact: true }).selectOption('table');
    const monthlyTable = reportsPage.getByRole('table', { name: 'Period totals', exact: true });
    await expect(monthlyTable.locator('tbody tr').first().locator('td').last()).toHaveText(
      /^-.+\s23\.00$/u,
    );
    await monthlyTable.getByRole('button', { name: 'Jan 2026', exact: true }).click();
    const reportOperations = reportsPage.locator('[class*="operations"] > button');
    await expect(reportOperations).toHaveCount(1);
    await expect(reportOperations.first()).toContainText('Synthetic financial review expense');
    await expect(reportOperations).not.toContainText('Opening balance');
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await openJournalColumn(page, 'Date');
    await page.getByRole('combobox', { name: 'Period', exact: true }).selectOption('all');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-journal-operation]')).toHaveCount(2);
    await page.getByRole('button', { name: 'Reports', exact: true }).click();
    await expect(reportsPage.getByLabel('Display', { exact: true })).toHaveValue('table');
    await expect(reportsPage.getByLabel('Reporting period', { exact: true })).toHaveValue('all');
    await expect(
      reportsPage.getByRole('button', { name: 'Cash flow', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      monthlyTable.getByRole('button', { name: 'Jan 2026', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    let downloads = 0;
    page.on('download', () => downloads++);
    const exportPath = `**/api/v1/spaces/${seed.spaceId}/journal/export?**`;
    let failContinuation = true;
    let exportReads = 0;
    await page.route(exportPath, async (route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get('account_id')).toBe(seed.debtId);
      if (url.searchParams.has('cursor')) {
        expect(url.searchParams.get('selection_version')).toMatch(/^[0-9a-f]{64}$/);
        if (failContinuation) {
          await route.fulfill({
            status: 412,
            contentType: 'application/problem+json',
            body: JSON.stringify({ code: 'precondition_failed' }),
          });
          return;
        }
      }
      // Exercise actual continuation with two persisted operations, one per page.
      url.searchParams.set('limit', '1');
      exportReads++;
      await route.continue({ url: url.toString() });
    });
    await expect(
      page.getByRole('button', { name: 'Export all matching transactions', exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('link', { name: 'Settings', exact: true })
      .click();
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('link', { name: 'Journal export', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Export all matching transactions', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Export all matching transactions', exact: true })
      .click();
    await expect(
      page.getByText(
        'Financial records changed during export. No file was downloaded. Start the export again.',
        { exact: true },
      ),
    ).toBeVisible();
    expect(downloads).toBe(0);
    failContinuation = false;
    const downloadPromise = page.waitForEvent('download');
    await page
      .getByRole('button', { name: 'Export all matching transactions', exact: true })
      .click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    const csv = await readFile(await download.path(), 'utf8');
    expect(csv.split('\r\n').filter(Boolean)).toHaveLength(3);
    for (const operation of seed.before.operations) expect(csv).toContain(operation.id);
    expect(csv).toContain(`"'-123"`);
    expect(csv).toContain(`"'-23"`);
    expect(exportReads).toBe(3);
    await expect(page.getByText('Export ready: 2 transactions.', { exact: true })).toBeVisible();
    await page.unroute(exportPath);
    await page.getByRole('link', { name: 'Review journal filters', exact: true }).click();
    await expect(page.locator('[data-journal-operation]')).toHaveCount(2);
    await page.getByRole('button', { name: 'Reports', exact: true }).click();
    await reportsPage.getByLabel('Reporting period', { exact: true }).selectOption('all');
    await reportsPage.getByLabel('Display', { exact: true }).selectOption('table');
    await reportsPage.getByRole('button', { name: 'Spending', exact: true }).click();
    if ((await reportFilters.getAttribute('aria-expanded')) !== 'true') await reportFilters.click();
    await selectSearchable(reportsPage, 'report-accounts', '');
    await selectSearchable(reportsPage, 'report-accounts', 'Synthetic report table account');
    await reportsPage.getByLabel('Find a category in this report', { exact: true }).fill('');
    await reportsPage.getByLabel('Display', { exact: true }).selectOption('chart');
    await reportsPage.locator('button').filter({ hasText: 'Everything else' }).click();
    const otherCategories = reportsPage.locator('[data-report-other-categories]');
    await expect(otherCategories).toContainText('Synthetic table 01');
    await expect(otherCategories).toContainText('Synthetic table 02');
    await expect(otherCategories).not.toContainText('Synthetic table 03');
    await expect(reportsPage.locator('[class*="operations"] > button')).toHaveCount(2);
    const showAllCategories = reportsPage.getByRole('checkbox', { name: 'Show all categories' });
    const categorySlices = reportsPage.locator('svg path[role="button"]');
    const categoryLegend = reportsPage.locator('[class*="rankedCategories"]');
    await expect(showAllCategories).not.toBeChecked();
    await expect(categorySlices).toHaveCount(9);
    await showAllCategories.check();
    await expect(categorySlices).toHaveCount(10);
    await expect(categoryLegend.getByRole('button')).toHaveCount(10);
    await expect(categoryLegend).not.toContainText('Everything else');
    await expect(otherCategories).toHaveCount(0);
    await categoryLegend.getByRole('button', { name: /Synthetic table 01/ }).click();
    await expect(reportsPage.locator('[class*="operations"] > button')).toHaveCount(1);
    await expect(reportsPage.locator('[class*="operations"] > button')).toContainText(
      'Synthetic table 01',
    );
    await showAllCategories.uncheck();
    await expect(categorySlices).toHaveCount(9);
    await expect(
      otherCategories.getByRole('button', { name: /Synthetic table 01/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    await categoryLegend.getByRole('button', { name: /Everything else/ }).click();
    await reportsPage.getByLabel('Sort transactions', { exact: true }).selectOption('amount_desc');
    await expect(reportsPage.locator('[class*="operations"] > button').first()).toContainText(
      'Synthetic table 02',
    );
    await reportsPage.getByRole('button', { name: 'Clear selection', exact: true }).last().click();
    await expect(reportsPage.locator('[class*="operations"] > button').first()).toContainText(
      'Synthetic table 10',
    );
    await reportsPage.getByRole('button', { name: 'Next page', exact: true }).click();
    await expect(reportsPage.locator('[class*="operations"] > button').first()).toContainText(
      'Synthetic table 02',
    );
    await reportsPage.getByLabel('Sort transactions', { exact: true }).selectOption('amount_asc');
    await expect(reportsPage.locator('[class*="operations"] > button').first()).toContainText(
      'Synthetic table 01',
    );
    await reportsPage.getByLabel('Sort transactions', { exact: true }).selectOption('date');
    await reportsPage.getByLabel('Display', { exact: true }).selectOption('table');
    await expect(categoryTable.locator('tbody tr')).toHaveCount(10);
    await reportsPage.getByLabel('Sort categories', { exact: true }).selectOption('largest');
    await expect(categoryTable.locator('tbody tr').first()).toContainText('Synthetic table 10');
    await reportsPage.getByLabel('Sort categories', { exact: true }).selectOption('smallest');
    await expect(categoryTable.locator('tbody tr').first()).toContainText('Synthetic table 01');
    await reportsPage.getByLabel('Sort categories', { exact: true }).selectOption('name');
    await expect(categoryTable.locator('tbody th')).toHaveText(
      Array.from(
        { length: 10 },
        (_, index) => `Synthetic table ${String(index + 1).padStart(2, '0')}`,
      ),
    );
    await reportsPage
      .getByLabel('Find a category in this report', { exact: true })
      .fill('table 10');
    await expect(categoryTable.locator('tbody tr')).toHaveCount(1);
    await expect(categoryTable.locator('tfoot')).toContainText('55.00');
    await categoryTable.getByRole('button', { name: 'Synthetic table 10', exact: true }).click();
    await expect(reportsPage.locator('[class*="operations"] > button')).toHaveCount(1);
    expect(writes).toBe(0);
    expect(
      preferenceWrites.map((request) => {
        const body = request.postDataJSON() as UpdatePreferencesBody;
        expect(Object.keys(body).sort()).toEqual(['appearance', 'ui_locale']);
        expect(body.ui_locale).toBe('en');
        return body.appearance?.mode;
      }),
    ).toEqual(['dark', 'light']);
    await reportsPage.getByLabel('Display', { exact: true }).selectOption('matrix');
    const matrix = reportsPage.getByRole('table', { name: 'Categories by month', exact: true });
    await expect(matrix.locator('tbody tr')).toHaveCount(1);
    await expect(matrix.locator('tfoot')).toContainText('55.00');
    await matrix.locator('tbody td button').first().click();
    await expect(reportsPage.locator('[class*="operations"] > button')).toHaveCount(1);
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Home', exact: true })
      .click();
    await page.getByRole('button', { name: 'Reports', exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await expect(
      page
        .getByRole('navigation', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'Journal', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    for (const locale of ['en', 'ru', 'en-XA', 'en-XB']) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(`/?locale=${locale}`);
      await page.goto(`/?locale=${locale}&view=accounts`);
      await drawer.locator('input').first().fill('Synthetic review debt');
      await drawer.locator('[class*="managementRow"] button').first().click();
      await expect(drawer.locator('h3')).toHaveText('Synthetic review debt');
      await page.setViewportSize({ width: 390, height: 844 });
      await waitForMobileNavigation(page);
      await expectRendersCleanly(page, locale);
      await auditAccessibility(page);
      await drawer.getByRole('button').first().click();
      await page.goto(`/?locale=${locale}&view=reports`);
      await expect(reportsPage.locator('dl')).toBeVisible();
      await expectRendersCleanly(page, locale);
      await auditAccessibility(page);
      await reportsPage.locator('button[aria-pressed]').nth(1).click();
      await expect(reportsPage.locator('dl')).toBeVisible();
      await expectRendersCleanly(page, locale);
      await auditAccessibility(page);
      await page
        .getByRole('navigation')
        .filter({ has: page.locator('button') })
        .first()
        .locator('button')
        .nth(1)
        .click();
      await expect(reportsPage).toHaveCount(0);
    }
  } finally {
    await context.close();
  }
});

test('organizes KuCoin and standalone wallets, preserves exact balances and recovers a structure conflict', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await saveAccountLocale(page, 'ru');
    await saveAccountLocale(page, 'en');
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const space = (
        (await (await fetch('/api/v1/spaces')).json()) as {
          spaces: { id: string; base_asset: { id: string } }[];
        }
      ).spaces[0]!;
      const root = `/api/v1/spaces/${space.id}`;
      const send = async (url: string, body: unknown) => {
        const r = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error('synthetic structure setup');
        return (await r.json()) as { account_id: string; receipt: string };
      };
      const account = await send(`${root}/accounts`, {
        name: 'Synthetic structure funds',
        account_type: 'generic',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      });
      for (let index = 1; index <= 12; index++) {
        await send(`${root}/accounts`, {
          name: `Synthetic page account ${String(index).padStart(2, '0')}`,
          account_type: 'generic',
          accounting_role: 'asset',
          asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
        });
      }
      const command = {
        amount: { asset_id: space.base_asset.id, quantity: '123.45' },
        effective_date: '2026-01-01',
      };
      const preview = await send(`${root}/accounts/${account.account_id}/opening/preview`, command);
      await send(`${root}/accounts/${account.account_id}/opening/commit`, {
        command,
        receipt: preview.receipt,
      });
      // The current form selects catalogued assets. Seed the synthetic token through
      // the public contract, then create its wallet account through the real UI.
      const token = await send(`${root}/accounts`, {
        name: 'Synthetic token catalog seed',
        account_type: 'generic',
        accounting_role: 'asset',
        asset_policy: {
          kind: 'single_asset',
          asset: {
            code: 'SYNETH',
            kind: 'crypto',
            decimal_places: 18,
            display_precision: 8,
            network: 'ethereum',
            contract_address: null,
          },
        },
      });
      const tokenAccount = (await (await fetch(`${root}/accounts/${token.account_id}`)).json()) as {
        asset_policy: { asset: { id: string; network: string } };
      };
      if (tokenAccount.asset_policy.asset.network !== 'ethereum')
        throw new Error('synthetic token identity setup failed');
      return {
        spaceId: space.id,
        accountId: account.account_id,
        tokenAssetId: tokenAccount.asset_policy.asset.id,
      };
    });
    await page.goto('/settings');
    const workspaceNavigation = page.getByRole('navigation', {
      name: 'Workspace navigation',
      exact: true,
    });
    await expect(
      workspaceNavigation.getByRole('link', { name: 'Settings', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await workspaceNavigation.getByRole('link', { name: 'Journal', exact: true }).click();
    await openAccountManagement(page);
    await expect(page).toHaveURL(/view=accounts/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(workspaceNavigation).toBeVisible();
    await expect(
      workspaceNavigation.getByRole('button', { name: 'Accounts', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    const managementPage = page.locator('[data-management-page]');
    await managementPage
      .getByLabel('Find a service, wallet, account or currency', { exact: true })
      .fill('Synthetic page account');
    await expect(managementPage.locator('[class*="managementRow"]')).toHaveCount(12);
    await managementPage.getByRole('button', { name: 'Edit', exact: true }).last().click();
    await expect(managementPage.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(managementPage.getByLabel('Account name', { exact: true })).toBeInViewport();
    await workspaceNavigation.getByRole('button', { name: 'Journal', exact: true }).click();
    await expect(managementPage).toHaveCount(0);
    await workspaceNavigation.getByRole('button', { name: 'Accounts', exact: true }).click();
    await managementPage
      .getByLabel('Find a service, wallet, account or currency', { exact: true })
      .fill('Synthetic page account');
    await expect(managementPage.locator('[class*=managementRow]')).toHaveCount(12);
    await managementPage.getByRole('button', { name: 'Edit', exact: true }).last().click();
    await expect(page).toHaveURL(/view=accounts/);
    await expect(managementPage.getByLabel('Account name', { exact: true })).toBeVisible();
    await expect(managementPage.locator('[class*="managementRow"]')).toHaveCount(0);
    await managementPage
      .getByLabel('Account name', { exact: true })
      .fill('Synthetic page account renamed');
    await managementPage.getByRole('button', { name: 'Save account', exact: true }).click();
    await expect(
      managementPage.getByLabel('Find a service, wallet, account or currency', { exact: true }),
    ).toHaveValue('Synthetic page account');
    await expect(
      managementPage.getByText('Synthetic page account renamed', { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/view=accounts/);
    await managementPage
      .getByLabel('Find a service, wallet, account or currency', { exact: true })
      .fill('Synthetic page account renamed');
    await expect(managementPage.locator('[class*="managementRow"]')).toHaveCount(1);
    await managementPage
      .getByLabel('Find a service, wallet, account or currency', { exact: true })
      .fill('');
    await page.getByRole('button', { name: 'By service and wallet', exact: true }).click();
    const drawer = page.locator('dialog, [data-management-page]');
    await drawer.getByRole('button', { name: 'Add service', exact: true }).click();
    await drawer.getByRole('combobox', { name: 'Service', exact: true }).fill('KuCoin');
    await drawer.getByRole('option', { name: 'KuCoin', exact: true }).click();
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic structure KuCoin');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    const service = drawer.locator('section').filter({
      has: page.getByRole('heading', { name: 'Synthetic structure KuCoin', exact: true }),
    });
    await expect(service).toBeVisible();
    const serviceLogo = service.locator('img').first();
    await expect(serviceLogo).toHaveAttribute(
      'src',
      /^\/assets\/service-icons\/[a-f0-9]{64}\.png$/,
    );
    await expect
      .poll(() =>
        serviceLogo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
      )
      .toBe(true);
    await drawer.getByRole('button', { name: 'Add service', exact: true }).click();
    await drawer.getByRole('combobox', { name: 'Service', exact: true }).fill('KuCoin');
    await drawer.getByRole('option', { name: 'KuCoin', exact: true }).click();
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic second KuCoin');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Synthetic second KuCoin', exact: true }),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Add service', exact: true }).click();
    await drawer.getByRole('combobox', { name: 'Service', exact: true }).fill('Revolut');
    await drawer.getByRole('option', { name: 'Revolut', exact: true }).click();
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveValue('Revolut');
    await expect(drawer.getByRole('combobox', { name: 'Service', exact: true })).toHaveValue(
      'Revolut',
    );
    await drawer.getByRole('combobox', { name: 'Service', exact: true }).fill('ABN AMRO');
    await drawer.getByRole('option', { name: 'ABN AMRO', exact: true }).click();
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveValue('ABN AMRO');
    await drawer.getByRole('combobox', { name: 'Service', exact: true }).fill('Revolut');
    await drawer.getByRole('option', { name: 'Revolut', exact: true }).click();
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic Revolut');
    await drawer.getByRole('button', { name: 'Save and add another service', exact: true }).click();
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveValue('');
    await drawer.getByRole('combobox', { name: 'Service', exact: true }).fill('ABN AMRO');
    await drawer.getByRole('option', { name: 'ABN AMRO', exact: true }).click();
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic ABN AMRO');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Synthetic Revolut', exact: true }),
    ).toBeVisible();
    await expect(
      drawer.getByRole('heading', { name: 'Synthetic ABN AMRO', exact: true }),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Add service', exact: true }).click();
    await drawer
      .getByRole('combobox', { name: 'Service', exact: true })
      .fill('Synthetic Community');
    await expect(drawer.getByText('No matching choices.', { exact: true })).toBeVisible();
    await drawer.getByRole('button', { name: 'Add a custom service', exact: true }).click();
    await drawer.getByLabel('Custom service name', { exact: true }).fill('Synthetic Community');
    await drawer.getByRole('combobox', { name: 'Type', exact: true }).selectOption('bank');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveValue(
      'Synthetic Community',
    );
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic Community personal');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Synthetic Community personal', exact: true }),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Add service', exact: true }).click();
    await drawer
      .getByRole('combobox', { name: 'Service', exact: true })
      .fill('Synthetic Community');
    await drawer.getByRole('option', { name: 'Synthetic Community', exact: true }).click();
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic Community travel');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Synthetic Community travel', exact: true }),
    ).toBeVisible();

    const createWalletDisclosure = service.getByRole('button', {
      name: 'Synthetic structure KuCoin',
      exact: true,
    });
    if ((await createWalletDisclosure.getAttribute('aria-expanded')) !== 'true')
      await createWalletDisclosure.click();
    await service.getByRole('button', { name: 'Create account', exact: true }).click();
    await drawer.getByLabel('Account name', { exact: true }).fill('Synthetic direct savings');
    await expect(drawer.getByRole('combobox', { name: 'Service or wallet' })).toHaveValue(
      'Synthetic structure KuCoin',
    );
    await drawer.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(service.getByText('Synthetic direct savings', { exact: true })).toBeVisible();
    await service.getByRole('button', { name: 'Create account', exact: true }).click();
    await drawer.getByLabel('Account name', { exact: true }).fill('Synthetic other savings');
    await drawer.getByRole('button', { name: 'Service settings', exact: true }).click();
    await drawer.locator('summary').filter({ hasText: 'Archive settings' }).click();
    await drawer.getByRole('checkbox', { name: 'Archived', exact: true }).check();
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer.getByRole('combobox', { name: 'Service or wallet' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(
      drawer.getByRole('button', { name: 'Create account', exact: true }),
    ).toBeDisabled();
    await selectSearchable(drawer, 'create-account-wallet', '');
    await expect(drawer.getByLabel('Account name', { exact: true })).toHaveValue(
      'Synthetic other savings',
    );
    await expect(drawer.getByRole('button', { name: 'Create account', exact: true })).toBeEnabled();
    await drawer.getByRole('button', { name: 'Back to accounts', exact: true }).click();
    await service.getByRole('button', { name: 'Service settings', exact: true }).click();
    await drawer.locator('summary').filter({ hasText: 'Archive settings' }).click();
    await drawer.getByRole('checkbox', { name: 'Archived', exact: true }).uncheck();
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    if ((await createWalletDisclosure.getAttribute('aria-expanded')) !== 'true')
      await createWalletDisclosure.click();
    await service.getByRole('button', { name: 'Add wallet', exact: true }).click();
    await drawer.getByLabel('Name', { exact: true }).fill('Synthetic Spot');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      drawer.getByRole('heading', { name: 'Synthetic Spot', exact: true }),
    ).toBeVisible();
    await drawer
      .locator('[class*=unassigned]')
      .filter({ has: page.getByText('Synthetic structure funds', { exact: true }) })
      .getByRole('button', { name: 'Edit', exact: true })
      .click();
    await selectSearchable(drawer, 'account-wallet', 'Synthetic structure KuCoin / Synthetic Spot');
    const back = drawer.getByRole('button', {
      name: /^Back(?: to (?:accounts|account|wallet|service))?$/,
    });
    const placement = drawer.locator('[data-choice-summary="account-wallet"]');
    const placementId = await placement.getAttribute('data-selected-id');
    await drawer.getByLabel('Account name', { exact: true }).fill('Synthetic account draft');
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to accounts');
    await expect(drawer.getByRole('button', { name: 'Service settings', exact: true })).toHaveCount(
      0,
    );
    await drawer.getByRole('button', { name: 'Wallet settings', exact: true }).click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to account');
    await drawer.getByLabel('Name', { exact: true }).fill('Synthetic wallet draft');
    await drawer.getByRole('button', { name: 'Service settings', exact: true }).click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to wallet');
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic service draft');
    await drawer
      .getByRole('combobox', { name: 'Service', exact: true })
      .fill('Synthetic unmatched provider');
    await drawer.getByRole('button', { name: 'Add a custom service', exact: true }).click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to service');
    await drawer
      .getByLabel('Custom service name', { exact: true })
      .fill('Synthetic provider draft');
    await back.click();
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveValue(
      'Synthetic service draft',
    );
    await back.click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to account');
    await expect(drawer.getByLabel('Name', { exact: true })).toHaveValue('Synthetic wallet draft');
    await back.click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to accounts');
    await expect(drawer.getByLabel('Account name', { exact: true })).toHaveValue(
      'Synthetic account draft',
    );
    await expect(placement).toHaveAttribute('data-selected-id', placementId!);
    await drawer.getByLabel('Account name', { exact: true }).fill('Synthetic structure funds');
    await drawer.getByRole('button', { name: 'Save account', exact: true }).click();
    const organizedService = service.getByRole('button', {
      name: 'Synthetic structure KuCoin',
      exact: true,
    });
    if ((await organizedService.getAttribute('aria-expanded')) !== 'true')
      await organizedService.click();
    await expect(service.getByText('Synthetic structure funds', { exact: true })).toBeVisible();
    const exact = await page.evaluate(
      async (seed) =>
        (await (
          await fetch(`/api/v1/spaces/${seed.spaceId}/accounts/${seed.accountId}/balance`)
        ).json()) as { quantity: string },
      seed,
    );
    expect(exact.quantity).toBe('123.45');
    const spot = drawer
      .getByRole('heading', { name: 'Synthetic Spot', exact: true })
      .locator('xpath=ancestor::section[1]');
    await spot.getByRole('button', { name: 'Create account', exact: true }).click();
    await drawer.getByLabel('Account name', { exact: true }).fill('Synthetic ETH position');
    await expect(back).toHaveCount(1);
    await drawer.getByRole('button', { name: 'Wallet settings', exact: true }).click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to account');
    await back.click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to accounts');
    await expect(drawer.getByLabel('Account name', { exact: true })).toHaveValue(
      'Synthetic ETH position',
    );
    await selectSearchable(drawer, 'currency', seed.tokenAssetId);
    const tokenCreated = page.waitForResponse(
      (r) => /\/wallets\/[0-9a-f-]+\/accounts$/.test(r.url()) && r.request().method() === 'POST',
    );
    await drawer.getByRole('button', { name: 'Create account', exact: true }).click();
    const tokenResponse = await tokenCreated;
    expect(tokenResponse.status()).toBe(201);
    expect(tokenResponse.request().postDataJSON()).toMatchObject({
      asset_policy: { asset: { id: seed.tokenAssetId } },
    });
    await expect(service.getByText('Synthetic ETH position', { exact: true })).toBeVisible();
    const hierarchySearch = drawer.getByRole('searchbox', {
      name: 'Find a service, wallet, account or currency',
      exact: true,
    });
    const spotToggle = drawer.getByRole('button', { name: 'Synthetic Spot', exact: true });
    await spotToggle.click();
    await expect(service.getByText('Synthetic ETH position', { exact: true })).toBeHidden();
    await hierarchySearch.fill('SYNETH');
    await expect(spotToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(service.getByText('Synthetic ETH position', { exact: true })).toBeVisible();
    await expect(service.getByText('Synthetic structure funds', { exact: true })).toHaveCount(0);
    await hierarchySearch.fill('Synthetic missing wallet');
    await expect(
      drawer
        .getByRole('status')
        .filter({ hasText: /^No matches\. Try another name or currency\.$/ }),
    ).toHaveText('No matches. Try another name or currency.');
    await hierarchySearch.fill('');
    const serviceDisclosure = service.getByRole('button', {
      name: 'Synthetic structure KuCoin',
      exact: true,
    });
    if ((await serviceDisclosure.getAttribute('aria-expanded')) !== 'true')
      await serviceDisclosure.click();
    await expect(service.getByText('Synthetic structure funds', { exact: true })).toBeVisible();
    let catalogAssetId: string | undefined;
    for (const name of ['Synthetic catalog yen', 'Synthetic reused yen']) {
      await spot.getByRole('button', { name: 'Create account', exact: true }).click();
      await drawer.getByLabel('Account name', { exact: true }).fill(name);
      const currency = drawer.locator('[data-searchable-select="currency"]');
      await expect(currency.getByRole('combobox')).toHaveAttribute('aria-disabled', 'false');
      if (catalogAssetId) {
        // Wait for the authoritative asset refresh rather than selecting the cached
        // catalog placeholder for a currency that the previous save materialized.
        await currency.getByRole('combobox').click();
        await expect(currency.locator(`[data-option-id="${catalogAssetId}"]`)).toHaveCount(1);
        await selectSearchable(drawer, 'currency', catalogAssetId);
      } else {
        await currency.getByRole('combobox').click();
        await currency.getByRole('option', { name: /^JPY —/ }).click();
        await expect(currency.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
      }
      // One wallet permits one account per currency and accounting role.
      if (catalogAssetId) {
        await drawer
          .getByRole('combobox', { name: 'Account group', exact: true })
          .selectOption('liabilities');
      }
      const saving = page.waitForResponse(
        (r) => /\/wallets\/[0-9a-f-]+\/accounts$/.test(r.url()) && r.request().method() === 'POST',
      );
      await drawer.getByRole('button', { name: 'Create account', exact: true }).click();
      const response = await saving;
      expect(response.status()).toBe(201);
      const reference = (await response.json()) as { account_id: string };
      const saved = await page.evaluate(
        async ({ spaceId, accountId }) =>
          (await (await fetch(`/api/v1/spaces/${spaceId}/accounts/${accountId}`)).json()) as {
            asset_policy: { asset: { id: string; code: string; decimal_places: number } };
          },
        { spaceId: seed.spaceId, accountId: reference.account_id },
      );
      expect(saved.asset_policy.asset).toMatchObject({ code: 'JPY', decimal_places: 0 });
      if (catalogAssetId) {
        expect(saved.asset_policy.asset.id).toBe(catalogAssetId);
        expect(response.request().postDataJSON()).toMatchObject({
          asset_policy: { asset: { id: catalogAssetId } },
        });
      }
      catalogAssetId = saved.asset_policy.asset.id;
      await expect(service.getByText(name, { exact: true })).toBeVisible();
    }

    await drawer.getByRole('button', { name: 'Add wallet', exact: true }).first().click();
    await drawer.getByLabel('Name', { exact: true }).fill('Synthetic cold wallet');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    const cold = drawer
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Synthetic cold wallet', exact: true }) });
    await cold.getByRole('button', { name: 'Wallet settings', exact: true }).first().click();
    await drawer.locator('summary').filter({ hasText: 'Owners, cards and addresses' }).click();
    await drawer.getByRole('button', { name: 'Add address', exact: true }).click();
    await drawer.getByLabel('Name', { exact: true }).fill('Synthetic public address');
    await drawer.getByLabel('Network identifier', { exact: true }).fill('ethereum');
    await drawer
      .getByLabel('Public address', { exact: true })
      .fill('0x1111111111111111111111111111111111111111');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer.getByLabel('Name', { exact: true })).toHaveValue('Synthetic cold wallet');
    await drawer.getByRole('button', { name: 'Back to accounts', exact: true }).click();
    await expect(cold.getByText('Synthetic public address', { exact: true })).toBeVisible();
    await spot.getByRole('button', { name: 'Wallet settings', exact: true }).click();
    await drawer.locator('summary').filter({ hasText: 'Owners, cards and addresses' }).click();
    await drawer.getByRole('button', { name: 'Add card', exact: true }).click();
    await drawer.getByLabel('Name', { exact: true }).fill('Synthetic masked card');
    await drawer.getByLabel('Last four digits (optional)', { exact: true }).fill('1234');
    let cardWrites = 0,
      failRefresh = false;
    const structurePaths =
      /\/api\/v1\/spaces\/[^/]+\/(services|wallets|wallet-references)(\/.*)?(\?.*)?$/;
    await page.route(structurePaths, async (route) => {
      if (route.request().method() === 'POST') {
        cardWrites++;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        failRefresh = true;
        await route.fulfill({ response });
      } else if (failRefresh) {
        await route.fulfill({
          status: 403,
          contentType: 'application/problem+json',
          body: JSON.stringify({ type: 'about:blank', title: 'Forbidden', status: 403 }),
        });
      } else await route.fallback();
    });
    try {
      await drawer.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(
        drawer.getByRole('button', { name: 'Retry the same save', exact: true }),
      ).toBeVisible();
      await expect(
        drawer.getByRole('button', { name: 'Retry the same save', exact: true }),
      ).toBeEnabled();
      await expect(
        drawer.getByRole('button', { name: 'Accounts & wallets', exact: true }),
      ).toBeDisabled();
      await expect(back).toHaveCount(1);
      await expect(back).toHaveText('Back to wallet');
      await expect(back).toBeDisabled();
      await page.goBack();
      await expect(page).toHaveURL(/view=accounts/);
      await page.evaluate(() => history.go(-3));
      await expect(page).toHaveURL(/view=accounts/);
      await expect(drawer.getByLabel('Name', { exact: true })).toHaveValue('Synthetic masked card');
      failRefresh = false;
      await drawer.getByRole('button', { name: 'Retry the same save', exact: true }).click();
      await expect(drawer.getByLabel('Name', { exact: true })).toHaveValue('Synthetic Spot');
      await drawer.getByRole('button', { name: 'Back to accounts', exact: true }).click();
      await expect(service.getByText('Synthetic masked card', { exact: true })).toBeVisible();
      expect(cardWrites).toBe(1);
    } finally {
      await page.unroute(structurePaths);
    }
    await page.goto('/settings');
    await workspaceNavigation.getByRole('link', { name: 'Journal', exact: true }).click();
    await workspaceNavigation.getByRole('button', { name: 'Accounts', exact: true }).click();
    await page.getByRole('button', { name: 'By service and wallet', exact: true }).click();
    // Grouping changes the same inventory, while workspace routes retain browser history.
    await expect(
      page.getByRole('button', { name: 'By service and wallet', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page.goBack();
    await expect(page).not.toHaveURL(/view=/);
    await page.goBack();
    await expect(page).toHaveURL(/settings$/);
    await page.goForward();
    await page.goForward();
    await expect(page).toHaveURL(/view=accounts/);
    await page.getByRole('button', { name: 'By service and wallet', exact: true }).click();
    await service.getByRole('button', { name: 'Service settings', exact: true }).click();
    await drawer.getByLabel('Display name', { exact: true }).fill('Synthetic draft retained');
    await page.evaluate(async (spaceId) => {
      const root = `/api/v1/spaces/${spaceId}`,
        session = (await (await fetch('/api/v1/auth/session')).json()) as { csrf_token: string };
      const services = (await (await fetch(`${root}/services`)).json()) as {
        items: {
          id: string;
          version: number;
          name: string;
          provider: string;
          kind: string;
          archived: boolean;
        }[];
      };
      const s = services.items.find((v) => v.name === 'Synthetic structure KuCoin')!;
      const response = await fetch(`${root}/services/${s.id}/configuration`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Valtally-Csrf': session.csrf_token,
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          expected_version: s.version,
          name: 'Synthetic changed elsewhere',
          provider: s.provider,
          kind: s.kind,
          archived: s.archived,
        }),
      });
      if (!response.ok) throw new Error('synthetic conflict setup');
    }, seed.spaceId);
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveValue(
      'Synthetic draft retained',
    );
    await expect(
      drawer.getByRole('button', { name: 'Accounts & wallets', exact: true }),
    ).toBeEnabled();
    await drawer.getByRole('button', { name: 'Reload saved structure', exact: true }).click();
    await expect(drawer.getByLabel('Display name', { exact: true })).toHaveValue(
      'Synthetic changed elsewhere',
    );
    await drawer.getByRole('button', { name: 'Back to accounts', exact: true }).click();
    await auditAccessibility(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNothingClipped(page);
    await saveAccountLocale(page, 'ru');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(
      drawer.getByRole('heading', { name: 'Счета и кошельки', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'По сервисам и кошелькам', exact: true }).click();
    await expectNothingClipped(page);
    await auditAccessibility(page);
    await drawer.getByRole('button', { name: 'Добавить сервис', exact: true }).click();
    await drawer.getByRole('combobox', { name: 'Сервис', exact: true }).fill('Revolut');
    await drawer.getByRole('option', { name: 'Revolut', exact: true }).click();
    await expect(drawer.getByLabel('Отображаемое имя', { exact: true })).toHaveValue('Revolut');
    await auditAccessibility(page);
    await expectNothingClipped(page);
    await drawer.getByRole('button', { name: 'Назад к счетам', exact: true }).click();
    await page.reload();
    await expect(page).toHaveURL(/view=accounts/);
    await page.getByRole('button', { name: 'По сервисам и кошелькам', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Synthetic Revolut', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Synthetic ABN AMRO', exact: true }),
    ).toBeVisible();

    await expect(page.getByText('Synthetic cold wallet', { exact: true })).toBeVisible();
    const serviceToggle = page.getByRole('button', {
      name: 'Synthetic changed elsewhere',
      exact: true,
    });
    if ((await serviceToggle.getAttribute('aria-expanded')) !== 'true') await serviceToggle.click();
    await expect(serviceToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Synthetic masked card', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('journal uses default-currency totals independently of native summary pagination', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    const source = await page.evaluate(async () => {
      const { spaces } = (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { id: string }[];
      };
      const spaceId = spaces[0]!.id;
      const journal = (await (
        await fetch(`/api/v1/spaces/${spaceId}/journal?value_summary=true`)
      ).json()) as ListJournal200;
      return { spaceId, journal };
    });
    const first = source.journal.summary[0]!;
    const cursor = randomUUID();
    const path = `**/spaces/${source.spaceId}/journal?**`;
    let complete = true;
    await page.route(path, async (route) => {
      const query = new URL(route.request().url()).searchParams;
      expect(query.get('value_summary')).toBe('true');
      expect(query.has('summary_cursor')).toBe(false);
      await route.fulfill({
        json: {
          ...source.journal,
          summary: [{ ...first, asset: { ...first.asset, code: 'SYNUNITA' }, closing: '123' }],
          summary_next_cursor: cursor,
          valued_summary: {
            asset: source.journal.valued_summary!.asset,
            closing: '113898.4',
            income: '90750.15',
            expense: '305203.62',
            valuation_complete: complete,
          },
        },
      });
    });
    for (const locale of ['en', 'ru', 'fr']) {
      await page.goto(`/?locale=${locale}`);
      await expect(page.locator('[data-metric="closing"] [data-asset-id]')).toHaveAttribute(
        'data-asset-id',
        source.journal.valued_summary!.asset.id,
      );
      await expect(page.locator('[data-metric="closing"]')).toContainText(
        locale === 'en' ? '113,898.40' : '113\u00a0898,40',
      );
      await expect(page.locator('[data-metric="income"]')).toContainText(
        locale === 'en' ? '90,750.15' : '90\u00a0750,15',
      );
      await expect(page.locator('[data-metric="expense"]')).toContainText(
        locale === 'en' ? '305,203.62' : '305\u00a0203,62',
      );
      await expect(page.getByRole('combobox', { name: 'Summary asset', exact: true })).toHaveCount(
        0,
      );
      await expect(
        page.getByRole('button', { name: 'Next asset totals', exact: true }),
      ).toHaveCount(0);
      await expect(page.locator('[data-metric]').filter({ hasText: 'SYNUNITA' })).toHaveCount(0);
    }
    complete = false;
    await page.goto('/?locale=en');
    await expect(page.getByText('Partially valued', { exact: true })).toBeVisible();
    await page.unroute(path);
  } finally {
    await context.close();
  }
});

test('shared navigation preserves Home history and allows leaving an account draft', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.goto('/settings?locale=en');
    const navigation = page.getByRole('navigation', { name: 'Workspace navigation', exact: true });
    await navigation.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/view=home/);
    await expect(navigation.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await navigation.getByRole('button', { name: 'Journal', exact: true }).click();
    await expect(page.locator('#journal-title')).toHaveText('Journal');
    await page.goBack();
    await expect(page).toHaveURL(/view=home/);
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    await page.goForward();
    await expect(page.locator('#journal-title')).toHaveText('Journal');
    await page.getByLabel('Search history', { exact: true }).fill('Synthetic retained filter');
    await navigation.getByRole('button', { name: 'Accounts', exact: true }).click();
    const management = page.locator('[data-management-page]');
    await management.getByRole('button', { name: 'Edit', exact: true }).first().click();
    await management.getByLabel('Account name', { exact: true }).fill('Synthetic unsaved draft');
    await management.getByRole('button', { name: 'Back to accounts', exact: true }).click();
    await management.getByRole('button', { name: 'By service and wallet', exact: true }).click();
    await expect(
      management.getByRole('button', { name: 'By service and wallet', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await navigation.getByRole('button', { name: 'Journal', exact: true }).click();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue(
      'Synthetic retained filter',
    );
    await navigation.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/view=home/);
    expect(new URL(page.url()).searchParams.has('search')).toBe(false);
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    await navigation.getByRole('button', { name: 'Journal', exact: true }).click();
    await expect(page.getByLabel('Search history', { exact: true })).toHaveValue(
      'Synthetic retained filter',
    );
  } finally {
    await context.close();
  }
});

test('manages household people and fields, recovers a lost save and filters a classified expense', async ({
  browser,
}) => {
  test.setTimeout(120000);
  const context = await browser.newContext(),
    page = await context.newPage();
  page.setDefaultTimeout(15000);
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const space = (
        (await (await fetch('/api/v1/spaces')).json()) as {
          spaces: { id: string; base_asset: { id: string } }[];
        }
      ).spaces[0]!;
      const root = `/api/v1/spaces/${space.id}`;
      const send = async (path: string, body: unknown) => {
        const r = await fetch(`${root}${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error('synthetic household setup');
        return (await r.json()) as { account_id: string; id: string };
      };
      const account = await send('/accounts', {
        name: 'Synthetic household funds',
        account_type: 'cash',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      });
      const category = await send('/categories', {
        name: 'Synthetic household expense',
        direction: 'expense',
      });
      return { spaceId: space.id, accountId: account.account_id, categoryId: category.id };
    });
    await page.goto('/?locale=en&view=household');
    await expect(page.locator('[data-management-page]')).toBeVisible();
    await saveAccountLocale(page, 'en');
    const panel = page.locator('[data-management-page]');
    await panel.getByRole('button', { name: 'Add participant', exact: true }).click();
    await page.setViewportSize({ width: 768, height: 1000 });
    await panel.getByLabel('Participant name', { exact: true }).fill('Synthetic family Alex');
    const navigation = page.getByRole('navigation', { name: 'Workspace navigation' });
    await navigation.locator('summary').filter({ hasText: 'More' }).click();
    await navigation.getByRole('button', { name: 'Reports', exact: true }).click();
    await expect(page).toHaveURL(/view=reports/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Accounts', exact: true })
      .click();
    await panel.getByRole('button', { name: 'Participants', exact: true }).click();
    await panel.getByRole('button', { name: 'Add participant', exact: true }).click();
    await panel.getByLabel('Participant name', { exact: true }).fill('Synthetic family Alex');
    await page.setViewportSize({ width: 1440, height: 1000 });
    let lost = false;
    const keys = new Set<string>();
    const peopleRoute = `**/spaces/${seed.spaceId}/people/*/configuration`;
    await page.route(peopleRoute, async (route) => {
      keys.add(route.request().headers()['idempotency-key']!);
      const response = await route.fetch();
      if (!lost) {
        lost = true;
        await route.abort('failed');
      } else await route.fulfill({ response });
    });
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Retry save', exact: true })).toBeVisible();
    await expect(
      panel.getByRole('button', { name: 'Accounts & wallets', exact: true }),
    ).toBeDisabled();
    await panel.getByRole('button', { name: 'Retry save', exact: true }).click();
    await expect(panel.getByText('Synthetic family Alex', { exact: true })).toBeVisible();
    expect(keys.size).toBe(1);
    await page.unroute(peopleRoute);
    await expect(panel.getByRole('heading', { name: 'Participants', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Add field', exact: true })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Transaction fields', exact: true }).click();
    await expect(page).toHaveURL(/view=fields/);
    await expect(
      panel.getByRole('heading', { name: 'Transaction fields', exact: true }),
    ).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Add participant', exact: true })).toHaveCount(
      0,
    );
    await page.reload();
    await panel.getByRole('button', { name: 'Add field', exact: true }).click();
    await panel.getByLabel('Field name', { exact: true }).fill('Synthetic necessity');
    await panel.getByLabel('Option name', { exact: true }).fill('Synthetic necessary');
    await panel.getByRole('button', { name: 'Add option', exact: true }).click();
    await panel.getByLabel('Option name', { exact: true }).last().fill('Synthetic optional');
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(panel.getByText('Synthetic necessity', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Participants', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Account owners', exact: true })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Accounts & wallets', exact: true }).click();
    await panel
      .getByRole('searchbox', { name: 'Find a service, wallet, account or currency', exact: true })
      .fill('Synthetic household funds');
    await panel.getByRole('button', { name: 'Edit', exact: true }).click();
    await panel.locator('summary').filter({ hasText: 'Account owners' }).click();
    await panel.getByLabel('Synthetic family Alex', { exact: true }).check();
    await expect(
      panel.getByRole('button', { name: 'Account transactions', exact: true }),
    ).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Save account', exact: true })).toBeDisabled();
    await panel.getByLabel('Synthetic family Alex', { exact: true }).uncheck();
    await expect(
      panel.getByRole('button', { name: 'Account transactions', exact: true }),
    ).toBeEnabled();
    await expect(panel.getByRole('button', { name: 'Save account', exact: true })).toBeEnabled();
    await panel.getByLabel('Synthetic family Alex', { exact: true }).check();
    await panel.getByRole('button', { name: 'Save owners', exact: true }).click();
    await expect(panel.getByText('Owners saved.', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Save account', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Save account', exact: true })).toHaveCount(0);
    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    const drawer = page.getByRole('dialog');
    await selectEntryAccount(drawer, 'entry-source', seed.accountId);
    await drawer.locator('input[name="entry-amount"]').fill('12.34');
    await chooseEntry(drawer.getByRole('combobox', { name: 'Category', exact: true }), {
      label: 'Synthetic household expense',
    });
    await expect(drawer.locator('[data-choice-summary="entry-participant"]')).not.toBeVisible();
    await drawer.locator('[data-entry-additional] > summary').click();
    await selectSearchable(drawer, 'entry-participant', 'Synthetic family Alex');
    await selectPicker(
      drawer.locator('[data-searchable-select^="entry-field-"]'),
      'Synthetic necessary',
    );
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(drawer).toHaveCount(0);
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await selectSearchable(page, 'household-owner', 'Synthetic family Alex');
    await selectSearchable(page, 'household-field', 'Synthetic necessity');
    await selectSearchable(page, 'household-option', 'Synthetic necessary');
    await expect(page.locator('[data-journal-operation]')).toHaveCount(1);
    const saved = await page.evaluate(async (spaceId) => {
      const d = (await (await fetch(`/api/v1/spaces/${spaceId}/household`)).json()) as {
        people: { id: string; name: string }[];
        fields: { id: string; name: string }[];
      };
      const p = d.people.find((p) => p.name === 'Synthetic family Alex')!,
        f = d.fields.find((f) => f.name === 'Synthetic necessity')!;
      return (await (
        await fetch(`/api/v1/spaces/${spaceId}/journal?person_id=${p.id}&field_id=${f.id}`)
      ).json()) as ListJournal200;
    }, seed.spaceId);
    expect(saved.operations).toHaveLength(1);
    expect(saved.operations[0]?.custom_fields?.[0]?.option_name).toBe('Synthetic necessary');
    expect(saved.summary[0]?.expense).toBe('12.34');
    expect(saved.operations[0]?.participant?.name).toBe('Synthetic family Alex');
    const columns = page
      .locator('[data-daily-journal] details')
      .filter({ has: page.locator('[data-column-choice="participant"]') });
    await columns.locator('summary').click();
    await columns.locator('[data-column-choice="participant"] input').check();
    await page.keyboard.press('Escape');
    const row = page.locator('[data-journal-operation]');
    await expect(row.getByText('Synthetic family Alex', { exact: true })).toBeVisible();
    await row.locator('button[aria-describedby]').click();
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await expect(drawer.locator('[data-entry-additional]')).toHaveAttribute('open', '');
    await expect(drawer.locator('[data-choice-summary="entry-participant"]')).toHaveAttribute(
      'data-selected-id',
      saved.operations[0]!.participant!.id,
    );
    await selectSearchable(drawer, 'entry-participant', '');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer).not.toBeVisible();
    await page.reload();
    const currentParticipant = await page.evaluate(
      async ({ spaceId, entryId }) => {
        const history = (await (
          await fetch(`/api/v1/spaces/${spaceId}/journal/${entryId}/history`)
        ).json()) as { revisions: { participant: { id: string; name: string } | null }[] };
        return history.revisions[0]?.participant;
      },
      { spaceId: seed.spaceId, entryId: saved.operations[0]!.id },
    );
    expect(currentParticipant).toBeNull();
    await page.goto('/?locale=ru&view=household');
    await expect(panel.getByRole('heading', { name: 'Участники', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await auditAccessibility(page);
    await expectNothingClipped(page);
    await revealSections(panel.getByRole('navigation'));
    await panel.getByRole('button', { name: 'Поля операций', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Поля операций', exact: true })).toBeVisible();
    await expectNothingClipped(page);
    await page
      .getByRole('navigation', { name: 'Навигация рабочего пространства', exact: true })
      .getByRole('button', { name: 'Журнал', exact: true })
      .click();
    await page.getByRole('button', { name: 'Добавить операцию', exact: true }).click();
    await expect(drawer.locator('[data-entry-additional]')).not.toHaveAttribute('open');
    const account = drawer.locator('[data-choice-summary="entry-source"]');
    await account.press('Escape');
    await expect(account).toHaveAttribute('aria-expanded', 'false');
    await expect(drawer).toBeVisible();
    await drawer.locator('[data-entry-additional] > summary').click();
    await expect(drawer.locator('[data-choice-summary=entry-participant]')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('account search never submits the operation and optional details retain the draft', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.goto('/?locale=en');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    const drawer = page.getByRole('dialog');
    const account = drawer.getByRole('combobox', { name: 'Account', exact: true });
    await account.click();
    await expect(drawer.getByRole('option').first()).toBeVisible();
    await account.press('ArrowDown');
    await account.press('Enter');
    await drawer.locator('[name="entry-amount"]').fill('1');
    const category = drawer.getByRole('combobox', { name: 'Category', exact: true });
    await category.click();
    await expect(drawer.locator('[name="entry-amount"]')).toHaveAttribute('aria-invalid', 'false');
    await drawer.getByRole('option').first().click();
    await drawer.locator('form').evaluate((form) => {
      form.setAttribute('data-synthetic-submits', '0');
      form.addEventListener('submit', () => {
        form.setAttribute(
          'data-synthetic-submits',
          String(Number(form.getAttribute('data-synthetic-submits')) + 1),
        );
      });
    });
    await account.click();
    const selected = await account.getAttribute('data-selected-id');
    await account.fill('synthetic-no-account-9f302a');
    await expect(drawer.getByText('No matching choices.', { exact: true })).toBeVisible();
    await account.press('Enter');
    await expect(drawer.locator('form')).toHaveAttribute('data-synthetic-submits', '0');
    await expect(account).toHaveAttribute('data-selected-id', selected!);
    const popup = drawer.getByRole('listbox', { name: 'Account', exact: true }).locator('..');
    const popupBounds = (await popup.boundingBox())!;
    const bodyBounds = (await drawer.locator('[data-drawer-body]').boundingBox())!;
    expect(popupBounds.y + popupBounds.height).toBeLessThanOrEqual(
      bodyBounds.y + bodyBounds.height,
    );
    await account.press('Escape');
    await expect(drawer).toBeVisible();
    await expect(account).toBeFocused();
    await expect(account).toHaveAttribute('aria-expanded', 'false');

    const details = drawer.locator('[data-entry-additional]');
    await expect(details).not.toHaveAttribute('open');
    await expect(drawer.getByRole('combobox', { name: 'Tags', exact: true })).toBeVisible();
    await expect(drawer.getByLabel('Comment', { exact: true })).toBeVisible();
    await expect(drawer.getByLabel('Merchant', { exact: true })).not.toBeVisible();
    await details.locator('summary').click();
    await drawer.getByLabel('Merchant', { exact: true }).fill('Synthetic retained seller');
    await details.locator('summary').click();
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic visible comment');
    await expect(details).not.toHaveAttribute('open');
    await details.locator('summary').click();
    await expect(drawer.getByLabel('Merchant', { exact: true })).toHaveValue(
      'Synthetic retained seller',
    );
    await drawer.getByLabel('Merchant', { exact: true }).fill('');
    await expect(details).toHaveAttribute('open', '');
    await details.locator('summary').click();
    await page.setViewportSize({ width: 390, height: 640 });
    await expect
      .poll(() =>
        drawer
          .locator('[data-drawer-body]')
          .evaluate((body) => body.scrollHeight - body.clientHeight),
      )
      .toBe(0);
  } finally {
    await context.close();
  }
});

test('itemization is opt-in, saves with blank optional fields and survives disabling the preference', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const space = (
        (await (await fetch('/api/v1/spaces')).json()) as {
          spaces: { id: string; base_asset: { id: string } }[];
        }
      ).spaces[0]!;
      const send = async (path: string, body: unknown) => {
        const r = await fetch(`/api/v1/spaces/${space.id}${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error('synthetic item fixture');
        return (await r.json()) as { id: string; account_id: string };
      };
      const account = await send('/accounts', {
        name: 'Synthetic itemization funds',
        account_type: 'cash',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      });
      await send('/categories', { name: 'Synthetic itemization category', direction: 'expense' });
      return { spaceId: space.id, accountId: account.account_id };
    });
    await page.goto('/settings?locale=en#features');
    const toggle = page.getByRole('checkbox', { name: 'Transaction itemization', exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(page.getByText('Preference saved.', { exact: true })).toBeVisible();
    await page.route(`**/api/v1/spaces/${seed.spaceId}/household`, (route) =>
      route.fulfill({ json: { people: [], fields: [] } }),
    );
    await page.goto('/?locale=en&view=journal');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    const drawer = page.getByRole('dialog');
    await selectEntryAccount(drawer, 'entry-source', seed.accountId);
    await drawer.locator('[name="entry-amount"]').fill('30');
    await chooseEntry(drawer.getByRole('combobox', { name: 'Category', exact: true }), {
      label: 'Synthetic itemization category',
    });
    // Standard desktop editing fits without hiding overflow or losing item drafts.
    await page.setViewportSize({ width: 1024, height: 768 });
    const itemsDisclosure = drawer
      .locator('details')
      .filter({ has: page.locator('summary', { hasText: 'Items (0)' }) });
    await expect(itemsDisclosure).not.toHaveAttribute('open');
    expect(
      await drawer
        .locator('[data-drawer-body]')
        .evaluate((element) => element.scrollHeight <= element.clientHeight + 1),
    ).toBe(true);
    await itemsDisclosure.locator(':scope > summary').click();
    await drawer.getByRole('button', { name: 'Add item', exact: true }).click();
    const itemName = drawer.getByLabel('Item name', { exact: true });
    await expect(itemName).toBeFocused();
    await itemName.fill('Synthetic itemization milk');
    const itemRow = drawer
      .getByLabel('Item name', { exact: true })
      .locator('xpath=ancestor::fieldset[1]');
    const amountBox = await drawer.locator('[name="entry-amount"]').boundingBox();
    const itemBox = await itemRow.boundingBox();
    expect(itemBox!.width).toBeGreaterThan(amountBox!.width * 0.8);
    const categoryPicker = drawer.getByRole('combobox', { name: 'Category', exact: true });
    await categoryPicker.click();
    await categoryPicker.press('Tab');
    await expect(categoryPicker).not.toBeFocused();
    await expect(drawer.getByRole('listbox', { name: 'Category', exact: true })).toHaveCount(0);

    await drawer.locator('[name="item-amount"]').fill('10');
    await expect(drawer.getByText('Without itemization: 20', { exact: true })).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Move item up', exact: true })).toBeDisabled();
    await drawer.getByRole('button', { name: 'Add item', exact: true }).click();
    await expect(itemName).toHaveCount(1);
    await expect(itemName).toBeFocused();
    await itemName.fill('Synthetic itemization bread');
    await drawer.locator('[name="item-amount"]').fill('5');
    const rows = drawer.locator('[data-item-toggle]');
    const moveUp = drawer.getByRole('button', { name: 'Move item up', exact: true });
    await moveUp.focus();
    await moveUp.press('Enter');
    await expect(rows.first()).toHaveAccessibleName('Done');
    await expect(rows.first()).toHaveAttribute('aria-expanded', 'true');
    await expect(itemName).toHaveValue('Synthetic itemization bread');
    await expect(itemName).toBeFocused();
    await expect(moveUp).toBeDisabled();
    await rows.last().evaluate((button: HTMLButtonElement) => button.click());
    await expect(rows.last()).toBeFocused();
    await expect(itemName).toHaveValue('Synthetic itemization milk');
    await expect(
      drawer.getByRole('button', { name: 'Move item down', exact: true }),
    ).toBeDisabled();
    await rows.first().click();
    await expect(drawer.getByText('Without itemization: 15', { exact: true })).toBeVisible();
    const filledDisclosure = drawer
      .locator('details')
      .filter({ has: page.locator('summary', { hasText: 'Items (2)' }) });
    await filledDisclosure.locator(':scope > summary').click();
    await expect(drawer.getByLabel('Item name', { exact: true }).first()).toBeHidden();
    await filledDisclosure.locator(':scope > summary').click();
    await expect(drawer.getByLabel('Item name', { exact: true }).first()).toHaveValue(
      'Synthetic itemization bread',
    );

    // A hidden invalid optional value leads back to the exact row and field, including on retry.
    const optional = drawer
      .locator('details')
      .filter({ has: page.locator('summary', { hasText: /^Quantity, price and discount$/ }) })
      .last();
    await optional.locator(':scope > summary').click();
    const quantity = drawer.locator('[name="item-quantity"]');
    const extraInputs = optional.locator('input');
    const inputRows = () =>
      extraInputs.evaluateAll(
        (inputs) =>
          new Set(inputs.map((input) => Math.round(input.getBoundingClientRect().top))).size,
      );
    await expect(extraInputs).toHaveCount(4);
    await expect.poll(inputRows).toBe(1);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(inputRows).toBe(2);
    await page.setViewportSize({ width: 1024, height: 768 });
    await quantity.fill('0');
    for (let attempt = 0; attempt < 2; attempt++) {
      await drawer.getByRole('button', { name: 'Done', exact: true }).click();
      await filledDisclosure.locator(':scope > summary').click();
      await drawer.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(quantity).toBeFocused();
      await expect(quantity).toHaveValue('0');
    }
    await quantity.fill('');

    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    const read = () =>
      page.evaluate(
        async (seed) =>
          (await (
            await fetch(`/api/v1/spaces/${seed.spaceId}/journal?account_id=${seed.accountId}`)
          ).json()) as Promise<ListJournal200>,
        seed,
      );
    const before = await read();
    expect(before.operations).toHaveLength(1);
    expect(before.operations[0]?.items).toEqual([
      { name: 'Synthetic itemization bread', amount: '5' },
      { name: 'Synthetic itemization milk', amount: '10' },
    ]);
    expect(before.summary[0]?.expense).toBe('30');
    await page
      .locator('[data-journal-operation]')
      .filter({ hasText: 'Synthetic itemization category' })
      .locator('button[aria-describedby]')
      .first()
      .click();
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await filledDisclosure.locator(':scope > summary').click();
    await expect(rows).toHaveCount(2);
    await expect(itemName).toHaveCount(0);
    await rows.last().press('Enter');
    await expect(itemName).toHaveValue('Synthetic itemization milk');
    // Some activation methods leave focus on the field that is about to unmount.
    await itemName.focus();
    await drawer
      .getByRole('button', { name: 'Done', exact: true })
      .evaluate((button: HTMLButtonElement) => button.click());
    await expect(rows.last()).toBeFocused();
    await expect(itemName).toHaveCount(0);
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await page.goto('/settings?locale=en#features');
    await toggle.click();
    await expect(page.getByText('Preference saved.', { exact: true })).toBeVisible();
    await page.goto('/?locale=en&view=journal');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Add item', exact: true })).toHaveCount(0);
    expect((await read()).operations[0]?.items).toEqual(before.operations[0]?.items);
  } finally {
    await context.close();
  }
});

test('saved bank configurations authorize without identity confirmation or another key', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const credentialId = '11111111-1111-4111-8111-111111111111';
  let registrations = 0;
  let confirmations = 0;
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.route('**/api/v1/spaces/*/bank-provider-credentials', async (route) => {
      if (route.request().method() === 'POST') registrations++;
      await route.fulfill({
        json: {
          items: [
            {
              id: credentialId,
              name: 'Synthetic bank setup',
              provider: 'enable_banking',
              ownership: 'byo',
              application_id: credentialId,
              created_at: '2026-09-20T12:00:00Z',
            },
          ],
          next_cursor: null,
        },
      });
    });
    await page.route('**/api/v1/spaces/*/bank-connections', (route) =>
      route.fulfill({ json: { items: [], next_cursor: null } }),
    );
    await page.route('**/api/v1/spaces/*/bank-institutions?*', (route) =>
      route.fulfill({
        json: { banks: [{ name: 'Synthetic Bank', country: 'FI', maximumConsentSeconds: 3600 }] },
      }),
    );
    await page.route('**/api/v1/auth/reauthenticate', (route) => {
      confirmations++;
      return route.abort();
    });
    await page.route('**/api/v1/spaces/*/bank-authorizations', async (route) => {
      await route.fulfill({
        json: {
          url: 'https://auth.enablebanking.com/ais/synthetic',
          redirect_url: new URL('/bank-connections/callback', page.url()).href,
        },
      });
    });
    await page.route('https://auth.enablebanking.com/ais/synthetic', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<html lang="en"><title>Synthetic authorization</title><body>Synthetic authorization</body></html>',
      }),
    );
    await page.goto('/settings/bank-connections?locale=en');
    await expect(
      page.getByRole('heading', { name: 'Bank connections', exact: true }),
    ).toBeVisible();
    await page.getByText('Connect another bank', { exact: true }).click();
    await selectSearchable(page, 'bank-credential', credentialId);
    await page.getByLabel('Bank country (two-letter code)', { exact: true }).fill('FI');
    await page.getByRole('button', { name: 'Find banks', exact: true }).click();
    await selectSearchable(page, 'bank-institution', 'Synthetic Bank');
    await expect(page.getByLabel('Current Valtally password', { exact: true })).toHaveCount(0);
    await expectRendersCleanly(page, 'en');
    expect(registrations).toBe(0);
    await page.getByRole('button', { name: 'Authorize bank access', exact: true }).click();
    await expect(page).toHaveURL('https://auth.enablebanking.com/ais/synthetic');
    expect(confirmations).toBe(0);
  } finally {
    await context.close();
  }
});

test('bank history review preserves pending records and requires confirmation on a narrow screen', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const connection = randomUUID(),
    source = randomUUID(),
    history = randomUUID(),
    target = randomUUID(),
    category = randomUUID(),
    booked = randomUUID(),
    pending = randomUUID(),
    later = randomUUID(),
    incomeRow = randomUUID(),
    zero = randomUUID(),
    incomeCategory = randomUUID();
  const failedTarget = randomUUID();
  const failedHistory = randomUUID();
  let commits = 0;
  const matchOne = randomUUID(),
    matchTwo = randomUUID(),
    matchRevision = randomUUID();
  const snapshot = () => ({
    id: history,
    state: 'ready',
    page: 2,
    row_count: 51,
    date_from: null,
    earliest_date: '2020-01-01',
    latest_date: '2020-01-02',
    account_id: null,
    ledger_version: '0',
    has_opening: false,
    rows: [
      {
        id: later,
        amount: '3.45',
        currency: 'EUR',
        direction: 'expense',
        status: 'BOOK',
        date: '2020-01-02',
        description: 'Synthetic later purchase',
        fallback_identity: false,
        overlap: false,
        decision: 'unreviewed',
      },
      {
        id: incomeRow,
        amount: '10',
        currency: 'EUR',
        direction: 'income',
        status: 'BOOK',
        date: '2020-01-02',
        description: 'Synthetic income',
        fallback_identity: false,
        overlap: false,
        decision: commits ? 'imported' : 'unreviewed',
      },
      {
        id: zero,
        amount: '0',
        currency: 'EUR',
        direction: 'expense',
        status: 'BOOK',
        date: '2020-01-02',
        description: 'Synthetic zero',
        fallback_identity: false,
        overlap: false,
        decision: 'unreviewed',
      },
      {
        id: booked,
        amount: '1.23',
        currency: 'EUR',
        direction: 'expense',
        status: 'BOOK',
        date: '2020-01-02',
        description: 'Synthetic repeated purchase',
        fallback_identity: true,
        overlap: true,
        matches: [
          {
            journal_entry_id: matchOne,
            revision_id: randomUUID(),
            kind: 'expense',
            comment: 'Synthetic first match',
          },
          {
            journal_entry_id: matchTwo,
            revision_id: matchRevision,
            kind: 'transfer',
            comment: 'Synthetic second match',
          },
        ],
        next_matches_offset: null,
        linked: commits > 0,
        decision: commits ? 'imported' : 'unreviewed',
      },
      {
        id: pending,
        amount: '2',
        currency: 'EUR',
        direction: 'expense',
        status: 'PDNG',
        date: null,
        description: 'Synthetic pending',
        fallback_identity: false,
        overlap: false,
        decision: 'unreviewed',
      },
    ],
  });
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.route('**/api/v1/spaces/*/bank-review**', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              id: source,
              connection_id: connection,
              name: 'Synthetic source',
              currency: 'EUR',
              institution_name: 'Synthetic Bank',
              account_id: target,
              account_name: 'Synthetic target',
              available: true,
              expired: false,
              sync_interval_hours: null,
              version: 1,
              last_synced_at: null,
              next_sync_at: null,
              sync_failed: false,
              pending_count: '2',
              history_incomplete: false,
              comparison: null,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route('**/api/v1/spaces/*/bank-provider-credentials', (r) =>
      r.fulfill({ json: { items: [], next_cursor: null } }),
    );
    await page.route('**/api/v1/spaces/*/bank-connections', (r) =>
      r.fulfill({
        json: {
          items: [
            {
              id: connection,
              institution_name: 'Synthetic Bank',
              institution_country: 'FI',
              status: 'connected',
              valid_until: '2099-01-01T00:00:00Z',
              created_at: '2020-01-01T00:00:00Z',
              credential_id: randomUUID(),
              balances_observed_at: null,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route('**/api/v1/spaces/*/bank-connections/*/accounts', (r) =>
      r.fulfill({
        json: {
          accounts: [
            {
              id: source,
              name: 'Synthetic source',
              currency: 'EUR',
              available: true,
              balances: [],
            },
          ],
        },
      }),
    );
    await page.route('**/api/v1/spaces/*/accounts?*', (r) =>
      r.fulfill({
        json: {
          accounts: [target, failedTarget].map((accountId) => ({
            id: accountId,
            name: accountId === target ? 'Synthetic target' : 'Synthetic unavailable target',
            account_type: 'bank',
            accounting_role: 'asset',
            normal_balance: 'debit',
            posting_sign_convention: 'debit_positive',
            asset_policy: {
              kind: 'single_asset',
              asset: {
                id: randomUUID(),
                code: 'EUR',
                kind: 'fiat',
                decimal_places: 2,
                display_precision: 2,
                network: null,
                contract_address: null,
              },
            },
            version: 1,
          })),
          next_cursor: null,
        },
      }),
    );
    await page.route('**/api/v1/spaces/*/categories?*', (r) =>
      r.fulfill({
        json: {
          categories: [
            { id: category, name: 'Synthetic category', direction: 'expense', version: 1 },
            {
              id: incomeCategory,
              name: 'Synthetic income category',
              direction: 'income',
              version: 1,
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.route('**/api/v1/spaces/*/bank-history**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/apply')) {
        const body = route.request().postDataJSON() as {
          account_id: unknown;
          reviewed: unknown;
          opening: unknown;
          decisions: unknown;
        };
        expect(body.account_id).toBe(target);
        expect(body.reviewed).toBe(true);
        expect(body.opening).toBe('unchanged');
        expect(body.decisions).toEqual([
          { row_id: incomeRow, kind: 'income', category_id: incomeCategory },
          { row_id: booked, kind: 'link', journal_entry_id: matchTwo, revision_id: matchRevision },
        ]);
        commits++;
        await route.fulfill({ json: { id: history } });
      } else if (url.pathname.endsWith(failedHistory)) {
        expect(url.searchParams.get('account_id')).toBe(target);
        expect(url.searchParams.get('pending_only')).toBe('true');
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Unavailable',
            status: 503,
            code: 'bank_provider_unavailable',
            correlation_id: randomUUID(),
          }),
        });
      } else if (url.pathname.endsWith(history)) {
        expect(url.searchParams.get('account_id')).toBe(target);
        expect(url.searchParams.get('pending_only')).toBe('true');
        await route.fulfill({
          json: {
            ...snapshot(),
            rows: url.searchParams.get('offset') === '50' ? [] : snapshot().rows,
          },
        });
      } else
        await route.fulfill({
          json: { items: [snapshot(), { ...snapshot(), id: failedHistory }], next_cursor: null },
        });
    });
    await page.goto('/?view=journal&review=bank&locale=en');
    await expect(page.getByRole('region', { name: 'Import history' })).toBeVisible();
    await selectSearchable(page, 'bank-history-run', history);
    await selectSearchable(page, 'bank-history-run', failedHistory);
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('[data-choice-summary="bank-history-run"]')).toHaveAttribute(
      'data-selected-id',
      history,
    );
    await expect(page.locator('[data-choice-summary="bank-history-account"]')).toHaveCount(0);
    // The fixed target is checked on every history read and on the final apply body.
    await expect(
      page.getByText('A current journal entry has the same date and amount.', { exact: false }),
    ).toBeVisible();
    await expect(page.getByText('Status: PDNG.', { exact: false })).toBeVisible();
    const row = (text: string) =>
      page
        .locator('article[data-selected]')
        .filter({ has: page.getByText(text, { exact: true }).first() });
    const bookedRow = row('Synthetic repeated purchase');
    const laterRow = row('Synthetic later purchase');
    const income = row('Synthetic income');
    const search = page.getByLabel('Search descriptions on this page', { exact: true });
    const selectVisible = page.getByRole('checkbox', {
      name: 'Select visible transactions',
      exact: true,
    });
    await expect(row('Synthetic pending').getByRole('checkbox')).toBeDisabled();
    await expect(bookedRow.locator('details[class*=rowReview]')).toHaveCount(0);
    await search.fill('repeated');
    await selectVisible.check();
    await search.fill('');
    await expect(laterRow.getByRole('checkbox')).not.toBeChecked();
    await expect(row('Synthetic zero').getByRole('checkbox')).not.toBeChecked();
    await expect(selectVisible).toHaveJSProperty('indeterminate', true);
    await income.getByRole('checkbox').check();
    await laterRow.getByRole('checkbox').check();
    await selectPicker(
      laterRow.locator('[data-searchable-select^="bank-"][data-searchable-select*="-action-"]'),
      'transfer',
    );
    await selectPicker(
      laterRow.locator('[data-searchable-select^="bank-counterpart-"]'),
      failedTarget,
    );
    await laterRow.getByLabel('Amount on the other account', { exact: true }).fill('3.45');
    await selectSearchable(page, `bank-${history}-batch-expense`, category);
    // Only the explicit apply changes categories; income and transfers stay untouched.
    await expect(
      bookedRow.locator('[data-choice-summary^="bank-"][data-choice-summary*="-category-"]'),
    ).toHaveAttribute('data-selected-id', '');
    await search.fill('no match');
    await expect(
      page.getByText('No matching transactions on this page.', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Apply to 1 transaction', exact: true }).first().click();
    await search.fill('');
    // Filtering unmounts the row; required transfer controls retain the draft.
    await expect(laterRow.getByLabel('Amount on the other account', { exact: true })).toBeVisible();
    await expect(
      bookedRow.locator('[data-choice-summary^="bank-"][data-choice-summary*="-category-"]'),
    ).toHaveAttribute('data-selected-id', category);
    await expect(
      income.locator('[data-choice-summary^="bank-"][data-choice-summary*="-category-"]'),
    ).toHaveAttribute('data-selected-id', '');
    await expect(
      laterRow.locator('[data-choice-summary^="bank-"][data-choice-summary*="-action-"]'),
    ).toHaveAttribute('data-selected-id', 'transfer');
    await expect(laterRow.getByLabel('Amount on the other account', { exact: true })).toHaveValue(
      '3.45',
    );
    await laterRow.getByRole('checkbox').uncheck();
    await laterRow.getByRole('checkbox').check();
    // Reselecting preserves an explicitly chosen transfer and its amount.
    await expect(
      laterRow.locator('[data-choice-summary^="bank-"][data-choice-summary*="-action-"]'),
    ).toHaveAttribute('data-selected-id', 'transfer');
    await expect(laterRow.getByLabel('Amount on the other account', { exact: true })).toHaveValue(
      '3.45',
    );
    await selectPicker(
      laterRow.locator('[data-searchable-select^="bank-"][data-searchable-select*="-action-"]'),
      'import',
    );
    // A newly selected import does not silently inherit the last bulk category.
    await expect(
      laterRow.locator('[data-choice-summary^="bank-"][data-choice-summary*="-category-"]'),
    ).toHaveAttribute('data-selected-id', '');
    await laterRow.getByRole('checkbox').uncheck();
    await selectSearchable(page, `bank-${history}-batch-income`, incomeCategory);
    await page.getByRole('button', { name: 'Apply to 1 transaction', exact: true }).last().click();
    await expect(
      income.locator('[data-choice-summary^="bank-"][data-choice-summary*="-category-"]'),
    ).toHaveAttribute('data-selected-id', incomeCategory);
    await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled();
    const confirm = page.getByRole('button', {
      name: 'Confirm selected transactions',
      exact: true,
    });
    await expect(confirm).toBeDisabled();
    await page
      .getByRole('checkbox', { name: 'I checked the selected transactions', exact: false })
      .check();
    await selectPicker(
      bookedRow.locator('[data-searchable-select^="bank-"][data-searchable-select*="-category-"]'),
      '',
    );
    await expect(confirm).toBeDisabled();
    await selectPicker(
      bookedRow.locator('[data-searchable-select^="bank-"][data-searchable-select*="-category-"]'),
      category,
    );
    await page
      .getByRole('checkbox', { name: 'I checked the selected transactions', exact: false })
      .check();
    // A matching amount never selects a target; changing to link clears consent.
    await selectPicker(
      bookedRow.locator('[data-searchable-select^="bank-"][data-searchable-select*="-action-"]'),
      'link',
    );
    const existing = bookedRow.locator('[data-searchable-select^="bank-link-"]');
    await expect(existing.getByRole('combobox')).toHaveAttribute('data-selected-id', '');
    await expect(confirm).toBeDisabled();
    await selectPicker(existing, matchTwo);
    await expect(confirm).toBeDisabled();
    await page
      .getByRole('checkbox', { name: 'I checked the selected transactions', exact: false })
      .check();
    await confirm.click();
    await expect(
      bookedRow.getByText('Linked to an existing transaction. No new journal entry was created.', {
        exact: true,
      }),
    ).toBeVisible();
    expect(commits).toBe(1);
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

test('selects a catalog currency during account creation and preserves an uncertain retry after refocusing', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    await page.goto('/?view=setup&panel=create');
    const form = page.locator('form[name="account"]');
    const currency = form.locator('[data-choice-summary="currency"]');
    await expect(currency).toHaveAttribute('aria-disabled', 'false');
    await selectSearchable(form, 'currency', 'currency:KWD');
    await form.getByLabel('Account name', { exact: true }).fill('Synthetic catalog dinar');
    const previousViewport = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    const walletPicker = form.locator('[data-searchable-select="create-account-wallet"]');
    await expect(walletPicker.getByRole('button', { name: 'Add wallet', exact: true })).toHaveCount(
      0,
    );
    await walletPicker.getByRole('combobox').click();
    await walletPicker.getByRole('button', { name: 'Add wallet', exact: true }).click();
    const back = page.getByRole('button', {
      name: /^Back(?: to (?:accounts|account|wallet|service))?$/,
    });
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to account');
    await page.getByLabel('Name', { exact: true }).fill('Synthetic wallet draft');
    const servicePicker = page.locator('[data-searchable-select="wallet-service_id"]');
    await expect(
      servicePicker.getByRole('button', { name: 'Add service', exact: true }),
    ).toHaveCount(0);
    await servicePicker.getByRole('combobox').click();
    await servicePicker.getByRole('button', { name: 'Add service', exact: true }).click();
    await expect(back).toHaveCount(1);
    await expect(back).toHaveText('Back to wallet');
    await page.getByLabel('Display name', { exact: true }).fill('Synthetic service draft');
    await back.click();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Synthetic wallet draft');
    await back.click();
    await expect(form.getByLabel('Account name', { exact: true })).toHaveValue(
      'Synthetic catalog dinar',
    );
    await expect(currency).toHaveAttribute('data-selected-id', 'currency:KWD');
    await expect(walletPicker.getByRole('combobox')).toHaveAttribute('data-selected-id', '');
    if (previousViewport) await page.setViewportSize(previousViewport);
    await saveLocaleInAnotherTab(page, 'ru');
    await expect(currency).toHaveAttribute('data-selected-id', 'currency:KWD');
    await saveLocaleInAnotherTab(page, 'en');
    const bodies: unknown[] = [];
    const keys: string[] = [];
    const collection = /\/api\/v1\/spaces\/[0-9a-f-]+\/accounts$/;
    await page.route(collection, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      bodies.push(route.request().postDataJSON());
      keys.push(route.request().headers()['idempotency-key']!);
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      if (bodies.length === 1)
        await route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            code: 'internal_error',
            correlation_id: 'synthetic-catalog-retry',
          }),
        });
      else await route.fulfill({ response });
    });
    await form.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    // Workspace queries intentionally do not refetch on focus while a command is
    // uncertain. Refocusing must preserve the exact retry command and currency.
    await returnToPage(page);
    await expect(currency).toHaveAttribute('data-selected-id', 'currency:KWD');
    await expect(form.getByRole('button', { name: 'Create account', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(
      page
        .locator('[data-management-page]')
        .getByRole('status')
        .filter({ hasText: /^Account created$/ }),
    ).toBeVisible();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual(bodies[1]);
    expect(keys[0]).toBe(keys[1]);
    expect(bodies[0]).toMatchObject({
      asset_policy: { asset: { code: 'KWD', decimal_places: 3 } },
    });
    await page.unroute(collection);
    await page.goto('/?view=accounts&locale=en');
    await expect(
      page
        .getByRole('navigation', { name: 'Manage your finances' })
        .getByRole('button', { name: 'Currencies', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText('Synthetic catalog dinar', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('currency dropdown ranks all active-account pages ahead of unused currencies', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    const baseId = await page.evaluate(async () => {
      const result = (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { base_asset: { id: string } }[];
      };
      return result.spaces[0]!.base_asset.id;
    });
    const euroId = randomUUID(),
      yenId = randomUUID();
    const asset = (id: string, code: string) => ({
      id,
      code,
      kind: 'fiat',
      decimal_places: 2,
      display_precision: 2,
      network: null,
      contract_address: null,
    });
    const usd = asset(baseId, 'USD'),
      eur = asset(euroId, 'EUR'),
      jpy = asset(yenId, 'JPY');
    const account = (id: string, unit: typeof usd) => ({
      id,
      archived: false,
      asset_policy: { kind: 'single_asset', asset: unit },
    });
    const cursor = crypto.randomUUID();
    let followingPage = false;
    await page.route('**/api/v1/spaces/*/assets?*', async (route) =>
      route.fulfill({
        json: {
          assets: [eur, jpy, usd],
          next_cursor: null,
        },
      }),
    );
    await page.route('**/api/v1/spaces/*/accounts?*', async (route) => {
      const parameters = new URL(route.request().url()).searchParams;
      if (parameters.get('state') !== 'active') return route.fallback();
      const next = parameters.get('cursor') === cursor;
      followingPage ||= next;
      await route.fulfill({
        json: next
          ? {
              accounts: [account(crypto.randomUUID(), usd), account(crypto.randomUUID(), usd)],
              next_cursor: null,
            }
          : { accounts: [account(crypto.randomUUID(), eur)], next_cursor: cursor },
      });
    });
    await saveAccountLocale(page, 'en');
    await page.goto('/?view=setup&panel=create');
    const choice = page.locator('form[name="account"] [data-searchable-select="currency"]');
    await expect(choice.getByRole('combobox')).toHaveAttribute('aria-disabled', 'false');
    expect(followingPage).toBe(true);
    await choice.getByRole('combobox').click();
    const values = await choice
      .locator('[data-option-id]')
      .evaluateAll((options) => options.map((option) => option.getAttribute('data-option-id')));
    expect(values.slice(0, 2)).toEqual([baseId, euroId]);
    expect(values.indexOf(yenId)).toBeGreaterThan(1);
    await selectPicker(choice, euroId);
    await saveLocaleInAnotherTab(page, 'ru');
    await expect(choice.getByRole('combobox')).toHaveAttribute('data-selected-id', euroId);
    await choice.getByRole('combobox').click();
    expect(
      (
        await choice
          .locator('[data-option-id]')
          .evaluateAll((options) => options.map((option) => option.getAttribute('data-option-id')))
      ).slice(0, 2),
    ).toEqual([baseId, euroId]);
  } finally {
    await context.close();
  }
});

test('account plugin switches persist, hide navigation and guard direct report entry', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    await page.goto('/settings#features');
    const plugins = page.locator('#plugins');
    const reports = plugins.getByRole('checkbox', { name: 'Reports', exact: true });
    await expect(reports).toBeChecked();
    await reports.click();
    await expect(plugins.getByRole('status')).toHaveText('Plugin settings saved.');
    await page.reload();
    await expect(reports).not.toBeChecked();
    await expect(
      page.getByRole('navigation').getByRole('link', { name: 'Reports', exact: true }),
    ).toHaveCount(0);
    await page.goto('/?view=reports');
    await expect(page.getByText('This plugin is disabled for your account.')).toBeVisible();
    await page.getByRole('link', { name: 'Manage plugins' }).click();
    await reports.click();
    await expect(plugins.getByRole('status')).toHaveText('Plugin settings saved.');
    await expect(
      page.getByRole('navigation').getByRole('link', { name: 'Reports', exact: true }).first(),
    ).toBeVisible();
    await saveAccountLocale(page, 'ru');
    await expect(plugins.getByRole('checkbox', { name: 'Отчёты', exact: true })).toBeChecked();
    await auditAccessibility(page);
  } finally {
    // Restore this synthetic account even if an assertion failed while it was disabled.
    await page
      .evaluate(async () => {
        const session = (await (await fetch('/api/v1/auth/session')).json()) as {
          csrf_token: string;
        };
        const inventory = (await (await fetch('/api/v1/plugins')).json()) as {
          plugins: { id: string; enabled: boolean; preference_version: number }[];
        };
        const plugin = inventory.plugins?.find((item: { id: string }) => item.id === 'reports');
        if (plugin && !plugin.enabled)
          await fetch('/api/v1/plugins/reports', {
            method: 'PUT',
            headers: {
              'content-type': 'application/json',
              'x-valtally-csrf': session.csrf_token,
              'if-match': `"${plugin.preference_version}"`,
            },
            body: JSON.stringify({ enabled: true }),
          });
      })
      .catch(() => undefined);
    await context.close();
  }
});

test('dedicated debt cards record principal and partial repayments without income or expenses', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    const walletName = `Synthetic debt cash ${randomUUID().slice(0, 8)}`;
    await page.evaluate(async (name) => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const { spaces } = (await (await fetch('/api/v1/spaces')).json()) as {
        spaces: { id: string; base_asset: { id: string } }[];
      };
      const space = spaces[0]!;
      const response = await fetch(`/api/v1/spaces/${space.id}/accounts`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-valtally-csrf': session.csrf_token,
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          name,
          account_type: 'generic',
          accounting_role: 'asset',
          account_group: 'money',
          asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
        }),
      });
      if (response.status !== 201) throw new Error('synthetic debt wallet creation failed');
    }, walletName);
    await page.goto('/?view=debts');
    const party = `Synthetic borrower ${randomUUID().slice(0, 8)}`;
    await page.getByRole('button', { name: 'New debt', exact: true }).click();
    let dialog = page.getByRole('dialog');
    await dialog.getByLabel('Counterparty', { exact: true }).fill(party);
    await dialog.getByRole('option', { name: `Create “${party}”`, exact: true }).click();
    await expect(
      dialog.getByRole('button', { name: 'Create debt and record transfer', exact: true }),
    ).toBeDisabled();
    await dialog.getByLabel('Amount', { exact: true }).fill('100');
    await selectSearchable(dialog, 'debt-wallet', walletName);
    const inventory = '**/api/v1/plugins';
    await page.route(inventory, (route) =>
      route.fulfill({ status: 503, json: { code: 'internal_error' } }),
    );
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    // Wait for the background failure to settle before checking the mounted draft.
    await expect(
      page.locator('[role="alert"]').filter({ hasText: 'Plugins could not be loaded. Try again.' }),
    ).toBeAttached({ timeout: 15000 });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Counterparty', { exact: true })).toHaveValue(party);
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('100');
    await page.unroute(inventory);
    const recovered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/v1/plugins' && response.status() === 200,
    );
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await recovered;
    await expect(dialog.getByLabel('Counterparty', { exact: true })).toHaveValue(party);
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('100');
    await dialog.getByLabel('Payment date', { exact: true }).fill('01/01/2020');
    await dialog
      .getByRole('button', { name: 'Create debt and record transfer', exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    let card = page
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: party, exact: true }) });
    await expect(card).not.toContainText('Awaiting amount');
    await expect(
      card.locator('dl > div').filter({ has: page.getByText('Remaining', { exact: true }) }),
    ).toContainText('100');
    await card.getByRole('button', { name: 'Record repayment', exact: true }).click();
    dialog = page.getByRole('dialog');
    await selectSearchable(dialog, 'debt-payment-wallet', walletName);
    await dialog.getByLabel('Amount', { exact: true }).fill('30');
    await dialog.getByRole('button', { name: 'Review transfer', exact: true }).click();
    await dialog.getByRole('button', { name: 'Confirm transfer', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    card = page
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: party, exact: true }) });
    await expect(
      card.locator('dl > div').filter({ has: page.getByText('Remaining', { exact: true }) }),
    ).toContainText('70');
    const activityResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/journal') && response.status() === 200,
    );
    await card
      .getByRole('button', { name: 'All transactions with this counterparty', exact: true })
      .click();
    const activityData = (await (await activityResponse).json()) as ListJournal200;
    expect(activityData.operations.length).toBe(2);
    const activity = page.getByRole('region', { name: 'Transactions', exact: true });
    await expect(
      activity.getByRole('button', { name: 'Transaction details', exact: true }),
    ).toHaveCount(2);
    await activity.getByLabel('To date', { exact: true }).fill('31/12/2019');
    await expect(activity).toContainText('No transactions match these filters.');
    await activity.getByLabel('To date', { exact: true }).fill('');
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Counterparty', exact: true })).toHaveValue(
      party,
    );
    await expect(
      page
        .getByRole('region', { name: 'Transactions', exact: true })
        .getByRole('button', { name: 'Transaction details', exact: true }),
    ).toHaveCount(2);
    await page.getByRole('button', { name: 'New debt', exact: true }).click();
    dialog = page.getByRole('dialog');
    const picker = dialog.getByRole('combobox', { name: 'Counterparty', exact: true });
    await picker.fill(party);
    await expect(dialog.getByRole('option', { name: party, exact: true })).toBeVisible();
    await expect(
      dialog.getByRole('option', { name: `Create “${party}”`, exact: true }),
    ).toHaveCount(0);
    await picker.press('ArrowDown');
    await picker.press('Enter');
    await expect(picker).toHaveValue(party);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page
      .getByRole('group', { name: 'Debts', exact: true })
      .getByRole('button', { name: 'Debts', exact: true })
      .click();
    await auditAccessibility(page);
    await card.getByRole('button', { name: 'History and corrections', exact: true }).click();
    await page.getByRole('button', { name: 'Show full table', exact: true }).click();
    await expect(
      page.locator('[data-journal-column="accounts"]').filter({ hasText: party }).first(),
    ).toBeVisible();
    await expect(
      page.locator('[data-journal-operation]').filter({ hasText: 'Transfer' }).first(),
    ).toContainText('Transfer');

    await page.goto('/?view=debts');
    card = page
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: party, exact: true }) });
    await card.getByRole('button', { name: 'Delete debt', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Delete debt', exact: true });
    await expect(dialog).toContainText('all transactions');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Delete debt', exact: true }).click();
    await auditAccessibility(page);
    let lost = false;
    const requests: { body: unknown; key: string | undefined }[] = [];
    await page.route('**/plugins/debts/*/delete', async (route) => {
      requests.push({
        body: route.request().postDataJSON(),
        key: route.request().headers()['idempotency-key'],
      });
      if (!lost) {
        lost = true;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort('failed');
      } else await route.continue();
    });
    await dialog
      .getByRole('button', { name: 'Delete debt and all transactions', exact: true })
      .click();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    await expect(card).toHaveCount(0);
    await expect(
      page.getByRole('status').filter({ hasText: 'Debt and linked transactions deleted.' }),
    ).toBeVisible();
    await page.reload();
    await expect(card).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('flipping calendar months loads only the selected month and opens schedule management on demand', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en' });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    const requests: URLSearchParams[] = [];
    await page.route('**/api/v1/spaces/*/plugins/calendar?*', async (route) => {
      requests.push(new URL(route.request().url()).searchParams);
      await route.fulfill({
        json: { schedules: [], transfer_schedules: [], has_schedules: true, next_cursor: null },
      });
    });
    await page.goto('/?view=calendar&date=2026-08-12');
    const empty = page.getByText('No payments for this selection.');
    await expect(empty).toBeVisible();
    await expect
      .poll(() => requests.map((r) => r.get('view')).sort())
      .toEqual(['month', 'overdue']);
    await page.getByRole('button', { name: 'Next month', exact: true }).click();
    await expect
      .poll(() => requests.filter((r) => r.get('view') === 'month').map((r) => r.get('month')))
      .toEqual(['2026-08', '2026-09']);
    await expect(empty).toBeVisible();
    await page.getByText('Manage schedules', { exact: true }).click();
    await expect
      .poll(() => requests.map((r) => r.get('view')).sort())
      .toEqual(['management', 'month', 'month', 'overdue']);
    await page.getByRole('button', { name: 'Previous month', exact: true }).click();
    await expect(empty).toBeVisible();
    expect(requests).toHaveLength(4);
  } finally {
    await context.close();
  }
});

test('calendar keeps overdue loading visible and actions available after a month error', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en' });
  const page = await context.newPage();
  let releaseOverdue!: () => void;
  const overdueReady = new Promise<void>((resolve) => {
    releaseOverdue = resolve;
  });
  try {
    await page.goto('/');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    const date = '2020-01-01';
    const schedule = {
      id: randomUUID(),
      version: 1,
      mode: 'confirmation',
      frequency: 'once',
      archived: false,
      next_date: date,
      end_date: null,
      occurrences: [],
      transaction: {
        direction: 'expense',
        account_id: randomUUID(),
        category_id: randomUUID(),
        effective_date: date,
        amount: { asset_id: randomUUID(), quantity: '12.5' },
      },
      category_name: 'Synthetic overdue bill',
      account_name: 'Synthetic account',
      asset_code: 'EUR',
      decimal_places: 2,
    };
    const empty = { schedules: [], transfer_schedules: [], has_schedules: true, next_cursor: null };
    await page.route('**/api/v1/spaces/*/plugins/calendar?*', async (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('view') === 'month') {
        if (params.get('month') === '2026-09') {
          await route.fulfill({ status: 500, json: { code: 'unexpected_error' } });
        } else {
          await route.fulfill({ json: empty });
        }
        return;
      }
      if (params.get('view') === 'overdue') {
        if (!params.has('cursor')) {
          await route.fulfill({ json: { ...empty, schedules: [schedule], next_cursor: 'next' } });
          return;
        }
        await overdueReady;
        await route.fulfill({ json: empty });
        return;
      }
      await route.fulfill({ json: { ...empty, schedules: [schedule] } });
    });
    await page.goto('/?view=calendar&date=2026-08-12');
    await expect(page.getByText('No payments for this selection.')).toBeVisible();
    const loading = page.getByRole('status').filter({ hasText: 'Loading overdue payments…' });
    await expect.soft(loading).toBeVisible();
    releaseOverdue();
    await expect(page.getByRole('button', { name: 'Confirm payment', exact: true })).toBeEnabled();
    await expect(loading).toHaveCount(0);

    await page.getByRole('button', { name: 'Next month', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm payment', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Skip payment', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Confirm all (1)' })).toBeEnabled();
    await page.getByText('Manage schedules', { exact: true }).click();
    const management = page.locator('details', {
      has: page.getByText('Manage schedules', { exact: true }),
    });
    await expect(management.getByRole('button', { name: 'Edit schedule' })).toBeEnabled();
    await management.getByRole('button', { name: 'Stop schedule' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop schedule' });
    await expect(dialog.getByRole('button', { name: 'Stop schedule' })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    releaseOverdue();
    await context.close();
  }
});

test('calendar shows exact day totals and retries the same confirmation after a lost response', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    const date = new Date().toISOString().slice(0, 10);
    const id = randomUUID();
    const assetId = randomUUID();
    let posted = false;
    let releaseCalendar!: () => void;
    const calendarReady = new Promise<void>((resolve) => {
      releaseCalendar = resolve;
    });
    const keys: string[] = [];
    const schedule = {
      id,
      version: 1,
      mode: 'confirmation',
      frequency: 'once',
      archived: false,
      end_date: null,
      transaction: {
        direction: 'expense',
        account_id: randomUUID(),
        category_id: randomUUID(),
        effective_date: date,
        amount: { asset_id: assetId, quantity: '9007199254740993.1' },
        comment: 'Synthetic scheduled expense',
      },
      category_name: 'Synthetic calendar category',
      account_name: 'Synthetic calendar account',
      asset_code: 'EUR',
      decimal_places: 2,
    };
    await page.route('**/api/v1/spaces/*/plugins/calendar?*', async (route) => {
      await calendarReady;
      await route.fulfill({
        json: {
          schedules: [
            {
              ...schedule,
              next_date: posted ? null : date,
              occurrences: [
                {
                  effective_date: date,
                  status: posted ? 'posted' : 'planned',
                  journal_entry_id: posted ? id : null,
                },
              ],
            },
          ],
          transfer_schedules: [],
          next_cursor: null,
        },
      });
    });
    await page.route('**/api/v1/spaces/*/plugins/calendar/*/occurrences/*', async (route) => {
      expect(route.request().postDataJSON()).toEqual({ action: 'post', expected_version: 1 });
      keys.push(route.request().headers()['idempotency-key']!);
      posted = true;
      if (keys.length === 1) await route.abort('failed');
      else await route.fulfill({ json: { resource_id: id } });
    });
    await page.goto('/?view=calendar');
    await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Loading payments…' })).toBeVisible();
    releaseCalendar();
    await expect(
      page.getByText('9,007,199,254,740,993.10', { exact: false }).first(),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Confirm payment', exact: true }).first().click();
    await expect(
      page.getByRole('button', { name: 'Confirm payment', exact: true }).first(),
    ).toBeDisabled();
    await page.getByRole('button', { name: 'Retry payment update', exact: true }).click();
    await expect(page.getByText('Payment updated.', { exact: true })).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

test('calendar shows scheduled transfer accounts and exact amounts without counting the transfer as income or expense', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    const date = new Date().toISOString().slice(0, 10);
    const id = randomUUID();
    await page.route('**/api/v1/spaces/*/plugins/calendar?*', (route) =>
      route.fulfill({
        json: {
          next_cursor: null,
          schedules: [],
          transfer_schedules: [
            {
              id,
              version: 1,
              mode: 'confirmation',
              frequency: 'monthly',
              archived: false,
              end_date: null,
              next_date: date,
              transaction: {
                source_account_id: randomUUID(),
                destination_account_id: randomUUID(),
                source_amount: { asset_id: randomUUID(), quantity: '123.45' },
                destination_amount: { asset_id: randomUUID(), quantity: '134.56' },
                effective_date: date,
              },
              category_name: '',
              account_name: 'Synthetic source wallet',
              destination_account_name: 'Synthetic destination wallet',
              asset_code: 'EUR',
              decimal_places: 2,
              destination_asset_code: 'USD',
              destination_decimal_places: 2,
              occurrences: [{ effective_date: date, status: 'planned', journal_entry_id: null }],
            },
          ],
        },
      }),
    );
    await page.goto('/?view=calendar');
    const card = page
      .getByRole('listitem')
      .filter({ hasText: 'Synthetic destination wallet' })
      .first();
    await expect(card).toContainText('Synthetic source wallet');
    await expect(card).toContainText(/EUR\s*123\.45/);
    await expect(card).toContainText(/USD\s*134\.56/);
    const expenseSummary = page.getByText('No planned expenses', { exact: true }).locator('..');
    const incomeSummary = page.getByText('No planned income', { exact: true }).locator('..');
    await expect(expenseSummary).toBeVisible();
    await expect(incomeSummary).toBeVisible();
    await expect(expenseSummary).not.toContainText('123.45');
    await expect(incomeSummary).not.toContainText('134.56');
    await page.getByRole('button', { name: 'Schedule payment', exact: true }).click();
    await page.getByRole('button', { name: 'Transfer', exact: true }).click();
    await expect(
      page.getByRole('checkbox', { name: 'Future or recurring payment', exact: true }),
    ).toBeChecked();
    expect(
      await page
        .getByRole('checkbox', { name: 'Future or recurring payment', exact: true })
        .evaluate((checkbox) => {
          const form = checkbox.closest('form');
          const comment = form?.querySelector('textarea');
          return (
            !!comment &&
            !!(comment.compareDocumentPosition(checkbox) & Node.DOCUMENT_POSITION_FOLLOWING)
          );
        }),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

test('historical settings unlock rejected saves and retry uncertain writes with the same identity', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en' });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    let enabled = false;
    let preference: Partial<GetPreferences200> = {};
    await page.route('**/api/v1/preferences', async (route) => {
      if (route.request().method() === 'PUT') {
        enabled =
          (route.request().postDataJSON() as UpdatePreferencesBody).historical_rates === true;
      } else {
        const result = await route.fetch();
        preference = (await result.json()) as GetPreferences200;
      }
      await route.fulfill({
        json: { ...preference, ui_locale: 'en', historical_rates: enabled },
        headers: { etag: '"synthetic-history"' },
      });
    });
    const base = randomUUID(),
      quote = randomUUID();
    const asset = (id: string, code: string) => ({
      id,
      code,
      kind: 'fiat',
      decimal_places: 2,
      display_precision: 2,
      network: null,
      contract_address: null,
    });
    await page.route('**/api/v1/spaces/*/assets?*', (route) =>
      route.fulfill({
        json: { assets: [asset(base, 'USD'), asset(quote, 'EUR')], next_cursor: null },
      }),
    );
    let confirmed = false;
    let policyVersion = 1;
    let policyCalls = 0;
    await page.route('**/api/v1/spaces/*/price-observations?*', (route) =>
      route.fulfill(
        confirmed
          ? {
              status: 500,
              json: { code: 'unexpected_error', correlation_id: randomUUID(), errors: [] },
            }
          : { json: { observations: [], next_cursor: null } },
      ),
    );
    await page.route('**/api/v1/spaces/*/assets/*/historical-rate-policy', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          json: {
            asset_id: base,
            version: policyVersion,
            max_age_seconds: null,
            default_max_age_seconds: 604800,
          },
        });
        return;
      }
      policyCalls++;
      if (policyCalls === 1) {
        policyVersion = 2;
        await route.fulfill({
          status: 412,
          json: { code: 'precondition_failed', correlation_id: randomUUID(), errors: [] },
        });
      } else {
        expect(route.request().postDataJSON()).toEqual({
          expected_version: 2,
          max_age_seconds: 3600,
        });
        await route.fulfill({ json: { resource_id: base } });
      }
    });
    const saves: { url: string; key: string; body: Record<string, unknown> }[] = [];
    await page.route('**/api/v1/spaces/*/price-observations/*', async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as Record<string, unknown>;
      saves.push({ url: request.url(), key: request.headers()['idempotency-key']!, body });
      if (saves.length === 1)
        await route.fulfill({
          status: 422,
          json: { code: 'validation_failed', correlation_id: randomUUID(), errors: [] },
        });
      else if (saves.length === 2) await route.abort('failed');
      else {
        confirmed = true;
        await route.fulfill({
          json: { ...body, id: request.url().split('/').at(-1), rate_version: '1' },
        });
      }
    });
    await page.goto('/settings#features');
    await expect(page.getByText('Historical rates', { exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'Features', exact: true }).click();
    const historicalFeature = page.getByRole('checkbox', {
      name: 'Historical rates and date valuation',
    });
    await historicalFeature.click();
    await expect(historicalFeature).toBeChecked();
    await expect(historicalFeature).toBeEnabled();
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('link', { name: 'General', exact: true })
      .click();
    await page.getByText('Historical rates', { exact: true }).click();
    await selectSearchable(page, 'historical-base', base);
    await selectSearchable(page, 'historical-quote', quote);
    const input = page.getByLabel('1 USD = this amount in EUR', { exact: true });
    await input.fill('0.5');
    await page.getByLabel('Observed at (UTC)', { exact: true }).fill('2026-09-15T12:00');
    await page.getByRole('button', { name: 'Save rate', exact: true }).click();
    await expect(input).toBeEnabled();
    await input.fill('0.6');
    await page.getByRole('button', { name: 'Save rate', exact: true }).click();
    await expect(input).toBeDisabled();
    await page.getByRole('button', { name: 'Retry the same save', exact: true }).click();
    await expect(
      page.getByText('Rate saved permanently. To record a different rate, add a new entry.', {
        exact: true,
      }),
    ).toBeVisible();
    expect(saves).toHaveLength(3);
    expect(saves[2]).toEqual(saves[1]);
    expect(saves[1]?.key).not.toBe(saves[0]?.key);
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('');
    await page.locator('summary').filter({ hasText: 'Maximum age in seconds' }).click();
    const age = page.getByLabel('Maximum age in seconds (blank uses the default)', { exact: true });
    await age.fill('3600');
    await page.getByRole('button', { name: 'Save freshness limit', exact: true }).click();
    await expect(age).toBeEnabled();
    await expect(
      page.getByRole('button', { name: 'Save freshness limit', exact: true }),
    ).toBeEnabled();
    await page.getByRole('button', { name: 'Save freshness limit', exact: true }).click();
    await expect(page.getByText('Freshness limit saved.', { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

for (const included of [false, true])
  test(`same-currency transfer fee included=${included} confirms the exact debit and destination`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: 'en' });
    const page = await context.newPage();
    let originalFeePreference: boolean | undefined;
    try {
      await page.goto('/');
      await signIn(page);
      originalFeePreference = await page.evaluate(async () => {
        const response = await fetch('/api/v1/preferences');
        if (!response.ok) throw new Error('synthetic fee preference read failed');
        const preferences = (await response.json()) as { fx_fees?: boolean };
        return preferences.fx_fees ?? false;
      });
      await saveAccountLocale(page, 'en');
      const seed = await page.evaluate(async () => {
        const session = (await (await fetch('/api/v1/auth/session')).json()) as GetSession200;
        const space = ((await (await fetch('/api/v1/spaces')).json()) as ListSpaces200).spaces[0]!;
        const send = async (path: string, body: unknown) => {
          const response = await fetch(`/api/v1/spaces/${space.id}${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'X-Valtally-Csrf': session.csrf_token,
              'idempotency-key': crypto.randomUUID(),
            },
            body: JSON.stringify(body),
          });
          if (!response.ok) throw new Error('synthetic same-currency fee fixture failed');
          return response.json() as Promise<unknown>;
        };
        const createAccount = (name: string) =>
          send('/accounts', {
            name,
            account_type: 'bank',
            accounting_role: 'asset',
            asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
          }) as Promise<CreateAccountResult>;
        const source = await createAccount('Synthetic same-currency source');
        const destination = await createAccount('Synthetic same-currency destination');
        await send('/categories', { name: 'Synthetic same-currency fee', direction: 'expense' });
        return {
          spaceId: space.id,
          assetId: space.base_asset.id,
          sourceId: source.account_id,
          destinationId: destination.account_id,
        };
      });
      await page.goto('/settings#features');
      await page.getByRole('link', { name: 'Features', exact: true }).click();
      const preference = page.getByRole('checkbox', {
        name: 'Explicit transfer fees',
        exact: true,
      });
      await expect(preference).toBeEnabled();
      if (await preference.isChecked()) {
        await preference.click();
        await expect(preference).not.toBeChecked();
        await expect(preference).toBeEnabled();
      }
      await preference.click();
      await expect(preference).toBeChecked();
      await expect(preference).toBeEnabled();
      await page.goto('/?view=journal');
      await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
      const drawer = page.getByRole('dialog');
      await drawer.getByRole('button', { name: 'Transfer', exact: true }).click();
      await selectEntryAccount(drawer, 'entry-source', seed.sourceId);
      await selectEntryAccount(drawer, 'entry-destination', seed.destinationId);
      await expect(drawer.locator('[name=entry-received]')).toHaveCount(0);
      await drawer.locator('[name=entry-amount]').fill('100');
      await drawer.locator('summary').filter({ hasText: 'Transfer fee' }).click();
      await drawer.locator('[name=entry-fee]').fill('2');
      await chooseEntry(
        drawer.getByRole('combobox', { name: 'Fee expense category', exact: true }),
        { label: 'Synthetic same-currency fee' },
      );
      await drawer
        .getByRole('checkbox', { name: 'Fee included in the source amount', exact: true })
        .setChecked(included);
      const previewResponse = page.waitForResponse((response) =>
        response.url().endsWith(`/spaces/${seed.spaceId}/fee-transfers/preview`),
      );
      await drawer.getByRole('button', { name: 'Add', exact: true }).click();
      const response = await previewResponse;
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({
        kind: 'same_asset',
        execution_rate: null,
        source_exchange_quantity: included ? '98' : '100',
        source_debit_quantity: included ? '100' : '102',
        command: {
          source_amount: { asset_id: seed.assetId, quantity: '100' },
          destination_amount: { asset_id: seed.assetId, quantity: included ? '98' : '100' },
          fee: { quantity: '2', included_in_source: included },
        },
      });
      await expect(drawer.getByText('Amount transferred', { exact: true })).toBeVisible();
      await expect(drawer.getByText('Total source debit', { exact: true })).toBeVisible();
      await expect(drawer.getByText(/Execution rate:/)).toHaveCount(0);
      await drawer.getByRole('button', { name: 'Save transaction', exact: true }).click();
      await expect(
        drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
      ).toBeVisible();
      await page.goto(`/?locale=en&view=reports&account_id=${seed.sourceId}`);
      const feeRow = page.locator('[data-reports-page] [class*="operations"] > button');
      await expect(feeRow).toHaveCount(1);
      await expect(feeRow.getByText('Synthetic same-currency fee', { exact: true })).toBeVisible();
      await expect(feeRow.getByText(/ → /)).toContainText('Synthetic same-currency source');
      await expect(feeRow.getByText(/ → /)).toContainText('Synthetic same-currency destination');
    } finally {
      try {
        if (originalFeePreference !== undefined)
          await page.evaluate(async (enabled) => {
            const current = await fetch('/api/v1/preferences');
            const session = await fetch('/api/v1/auth/session');
            if (!current.ok || !session.ok) throw new Error('synthetic fee cleanup read failed');
            const preferences = (await current.json()) as { ui_locale: string | null };
            const identity = (await session.json()) as GetSession200;
            const response = await fetch('/api/v1/preferences', {
              method: 'PUT',
              headers: {
                'content-type': 'application/json',
                'X-Valtally-Csrf': identity.csrf_token,
                'if-match': current.headers.get('etag') ?? '',
              },
              body: JSON.stringify({ ui_locale: preferences.ui_locale, fx_fees: enabled }),
            });
            if (!response.ok) throw new Error('synthetic fee cleanup failed');
          }, originalFeePreference);
      } finally {
        await context.close();
      }
    }
  });

test('FX fee controls opt in, confirm exact totals and preserve hidden fees on edit and uncertain retries', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en' });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    const seed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as GetSession200;
      const space = ((await (await fetch('/api/v1/spaces')).json()) as ListSpaces200).spaces[0]!;
      const send = async (path: string, body: unknown): Promise<unknown> => {
        const response = await fetch(`/api/v1/spaces/${space.id}${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('synthetic fee fixture failed');
        return (await response.json()) as unknown;
      };
      const source = (await send('/accounts', {
        name: 'Synthetic fee source',
        account_type: 'bank',
        accounting_role: 'asset',
        asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
      })) as CreateAccountResult;
      const destination = (await send('/accounts', {
        name: 'Synthetic fee destination',
        account_type: 'bank',
        accounting_role: 'asset',
        asset_policy: {
          kind: 'single_asset',
          asset: {
            code: space.base_asset.code === 'CHF' ? 'EUR' : 'CHF',
            kind: 'fiat',
            decimal_places: 2,
            display_precision: 2,
            network: null,
            contract_address: null,
          },
        },
      })) as CreateAccountResult;
      await send('/categories', { name: 'Synthetic fee category', direction: 'expense' });
      const assetLabels = await Promise.all(
        [source.account_id, destination.account_id].map(async (id) => {
          const response = await fetch(`/api/v1/spaces/${space.id}/accounts/${id}`);
          if (!response.ok) throw new Error('synthetic fee account read failed');
          const asset = ((await response.json()) as Account).asset_policy.asset;
          return asset.short_designation ?? asset.display_name ?? asset.code;
        }),
      );
      return {
        spaceId: space.id,
        sourceId: source.account_id,
        destinationId: destination.account_id,
        sourceLabel: assetLabels[0]!,
        destinationLabel: assetLabels[1]!,
      };
    });
    await page.goto('/settings#features');
    await page.getByRole('link', { name: 'Features', exact: true }).click();
    const preference = page.getByRole('checkbox', {
      name: 'Explicit transfer fees',
      exact: true,
    });
    await expect(preference).not.toBeChecked();
    await preference.click();
    await expect(preference).toBeChecked();
    await expect(preference).toBeEnabled();
    await page.goto('/?view=journal');
    await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('button', { name: 'Transfer', exact: true }).click();
    await selectEntryAccount(drawer, 'entry-source', seed.sourceId);
    await selectEntryAccount(drawer, 'entry-destination', seed.destinationId);
    await drawer.locator('[name=entry-amount]').fill('100');
    await drawer.locator('[name=entry-received]').fill('92');
    await drawer.locator('summary').filter({ hasText: 'Transfer fee' }).click();
    await drawer.locator('[name=entry-fee]').fill('2');
    await chooseEntry(drawer.getByRole('combobox', { name: 'Fee expense category', exact: true }), {
      label: 'Synthetic fee category',
    });
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic explicit FX fee');
    const attempts: { key: string; body: unknown }[] = [];
    await page.route(`**/spaces/${seed.spaceId}/fee-transfers/commit`, async (route) => {
      attempts.push({
        key: route.request().headers()['idempotency-key']!,
        body: route.request().postDataJSON(),
      });
      const response = await route.fetch();
      if (attempts.length === 1) await route.abort('failed');
      else await route.fulfill({ response });
    });
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    expect(attempts).toHaveLength(0);
    await expect(drawer.getByText('Total source debit', { exact: true })).toBeVisible();
    await expect(drawer.getByText('Synthetic fee category', { exact: true }).last()).toBeVisible();
    await expect(drawer.getByText(/Execution rate: 23 \/ 25/)).toBeVisible();
    await drawer.getByRole('button', { name: 'Save transaction', exact: true }).click();
    await expect(drawer.locator('[name=entry-fee]')).toBeDisabled();
    await drawer.getByRole('button', { name: 'Retry same save', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    // Empty optional fee keeps the existing one-click, legacy-route creation flow.
    await expect(drawer.locator('[name=entry-fee]')).toHaveJSProperty('required', false);
    await expect(drawer.locator('[name=entry-fee]')).toHaveValue('');
    let noFeeCommits = 0;
    await page.route(`**/spaces/${seed.spaceId}/transfers/commit`, async (route) => {
      noFeeCommits++;
      expect((route.request().postDataJSON() as CommitTransferBody).command).not.toHaveProperty(
        'fee',
      );
      await route.continue();
    });
    await drawer.locator('[name=entry-amount]').fill('10');
    await drawer.locator('[name=entry-received]').fill('9');
    await drawer.getByLabel('Comment', { exact: true }).fill('Synthetic FX without fee');
    await drawer.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(
      drawer.getByText('Transaction added. Edit the fields to add another.', { exact: true }),
    ).toBeVisible();
    expect(noFeeCommits).toBe(1);
    await drawer.getByRole('button', { name: 'Close', exact: true }).click();
    await page.goto('/settings#features');
    await page.getByRole('link', { name: 'Features', exact: true }).click();
    await preference.click();
    await expect(preference).not.toBeChecked();
    await expect(preference).toBeEnabled();
    await page.goto('/?view=journal');
    await page.getByLabel('Search history', { exact: true }).fill('Synthetic explicit FX fee');
    await page.locator('[data-journal-operation] button[aria-describedby]').first().click();
    await expect(drawer.getByText('Synthetic fee category', { exact: true })).toBeVisible();
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await expect(drawer.locator('[name=entry-fee]')).toHaveCount(0);
    await expect(drawer.locator('[name=entry-amount]')).toHaveValue('100');
    await expect(drawer.getByRole('button', { name: 'Expense', exact: true })).toBeDisabled();
    await page.route(`**/spaces/${seed.spaceId}/journal/corrections/preview`, async (route) => {
      const body = route.request().postDataJSON() as Extract<
        PreviewJournalCorrectionBody,
        { transfer: unknown }
      >;
      expect(body.transfer).not.toHaveProperty('fee');
      expect(body.transfer.source_amount.quantity).toBe('100');
      await route.continue();
    });
    await drawer
      .getByLabel('Comment', { exact: true })
      .fill('Synthetic explicit FX fee hidden fee edit');
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer).not.toBeVisible();
    await page.unroute(`**/spaces/${seed.spaceId}/journal/corrections/preview`);
    const hiddenFee = await page.evaluate(async (spaceId) => {
      const journal = (await (
        await fetch(`/api/v1/spaces/${spaceId}/journal?search=Synthetic%20explicit%20FX%20fee`)
      ).json()) as ListJournal200;
      return journal.operations[0]?.fee;
    }, seed.spaceId);
    expect(hiddenFee).toMatchObject({ quantity: '2' });
    await page.goto('/settings#features');
    await page.getByRole('link', { name: 'Features', exact: true }).click();
    await preference.click();
    await expect(preference).toBeChecked();
    await expect(preference).toBeEnabled();
    await page.goto('/?view=journal');
    await page.getByLabel('Search history', { exact: true }).fill('Synthetic explicit FX fee');
    await page.locator('[data-journal-operation] button[aria-describedby]').first().click();
    await expect(drawer.getByRole('heading', { name: 'Edit entry', exact: true })).toBeVisible();
    await drawer.locator('[name=entry-fee]').fill('');
    let removals = 0;
    await page.route(`**/spaces/${seed.spaceId}/journal/corrections/preview`, async (route) => {
      expect(
        (
          route.request().postDataJSON() as Extract<
            PreviewJournalCorrectionBody,
            { transfer: unknown }
          >
        ).transfer.fee,
      ).toBeNull();
      removals++;
      await route.continue();
    });
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(drawer).not.toBeVisible();
    expect(removals).toBe(1);
    await page.unroute(`**/spaces/${seed.spaceId}/journal/corrections/preview`);
    // A later no-fee revision can change currencies; restoring the original must
    // display the selected snapshot's source/destination, not today's revision.
    await page.evaluate(async (seed) => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as GetSession200;
      const root = `/api/v1/spaces/${seed.spaceId}`;
      const current = (
        (await (
          await fetch(`${root}/journal?search=Synthetic%20explicit%20FX%20fee`)
        ).json()) as ListJournal200
      ).operations[0];
      if (!current) throw new Error('synthetic fee operation missing');
      const source = current.legs.find((leg) => !leg.quantity.startsWith('-'));
      const destination = current.legs.find((leg) => leg.quantity.startsWith('-'));
      if (!source || !destination) throw new Error('synthetic transfer legs missing');
      const command: PreviewJournalCorrectionBody = {
        entry_id: current.id,
        expected_revision_id: current.revision_id,
        action: 'edit',
        transfer: {
          source_account_id: source.account_id,
          destination_account_id: destination.account_id,
          source_amount: { asset_id: source.asset.id, quantity: '92' },
          destination_amount: { asset_id: destination.asset.id, quantity: '100' },
          effective_date: current.effective_date,
        },
      };
      const send = async (path: string, body: unknown): Promise<unknown> => {
        const response = await fetch(`${root}${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('synthetic fee restore fixture failed');
        return (await response.json()) as unknown;
      };
      const preview = (await send(
        '/journal/corrections/preview',
        command,
      )) as PreviewJournalCorrection200;
      await send('/journal/corrections/commit', { command, receipt: preview.receipt });
    }, seed);
    await page.reload();
    await page.getByLabel('Search history', { exact: true }).fill('Synthetic explicit FX fee');
    await page.locator('[data-journal-operation] button[aria-describedby]').first().click();
    await drawer.getByRole('button', { name: 'Transaction details', exact: true }).click();
    await drawer
      .getByRole('button', { name: 'Restore this revision…', exact: true })
      .last()
      .click();
    await expect(
      drawer.getByText(`Execution rate: 23 / 25 ${seed.destinationLabel} per ${seed.sourceLabel}`, {
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test('mobile navigation stays in one row and settings preserve drafts across sections', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.route('**/api/v1/plugins', async (route) => {
      const response = await route.fetch();
      const data = (await response.json()) as ListAccountPlugins200;
      await route.fulfill({
        response,
        json: {
          ...data,
          plugins: data.plugins.map((plugin) => ({
            ...plugin,
            enabled: plugin.available,
          })),
        },
      });
    });
    await page.goto('/settings?locale=en');
    const navigation = page.getByRole('navigation', { name: 'Workspace navigation' });
    const settingsLink = navigation.getByRole('link', { name: 'Settings', exact: true });
    const more = navigation.locator('details');
    const moreToggle = more.locator(':scope > summary');
    await expect(moreToggle).toBeVisible();
    const geometry = await navigation.evaluate((element) => {
      const items = [
        ...element.querySelectorAll(':scope > a, :scope > button, :scope > details > summary'),
      ].map((item) => item.getBoundingClientRect());
      return {
        tops: items.map((rect) => rect.top),
        height: element.clientHeight,
        width: element.clientWidth,
        contentWidth: element.scrollWidth,
      };
    });
    expect(Math.max(...geometry.tops) - Math.min(...geometry.tops)).toBeLessThan(2);
    expect(geometry.contentWidth).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.height).toBeLessThan(90);
    await moreToggle.click();
    await expect(settingsLink).toBeInViewport();
    await expect(settingsLink).toHaveAttribute('aria-current', 'page');
    await page.keyboard.press('Escape');
    await expect(settingsLink).toBeHidden();
    await expect(moreToggle).toBeFocused();
    const expectPinnedNavigation = async () => {
      await expect
        .poll(() =>
          navigation.evaluate((element) => ({
            bottom: Math.round(element.getBoundingClientRect().bottom),
            viewport: window.innerHeight,
            pageScroll: window.scrollY,
          })),
        )
        .toEqual({
          bottom: page.viewportSize()!.height,
          viewport: page.viewportSize()!.height,
          pageScroll: 0,
        });
    };
    await navigation.evaluate((element) => {
      element.closest('main')!.lastElementChild!.scrollTop = 300;
    });
    await expectPinnedNavigation();
    await page.setViewportSize({ width: 390, height: 700 });
    await expectPinnedNavigation();
    await page.setViewportSize({ width: 390, height: 844 });
    await expectPinnedNavigation();
    // Browser chrome can change the visible viewport without resizing the layout viewport.
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      let height = viewport.height;
      let offsetTop = viewport.offsetTop;
      Object.defineProperties(viewport, {
        height: { configurable: true, get: () => height },
        offsetTop: { configurable: true, get: () => offsetTop },
      });
      viewport.addEventListener('test-bounds', (event) => {
        const bounds = (event as CustomEvent).detail as {
          height: number;
          offsetTop: number;
          event: string;
        };
        height = bounds.height;
        offsetTop = bounds.offsetTop;
        viewport.dispatchEvent(new Event(bounds.event));
      });
    });
    for (const bounds of [
      { height: 700, offsetTop: 0, event: 'resize' },
      { height: 700, offsetTop: 40, event: 'scroll' },
      { height: 844, offsetTop: 0, event: 'resize' },
      { height: 660, offsetTop: 40, event: 'resize' },
    ]) {
      await page.evaluate((detail) => {
        window.visualViewport!.dispatchEvent(new CustomEvent('test-bounds', { detail }));
      }, bounds);
      await expect
        .poll(() => navigation.evaluate((element) => element.getBoundingClientRect().bottom))
        .toBeCloseTo(bounds.height + bounds.offsetTop, 0);
    }
    await page.evaluate(() => {
      Reflect.deleteProperty(window.visualViewport!, 'height');
      Reflect.deleteProperty(window.visualViewport!, 'offsetTop');
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expectPinnedNavigation();
    const sections = page.getByRole('navigation', { name: 'Settings sections' });
    await expect(page.locator('[data-preferences]')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Appearance', exact: true })).toBeVisible();
    await revealSections(sections);
    await sections.getByRole('link', { name: 'Access & account', exact: true }).click();
    await expect(page.locator('button[name="sign-out"]')).toBeVisible();
    await revealSections(sections);
    await sections.getByRole('link', { name: 'General', exact: true }).click();
    const timezone = page.getByRole('combobox', { name: 'Timezone', exact: true });
    await timezone.selectOption('UTC');
    await revealSections(sections);
    await sections.getByRole('link', { name: 'Features', exact: true }).click();
    await expect(page.locator('form[name="space-settings"]')).toBeHidden();
    await expect(
      page.getByRole('checkbox', { name: 'Transaction itemization', exact: true }),
    ).toBeVisible();
    await revealSections(sections);
    await sections.getByRole('link', { name: 'AI & API', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Personal access tokens' })).toBeVisible();
    await page.goBack();
    await expect(sections.locator('summary')).toContainText('Features');
    await revealSections(sections);
    await expect(sections.getByRole('link', { name: 'Features', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await revealSections(sections);
    await sections.getByRole('link', { name: 'General', exact: true }).click();
    await expect(timezone).toHaveValue('UTC');
    await page.goto('/settings#plugins');
    await expect(page.locator('#plugins')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Personal access tokens' })).toBeHidden();
    await expectPinnedNavigation();
    await expect(page.locator('html')).toHaveJSProperty(
      'scrollWidth',
      await page.locator('html').evaluate((element) => element.clientWidth),
    );
  } finally {
    await context.close();
  }
});

test('primary pages keep the same heading and content geometry while switching sections', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.route('**/api/v1/plugins', async (route) => {
      const response = await route.fetch();
      const data = (await response.json()) as ListAccountPlugins200;
      await route.fulfill({
        response,
        json: {
          ...data,
          plugins: data.plugins.map((plugin) => ({ ...plugin, enabled: plugin.available })),
        },
      });
    });
    for (const width of [1920, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const mode of ['light', 'dark']) {
        await page.evaluate(
          (value) => localStorage.setItem('valtally.appearance.mode', value),
          mode,
        );
        await page.goto('/settings?locale=en');
        const geometry = async () => {
          await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
          return page.locator('[data-page-heading] h1').evaluate((heading) => {
            const title = heading.getBoundingClientRect();
            const body = document.querySelector('[data-workspace-body]')!.getBoundingClientRect();
            const style = getComputedStyle(heading);
            return {
              x: title.x,
              y: title.y,
              bodyX: body.x,
              width: body.width,
              fontSize: style.fontSize,
              lineHeight: style.lineHeight,
              fontWeight: style.fontWeight,
            };
          });
        };
        await expect(page.locator('[data-page-heading] h1')).toHaveText('Settings');
        const baseline = await geometry();
        const navigation = page.getByRole('navigation', {
          name: 'Workspace navigation',
          exact: true,
        });
        for (const section of [
          'Home',
          'Journal',
          'Accounts',
          'Debts',
          'Calendar',
          'Budgets',
          'Reports',
        ]) {
          const destination = navigation.getByRole(section === 'Home' ? 'link' : 'button', {
            name: section,
            exact: true,
          });
          if (!(await destination.isVisible()))
            await navigation.locator('details > summary').click();
          await destination.click();
          await expect(page.locator('[data-page-heading] h1')).toHaveText(
            section === 'Home'
              ? 'Overview'
              : section === 'Accounts'
                ? 'Accounts & wallets'
                : section,
          );
          expect(await geometry()).toEqual(baseline);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
            ),
          ).toBe(false);
          await page.locator('[data-workspace-scroll]').evaluate((container) => {
            container.scrollTop = 300;
            window.scrollTo({ top: 300 });
          });
        }
        await page.getByRole('button', { name: 'Accounts', exact: true }).first().click();
        await openCategories(page);
        await expect(page.locator('[data-page-heading] h1')).toHaveText('Categories & tags');
        expect(await geometry()).toEqual(baseline);
      }
    }
  } finally {
    await context.close();
  }
});

test('sidebar styling and geometry stay stable and debt filters do not overlap', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.route('**/api/v1/plugins', async (route) => {
      const response = await route.fetch();
      const data = (await response.json()) as ListAccountPlugins200;
      await route.fulfill({
        response,
        json: {
          ...data,
          plugins: data.plugins.map((plugin) => ({
            ...plugin,
            enabled: plugin.available,
          })),
        },
      });
    });
    await page.goto('/settings?locale=en');
    const navigation = page.getByRole('navigation', { name: 'Workspace navigation', exact: true });
    const geometry = () =>
      navigation.locator('a, button').evaluateAll((items) =>
        items.map((item) => {
          const rect = item.getBoundingClientRect();
          return { y: rect.y, height: rect.height };
        }),
      );
    await expect(navigation.getByRole('link', { name: 'Home', exact: true })).toBeVisible();
    const settingsGeometry = await geometry();
    const activeColor = () =>
      navigation.locator('[aria-current="page"]').evaluate((item) => getComputedStyle(item).color);
    const settingsColor = await activeColor();
    const normalColor = await navigation
      .getByRole('link', { name: 'Home', exact: true })
      .evaluate((item) => getComputedStyle(item).color);
    expect(normalColor).not.toBe(settingsColor);
    const brand = page.getByRole('link', { name: 'Valtally', exact: true });
    const brandColor = await brand.evaluate((element) => getComputedStyle(element).color);
    await navigation.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(navigation.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(await geometry()).toEqual(settingsGeometry);
    expect(await activeColor()).toBe(settingsColor);
    expect(await brand.evaluate((element) => getComputedStyle(element).color)).toBe(brandColor);
    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    await navigation.getByRole('button', { name: 'Debts', exact: true }).click();
    const fields = page.locator('label').filter({ has: page.locator('select') });
    await expect(fields.nth(1)).toBeVisible();
    const bounds = await fields.evaluateAll((items) =>
      items.map((item) => {
        const rect = item.getBoundingClientRect();
        return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom };
      }),
    );
    expect(bounds.length).toBeGreaterThanOrEqual(2);
    expect(bounds[0]!.right <= bounds[1]!.x || bounds[0]!.bottom <= bounds[1]!.y).toBe(true);
    await navigation.getByRole('button', { name: 'Calendar', exact: true }).click();
    const month = await page.getByLabel('Month', { exact: true }).boundingBox();
    const previous = await page
      .getByRole('button', { name: 'Previous month', exact: true })
      .boundingBox();
    expect(
      Math.abs(month!.y + month!.height / 2 - previous!.y - previous!.height / 2),
    ).toBeLessThan(2);
    await navigation.getByRole('button', { name: 'Budgets', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Manage categories', exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('category tree adds a fourth level in its branch and preserves expansion', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en', viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    const rootName = `Synthetic tree ${randomUUID().slice(0, 8)}`;
    await page.evaluate(async (name) => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as GetSession200;
      const space = ((await (await fetch('/api/v1/spaces')).json()) as ListSpaces200).spaces[0]!;
      let parent: string | null = null;
      for (const label of [name, 'Synthetic branch', 'Synthetic group']) {
        const response: globalThis.Response = await fetch(`/api/v1/spaces/${space.id}/categories`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Valtally-Csrf': session.csrf_token,
            'idempotency-key': crypto.randomUUID(),
          },
          body: JSON.stringify({ name: label, direction: 'expense', parent_id: parent }),
        });
        if (response.status !== 201) throw new Error('synthetic category tree fixture');
        parent = ((await response.json()) as Category).id;
      }
    }, rootName);
    await page.getByRole('button', { name: 'Accounts', exact: true }).first().click();
    await openCategories(page);
    const rootToggle = page.getByRole('button', { name: `Expand ${rootName}`, exact: true });
    await expect
      .poll(
        async () =>
          (await rootToggle.count()) +
          (await page.getByRole('button', { name: 'Show more categories', exact: true }).count()),
      )
      .toBeGreaterThan(0);
    while (!(await rootToggle.count())) {
      const more = page.getByRole('button', { name: 'Show more categories', exact: true });
      await expect(more).toBeEnabled();
      const before = await page.locator('[data-management-page] li').count();
      await more.click();
      await expect
        .poll(() => page.locator('[data-management-page] li').count())
        .toBeGreaterThan(before);
    }
    await rootToggle.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Expand Synthetic branch', exact: true }).click();
    const group = page
      .locator('li')
      .filter({ has: page.locator('bdi', { hasText: /^Synthetic group$/ }) })
      .last();
    await group
      .getByRole('button', { name: 'Add subcategory Synthetic group', exact: true })
      .click();
    await expect(page.getByRole('combobox', { name: 'Parent category', exact: true })).toHaveValue(
      `${rootName} › Synthetic branch › Synthetic group`,
    );
    await page.getByLabel('Category name', { exact: true }).fill('Synthetic leaf');
    await page.getByRole('button', { name: 'Create category', exact: true }).click();
    const leaf = page
      .locator('li')
      .filter({ has: page.locator('bdi', { hasText: /^Synthetic leaf$/ }) })
      .last();
    await expect(leaf).toBeVisible();
    await expect(leaf.getByRole('button', { name: /^Add subcategory(?: |$)/ })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: `Collapse ${rootName}`, exact: true }),
    ).toBeVisible();
    await auditAccessibility(page);
    await expectNothingClipped(page);
    await page.getByRole('button', { name: `Collapse ${rootName}`, exact: true }).click();
    await expect(leaf).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('category management combines direction, search and archive while tags ignore direction', async ({
  page,
}) => {
  await page.goto('/login?locale=en');
  await signIn(page);
  await saveAccountLocale(page, 'en');
  const prefix = `Synthetic filter ${randomUUID().slice(0, 8)}`;
  await page.evaluate(async (name) => {
    const session = (await (await fetch('/api/v1/auth/session')).json()) as GetSession200;
    const space = ((await (await fetch('/api/v1/spaces')).json()) as ListSpaces200).spaces[0]!;
    for (const direction of ['expense', 'income']) {
      const response = await fetch(`/api/v1/spaces/${space.id}/categories`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Valtally-Csrf': session.csrf_token,
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({ name: `${name} ${direction}`, direction }),
      });
      if (response.status !== 201) throw new Error('synthetic category filter fixture');
    }
  }, prefix);
  await page.getByRole('button', { name: 'Accounts', exact: true }).first().click();
  await page
    .getByRole('navigation', { name: 'Manage your finances' })
    .getByRole('button', { name: 'Categories & tags', exact: true })
    .click();
  const management = page.locator('[data-management-page]');
  const types = management.getByRole('group', { name: 'Category type', exact: true });
  await management
    .getByRole('searchbox', { name: 'Find a category or tag', exact: true })
    .fill(prefix);
  await expect(management.getByText(`${prefix} expense`, { exact: true })).toBeVisible();
  await expect(management.getByText(`${prefix} income`, { exact: true })).toBeVisible();
  await types.getByRole('button', { name: 'Income', exact: true }).click();
  await expect(management.getByText(`${prefix} expense`, { exact: true })).toHaveCount(0);
  await expect(management.getByText(`${prefix} income`, { exact: true })).toBeVisible();
  await management.getByRole('button', { name: 'Edit', exact: true }).click();
  await management.getByLabel('Archived', { exact: true }).check();
  await management.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(management.getByText(`${prefix} income`, { exact: true })).toHaveCount(0);
  await management.getByRole('combobox', { name: 'Status', exact: true }).selectOption('archived');
  await expect(management.getByText(`${prefix} income`, { exact: true })).toBeVisible();
  await types.getByRole('button', { name: 'Expenses', exact: true }).click();
  await expect(management.getByText(`${prefix} income`, { exact: true })).toHaveCount(0);
  await types.getByRole('button', { name: 'All', exact: true }).click();
  await expect(management.getByText(`${prefix} income`, { exact: true })).toBeVisible();
  await management
    .getByRole('group', { name: 'Collection', exact: true })
    .getByRole('button', { name: 'Tags', exact: true })
    .click();
  await expect(types).toHaveCount(0);
  await auditAccessibility(page);
  await expectNothingClipped(page);
});

test('mirrors report presentations and drills into the comparison period with filters collapsed', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en' });
  const page = await context.newPage();
  const expenseId = randomUUID(),
    incomeId = randomUUID();
  const analysisPath = /\/api\/v1\/spaces\/[^/]+\/report-analysis(?:\?|$)/;
  let emptyCurrent = false;
  try {
    await page.goto('/login');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    await page.route(analysisPath, async (route) => {
      const response = await route.fetch();
      const base =
        (await response.json()) as import('../../src/api/generated/valtally.js').GetReportAnalysis200;
      const period = (date: string, income: string, expense: string, net: string) => ({
        totals: { income, expense, net },
        categories: [
          { id: expenseId, name: 'Synthetic comparison food', income: '0', expense },
          { id: incomeId, name: 'Synthetic comparison salary', income, expense: '0' },
        ],
        days: [{ date, income, expense }],
        months: [{ month: date.slice(0, 7), income, expense }],
        category_months: [
          { category_id: expenseId, month: date.slice(0, 7), income: '0', expense },
          { category_id: incomeId, month: date.slice(0, 7), income, expense: '0' },
        ],
        unvalued_assets: [],
      });
      const query = new URL(route.request().url()).searchParams;
      const current = emptyCurrent
        ? {
            totals: { income: '0', expense: '0', net: '0' },
            categories: [],
            days: [],
            months: [],
            category_months: [],
            unvalued_assets: [],
          }
        : period('2026-01-10', '30', '10', '20');
      await route.fulfill({
        response,
        json: {
          ...base,
          ...current,
          ...(query.has('compare_from')
            ? {
                comparison: {
                  ...period('2025-12-25', '100', '40', '60'),
                  from: query.get('compare_from'),
                  to: query.get('compare_to'),
                },
              }
            : {}),
        },
      });
    });
    await page.goto('/?view=reports');
    const report = page.locator('[data-reports-page]');
    const filters = report.getByRole('button', { name: /^Filters/ });
    await expect(filters).toHaveAttribute('aria-expanded', 'false');
    await expect(report.getByLabel('Compare with', { exact: true })).toBeHidden();
    await expect(report.getByText(/Any selected value matches/)).toHaveCount(0);
    await report.getByLabel('Reporting period', { exact: true }).selectOption('custom');
    await report.getByLabel('From date', { exact: true }).fill('05/01/2026');
    await report.getByLabel('To date', { exact: true }).fill('15/01/2026');
    await report.getByLabel('Compare with', { exact: true }).selectOption('custom');
    await report.getByLabel('Comparison from', { exact: true }).fill('23/12/2025');
    await report.getByLabel('Comparison to', { exact: true }).fill('27/12/2025');
    await filters.click();
    const current = report.getByRole('region', { name: 'Selected period', exact: true });
    const previous = report.getByRole('region', { name: 'Comparison period', exact: true });
    await expect(current.locator('svg[aria-label="Spending"]')).toBeVisible();
    await expect(previous.locator('svg[aria-label="Spending"]')).toBeVisible();
    await expect(current.locator('[data-metric="expense"]')).toContainText('10');
    await expect(previous.locator('[data-metric="expense"]')).toContainText('40');
    await expect(report.getByRole('table', { name: 'What changed', exact: true })).toBeHidden();
    await report.getByRole('button', { name: 'Over time', exact: true }).click();
    await expect(current.getByRole('button', { name: /Jan 2026.*10/ })).toBeVisible();
    const previousBar = previous.getByRole('button', { name: /Dec 2025.*40/ });
    await expect(previousBar).toBeVisible();
    const drilldown = () =>
      page.waitForRequest((request) => {
        const url = new URL(request.url());
        return (
          url.pathname.endsWith('/journal') &&
          url.searchParams.get('report_flows') === 'true' &&
          url.searchParams.get('from') === '2025-12-23' &&
          url.searchParams.get('to') === '2025-12-27'
        );
      });
    const trendRequest = drilldown();
    await previousBar.click();
    await trendRequest;
    await report.getByLabel('Display', { exact: true }).selectOption('table');
    await expect(current.getByRole('table', { name: 'Period totals', exact: true })).toContainText(
      'Jan 2026',
    );
    await expect(previous.getByRole('table', { name: 'Period totals', exact: true })).toContainText(
      'Dec 2025',
    );
    await report.getByLabel('Display', { exact: true }).selectOption('matrix');
    const previousMatrix = previous.getByRole('table', {
      name: 'Categories by month',
      exact: true,
    });
    await expect(previousMatrix).toContainText('Dec 2025');
    await expect(previousMatrix).not.toContainText('Jan 2026');
    const matrixRequest = drilldown();
    await previousMatrix.locator('tbody td button').first().click();
    expect(new URL((await matrixRequest).url()).searchParams.get('category_id')).toBe(expenseId);
    await expect(previousMatrix.locator('tbody td button').first()).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(current.getByRole('table').locator('tbody td button').first()).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await report.getByRole('button', { name: 'Cash flow', exact: true }).click();
    await report.getByLabel('Display', { exact: true }).selectOption('chart');
    await report.getByRole('button', { name: 'Flow diagram', exact: true }).click();
    await expect(current.getByRole('region', { name: 'Cash flow', exact: true })).toBeVisible();
    await expect(previous.getByRole('region', { name: 'Cash flow', exact: true })).toBeVisible();
    await expect(previous.locator('[data-metric="net"]')).toContainText('60');
    emptyCurrent = true;
    await filters.click();
    await report.getByLabel('From date', { exact: true }).fill('06/01/2026');
    await expect(current.getByRole('region', { name: 'Cash flow', exact: true })).toHaveCount(0);
    await expect(previous.getByRole('region', { name: 'Cash flow', exact: true })).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Workspace navigation', exact: true })
      .getByRole('button', { name: 'Journal', exact: true })
      .click();
    await page
      .getByRole('navigation', { name: 'Workspace navigation', exact: true })
      .getByRole('button', { name: 'Reports', exact: true })
      .click();
    await expect(filters).toHaveAttribute('aria-expanded', 'false');
    await expect(previous).toBeVisible();
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
});

test('complete report settings survive reload and reapply with custom comparison', async ({
  browser,
}) => {
  const context = await browser.newContext({ locale: 'en' });
  const page = await context.newPage();
  try {
    await page.goto('/login');
    await signIn(page);
    await saveAccountLocale(page, 'en');
    await page.goto('/?view=reports');
    const report = page.locator('[data-reports-page]');
    await report.getByLabel('Reporting period', { exact: true }).selectOption('custom');
    await report.getByLabel('From date', { exact: true }).fill('01/01/2026');
    await report.getByLabel('To date', { exact: true }).fill('31/01/2026');
    await report.getByRole('button', { name: /^Filters/ }).click();
    await expect(report.getByLabel('From date', { exact: true })).toBeHidden();
    await report.getByRole('button', { name: /^Filters/ }).click();
    await expect(report.getByLabel('From date', { exact: true })).toHaveValue('01/01/2026');
    await expect(report.getByLabel('To date', { exact: true })).toHaveValue('31/01/2026');
    await report.getByRole('button', { name: 'Income', exact: true }).click();
    const showAllCategories = report.getByRole('checkbox', { name: 'Show all categories' });
    await showAllCategories.check();
    await report.getByLabel('Display', { exact: true }).selectOption('matrix');
    await expect(showAllCategories).toHaveCount(0);
    await report.getByLabel('Compare with', { exact: true }).selectOption('custom');
    await report.getByLabel('Comparison from', { exact: true }).fill('01/01/2025');
    await report.getByLabel('Comparison to', { exact: true }).fill('31/01/2025');
    await report.getByLabel('Compare through today for the current period').uncheck();
    await report.getByLabel('Sort categories', { exact: true }).selectOption('name');
    await report.getByLabel('Find a category in this report', { exact: true }).fill('Synthetic');
    const name = `Synthetic preset ${randomUUID().slice(0, 8)}`;
    await report.getByRole('button', { name: 'Save report', exact: true }).click();
    await report.getByLabel('Report name', { exact: true }).fill(name);
    await report.locator('form').getByRole('button', { name: 'Save report', exact: true }).click();
    await expect(report.getByText('Report saved.', { exact: true })).toBeVisible();
    await page.reload();
    const presets = report.locator('[data-searchable-select="report-presets"]');
    await selectPicker(presets, name);
    await expect(report.getByLabel('From date', { exact: true })).toHaveValue('01/01/2026');
    await expect(report.getByLabel('Display', { exact: true })).toHaveValue('matrix');
    await expect(report.getByRole('button', { name: 'Income', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(report.getByLabel('Compare with', { exact: true })).toHaveValue('custom');
    await expect(report.getByLabel('Comparison from', { exact: true })).toHaveValue('01/01/2025');
    await expect(report.getByLabel('Comparison to', { exact: true })).toHaveValue('31/01/2025');
    await expect(
      report.getByLabel('Compare through today for the current period'),
    ).not.toBeChecked();
    await expect(report.getByLabel('Sort categories', { exact: true })).toHaveValue('name');
    await expect(report.getByLabel('Find a category in this report', { exact: true })).toHaveValue(
      'Synthetic',
    );
    const disclosure = report.getByRole('button', { name: /^Filters/ });
    if ((await disclosure.getAttribute('aria-expanded')) !== 'true') await disclosure.click();
    await report.getByLabel('Display', { exact: true }).selectOption('chart');
    await expect(showAllCategories).toBeChecked();
    await selectPicker(presets, name);
    await report.getByLabel('From date', { exact: true }).fill('02/01/2026');
    await expect(presets.getByRole('combobox')).toHaveAttribute('data-selected-id', '');
    await selectPicker(presets, name);
    await expect(report.getByLabel('From date', { exact: true })).toHaveValue('01/01/2026');
    await report.getByRole('button', { name: 'Delete saved report', exact: true }).click();
    await expect(report.getByText('Report deleted.', { exact: true })).toBeVisible();
    await presets.getByRole('combobox').click();
    await expect(presets.locator('[data-option-id]').filter({ hasText: name })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('persists appearance through the preference API and reads external changes on reload', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await openPreferences(page);
    const mode = page.locator('select[data-appearance-mode]');
    await expect(mode).toBeEnabled();
    const previous = await mode.inputValue();
    const selected = previous === 'dark' ? 'light' : 'dark';
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/preferences') && response.request().method() === 'PUT',
    );
    await mode.selectOption(selected);
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ appearance: { mode: selected } });
    await expect(page.locator('html')).toHaveAttribute('data-appearance', selected);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('valtally.appearance.mode')))
      .toBe(selected);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-appearance', selected);
    await page.goto('/settings?locale=en#access');
    await page.locator('button[name="sign-out"]').click();
    await expect(page.locator('input[name="username"]')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-appearance', selected);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-appearance', selected);
    await signIn(page);
    await expect(page.locator('html')).toHaveAttribute('data-appearance', selected);
    const changed = await page.evaluate(async () => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as GetSession200;
      const current = await fetch('/api/v1/preferences');
      const preferences = (await current.json()) as GetPreferences200;
      return (
        await fetch('/api/v1/preferences', {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            'x-valtally-csrf': session.csrf_token,
            'if-match': current.headers.get('etag')!,
          },
          body: JSON.stringify({
            ui_locale: preferences.ui_locale,
            appearance: { mode: 'light', theme: 'indigo', layout: 'summary-first' },
          }),
        })
      ).status;
    });
    expect(changed).toBe(200);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'indigo');
    await expect(page.locator('html')).toHaveAttribute('data-layout', 'summary-first');
    await expect
      .poll(() =>
        page.evaluate(() =>
          ['mode', 'theme', 'layout'].map((key) =>
            localStorage.getItem('valtally.appearance.' + key),
          ),
        ),
      )
      .toEqual(['light', 'indigo', 'summary-first']);
  } finally {
    await context.close();
  }
});

for (const first of ['appearance', 'locale'] as const) {
  test(`coordinates appearance and language while saving ${first}`, async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const preferencesUrl = '**/api/v1/preferences';
    let releaseWrite = () => {};
    const heldWrite = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let markStarted = () => {};
    const writeStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let markCompleted = () => {};
    const writeCompleted = new Promise<void>((resolve) => {
      markCompleted = resolve;
    });
    const writes: Request[] = [];
    try {
      await page.goto('/login?locale=en');
      await signIn(page);
      await openPreferences(page);
      const mode = page.locator('select[data-appearance-mode]');
      const locale = page.locator('select[name="locale"]');
      await expect(mode).toBeEnabled();
      await expect(locale).toBeEnabled();
      const nextMode = (await mode.inputValue()) === 'dark' ? 'light' : 'dark';
      const nextLocale = (await locale.inputValue()) === 'ru' ? 'en' : 'ru';
      await page.route(preferencesUrl, async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        writes.push(route.request());
        if (writes.length !== 1) return route.fallback();
        markStarted();
        await heldWrite;
        try {
          await route.fallback();
        } finally {
          markCompleted();
        }
      });
      const saved = () =>
        page.waitForResponse(
          (response) =>
            response.url().endsWith('/api/v1/preferences') && response.request().method() === 'PUT',
        );
      const control = first === 'appearance' ? mode : locale;
      const other = first === 'appearance' ? locale : mode;
      await control.selectOption(first === 'appearance' ? nextMode : nextLocale);
      await writeStarted;
      await expect(other).toBeDisabled();
      // Force another event despite the rendered disabled attribute. Write admission
      // must still prevent a competing preferences request while this save is pending.
      await other.evaluate((element) => element.removeAttribute('disabled'));
      await other.selectOption(first === 'appearance' ? nextLocale : nextMode);
      expect(writes).toHaveLength(1);
      const firstSaved = saved();
      releaseWrite();
      const response = await firstSaved;
      expect(response.status()).toBe(200);
      await writeCompleted;
      await expect(other).toBeEnabled();
      const secondSaved = saved();
      await other.selectOption(first === 'appearance' ? nextLocale : nextMode);
      expect((await secondSaved).status()).toBe(200);
      expect(writes).toHaveLength(2);
      expect(writes[1]!.headers()['if-match']).toBe(response.headers()['etag']);
      await expect(mode).toBeEnabled();
      await expect(locale).toBeEnabled();
      await page.reload();
      await expect(mode).toHaveValue(nextMode);
      await expect(locale).toHaveValue(nextLocale);
      await expect(page.locator('html')).toHaveAttribute('lang', nextLocale);
      await expect(page.locator('html')).toHaveAttribute('data-appearance', nextMode);
      await expect(page.getByRole('alert')).toHaveCount(0);
    } finally {
      releaseWrite();
      if (writes.length) await writeCompleted;
      await page.unroute(preferencesUrl);
      await context.close();
    }
  });
}

test('shows a newly created account after leaving archived and favorites filters', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    await page.goto('/?view=accounts&locale=en');
    const management = page.locator('[data-management-page]');
    await management.getByRole('button', { name: 'Archived', exact: true }).click();
    await management.getByRole('checkbox', { name: 'Favorites only', exact: true }).check();
    const add = () =>
      management
        .getByRole('navigation', { name: 'Account setup' })
        .getByRole('button', { name: 'Add account', exact: true });
    await add().click();
    await management.getByRole('button', { name: 'Back to accounts', exact: true }).click();
    await expect(management.getByRole('button', { name: 'Archived', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      management.getByRole('checkbox', { name: 'Favorites only', exact: true }),
    ).toBeChecked();
    await add().click();
    await management
      .getByLabel('Account name', { exact: true })
      .fill('Synthetic filter return account');
    await management.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(management.getByRole('button', { name: 'Active', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      management.getByRole('checkbox', { name: 'Favorites only', exact: true }),
    ).not.toBeChecked();
    await expect(
      management.getByText('Synthetic filter return account', { exact: true }),
    ).toBeVisible();
    // The row can appear even when a cancelled balance read left a spurious retry.
    await expect(
      management.getByRole('status').filter({ hasText: 'Account created' }),
    ).toBeVisible();
    await expect(management.getByRole('alert')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('waits for wallet account restoration before allowing a new account draft', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let releaseInventory = () => {};
  try {
    await page.goto('/login?locale=en');
    await signIn(page);
    const accountName = `Synthetic restore ${randomUUID()}`;
    await page.evaluate(async (name) => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const space = ((await (await fetch('/api/v1/spaces')).json()) as ListSpaces200).spaces[0]!;
      const response = await fetch(`/api/v1/spaces/${space.id}/accounts`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Valtally-Csrf': session.csrf_token,
          'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          name,
          account_type: 'generic',
          accounting_role: 'asset',
          asset_policy: { kind: 'single_asset', asset: { id: space.base_asset.id } },
        }),
      });
      if (!response.ok) throw new Error('synthetic account setup failed');
    }, accountName);
    await page.clock.install();
    await page.goto('/?view=accounts&locale=en');
    const management = page.locator('[data-management-page]');
    await management.getByRole('button', { name: 'By service and wallet', exact: true }).click();
    await management
      .getByRole('searchbox', { name: 'Find a service, wallet, account or currency', exact: true })
      .fill(accountName);
    await management.getByRole('button', { name: 'Edit', exact: true }).click();
    await management.getByRole('button', { name: 'Account transactions', exact: true }).click();
    await page.clock.runFor(60_001);
    let signalRequest = () => {};
    const requested = new Promise<void>((resolve) => {
      signalRequest = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      releaseInventory = resolve;
    });
    await page.route('**/api/v1/spaces/*/accounts?*', async (route) => {
      signalRequest();
      await blocked;
      await route.continue();
    });
    await page.getByRole('button', { name: 'Back to account details', exact: true }).click();
    await requested;
    await expect(management.getByRole('button', { name: 'Add account', exact: true })).toHaveCount(
      0,
    );
    releaseInventory();
    await expect(management.getByLabel('Account name', { exact: true })).toHaveValue(accountName);
  } finally {
    releaseInventory();
    await context.close();
  }
});

test('managed sign-in releases competing actions after browser history navigation', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        authenticated: false,
        setup_required: false,
        demo_available: true,
        identity_provider: { managed_account: false, recent_authentication: false },
      },
    }),
  );
  let finish!: () => void;
  const delayed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/api/v1/auth/identity/start', async (route) => {
    await delayed;
    await route.fulfill({ json: { authorization_url: '/unexpected-redirect' } });
  });
  await page.goto('/login?demo=1&locale=en');
  const back = page.getByRole('link', { name: 'Back to sign in' });
  const google = page.getByRole('button', { name: 'Continue with Google' });
  const email = page.getByRole('button', { name: 'Sign in with email' });
  await back.click();
  try {
    const started = page.waitForRequest('**/auth/identity/start');
    await email.click();
    await started;
    await expect(google).toBeDisabled();
    await expect(page.getByRole('link', { name: 'Explore a demo' })).toHaveCount(0);
    await page.goBack();
    await expect(back).toBeVisible();
    await page.goForward();
    await expect(google).toBeEnabled();
    await expect(email).toBeEnabled();
    const next = page.waitForRequest('**/auth/identity/start');
    await google.click();
    await next;
    await expect(email).toBeDisabled();
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })),
    );
    await expect(email).toBeEnabled();
    await expect(google).toBeEnabled();
  } finally {
    finish();
  }
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
});
