import { useInfiniteQuery, useQueries } from '@tanstack/react-query';
import { useDeferredValue, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  getAccount,
  getCategory,
  getTag,
  listAccounts,
  listCategories,
  listTags,
  type ListJournalParams,
} from '../../api/generated/valtally.js';
import { spaceQueryKey } from '../../api/space-cache.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { FormAlert } from '../../routes/credential-form.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import { messages } from '../../routes/workspace-messages.js';

const filterMessages = defineMessages({
  all: { defaultMessage: 'All values', description: 'Empty inclusive report filter.' },
  none: { defaultMessage: 'None excluded', description: 'Empty exclusive report filter.' },
  clear: { defaultMessage: 'Clear selection', description: 'Clear the report filter values.' },
  limit: {
    defaultMessage: 'Up to 50 values per selection.',
    description: 'Bounded report filter selection limit.',
  },
});

/** Continuous reference choices retain the selected label across searches. */
export function ReportReferenceFilter({
  spaceId,
  kind,
  values,
  label,
  onChange,
  excluded = false,
  enabled = true,
}: {
  readonly spaceId: string;
  readonly kind: 'accounts' | 'category' | 'tags';
  readonly values: readonly string[];
  readonly label: string;
  readonly excluded?: boolean;
  readonly enabled?: boolean;
  readonly onChange: (ids: string[]) => void;
}) {
  const intl = useIntl();
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const [search, setSearch] = useState('');
  const queryText = useDeferredValue(search);
  const query = useInfiniteQuery({
    enabled,
    queryKey: spaceQueryKey(spaceId, 'report-references', 'infinite', kind, queryText),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const params = {
        search: queryText,
        limit: '50',
        ...(pageParam ? { cursor: pageParam } : {}),
      };
      if (kind === 'accounts') {
        const result = await listAccounts(spaceId, params, { signal });
        if (result.status !== 200) throw new Error('report accounts unavailable');
        return { items: result.data.accounts, next: result.data.next_cursor };
      }
      if (kind === 'category') {
        const result = await listCategories(
          spaceId,
          { ...params, order: 'alphabetical' },
          { signal },
        );
        if (result.status !== 200) throw new Error('report categories unavailable');
        return {
          items: result.data.categories.map((c) => ({
            ...c,
            name: c.path ?? c.name,
            category_name: c.name,
          })),
          next: result.data.next_cursor,
        };
      }
      const result = await listTags(spaceId, params, { signal });
      if (result.status !== 200) throw new Error('report tags unavailable');
      return { items: result.data.tags, next: result.data.next_cursor };
    },
    retry: false,
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const choices = query.data?.pages.flatMap((page) => page.items) ?? [];
  const selectedQueries = useQueries({
    queries: values.map((value) => ({
      queryKey: spaceQueryKey(spaceId, 'report-reference', kind, value),
      enabled: enabled && !choices.some((item) => item.id === value),
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const result = await (
          kind === 'accounts' ? getAccount : kind === 'category' ? getCategory : getTag
        )(spaceId, value, { signal });
        if (result.status !== 200) throw new Error('report reference unavailable');
        return { id: result.data.id, name: result.data.name };
      },
    })),
  });
  const selected = values.map(
    (value, index) =>
      choices.find((item) => item.id === value) ??
      selectedQueries[index]?.data ?? { id: value, name: value },
  );
  return (
    <SearchableSelect
      name={`report-${kind}${excluded ? '-excluded' : ''}`}
      footer={
        <>
          {values.length >= 50 ? (
            <p role="status">{intl.formatMessage(filterMessages.limit)}</p>
          ) : null}
          {selectedQueries.some((item) => item.isError) ? (
            <>
              <FormAlert message={problemMessage('unavailable')} />
              <button
                type="button"
                onClick={() => {
                  for (const item of selectedQueries) if (item.isError) void item.refetch();
                }}
              >
                {t('retry')}
              </button>
            </>
          ) : null}
        </>
      }
      label={label}
      value=""
      multiple={selected}
      options={choices}
      selectedLabel={
        selected.length ? intl.formatList(selected.map((item) => item.name)) : undefined
      }
      placeholder={intl.formatMessage(excluded ? filterMessages.none : filterMessages.all)}
      emptyLabel={values.length ? intl.formatMessage(filterMessages.clear) : undefined}
      search={search}
      onSearch={setSearch}
      onChange={(id) => {
        if (!id) onChange([]);
        else if (values.includes(id)) onChange(values.filter((value) => value !== id));
        else if (values.length < 50) onChange([...values, id]);
      }}
      loading={query.isFetching || search !== queryText}
      error={
        query.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(query.error))} />
            <button
              type="button"
              onClick={() => {
                if (query.isFetchNextPageError) void query.fetchNextPage({ cancelRefetch: false });
                else void query.refetch();
              }}
            >
              {t('retry')}
            </button>
          </>
        ) : null
      }
      onEndReached={
        query.hasNextPage
          ? () => {
              void query.fetchNextPage({ cancelRefetch: false });
            }
          : undefined
      }
    />
  );
}

export type ReportSelection = Pick<
  ListJournalParams,
  | 'account_id'
  | 'category_id'
  | 'tag_id'
  | 'person_id'
  | 'field_id'
  | 'option_id'
  | 'from'
  | 'to'
  | 'account_ids'
  | 'exclude_account_ids'
  | 'category_ids'
  | 'exclude_category_ids'
  | 'tag_ids'
  | 'exclude_tag_ids'
>;
