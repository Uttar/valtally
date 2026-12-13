import { useInfiniteQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { listCategories, type Category } from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { CategoryDecoration } from './category-appearance.js';
import { categoryMessages } from './category-create.js';
import { CategoryName } from './category-name.js';
import { FormAlert } from './credential-form.js';
import { useOptionalFeature } from './feature-preferences.js';
import { messages as common } from './workspace-messages.js';
import styles from './category-tree.module.css';

const messages = defineMessages({
  expand: { defaultMessage: 'Expand {name}', description: 'Show the children of a category.' },
  collapse: { defaultMessage: 'Collapse {name}', description: 'Hide the children of a category.' },
  editNamed: {
    defaultMessage: 'Edit category {name}',
    description: 'Accessible name of the category name edit action.',
  },
  more: {
    defaultMessage: 'Show more categories',
    description: 'Load the next page of sibling categories.',
  },
  empty: { defaultMessage: 'No categories yet.', description: 'Empty category tree branch.' },
  filteredEmpty: {
    defaultMessage: 'No matching categories.',
    description: 'Empty category tree after filtering by expense or income.',
  },
  subcategory: {
    defaultMessage: 'Subcategory',
    description: 'Compact add-subcategory action; its accessible name includes the add action.',
  },
});
type Props = {
  spaceId: string;
  onEdit: (category: Category) => void;
  onAdd: (category: Category) => void;
  direction?: 'expense' | 'income' | undefined;
  order?: 'id' | 'manual' | 'alphabetical' | undefined;
};

/** Each expanded branch reads only its own bounded pages; no load-all directory. */
export function CategoryTree({
  spaceId,
  onEdit,
  onAdd,
  parentId,
  direction,
  order,
}: Props & { parentId?: string }) {
  const intl = useIntl();
  const appearance = useOptionalFeature('category_appearance');
  const query = useInfiniteQuery({
    queryKey: spaceQueryKey(
      spaceId,
      'reference-management',
      'tree',
      parentId,
      appearance,
      direction,
      order,
    ),
    initialPageParam: undefined as string | undefined,
    retry: false,
    queryFn: async ({ signal, pageParam }) => {
      const r = await listCategories(
        spaceId,
        {
          state: 'active',
          limit: '50',
          ...(direction ? { direction } : {}),
          ...(parentId ? { parent_id: parentId } : { roots_only: true }),
          order: order ?? (appearance ? 'manual' : 'id'),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      );
      if (r.status !== 200) throw new Error('category tree unavailable');
      return r.data;
    },
    getNextPageParam: (page) => page.next_cursor ?? undefined,
  });
  const rows = query.data?.pages.flatMap((page) => page.categories) ?? [];
  return (
    <>
      {query.isPending ? <p role="status">{intl.formatMessage(common.loading)}</p> : null}
      {query.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(query.error))} />
          <button type="button" onClick={() => void query.refetch()}>
            {intl.formatMessage(common.retry)}
          </button>
        </>
      ) : null}
      {query.isSuccess && !rows.length ? (
        <p>{intl.formatMessage(direction ? messages.filteredEmpty : messages.empty)}</p>
      ) : null}
      <ul className={styles['tree']}>
        {rows.map((row) => (
          <CategoryNode
            key={row.id}
            row={row}
            spaceId={spaceId}
            onEdit={onEdit}
            onAdd={onAdd}
            direction={direction}
            order={order}
          />
        ))}
      </ul>
      {query.hasNextPage ? (
        <button
          type="button"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {intl.formatMessage(messages.more)}
        </button>
      ) : null}
    </>
  );
}
function CategoryNode({ row, ...props }: Props & { row: Category }) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className={styles['node']}>
      <div className={styles['row']}>
        {row.has_children ? (
          <button
            type="button"
            className={styles['toggle']}
            aria-expanded={open}
            aria-controls={id}
            aria-label={intl.formatMessage(open ? messages.collapse : messages.expand, {
              name: row.name,
            })}
            onClick={() => setOpen((value) => !value)}
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d={open ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
            </svg>
          </button>
        ) : (
          <span className={styles['spacer']} />
        )}
        <button
          type="button"
          className={styles['name']}
          onClick={() => props.onEdit(row)}
          aria-label={intl.formatMessage(messages.editNamed, { name: row.name })}
        >
          <CategoryDecoration {...row} />
          <CategoryName id={`${id}-category`} name={row.name} direction={row.direction} />
        </button>
        <small className={styles['direction']} data-direction={row.direction}>
          {intl.formatMessage(categoryMessages[row.direction])}
        </small>
        <div className={styles['actions']}>
          {(row.depth ?? 1) < 4 ? (
            <button
              type="button"
              aria-labelledby={`${id}-add ${id}-category`}
              onClick={() => {
                setOpen(true);
                props.onAdd(row);
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span className={styles['actionText']}>
                {intl.formatMessage(messages.subcategory)}
              </span>
              <span hidden id={`${id}-add`}>
                {intl.formatMessage(categoryMessages.addChild)}
              </span>
            </button>
          ) : null}
        </div>
      </div>
      <div id={id} hidden={!open} className={styles['children']}>
        {open && row.has_children ? <CategoryTree {...props} parentId={row.id} /> : null}
      </div>
    </li>
  );
}
