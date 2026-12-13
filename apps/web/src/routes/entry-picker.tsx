import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { entryChoicesQueryOptions } from '../api/entry-choices.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { messages as common } from './workspace-messages.js';
import { SearchableSelect, type SearchableOption } from './searchable-select.js';

export const entryMessages = defineMessages({
  createTag: {
    defaultMessage: 'Create “{name}”',
    description: 'Create and select a new exact tag name from the picker.',
  },
  findOrCreateTag: {
    defaultMessage: 'Find or create a tag',
    description: 'Search existing tags or type a new tag name.',
  },
  noMatches: {
    defaultMessage: 'No matching choices.',
    description: 'Empty result of a bounded category or tag search.',
  },
  searchCategory: {
    defaultMessage: 'Search categories',
    description: 'Search all categories of the selected operation direction.',
  },
  searchTag: { defaultMessage: 'Search tags', description: 'Search all exact existing tag names.' },
  recent: {
    defaultMessage: 'Recent',
    description:
      'Choices in the most recently confirmed current revisions, independent of business dates.',
  },
  frequent: {
    defaultMessage: 'Frequent',
    description: 'Frequently used current-history choices outside the recent section.',
  },
  matches: {
    defaultMessage: 'More matches',
    description: 'Remaining matching choices in bounded identity pages.',
  },
  selected: {
    defaultMessage: 'Selected',
    description: 'Retained exact selected value outside the current choice page.',
  },
  optional: {
    defaultMessage: 'Tags & comment',
    description: 'Disclosure for optional entry metadata.',
  },
  addAnother: {
    defaultMessage: 'Save and add another',
    description:
      'Explicitly confirm this preview, then reset amount and metadata for another entry.',
  },
});
type Choice = { id: string; name: string; category_name?: string; depth?: number };
export function EntryPicker({
  spaceId,
  rootsOnly = false,
  maxDepth,
  kind,
  label,
  selected,
  excluded = [],
  onSelect,
  disabled = false,
  onCreate,
  excludedNames = [],
  keepOpen = false,
  localChoices,
  placeholder,
  invalid = false,
  errorMessage,
}: {
  readonly spaceId: string;
  readonly rootsOnly?: boolean;
  readonly maxDepth?: number;
  readonly kind: 'tag' | 'expense' | 'income';
  readonly localChoices?: readonly Choice[];
  readonly placeholder?: string;
  readonly invalid?: boolean;
  readonly errorMessage?: string;
  readonly label: string;
  readonly selected?: Choice | undefined;
  readonly excluded?: readonly string[];
  readonly onSelect: (value: Choice) => void;
  readonly disabled?: boolean;
  readonly onCreate?: (name: string) => void;
  readonly excludedNames?: readonly string[];
  readonly keepOpen?: boolean;
}): ReactNode {
  const intl = useIntl();
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const expanded = open && !disabled;
  const query = useInfiniteQuery({
    ...entryChoicesQueryOptions(spaceId, { kind, search, rootsOnly, maxDepth }),
    enabled: localChoices === undefined && expanded,
  });
  const groups = useMemo(() => {
    const seen = new Set(excluded);
    return (['recent', 'frequent', 'matches'] as const).map((section) => ({
      section,
      values: (localChoices === undefined
        ? (query.data?.pages.flatMap((page) => page[section]) ?? [])
        : section === 'matches'
          ? localChoices.filter((choice) =>
              choice.name
                .toLocaleLowerCase(intl.locale)
                .includes(search.toLocaleLowerCase(intl.locale)),
            )
          : []
      ).filter((value) => {
        if (seen.has(value.id)) return false;
        seen.add(value.id);
        return true;
      }),
    }));
  }, [query.data, localChoices, excluded, search, intl.locale]);
  const ready = localChoices !== undefined || query.isSuccess;
  const fetching = localChoices === undefined && query.isFetching;
  const existing = groups.flatMap((group) => group.values);
  const canCreate =
    kind === 'tag' &&
    !!onCreate &&
    search.trim().length > 0 &&
    search.length <= 80 &&
    ready &&
    !fetching &&
    !excludedNames.includes(search) &&
    !existing.some((value) => value.name === search);
  const options: SearchableOption[] = groups.flatMap((group) =>
    group.values.map((value) => ({
      ...value,
      group: intl.formatMessage(entryMessages[group.section]),
      section: group.section,
      depth: group.section === 'matches' ? value.depth : undefined,
      category_name: group.section === 'matches' ? value.category_name : undefined,
    })),
  );
  if (canCreate)
    options.push({
      id: 'create-tag',
      name: intl.formatMessage(entryMessages.createTag, { name: search }),
    });
  return (
    <SearchableSelect
      label={label}
      value={selected?.id ?? ''}
      selectedLabel={selected?.name}
      options={options}
      search={search}
      onSearch={setSearch}
      onOpenChange={setOpen}
      disabled={disabled}
      invalid={invalid}
      errorMessage={errorMessage}
      placeholder={
        placeholder ?? intl.formatMessage(onCreate ? entryMessages.findOrCreateTag : common.select)
      }
      keepOpen={keepOpen}
      allowSingleMatch={!!onCreate}
      loading={fetching}
      onChange={(id) => {
        if (id === 'create-tag') onCreate?.(search);
        else {
          const choice = existing.find((value) => value.id === id);
          if (choice) onSelect(choice);
        }
      }}
      onEndReached={
        localChoices === undefined && query.hasNextPage
          ? () => {
              void query.fetchNextPage({ cancelRefetch: false });
            }
          : undefined
      }
      error={
        localChoices === undefined && query.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(query.error))} />
            <button
              type="button"
              onClick={() => {
                if (query.isFetchNextPageError) void query.fetchNextPage();
                else void query.refetch();
              }}
            >
              {intl.formatMessage(common.retry)}
            </button>
          </>
        ) : undefined
      }
    />
  );
}
