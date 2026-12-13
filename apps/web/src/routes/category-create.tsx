import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { defineMessages, FormattedMessage, useIntl } from 'react-intl';
import {
  createCategory,
  type Category,
  type CreateCategoryBody,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { CategoryAppearanceFields, emptyCategoryAppearance } from './category-appearance.js';
import { FormAlert } from './credential-form.js';
import { EntryPicker } from './entry-picker.js';
import { useOptionalFeature } from './feature-preferences.js';
import styles from './workspace.module.css';
export const categoryMessages = defineMessages({
  optionalParent: {
    defaultMessage: 'Appearance and parent category · {parent}',
    description: 'Optional category settings summary with the selected parent name.',
  },
  add: { defaultMessage: 'Add category', description: 'Open the shared category creation form.' },
  name: { defaultMessage: 'Category name', description: 'Name of a new shared category.' },
  parent: {
    defaultMessage: 'Parent category',
    description: 'Optional parent category of the same direction within the four-level limit.',
  },
  root: {
    defaultMessage: 'No parent (top-level category)',
    description: 'Clear a category parent.',
  },
  expense: { defaultMessage: 'Expense', description: 'Expense category direction.' },
  income: { defaultMessage: 'Income', description: 'Income category direction.' },
  save: { defaultMessage: 'Create category', description: 'Create and select a shared category.' },
  cancel: { defaultMessage: 'Cancel', description: 'Close category creation without saving.' },
  retry: {
    defaultMessage: 'Retry creation',
    description: 'Replay the same category creation after an uncertain response.',
  },
  depthHint: {
    defaultMessage:
      'Up to 4 levels, including the top-level category. Transactions can use any level.',
    description: 'Explain category nesting and operation selection.',
  },
  addChild: {
    defaultMessage: 'Add subcategory',
    description: 'Create a child under this category.',
  },
  hint: {
    defaultMessage: 'Categories are shared by transactions, reports and budgets.',
    description: 'Explain the single category directory.',
  },
  optional: {
    defaultMessage: 'Appearance and parent category',
    description: 'Optional category creation settings.',
  },
});
export function CategoryCreate({
  spaceId,
  direction: fixedDirection,
  onCreated,
  onCancel,
  initialParent,
}: {
  spaceId: string;
  initialParent?: { id: string; name: string } | undefined;
  direction?: 'expense' | 'income' | undefined;
  onCreated: (category: Category) => void;
  onCancel: () => void;
}) {
  const intl = useIntl();
  const appearanceEnabled = useOptionalFeature('category_appearance');
  const [appearance, setAppearance] = useState(emptyCategoryAppearance);
  const client = useQueryClient();
  const t = (k: keyof typeof categoryMessages) => intl.formatMessage(categoryMessages[k]);
  const [direction, setDirection] = useState<'expense' | 'income'>(fixedDirection ?? 'expense');
  const [name, setName] = useState('');
  const [parent, setParent] = useState<{ id: string; name: string } | undefined>(initialParent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const attempt = useRef<
    | {
        key: string;
        body: CreateCategoryBody;
        result?: Category;
      }
    | undefined
  >(undefined);
  const lock = useRef(false);
  async function save() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    attempt.current ??= {
      key: crypto.randomUUID(),
      body: {
        name,
        direction,
        parent_id: parent?.id ?? null,
        ...(appearanceEnabled ? appearance : { icon: appearance.icon }),
      },
    };
    try {
      const a = attempt.current;
      if (!a.result) {
        const r = await createCategory(spaceId, a.body, { 'idempotency-key': a.key });
        if (r.status !== 201) throw new Error('category unavailable');
        a.result = r.data;
      }
      await client.invalidateQueries({ queryKey: spaceQueryKey(spaceId, 'entry-choices') });
      await client.invalidateQueries({ queryKey: spaceQueryKey(spaceId, 'reference-management') });
      const result = a.result;
      attempt.current = undefined;
      onCreated({ ...result, name: parent ? `${parent.name} › ${result.name}` : result.name });
    } catch (e) {
      if (
        e instanceof ApiProblem &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 408 &&
        e.status !== 429 &&
        e.code !== 'idempotency_in_progress'
      )
        attempt.current = undefined;
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy}>
      <legend>{t('add')}</legend>
      <p>{t('hint')}</p>
      <p>{t('depthHint')}</p>
      <fieldset disabled={!!attempt.current}>
        {!fixedDirection ? (
          <label className={styles['field']}>
            <select
              aria-label={t('add')}
              value={direction}
              onChange={(e) => {
                setDirection(e.target.value as 'expense' | 'income');
                setParent(undefined);
              }}
            >
              <option value="expense">{t('expense')}</option>
              <option value="income">{t('income')}</option>
            </select>
          </label>
        ) : null}
        <label className={styles['field']}>
          {t('name')}
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <details open={initialParent ? true : undefined}>
          <summary>
            {parent ? (
              <FormattedMessage
                {...categoryMessages.optionalParent}
                values={{ parent: <bdi>{parent.name}</bdi> }}
              />
            ) : (
              t('optional')
            )}
          </summary>
          <CategoryAppearanceFields
            value={appearance}
            onChange={setAppearance}
            advanced={appearanceEnabled}
          />
          <EntryPicker
            spaceId={spaceId}
            kind={direction}
            maxDepth={3}
            label={t('parent')}
            selected={parent}
            onSelect={setParent}
          />
          <button type="button" onClick={() => setParent(undefined)}>
            {t('root')}
          </button>
        </details>
      </fieldset>
      {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
      <button
        type="button"
        disabled={
          !name.trim() ||
          (appearanceEnabled &&
            (!Number.isSafeInteger(appearance.sort_order) ||
              Math.abs(appearance.sort_order) > 1000000))
        }
        onClick={() => void save()}
      >
        {t(attempt.current ? 'retry' : 'save')}
      </button>
      <button type="button" disabled={!!attempt.current} onClick={onCancel}>
        {t('cancel')}
      </button>
    </fieldset>
  );
}
