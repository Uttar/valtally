import { expect, it } from 'vitest';
import { createBankMock, mockId } from './bank-mock-api.js';
import { reviewTagMetadata } from '../src/plugins/integrations/review-choice.js';
import {
  pendingHistoryRuns,
  patchSelectedHistory,
  type HistoryChoice,
} from '../src/plugins/enable-banking/history-review.js';

it('sends new review tag names separately from existing identities', () => {
  const selected = [
    { id: mockId(11), name: 'Synthetic shared tag' },
    { name: 'Synthetic new tag' },
  ];
  expect(reviewTagMetadata(selected)).toEqual({
    tag_ids: [mockId(11)],
    tags: ['Synthetic new tag'],
  });
  expect(reviewTagMetadata(selected.slice(1))).toEqual({
    tag_ids: [],
    tags: ['Synthetic new tag'],
  });
  expect(reviewTagMetadata([])).toEqual({ tag_ids: [], tags: [] });
});

it('hides completed loads but retains pending, incomplete and legacy loads', () => {
  const run = {
    id: mockId(1000),
    state: 'ready' as const,
    page: 1,
    row_count: 27,
    pending_count: '0',
    date_from: null,
    earliest_date: null,
    latest_date: null,
  };
  expect(pendingHistoryRuns([run])).toEqual([]);
  expect(
    pendingHistoryRuns([
      { ...run, pending_count: '2' },
      { ...run, state: 'loading' },
      { ...run, state: 'error' },
      { ...run, state: 'limited' },
      {
        id: run.id,
        state: run.state,
        page: run.page,
        row_count: run.row_count,
        date_from: null,
        earliest_date: null,
        latest_date: null,
      },
    ]),
  ).toHaveLength(5);
});

it('applies actions to hidden selected rows and tags only to selected new journal entries', () => {
  const choice: HistoryChoice = {
    selected: true,
    kind: 'import',
    entry: 'entry',
    category: 'category',
    other: 'other',
    quantity: '9007199254740993.12',
    tags: [],
  };
  const choices = {
    visible: choice,
    hidden: { ...choice, kind: 'link' as const },
    untouched: { ...choice, selected: false },
  };
  const changed = patchSelectedHistory(choices, { kind: 'skip' });
  expect(changed['visible']?.kind).toBe('skip');
  expect(changed['hidden']?.kind).toBe('skip');
  expect(changed['untouched']).toEqual(choices.untouched);
  expect(changed['visible']?.quantity).toBe('9007199254740993.12');
  expect(choices.visible.kind).toBe('import');
  const tags = [{ id: 'tag', name: 'Synthetic tag' }];
  const tagged = patchSelectedHistory(choices, { tags }, true);
  expect(tagged['visible']?.tags).toEqual(tags);
  expect(tagged['hidden']?.tags).toEqual([]);
  expect(tagged['untouched']?.tags).toEqual([]);
  expect(
    patchSelectedHistory({ transfer: { ...choice, kind: 'transfer' } }, { tags }, true)['transfer']
      ?.tags,
  ).toEqual(tags);
});

it('resumes a failed mock page and retains decisions across subsequent loads', () => {
  const mock = createBankMock('fetch-error');
  const url = (route: string) =>
    new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/${route}`);
  const created = mock.request('POST', url('bank-history'), {}, 'create');
  expect(mock.request('POST', url('bank-history'), {}, 'create')).toEqual(created);
  const id = mockId(1000);
  const fetch = () => mock.request('POST', url(`bank-history/${id}/fetch`), { page: 1 });
  mock.request('POST', url(`bank-history/${id}/fetch`), { page: 0 });
  expect(fetch().status).toBe(503);
  expect(fetch().status).toBe(200);
  const loaded = mock.request('GET', url(`bank-history/${id}?offset=50`));
  expect(loaded.body).toMatchObject({
    state: 'ready',
    row_count: 61,
    page: 2,
    rows: expect.any(Array) as unknown,
  });
  expect((loaded.body as { rows: unknown[] }).rows).toHaveLength(11);
  const apply = {
    account_id: mockId(7),
    ledger_version: '0',
    reviewed: true,
    opening: 'unchanged',
    decisions: [{ row_id: mockId(103), kind: 'expense', category_id: mockId(9) }],
  };
  expect(
    mock.request('POST', url(`bank-history/${id}/apply`), { ...apply, reviewed: false }).status,
  ).toBe(409);
  expect(mock.request('POST', url(`bank-history/${id}/apply`), apply, 'apply').status).toBe(200);
  expect(mock.request('POST', url(`bank-history/${id}/apply`), apply, 'apply').status).toBe(200);
  expect(mock.inspect()).toEqual({ runs: 1, decisions: 1, version: 1 });
  mock.request('POST', url('bank-history'));
  mock.request('POST', url(`bank-history/${mockId(1001)}/fetch`), { page: 0 });
  expect(mock.request('GET', url(`bank-history/${mockId(1001)}`)).body).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({ id: mockId(103), decision: 'imported' }),
    ]) as unknown,
  });
});

it('keeps synthetic empty and incomplete loads distinct and rejects credential writes', () => {
  const url = (route: string) =>
    new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/${route}`);
  for (const scenario of ['empty', 'limited'] as const) {
    const mock = createBankMock(scenario);
    expect(
      mock.request('POST', url('bank-provider-credentials'), { private_key: 'synthetic-only' })
        .status,
    ).toBe(400);
    mock.request('POST', url('bank-history'));
    mock.request('POST', url(`bank-history/${mockId(1000)}/fetch`), { page: 0 });
    expect(mock.request('GET', url(`bank-history/${mockId(1000)}`)).body).toMatchObject({
      state: scenario === 'empty' ? 'ready' : 'limited',
      row_count: scenario === 'empty' ? 0 : 40,
    });
  }
});

it('authorizes a synthetic bank without identity confirmation', () => {
  const mock = createBankMock('unconnected');
  const authorize = new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/bank-authorizations`);
  expect(mock.request('POST', authorize)).toMatchObject({
    status: 200,
    body: { url: '/bank-connections/callback?code=synthetic&state=synthetic' },
  });
});

it('binds before history, retains daily settings and counts only ready unreviewed bank rows', () => {
  const mock = createBankMock();
  const url = (route: string) =>
    new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/${route}`);
  expect(mock.request('GET', url('bank-review')).body).toMatchObject({
    items: [{ account_id: null, sync_interval_hours: 24, pending_count: '0' }],
  });
  const settings = { account_id: mockId(7), sync_interval_hours: 24, expected_version: 1 };
  expect(mock.request('PUT', url(`bank-accounts/${mockId(6)}/settings`), settings).body).toEqual({
    version: 2,
  });
  expect(mock.request('PUT', url(`bank-accounts/${mockId(6)}/settings`), settings).body).toEqual({
    version: 2,
  });
  mock.request('POST', url('bank-history'));
  const id = mockId(1000);
  mock.request('POST', url(`bank-history/${id}/fetch`), { page: 0 });
  expect(mock.request('GET', url('bank-review')).body).toMatchObject({
    items: [{ pending_count: '0', history_incomplete: true }],
  });
  mock.request('POST', url(`bank-history/${id}/fetch`), { page: 1 });
  expect(mock.request('GET', url('bank-review')).body).toMatchObject({
    items: [{ pending_count: '60', history_incomplete: false }],
  });
  expect(mock.request('GET', url(`bank-history/${id}?pending_only=true`)).body).toMatchObject({
    account_id: mockId(7),
    row_count: 60,
  });
});

it('links an explicitly chosen existing transaction without changing the mock ledger', () => {
  const mock = createBankMock();
  const url = (route: string) =>
    new URL(`http://127.0.0.1:4318/api/v1/spaces/${mockId(1)}/${route}`);
  mock.request('POST', url('bank-history'));
  const id = mockId(1000);
  mock.request('POST', url(`bank-history/${id}/fetch`), { page: 0 });
  mock.request('POST', url(`bank-history/${id}/fetch`), { page: 1 });
  const body = {
    account_id: mockId(7),
    ledger_version: '0',
    reviewed: true,
    opening: 'unchanged',
    decisions: [
      {
        row_id: mockId(102),
        kind: 'link',
        journal_entry_id: mockId(2000),
        revision_id: mockId(2001),
      },
    ],
  };
  const result = mock.request('POST', url(`bank-history/${id}/apply`), body, 'link');
  expect(result.status).toBe(200);
  expect(mock.request('POST', url(`bank-history/${id}/apply`), body, 'link')).toEqual(result);
  expect(mock.inspect()).toEqual({ runs: 1, decisions: 1, version: 0 });
  expect(mock.request('GET', url(`bank-history/${id}?account_id=${mockId(7)}`)).body).toMatchObject(
    {
      rows: expect.arrayContaining([
        expect.objectContaining({
          id: mockId(102),
          decision: 'imported',
          linked: true,
          journal_entry_id: mockId(2000),
          revision_id: mockId(2001),
        }),
        expect.objectContaining({ id: mockId(103), decision: 'unreviewed' }),
      ]) as unknown,
    },
  );
  const changed = { ...body, decisions: [{ row_id: mockId(102), kind: 'skip' }] };
  expect(mock.request('POST', url(`bank-history/${id}/apply`), changed, 'link').status).toBe(409);
  expect(mock.request('POST', url(`bank-history/${id}/apply`), changed, 'new-key').status).toBe(
    409,
  );
});
