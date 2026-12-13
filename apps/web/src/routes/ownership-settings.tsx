import { useDemoReadOnly } from '../auth/session.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  getAccountOwners,
  getWalletOwners,
  getPropertyOwners,
  setPropertyOwners,
  setAccountOwners,
  setWalletOwners,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { householdMessages, useHousehold } from './household-fields.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';

const ownershipTargets = {
  account: { read: getAccountOwners, write: setAccountOwners, title: householdMessages.owners },
  wallet: { read: getWalletOwners, write: setWalletOwners, title: householdMessages.walletOwners },
  property: {
    read: getPropertyOwners,
    write: setPropertyOwners,
    title: householdMessages.propertyOwners,
  },
};
export function OwnershipSettings({
  spaceId,
  target,
  id,
  disabled = false,
  suspended = false,
  onPending,
  onDirty,
  onWritePending,
  onSaved,
}: {
  readonly spaceId: string;
  readonly target: keyof typeof ownershipTargets;
  readonly id: string;
  readonly disabled?: boolean;
  readonly suspended?: boolean;
  readonly onPending: (pending: boolean) => void;
  readonly onDirty?: (dirty: boolean) => void;
  readonly onWritePending?: (pending: boolean) => void;
  readonly onSaved?: (previousVersion: number, version: number) => Promise<void>;
}) {
  const intl = useIntl(),
    client = useQueryClient(),
    household = useHousehold(spaceId);
  const t = (key: keyof typeof householdMessages) => intl.formatMessage(householdMessages[key]);
  const editor = ownershipTargets[target];
  const query = useQuery({
    enabled: !suspended,
    queryKey: spaceQueryKey(spaceId, 'ownership', target, id),
    retry: false,
    queryFn: async () => {
      const r = await editor.read(spaceId, id);
      if (r.status !== 200) throw new Error('ownership unavailable');
      return r.data;
    },
  });
  const [draft, setDraft] = useState<{ ids: string[]; version: number }>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [saved, setSaved] = useState(false);
  const attempt = useRef<
    { run: () => Promise<unknown>; committed: boolean; previousVersion: number } | undefined
  >(undefined);
  const lock = useRef(false);
  const pending = busy || !!attempt.current;
  useEffect(() => {
    onDirty?.(!!draft);
    return () => onDirty?.(false);
  }, [draft, onDirty]);
  useEffect(() => {
    onPending(pending);
    return () => onPending(false);
  }, [pending, onPending]);
  const selected = draft?.ids ?? query.data?.person_ids ?? [];
  const readOnly = useDemoReadOnly();
  async function save() {
    if (
      suspended ||
      lock.current ||
      !query.data ||
      (!attempt.current && draft?.version !== query.data.version)
    )
      return;
    const replay = target === 'property' && !!attempt.current;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      if (!attempt.current) {
        const body = {
          expected_version: draft?.version ?? query.data.version,
          person_ids: [...selected],
        };
        const headers = { 'idempotency-key': crypto.randomUUID() };
        attempt.current = {
          committed: false,
          previousVersion: body.expected_version,
          run: () => editor.write(spaceId, id, body, headers),
        };
      }
      if (!attempt.current.committed) {
        onWritePending?.(true);
        await attempt.current.run();
        attempt.current.committed = true;
        onWritePending?.(false);
      }
      // A property valuation uses the inventory version, even if the subsequent owner reads fail.
      if (target === 'property') {
        await client.invalidateQueries(
          { queryKey: spaceQueryKey(spaceId, 'property-objects') },
          { throwOnError: true },
        );
      }
      await client.invalidateQueries(
        { queryKey: spaceQueryKey(spaceId, 'ownership', target, id) },
        { throwOnError: true },
      );
      await client.invalidateQueries(
        { queryKey: spaceQueryKey(spaceId, 'household') },
        { throwOnError: true },
      );
      await onSaved?.(attempt.current.previousVersion, attempt.current.previousVersion + 1);
      attempt.current = undefined;
      setDraft(undefined);
      setSaved(true);
    } catch (e) {
      if (
        !attempt.current?.committed &&
        e instanceof ApiProblem &&
        e.status >= 400 &&
        e.status < 500 &&
        // An access refusal cannot settle a previous ambiguous write.
        !(replay && [401, 403, 404].includes(e.status)) &&
        ![408, 429].includes(e.status) &&
        e.code !== 'idempotency_in_progress'
      ) {
        attempt.current = undefined;
        onWritePending?.(false);
      }
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const stale = !!draft && !!query.data && draft.version !== query.data.version;
  async function reload() {
    if (lock.current || attempt.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const [owners] = await Promise.all([
        query.refetch({ throwOnError: true }),
        household.refetch({ throwOnError: true }),
      ]);
      if (draft && draft.version !== owners.data?.version) setDraft(undefined);
      setError(undefined);
    } catch (e) {
      setError(e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  if (!household.data?.people.length && !household.isError && !pending) return null;
  return (
    <section className={styles['ownershipSettings']}>
      <h2>{intl.formatMessage(editor.title)}</h2>
      {error || query.isError || household.isError ? (
        <FormAlert
          message={problemMessage(problemCodeOf(error ?? query.error ?? household.error))}
        />
      ) : null}
      {readOnly ? (
        <ul>
          {household.data?.people
            .filter((p) => selected.includes(p.id))
            .map((p) => (
              <li key={p.id}>
                <bdi>{p.name}</bdi>
              </li>
            ))}
        </ul>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset
            disabled={
              disabled ||
              pending ||
              !query.data ||
              query.isError ||
              household.isError ||
              stale ||
              ('inherited_from_wallet' in query.data && !!query.data.inherited_from_wallet)
            }
          >
            {household.data?.people
              .filter((p) => !p.archived || selected.includes(p.id))
              .map((p) => (
                <label className={styles['checkboxField']} key={p.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(p.id)}
                    disabled={!selected.includes(p.id) && selected.length >= 16}
                    onChange={(e) => {
                      if (!query.data) return;
                      const ids = e.target.checked
                        ? [...selected, p.id]
                        : selected.filter((id) => id !== p.id);
                      const savedIds = query.data.person_ids;
                      const unchanged =
                        ids.length === savedIds.length && ids.every((id) => savedIds.includes(id));
                      setDraft(
                        unchanged
                          ? undefined
                          : { ids, version: draft?.version ?? query.data.version },
                      );
                      setSaved(false);
                    }}
                  />
                  <bdi>{p.name}</bdi>
                </label>
              ))}
            <button type="submit" disabled={!draft}>
              {t('saveOwners')}
            </button>
          </fieldset>
          {attempt.current ? (
            <button type="button" disabled={busy} onClick={() => void save()}>
              {attempt.current.committed ? intl.formatMessage(common.retryRefresh) : t('retry')}
            </button>
          ) : null}
          {!attempt.current && (error || query.isError || household.isError || stale) ? (
            <button type="button" disabled={disabled || busy} onClick={() => void reload()}>
              {t('reload')}
            </button>
          ) : null}
          {saved ? <p role="status">{t('ownersSaved')}</p> : null}
        </form>
      )}
    </section>
  );
}
