import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { defineMessages, useIntl } from 'react-intl';
import {
  getCategory,
  getTag,
  listCategories,
  listTags,
  setCategory,
  setTag,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import {
  CategoryAppearanceFields,
  CategoryDecoration,
  emptyCategoryAppearance,
  type CategoryAppearanceDraft,
} from './category-appearance.js';
import { CategoryTree } from './category-tree.js';
import { CategoryName } from './category-name.js';
import treeStyles from './category-tree.module.css';
import referenceStyles from './reference-management.module.css';
import { CategoryCreate, categoryMessages } from './category-create.js';
import { FormAlert } from './credential-form.js';
import { EntryPicker } from './entry-picker.js';
import { useOptionalFeature } from './feature-preferences.js';
import { ManagementPage } from './management-page.js';
import { refreshPersonalSetup, setupMessages } from './personal-setup.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';

export const referenceMessages = defineMessages({
  sort: {
    defaultMessage: 'Sort',
    description: 'Choose reference display order without changing saved manual order.',
  },
  savedOrder: {
    defaultMessage: 'Existing order',
    description: 'Retain saved manual or identity order.',
  },
  alphabetical: {
    defaultMessage: 'Name (A–Z)',
    description: 'Server alphabetical category order.',
  },
  alphabeticalPage: {
    defaultMessage: 'Name (A–Z, this page)',
    description: 'Sort only the bounded current tag page.',
  },
  similar: {
    defaultMessage: 'Review similar tag names on this page',
    description: 'Optional nonmutating duplicate-name review.',
  },
  similarHelp: {
    defaultMessage:
      'Names that differ only in case or spacing may be intentional. Open a tag’s transactions, select the entries to move, then add the destination tag and remove the old tag in bulk. Review the selected count before applying. Archive a redundant tag separately when you are ready. Search to inspect other pages; nothing is merged automatically.',
    description:
      'Manual tag consolidation using existing explicit bulk changes, without global duplicate claims.',
  },
  noSimilar: {
    defaultMessage: 'No similar names on this loaded page.',
    description: 'Bounded duplicate-name result, not a global absence claim.',
  },
  tagJournal: {
    defaultMessage: 'Transactions tagged “{name}”',
    description: 'Inspect history before a manual tag consolidation.',
  },
  manage: {
    defaultMessage: 'Categories & tags',
    description: 'Open reusable category and tag management.',
  },
  collection: {
    defaultMessage: 'Collection',
    description: 'Label for category and tag collection navigation.',
  },
  status: {
    defaultMessage: 'Status',
    description: 'Label for the active or archived reference filter.',
  },
  direction: {
    defaultMessage: 'Category type',
    description: 'Label for the category expense/income filter group.',
  },
  allDirections: { defaultMessage: 'All', description: 'Show both expense and income categories.' },
  expenses: { defaultMessage: 'Expenses', description: 'Show only expense categories.' },
  incomes: { defaultMessage: 'Income', description: 'Show only income categories.' },
  categories: { defaultMessage: 'Categories', description: 'Choose category management.' },
  tags: { defaultMessage: 'Tags', description: 'Choose tag management.' },
  search: {
    defaultMessage: 'Find a category or tag',
    description: 'Search the entire reference collection before pagination.',
  },
  hint: {
    defaultMessage:
      'Manage shared categories in a tree of up to 4 levels. Rename and archive without losing history.',
    description: 'Explain reference lifecycle and the existing creation workflow.',
  },
  name: { defaultMessage: 'Name', description: 'Name of the selected category or tag.' },
  edit: { defaultMessage: 'Edit', description: 'Open a versioned category or tag edit.' },
  save: {
    defaultMessage: 'Save',
    description: 'Explicitly save category or tag changes.',
  },
  archive: {
    defaultMessage: 'Archived',
    description: 'Hide this reference from new operation choices.',
  },
  reload: {
    defaultMessage: 'Reload saved reference',
    description: 'Explicitly recover from a category or tag version conflict.',
  },
  reloadHint: {
    defaultMessage: 'Reloading will replace your draft with the saved version.',
    description: 'Explain explicit version conflict recovery without overwriting another edit.',
  },
  cancel: {
    defaultMessage: 'Cancel',
    description: 'Discard only the current unsaved reference form.',
  },
  empty: {
    defaultMessage: 'No matching categories or tags.',
    description: 'Successful empty reference search.',
  },
  previous: {
    defaultMessage: 'Previous',
    description: 'Return to the previous bounded reference page.',
  },
  next: {
    defaultMessage: 'Next',
    description: 'Read the next bounded reference page.',
  },
});
type Reference = {
  icon?: CategoryAppearanceDraft['icon'];
  color?: string | null;
  sort_order?: number;
  id: string;
  name: string;
  version?: number;
  archived?: boolean;
  path?: string;
  depth?: number;
  parent_id?: string | null;
  direction?: 'expense' | 'income';
};
export function ReferenceManagement({
  space,
  onClose,
  onSaved,
}: {
  readonly space: Space;
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void>;
}): ReactNode {
  const intl = useIntl();
  const appearanceEnabled = useOptionalFeature('category_appearance');
  const [appearance, setAppearance] = useState(emptyCategoryAppearance);
  useEffect(() => setPages([]), [appearanceEnabled]);
  const client = useQueryClient();
  const t = (key: keyof typeof referenceMessages) => intl.formatMessage(referenceMessages[key]);
  const c = (key: keyof typeof common) => intl.formatMessage(common[key]);
  const [creating, setCreating] = useState(false);
  const [creationParent, setCreationParent] = useState<Reference>();
  const [parent, setParent] = useState<{ id: string; name: string }>();
  const [parentId, setParentId] = useState<string | null>(null);
  const [kind, setKind] = useState<'categories' | 'tags'>('categories');
  const [sort, setSort] = useState<'saved' | 'alphabetical'>('saved');
  const [state, setState] = useState<'active' | 'archived'>('active');
  const [direction, setDirection] = useState<'all' | 'expense' | 'income'>('all');
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const [selected, setSelected] = useState<Reference>();
  const [name, setName] = useState('');
  const [archived, setArchived] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const attempt = useRef<{ run: () => Promise<void>; committed: boolean } | undefined>(undefined);
  const disabled = busy || !!attempt.current;
  const cursor = pages.at(-1);
  const query = useQuery<{ rows: Reference[]; next: string | null }>({
    queryKey: spaceQueryKey(
      space.id,
      'reference-management',
      kind,
      state,
      kind === 'categories' ? direction : undefined,
      search,
      cursor,
      appearanceEnabled,
      sort,
    ),
    retry: false,
    enabled: kind === 'tags' || state === 'archived' || !!search.trim(),
    queryFn: async ({ signal }) => {
      const params = { state, search, limit: '50', ...(cursor ? { cursor } : {}) };
      if (kind === 'categories') {
        const r = await listCategories(
          space.id,
          {
            ...params,
            ...(direction === 'all' ? {} : { direction }),
            order: sort === 'alphabetical' ? 'alphabetical' : appearanceEnabled ? 'manual' : 'id',
          },
          { signal },
        );
        if (r.status !== 200) throw new Error('references unavailable');
        return { rows: r.data.categories, next: r.data.next_cursor };
      }
      const r = await listTags(space.id, params, { signal });
      if (r.status !== 200) throw new Error('references unavailable');
      return { rows: r.data.tags, next: r.data.next_cursor };
    },
  });
  const rows = [...(query.data?.rows ?? [])];
  if (kind === 'tags' && sort === 'alphabetical')
    rows.sort((a, b) => a.name.localeCompare(b.name, intl.locale) || a.id.localeCompare(b.id));
  const similarNames = new Map<string, Reference[]>();
  if (kind === 'tags')
    for (const row of rows) {
      const key = row.name
        .normalize('NFKC')
        .trim()
        .replace(/\s+/g, ' ')
        .toLocaleLowerCase(intl.locale);
      similarNames.set(key, [...(similarNames.get(key) ?? []), row]);
    }
  const similar = [...similarNames.values()].filter((items) => items.length > 1);
  function select(row: Reference) {
    setSelected(row);
    setAppearance({
      icon: row.icon ?? null,
      color: row.color ?? null,
      sort_order: row.sort_order ?? 0,
    });
    setParentId(row.parent_id ?? null);
    setParent(undefined);

    setName(row.name);
    setArchived(row.archived ?? false);
    setConflict(false);
    setError(undefined);
  }
  useEffect(() => {
    let current = true;
    if (selected?.parent_id && selected.parent_id === parentId)
      void getCategory(space.id, selected.parent_id)
        .then((r) => {
          if (current && r.status === 200)
            setParent({ id: r.data.id, name: r.data.path ?? r.data.name });
        })
        .catch(() => {});
    return () => {
      current = false;
    };
  }, [space.id, selected?.id, selected?.parent_id, parentId]);
  async function perform(run?: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    if (!attempt.current && run) attempt.current = { run, committed: false };
    try {
      const value = attempt.current;
      if (!value) return;
      if (!value.committed) {
        await value.run();
        value.committed = true;
      }
      await refreshPersonalSetup(client, space.id);
      await onSaved();
      attempt.current = undefined;
      setSelected(undefined);
      setPages([]);
      setConflict(false);
    } catch (failure) {
      if (failure instanceof ApiProblem && failure.status === 412) setConflict(true);
      if (
        failure instanceof ApiProblem &&
        failure.status >= 400 &&
        failure.status < 500 &&
        failure.status !== 408 &&
        failure.status !== 429 &&
        failure.code !== 'idempotency_in_progress'
      )
        attempt.current = undefined;
      setError(failure);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (!selected || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const r = await (kind === 'categories' ? getCategory : getTag)(space.id, selected.id);
      if (r.status !== 200) throw new Error('reference unavailable');
      select(r.data);
    } catch (failure) {
      setError(failure);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <ManagementPage
      compact
      title={selected?.name ?? t('manage')}
      onClose={onClose}
      canClose={!disabled}
      editor={!!selected}
      onBack={() => {
        setSelected(undefined);
        setError(undefined);
      }}
    >
      {creating ? (
        <CategoryCreate
          spaceId={space.id}
          direction={creationParent?.direction ?? (direction === 'all' ? undefined : direction)}
          initialParent={
            creationParent
              ? { id: creationParent.id, name: creationParent.path ?? creationParent.name }
              : undefined
          }
          onCancel={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void query.refetch();
            void onSaved();
          }}
        />
      ) : null}
      <div hidden={!!selected || creating} className={referenceStyles['content']}>
        <div className={referenceStyles['toolbar']}>
          <div role="group" aria-label={t('collection')} className={referenceStyles['tabs']}>
            {(['categories', 'tags'] as const).map((value) => (
              <button
                type="button"
                key={value}
                disabled={disabled}
                aria-pressed={kind === value}
                onClick={() => {
                  setKind(value);
                  setPages([]);
                  setSelected(undefined);
                  setError(undefined);
                }}
              >
                {t(value)}
              </button>
            ))}
          </div>
          {kind === 'categories' ? (
            <button
              type="button"
              disabled={disabled}
              className={styles['primary']}
              onClick={() => {
                setCreationParent(undefined);
                setCreating(true);
              }}
            >
              {intl.formatMessage(categoryMessages.add)}
            </button>
          ) : null}
        </div>
        <fieldset disabled={disabled}>
          <div className={referenceStyles['filters']}>
            <label>
              {t('sort')}
              <select
                value={sort}
                onChange={(event) => {
                  setSort(event.target.value as 'saved' | 'alphabetical');
                  setPages([]);
                }}
              >
                <option value="saved">{t('savedOrder')}</option>
                <option value="alphabetical">
                  {t(kind === 'tags' ? 'alphabeticalPage' : 'alphabetical')}
                </option>
              </select>
            </label>
            <label className={referenceStyles['status']}>
              <span>{t('status')}</span>
              <select
                value={state}
                onChange={(event) => {
                  setState(event.target.value as 'active' | 'archived');
                  setPages([]);
                  setSelected(undefined);
                  setError(undefined);
                }}
              >
                {(['active', 'archived'] as const).map((value) => (
                  <option key={value} value={value}>
                    {intl.formatMessage(setupMessages[value])}
                  </option>
                ))}
              </select>
            </label>
            {kind === 'categories' ? (
              <div className={referenceStyles['direction']}>
                <span>{t('direction')}</span>
                <div
                  role="group"
                  aria-label={t('direction')}
                  className={referenceStyles['segments']}
                >
                  {(['all', 'expense', 'income'] as const).map((value) => (
                    <button
                      type="button"
                      key={value}
                      aria-pressed={direction === value}
                      onClick={() => {
                        setDirection(value);
                        setPages([]);
                        setSelected(undefined);
                        setError(undefined);
                      }}
                    >
                      {t(
                        value === 'all'
                          ? 'allDirections'
                          : value === 'expense'
                            ? 'expenses'
                            : 'incomes',
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <label className={`${styles['field']} ${referenceStyles['search']}`}>
            <span>{t('search')}</span>
            <input
              type="search"
              value={search}
              maxLength={120}
              onChange={(event) => {
                setSearch(event.target.value);
                setPages([]);
                setSelected(undefined);
              }}
            />
          </label>
        </fieldset>
        {kind === 'categories' && state === 'active' && !search.trim() ? (
          <CategoryTree
            key={direction}
            order={sort === 'alphabetical' ? 'alphabetical' : appearanceEnabled ? 'manual' : 'id'}
            direction={direction === 'all' ? undefined : direction}
            spaceId={space.id}
            onEdit={select}
            onAdd={(row) => {
              setCreationParent(row);
              setCreating(true);
            }}
          />
        ) : (
          <>
            {query.isPending ? <p role="status">{c('loading')}</p> : null}
            {query.isError ? (
              <>
                <FormAlert message={problemMessage(problemCodeOf(query.error))} />
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    void query.refetch();
                  }}
                >
                  {c('retry')}
                </button>
              </>
            ) : null}
            {query.isSuccess && query.data.rows.length === 0 ? <p>{t('empty')}</p> : null}
            {kind === 'tags' ? (
              <details>
                <summary>{t('similar')}</summary>
                <p>{t('similarHelp')}</p>
                {similar.length ? (
                  similar.map((items) => (
                    <ul key={items[0]!.id}>
                      {items.map((row) => (
                        <li key={row.id}>
                          <Link to={`/?period=all&tag_id=${encodeURIComponent(row.id)}`}>
                            {intl.formatMessage(referenceMessages.tagJournal, { name: row.name })}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ))
                ) : (
                  <p>{t('noSimilar')}</p>
                )}
              </details>
            ) : null}
            {rows.map((row) => (
              <div className={referenceStyles['row']} key={row.id}>
                <div className={styles['managementName']}>
                  {kind === 'categories' ? <CategoryDecoration {...row} /> : null}
                  <CategoryName name={row.path ?? row.name} direction={row.direction} />
                </div>
                <span
                  className={treeStyles['direction']}
                  data-direction={row.direction}
                  hidden={!row.direction}
                >
                  {row.direction ? c(row.direction) : null}
                </span>
                <button
                  type="button"
                  className={referenceStyles['edit']}
                  disabled={disabled}
                  onClick={() => select(row)}
                >
                  {t('edit')}
                </button>
              </div>
            ))}
            <div className={styles['filters']}>
              <button
                type="button"
                disabled={disabled || pages.length === 0}
                onClick={() => {
                  setPages((p) => p.slice(0, -1));
                  setSelected(undefined);
                }}
              >
                {t('previous')}
              </button>
              <button
                type="button"
                disabled={disabled || !query.data?.next}
                onClick={() => {
                  if (query.data?.next) setPages((p) => [...p, query.data.next!]);
                  setSelected(undefined);
                }}
              >
                {t('next')}
              </button>
            </div>
          </>
        )}
      </div>
      {selected ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (conflict) return;
            const key = crypto.randomUUID();
            const id = selected.id;
            const payload = {
              expected_version: selected.version ?? 1,
              ...(name === selected.name ? {} : { name }),
              archived,
              ...(kind === 'categories'
                ? {
                    parent_id: parentId,
                    ...(appearanceEnabled ? appearance : { icon: appearance.icon }),
                  }
                : {}),
            };
            const save = kind === 'categories' ? setCategory : setTag;
            void perform(async () => {
              const r = await save(space.id, id, payload, { 'idempotency-key': key });
              if (r.status !== 200) throw new Error('reference update unavailable');
            });
          }}
        >
          <fieldset disabled={disabled}>
            <label className={styles['field']}>
              {t('name')}
              <input
                value={name}
                maxLength={Math.max(80, selected.name.length)}
                required
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            {kind === 'categories' ? (
              <>
                <CategoryAppearanceFields
                  value={appearance}
                  onChange={setAppearance}
                  advanced={appearanceEnabled}
                />
                <p>{intl.formatMessage(categoryMessages.depthHint)}</p>
                <EntryPicker
                  spaceId={space.id}
                  kind={selected.direction ?? 'expense'}
                  maxDepth={3}
                  excluded={[selected.id]}
                  selected={parent}
                  label={intl.formatMessage(categoryMessages.parent)}
                  onSelect={(p) => {
                    setParent(p);
                    setParentId(p.id);
                  }}
                />
                <button
                  type="button"
                  onClick={() => {
                    setParent(undefined);
                    setParentId(null);
                  }}
                >
                  {intl.formatMessage(categoryMessages.root)}
                </button>
              </>
            ) : null}
            <label className={styles['checkboxField']}>
              <input
                type="checkbox"
                checked={archived}
                onChange={(event) => setArchived(event.target.checked)}
              />
              {t('archive')}
            </label>
            <button type="submit" disabled={conflict}>
              {t('save')}
            </button>
            <button
              type="button"
              onClick={() => {
                setSelected(undefined);
                setError(undefined);
              }}
            >
              {t('cancel')}
            </button>
            {conflict ? (
              <>
                <p>{t('reloadHint')}</p>
                <button
                  type="button"
                  onClick={() => {
                    void reload();
                  }}
                >
                  {t('reload')}
                </button>
              </>
            ) : null}
          </fieldset>
        </form>
      ) : null}
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      {attempt.current && !busy ? (
        <button
          type="button"
          onClick={() => {
            void perform();
          }}
        >
          {c('retry')}
        </button>
      ) : null}
    </ManagementPage>
  );
}
