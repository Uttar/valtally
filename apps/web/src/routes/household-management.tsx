import { useDemoReadOnly } from '../auth/session.js';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  setPerson,
  setTransactionField,
  type GetHousehold200FieldsItem,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { householdMessages, orderedFieldOptions, useHousehold } from './household-fields.js';
import { ManagementPage } from './management-page.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';
type Draft =
  | { kind: 'person'; id: string; version: number; name: string; archived: boolean }
  | ({ kind: 'field' } & Omit<GetHousehold200FieldsItem, 'kind'>);
export function HouseholdManagement({
  space,
  mode,
  onClose,
  onSaved,
}: {
  readonly space: Space;
  readonly mode: 'family' | 'fields';
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void>;
}) {
  const readOnly = useDemoReadOnly();
  const Card = readOnly ? 'div' : 'button';
  const intl = useIntl(),
    client = useQueryClient(),
    query = useHousehold(space.id);
  const t = (k: keyof typeof householdMessages) => intl.formatMessage(householdMessages[k]);
  const c = (k: keyof typeof common) => intl.formatMessage(common[k]);
  const [draft, setDraft] = useState<Draft>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const [showArchived, setShowArchived] = useState(false);
  const lock = useRef(false),
    attempt = useRef<{ run: () => Promise<unknown>; committed: boolean } | undefined>(undefined);
  const disabled = busy || !!attempt.current;
  const reset = () => {
    setDraft(undefined);
    setError(undefined);
  };
  async function save() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (!attempt.current && draft) {
        const d = structuredClone(draft),
          headers = { 'idempotency-key': crypto.randomUUID() };
        attempt.current = {
          committed: false,
          run: () =>
            d.kind === 'person'
              ? setPerson(
                  space.id,
                  d.id,
                  { expected_version: d.version, name: d.name, archived: d.archived },
                  headers,
                )
              : setTransactionField(
                  space.id,
                  d.id,
                  {
                    expected_version: d.version,
                    name: d.name,
                    archived: d.archived,
                    applies_to: d.applies_to,
                    options: d.options,
                  },
                  headers,
                ),
        };
      }
      const pending = attempt.current;
      if (!pending) return;
      if (!pending.committed) {
        await pending.run();
        pending.committed = true;
      }
      await client.invalidateQueries({ queryKey: spaceQueryKey(space.id, 'household') });
      await onSaved();
      attempt.current = undefined;
      setDraft(undefined);
    } catch (e) {
      if (
        e instanceof ApiProblem &&
        e.status >= 400 &&
        e.status < 500 &&
        ![408, 429].includes(e.status) &&
        e.code !== 'idempotency_in_progress'
      )
        attempt.current = undefined;
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function reload() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const r = await query.refetch();
      if (r.error) throw r.error;
      setDraft(undefined);
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <ManagementPage
      title={t(mode === 'fields' ? 'fields' : 'title')}
      onClose={onClose}
      canClose={!disabled}
      editor={!!draft}
      onBack={reset}
    >
      {error || query.isError ? (
        <FormAlert message={problemMessage(problemCodeOf(error ?? query.error))} />
      ) : null}
      {query.isError ? <button onClick={() => void query.refetch()}>{c('retry')}</button> : null}
      {!draft ? (
        <>
          <div className={styles['sectionToolbar']}>
            {readOnly ? null : (
              <button
                className={styles['primary']}
                disabled={disabled || !query.data}
                onClick={() =>
                  setDraft(
                    mode === 'fields'
                      ? {
                          kind: 'field',
                          id: crypto.randomUUID(),
                          name: '',
                          version: 0,
                          archived: false,
                          applies_to: ['expense'],
                          options: [{ id: crypto.randomUUID(), name: '', archived: false }],
                        }
                      : {
                          kind: 'person',
                          id: crypto.randomUUID(),
                          name: '',
                          version: 0,
                          archived: false,
                        },
                  )
                }
              >
                {t(mode === 'fields' ? 'addField' : 'addPerson')}
              </button>
            )}
            <label className={styles['checkboxField']}>
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              {t('showArchived')}
            </label>
          </div>
          {query.data &&
          !query.isError &&
          (mode === 'family' ? query.data.people : query.data.fields).filter(
            (row) => showArchived || !row.archived,
          ).length === 0 ? (
            <p>{t(mode === 'family' ? 'emptyPeople' : 'emptyFields')}</p>
          ) : null}
          <ul className={styles['configurationCards']}>
            {mode === 'family'
              ? query.data?.people
                  .filter((p) => showArchived || !p.archived)
                  .map((p) => (
                    <li key={p.id}>
                      <Card
                        className={styles['configurationCard']}
                        onClick={readOnly ? undefined : () => setDraft({ kind: 'person', ...p })}
                      >
                        <strong>
                          <bdi>{p.name}</bdi>
                        </strong>
                        {p.archived ? (
                          <span>{t('archived')}</span>
                        ) : readOnly ? null : (
                          <span>{t('edit')}</span>
                        )}
                      </Card>
                    </li>
                  ))
              : query.data?.fields
                  .filter((f) => showArchived || !f.archived)
                  .map((f) => (
                    <li key={f.id}>
                      <Card
                        className={styles['configurationCard']}
                        onClick={
                          readOnly
                            ? undefined
                            : () => setDraft({ ...structuredClone(f), kind: 'field' })
                        }
                      >
                        <span>
                          <strong>
                            <bdi>{f.name}</bdi>
                          </strong>
                          <small>{f.applies_to.map((k) => c(k)).join(' · ')}</small>
                        </span>
                        <span className={styles['optionChips']}>
                          {orderedFieldOptions(f.options, intl.locale)
                            .filter((o) => !o.archived)
                            .map((o) => (
                              <bdi key={o.id}>{o.name}</bdi>
                            ))}
                        </span>
                        {f.archived ? (
                          <span>{t('archived')}</span>
                        ) : readOnly ? null : (
                          <span>{t('edit')}</span>
                        )}
                      </Card>
                    </li>
                  ))}
          </ul>
        </>
      ) : (
        <div className={draft.kind === 'field' ? styles['fieldDesigner'] : undefined}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={disabled}>
              <label className={styles['field']}>
                <span>{t(draft.kind === 'person' ? 'personName' : 'fieldName')}</span>
                <input
                  required
                  maxLength={80}
                  value={draft.name}
                  placeholder={draft.kind === 'field' ? t('fieldExample') : undefined}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              {draft.version > 0 ? (
                <label className={styles['checkboxField']}>
                  <input
                    type="checkbox"
                    checked={draft.archived}
                    onChange={(e) => setDraft({ ...draft, archived: e.target.checked })}
                  />
                  {t('archived')}
                </label>
              ) : null}
              {draft.kind === 'field' ? (
                <>
                  <fieldset className={styles['kindChoices']}>
                    <legend>{t('applies')}</legend>
                    {(['expense', 'income', 'transfer'] as const).map((kind) => (
                      <label className={styles['checkboxField']} key={kind}>
                        <input
                          type="checkbox"
                          checked={draft.applies_to.includes(kind)}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              applies_to: e.target.checked
                                ? [...draft.applies_to, kind]
                                : draft.applies_to.filter((k) => k !== kind),
                            })
                          }
                        />
                        {c(kind)}
                      </label>
                    ))}
                  </fieldset>
                  <fieldset className={styles['optionEditor']}>
                    <legend>{t('options')}</legend>
                    <p>{t('alphabeticalOptions')}</p>
                    {draft.options.map((o, i) => (
                      <div className={styles['optionEditorRow']} key={o.id}>
                        <input
                          aria-label={t('optionName')}
                          required
                          maxLength={80}
                          placeholder={t('optionExample')}
                          value={o.name}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              options: draft.options.map((v, n) =>
                                n === i ? { ...v, name: e.target.value } : v,
                              ),
                            })
                          }
                        />
                        {query.data?.fields
                          .find((f) => f.id === draft.id)
                          ?.options.some((v) => v.id === o.id) ? (
                          <label className={styles['checkboxField']}>
                            <input
                              type="checkbox"
                              checked={!o.archived}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  options: draft.options.map((v, n) =>
                                    n === i ? { ...v, archived: !e.target.checked } : v,
                                  ),
                                })
                              }
                            />
                            {t('visible')}
                          </label>
                        ) : (
                          <button
                            type="button"
                            disabled={draft.options.length === 1}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                options: draft.options.filter((v) => v.id !== o.id),
                              })
                            }
                          >
                            {t('removeOption')}
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      disabled={draft.options.length >= 32}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          options: [
                            ...draft.options,
                            { id: crypto.randomUUID(), name: '', archived: false },
                          ],
                        })
                      }
                    >
                      {t('addOption')}
                    </button>
                  </fieldset>
                </>
              ) : null}
              <div className={styles['actions']}>
                <button
                  className={styles['primary']}
                  type="submit"
                  disabled={draft.kind === 'field' && draft.applies_to.length === 0}
                >
                  {t('save')}
                </button>
                <button type="button" onClick={reset}>
                  {t('cancel')}
                </button>
              </div>
            </fieldset>
            {attempt.current ? (
              <button type="button" disabled={busy} onClick={() => void save()}>
                {t('retry')}
              </button>
            ) : null}
            {error instanceof ApiProblem && error.status === 412 ? (
              <button type="button" disabled={disabled} onClick={() => void reload()}>
                {t('reload')}
              </button>
            ) : null}
          </form>
          {draft.kind === 'field' ? (
            <aside className={styles['fieldPreview']}>
              <h2>{t('preview')}</h2>
              <label className={styles['field']}>
                <bdi>{draft.name || t('fieldName')}</bdi>
                <select key={draft.id} defaultValue="">
                  <option value="">{t('unspecified')}</option>
                  {orderedFieldOptions(draft.options, intl.locale)
                    .filter((o) => !o.archived && o.name.trim())
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                </select>
              </label>
            </aside>
          ) : null}
        </div>
      )}
    </ManagementPage>
  );
}
