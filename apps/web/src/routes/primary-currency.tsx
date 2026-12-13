import { spaceAssets } from '../api/space-assets.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  getGetSpaceQueryOptions,
  getListSpacesQueryKey,
  updateSpaceSettings,
  type Space,
} from '../api/generated/valtally.js';
import { belongsToSpace } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { SearchableSelect } from './searchable-select.js';
import styles from './workspace.module.css';
import form from '../styles/form.module.css';

const messages = defineMessages({
  title: {
    defaultMessage: 'Primary currency',
    description: 'Shared display currency for reports and monetary equivalents.',
  },
  hint: {
    defaultMessage:
      'Totals use this currency and today’s exchange rates. Original amounts are preserved.',
    description: 'Explain shared reporting currency without changing ledger amounts.',
  },
  save: {
    defaultMessage: 'Save primary currency',
    description: 'Save the shared currency used for monetary equivalents.',
  },
  saved: {
    defaultMessage: 'Primary currency saved.',
    description: 'Confirmation after saving and refreshing the shared display currency.',
  },
  retry: {
    defaultMessage: 'Reload currencies',
    description: 'Reload currency choices and the current space version after a failed request.',
  },
});

export function PrimaryCurrencySettings({
  space,
  className,
}: {
  readonly space: Space;
  readonly className?: string | undefined;
}) {
  const intl = useIntl();
  const client = useQueryClient();
  const current = useQuery(getGetSpaceQueryOptions(space.id));
  const assets = useQuery({
    ...spaceAssets(space.id),
    select: (assets) =>
      assets.filter(
        (asset) =>
          asset.kind === 'fiat' ||
          (asset.contract_address === null &&
            ((asset.code === 'BTC' && (asset.network === null || asset.network === 'bitcoin')) ||
              (asset.code === 'ETH' && (asset.network === null || asset.network === 'ethereum')))),
      ),
  });
  const [draft, setDraft] = useState<{ id: string; tag: string }>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const base = current.data?.status === 200 ? current.data.data.base_asset : space.base_asset;
  const tag = current.data?.status === 200 ? current.data.headers.get('etag') : null;
  const value = draft?.id ?? base.id;
  const writeTag = draft?.tag ?? tag;
  const failure = error ?? current.error ?? assets.error;
  async function reload() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const [fresh, choices] = await Promise.all([current.refetch(), assets.refetch()]);
      const freshTag = fresh.data?.status === 200 ? fresh.data.headers.get('etag') : null;
      if (!fresh.isError && freshTag) {
        setDraft((value) => (value ? { ...value, tag: freshTag } : value));
      }
      setError(fresh.error ?? choices.error ?? undefined);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function save() {
    if (lock.current || !writeTag || value === base.id) return;
    lock.current = true;
    setBusy(true);
    setSaved(false);
    setError(undefined);
    try {
      const result = await updateSpaceSettings(
        space.id,
        { base_asset_id: value },
        { 'if-match': writeTag },
      );
      if (result.status !== 200) throw new Error('currency update unavailable');
      // Both generated and workspace queries include the space ID. Cancel old-rate
      // responses before refreshing all affected amounts, reports and space metadata.
      const predicate = belongsToSpace(space.id);
      await client.cancelQueries({ predicate });
      client.setQueryData(getGetSpaceQueryOptions(space.id).queryKey, result);
      setDraft(undefined);
      await client.invalidateQueries({ predicate }, { throwOnError: true });
      await client.invalidateQueries({ queryKey: getListSpacesQueryKey() });
      setSaved(true);
    } catch (failure) {
      setError(failure);
      // Refresh saved state, retaining the draft's precondition until explicit reload.
      await current.refetch();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className={`${styles['primaryCurrency']} ${className ?? ''}`}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <SearchableSelect
        name="base_asset_id"
        label={intl.formatMessage(messages.title)}
        value={value}
        disabled={busy || assets.isPending || assets.isError || current.isError || !tag}
        options={[
          ...new Map([base, ...(assets.data ?? [])].map((asset) => [asset.id, asset])).values(),
        ].map((asset) => ({
          id: asset.id,
          name: asset.display_name
            ? intl.formatMessage(
                {
                  defaultMessage: '{code} — {name}',
                  description:
                    'Currency code and its custom display name in the currency selector.',
                },
                { code: asset.code, name: asset.display_name },
              )
            : asset.code,
        }))}
        onChange={(id) => {
          if (tag) setDraft({ id, tag: draft?.tag ?? tag });
          setSaved(false);
        }}
      />
      <button
        type="submit"
        className={form['submit']}
        disabled={busy || !tag || assets.isPending || !!failure || value === base.id}
      >
        {intl.formatMessage(messages.save)}
      </button>
      {saved ? <p role="status">{intl.formatMessage(messages.saved)}</p> : null}
      {failure ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(failure))} />
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void reload();
            }}
          >
            {intl.formatMessage(messages.retry)}
          </button>
        </>
      ) : null}
    </form>
  );
}
