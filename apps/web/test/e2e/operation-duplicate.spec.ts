import { expect, test, type Page } from '@playwright/test';
import { createBankMock, mockId } from '../../scripts/bank-mock-api.js';
import type {
  AccountAsset,
  ListJournalHistory200RevisionsItem,
} from '../../src/api/generated/valtally.js';

const asset = {
  id: mockId(2),
  code: 'EUR',
  kind: 'fiat' as const,
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};
function revision(
  kind: 'expense' | 'income' | 'transfer' | 'opening',
  included?: boolean,
  exchange = false,
): ListJournalHistory200RevisionsItem {
  return {
    id: mockId(20),
    revision_id: mockId(120),
    revision_number: 1,
    previous_revision_id: null,
    action: 'create',
    state: 'posted',
    kind,
    effective_date: '2026-01-02',
    committed_at: '2026-01-02T12:00:00Z',
    category_id: kind === 'transfer' ? null : mockId(kind === 'income' ? 10 : 9),
    category_name: kind === 'income' ? 'Salary' : 'Everyday spending',
    comment: 'Saved comment',
    merchant: 'Synthetic shop',
    tags: [{ id: mockId(40), name: 'Copied tag' }],
    participant: { id: mockId(41), name: 'Synthetic participant' },
    custom_fields: [
      { field_id: mockId(42), option_id: mockId(43), field_name: 'Purpose', option_name: 'Home' },
    ],
    items:
      kind === 'expense'
        ? [
            {
              name: 'Saved item',
              amount: '4.25',
              category_id: mockId(9),
              quantity: '1.5',
              unit: 'kg',
              unit_price: '3',
              discount: '0.25',
            },
          ]
        : [],
    fee:
      included === undefined
        ? null
        : {
            asset_id: asset.id,
            quantity: '0.12',
            category_id: mockId(9),
            included_in_source: included,
          },
    fee_asset: included === undefined ? null : asset,
    fee_category_name: included === undefined ? null : 'Everyday spending',
    legs: [
      {
        account_id: mockId(7),
        account_name: 'Everyday · EUR',
        asset,
        quantity: kind === 'income' ? '10.12' : '-10.12',
      },
      ...(kind === 'transfer'
        ? [
            {
              account_id: mockId(8),
              account_name: 'Savings',
              asset: exchange ? { ...asset, id: mockId(3), code: 'USD' } : asset,
              quantity: exchange ? '8.5' : included === undefined ? '10.12' : '10',
            },
          ]
        : []),
    ],
  };
}
async function installMock(
  page: Page,
  saved: ListJournalHistory200RevisionsItem,
  loseReply = false,
  previewReady?: Promise<void>,
) {
  const mock = createBankMock();
  const previews: { path: string; body: Record<string, unknown> }[] = [];
  const commits: { path: string; body: unknown; key: string }[] = [];
  let lost = false;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    const headers = { etag: '"synthetic-v1"' };
    if (path.endsWith('/preferences'))
      return route.fulfill({
        json: { ui_locale: 'en', fx_fees: false, transaction_itemization: false },
        headers,
      });
    if (path.endsWith('/household'))
      return route.fulfill({
        json: {
          people: [{ id: mockId(41), name: 'Synthetic participant', archived: false }],
          fields: [
            {
              id: mockId(42),
              name: 'Purpose',
              archived: false,
              applies_to: ['expense', 'income', 'transfer'],
              options: [{ id: mockId(43), name: 'Home', archived: false }],
            },
          ],
        },
        headers,
      });
    if (path.endsWith('/journal'))
      return route.fulfill({
        json: {
          operations: [
            {
              ...saved,
              tags: saved.tags.map((tag) => tag.name),
              category: saved.category_id
                ? { id: saved.category_id, name: saved.category_name }
                : null,
            },
          ],
          next_cursor: null,
          summary: [],
          summary_next_cursor: null,
        },
        headers,
      });
    if (path.endsWith('/history'))
      return route.fulfill({
        json: {
          origin: 'import',
          current_revision_id: saved.revision_id,
          revisions: [saved],
          next_cursor: null,
        },
        headers,
      });
    if (path.endsWith(`/categories/${mockId(9)}`))
      return route.fulfill({
        json: { id: mockId(9), name: 'Everyday spending', direction: 'expense', version: 1 },
        headers,
      });
    if (path.endsWith('/preview')) {
      const body = request.postDataJSON() as Record<string, unknown>;
      previews.push({ path, body });
      await previewReady;
      return route.fulfill({
        json: {
          command: body,
          receipt: 'synthetic-new-receipt',
          balance_changes: [],
          consequences: [],
          projected_balance: { asset_id: asset.id, quantity: '100' },
          projected_balances: {
            source: { asset_id: asset.id, quantity: '100' },
            destination: { asset_id: asset.id, quantity: '100' },
          },
        },
        headers,
      });
    }
    if (path.endsWith('/commit')) {
      commits.push({
        path,
        body: request.postDataJSON(),
        key: request.headers()['idempotency-key']!,
      });
      if (loseReply && !lost) {
        lost = true;
        return route.abort('failed');
      }
      return route.fulfill({
        status: 201,
        json: {
          journal_entry_id: mockId(500),
          journal_entry_revision_id: mockId(501),
          ledger_version: '2',
        },
        headers,
      });
    }
    const response = mock.request(request.method(), url);
    if (path.endsWith('/accounts') && response.status === 200) {
      const body = response.body as {
        accounts: { id: string; asset_policy: { asset: AccountAsset } }[];
      };
      for (const account of body.accounts) {
        const leg = saved.legs.find((candidate) => candidate.account_id === account.id);
        if (leg) account.asset_policy.asset = leg.asset;
      }
    }
    return route.fulfill({ status: response.status, json: response.body, headers });
  });
  return { previews, commits };
}
async function openEditor(page: Page) {
  await page.goto('/?locale=en');
  const opener = page.locator('[data-journal-operation] button[aria-describedby]');
  await opener.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[name=entry-amount]')).toBeVisible();
  return { dialog, opener };
}

for (const [kind, included, exchange] of [
  ['expense', undefined, false],
  ['income', undefined, false],
  ['transfer', undefined, false],
  ['transfer', true, false],
  ['transfer', false, false],
  ['transfer', false, true],
] as const) {
  test(`duplicate ${kind}, fee included=${included}, exchange=${exchange}, saves unchanged copied values as a new operation`, async ({
    page,
  }) => {
    const saved = revision(kind, included, exchange),
      calls = await installMock(page, saved);
    const { dialog, opener } = await openEditor(page);
    const original = await dialog.elementHandle();
    await dialog.getByRole('button', { name: 'Duplicate', exact: true }).click();
    await expect(dialog).toHaveAccessibleName('New transaction copy');
    await expect(dialog.getByRole('status')).toHaveText(
      'Copied from the saved transaction. This is a new transaction; review the fields and save it.',
    );
    await expect(dialog.locator('[name=entry-amount]')).toBeFocused();
    await expect(dialog).toHaveCount(1);
    expect(
      await original.evaluate(
        (element) => element.isConnected && element === document.querySelector('dialog[open]'),
      ),
    ).toBe(true);
    await expect(dialog.locator('[name=entry-date]')).toHaveValue('02/01/2026');
    await expect(dialog.getByLabel('Comment', { exact: true })).toHaveValue(saved.comment!);
    await expect(dialog.getByRole('button', { name: 'Delete entry…', exact: true })).toHaveCount(0);
    expect(calls.previews).toEqual([]);
    expect(calls.commits).toEqual([]);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    if (included !== undefined)
      await dialog.getByRole('button', { name: 'Save transaction', exact: true }).click();
    await expect.poll(() => calls.commits.length).toBe(1);
    const command = calls.previews[0]!.body;
    expect(calls.previews[0]!.path).toContain(
      kind === 'transfer'
        ? included === undefined
          ? '/transfers/preview'
          : '/fee-transfers/preview'
        : kind === 'expense'
          ? '/itemized-transactions/preview'
          : '/transactions/preview',
    );
    expect(command).toMatchObject({
      effective_date: saved.effective_date,
      merchant: saved.merchant,
      comment: saved.comment,
      tag_ids: [mockId(40)],
      participant_id: mockId(41),
      custom_fields: [{ field_id: mockId(42), option_id: mockId(43) }],
    });
    if (kind === 'transfer') {
      expect(command).toMatchObject({
        source_account_id: mockId(7),
        destination_account_id: mockId(8),
        source_amount: { asset_id: asset.id, quantity: included === false ? '10' : '10.12' },
        destination_amount: {
          asset_id: saved.legs[1]!.asset.id,
          quantity: saved.legs[1]!.quantity,
        },
      });
      if (included !== undefined) expect(command['fee']).toEqual(saved.fee);
    } else {
      expect(command).toMatchObject({
        direction: kind,
        category_id: saved.category_id,
        account_id: mockId(7),
        amount: { asset_id: asset.id, quantity: '10.12' },
      });
      if (kind === 'expense') expect(command['items']).toEqual(saved.items);
    }
    for (const key of [
      'entry_id',
      'revision_id',
      'expected_revision_id',
      'id',
      'external_bank_id',
      'schedule_id',
      'idempotency_key',
    ])
      expect(command).not.toHaveProperty(key);
    expect(calls.commits[0]!.key).toBeTruthy();
    expect(calls.commits[0]!.path).not.toContain('corrections');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(opener).toBeFocused();
  });
}

test('duplicate confirms discarding edits, cancellation retains the draft, and copied fields remain editable', async ({
  page,
}) => {
  const calls = await installMock(page, revision('income'));
  const { dialog } = await openEditor(page);
  await dialog.locator('[name=entry-amount]').fill('99.99');
  page.once('dialog', (confirmation) => {
    expect(confirmation.message()).toBe(
      'Discard unsaved changes and duplicate the saved transaction?',
    );
    void confirmation.dismiss();
  });
  await dialog.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(dialog.locator('[name=entry-amount]')).toHaveValue('99.99');
  page.once('dialog', (confirmation) => void confirmation.accept());
  await dialog.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(dialog.locator('[name=entry-amount]')).toHaveValue('10.12');
  await dialog.locator('[name=entry-amount]').fill('12.34');
  await dialog.getByLabel('Comment', { exact: true }).fill('New copy comment');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => calls.commits.length).toBe(1);
  expect(calls.previews[0]!.body).toMatchObject({
    amount: { quantity: '12.34' },
    comment: 'New copy comment',
  });
});

test('pending and unknown correction writes cannot be replaced with a duplicate', async ({
  page,
}) => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls = await installMock(page, revision('income'), true, ready);
  const { dialog } = await openEditor(page);
  try {
    await dialog.locator('[name=entry-amount]').fill('12.34');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Duplicate', exact: true })).toBeDisabled();
    release();
    await expect(
      dialog.getByRole('button', { name: 'Retry same save', exact: true }),
    ).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Duplicate', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled();
    expect(calls.commits).toHaveLength(1);
  } finally {
    release();
  }
});

test('an unknown copied create retries the same fresh identity and command', async ({ page }) => {
  const calls = await installMock(page, revision('income'), true);
  const { dialog } = await openEditor(page);
  await dialog.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Retry same save', exact: true })).toBeVisible();
  await expect(dialog.locator('[name=entry-amount]')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Retry same save', exact: true }).click();
  await expect.poll(() => calls.commits.length).toBe(2);
  expect(calls.previews).toHaveLength(1);
  expect(calls.commits[1]).toEqual(calls.commits[0]);
});

test('opening balances do not offer ordinary duplication', async ({ page }) => {
  await installMock(page, revision('opening'));
  await page.goto('/?locale=en');
  await page.locator('[data-journal-operation] button[aria-describedby]').click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: 'Duplicate', exact: true }),
  ).toHaveCount(0);
});
