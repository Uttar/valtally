import { useDemoReadOnly } from '../../auth/session.js';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  getGetPreferencesQueryKey,
  useGetPreferences,
  updatePreferences,
  type UpdatePreferencesBody,
} from '../../api/generated/valtally.js';
import { problemMessage } from '../../auth/problems.js';
import { problemCodeOf } from '../../auth/session.js';
import { FormAlert } from '../../routes/credential-form.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
import type { ReportSelection } from './filters.js';
import type { ReportPeriod } from './period.js';
import { defaultReportSettings, reportDefinitionKey, type ReportSettings } from './settings.js';
import styles from './view.module.css';

const messages = defineMessages({
  presets: {
    defaultMessage: 'Saved reports',
    description: 'Choose a saved report for this space.',
  },
  save: {
    defaultMessage: 'Save report',
    description: 'Open the name field to save the complete report settings.',
  },
  name: {
    defaultMessage: 'Report name',
    description: 'Name for a new saved report.',
  },
  confirm: {
    defaultMessage: 'Save report',
    description: 'Save the named report to this account.',
  },
  cancel: { defaultMessage: 'Cancel', description: 'Close the new report form.' },
  remove: {
    defaultMessage: 'Delete saved report',
    description: 'Delete only the selected saved report preset; current filters stay applied.',
  },
  saved: {
    defaultMessage: 'Report saved.',
    description: 'Confirmation after saving report settings.',
  },
  removed: {
    defaultMessage: 'Report deleted.',
    description: 'Confirmation after deleting a saved report preset.',
  },
  duplicate: {
    defaultMessage: 'Use a different preset name.',
    description: 'An existing report already has this name in the current space.',
  },
  limit: {
    defaultMessage: 'You can save up to 30 reports. Delete one before adding another.',
    description: 'Explain the report preset limit.',
  },
  retry: {
    defaultMessage: 'Reload saved reports',
    description: 'Retry loading account reports.',
  },
});
export type ReportPreset = NonNullable<UpdatePreferencesBody['report_presets']>[number];
export function ReportPresets({
  spaceId,
  filters,
  period,
  assetId,
  settings,
  valid = true,
  onApply,
}: {
  readonly spaceId: string;
  readonly filters: ReportSelection;
  readonly period: ReportPeriod;
  readonly assetId: string;
  readonly settings: ReportSettings;
  readonly valid?: boolean;
  readonly onApply: (preset: ReportPreset) => void;
}) {
  const intl = useIntl();
  const client = useQueryClient();
  const preferences = useGetPreferences();
  const current = preferences.data?.status === 200 ? preferences.data : undefined;
  const readOnly = useDemoReadOnly();
  const presets = current?.data.report_presets ?? [];
  const available = presets.filter((preset) => preset.space_id === spaceId);
  const [selected, setSelected] = useState('');
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState<'saved' | 'removed'>();
  const lock = useRef(false);
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const duplicate = available.some((preset) => preset.name === name.trim());
  const active = available.find((preset) => preset.id === selected);
  const matches =
    active &&
    reportDefinitionKey(
      active.period,
      active.asset_id ?? '',
      active.filters,
      active.settings ?? defaultReportSettings,
    ) === reportDefinitionKey(period, assetId, filters, settings);
  useEffect(() => {
    if (selected && !matches) setSelected('');
  }, [selected, matches]);
  const disabled = busy || preferences.isFetching || !current?.headers.get('etag');
  async function persist(next: ReportPreset[], action: 'saved' | 'removed') {
    const tag = current?.headers.get('etag');
    if (!current || !tag || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    try {
      const result = await updatePreferences(
        { ui_locale: current.data.ui_locale, report_presets: next },
        { 'if-match': tag },
      );
      if (result.status !== 200) throw new Error('preferences unavailable');
      client.setQueryData(getGetPreferencesQueryKey(), result);
      setStatus(action);
      setNaming(false);
      setName('');
      setSelected(action === 'saved' ? next.at(-1)!.id : '');
    } catch (failure) {
      setError(failure);
      // Reload a competing version before an explicit retry; never overwrite a stale list.
      await preferences.refetch();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className={styles['presets']}>
      <SearchableSelect
        name="report-presets"
        label={t('presets')}
        showLabel={false}
        value={available.some((preset) => preset.id === selected) ? selected : ''}
        options={available.map((preset) => ({ id: preset.id, name: preset.name }))}
        emptyLabel={t('presets')}
        disabled={disabled}
        onChange={(id) => {
          const preset = available.find((item) => item.id === id);
          setSelected(id);
          setStatus(undefined);
          if (preset) onApply(preset);
        }}
      />
      {readOnly ? null : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setNaming(!naming);
            setStatus(undefined);
          }}
        >
          {t('save')}
        </button>
      )}
      {!readOnly && selected && available.some((preset) => preset.id === selected) ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            void persist(
              presets.filter((preset) => preset.id !== selected),
              'removed',
            )
          }
        >
          {t('remove')}
        </button>
      ) : null}
      {!readOnly && naming ? (
        <form
          className={styles['presetForm']}
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || !name.trim() || duplicate || presets.length >= 30) return;
            void persist(
              [
                ...presets,
                {
                  id: crypto.randomUUID(),
                  space_id: spaceId,
                  name: name.trim(),
                  period,
                  filters,
                  settings,
                  ...(assetId ? { asset_id: assetId } : {}),
                },
              ],
              'saved',
            );
          }}
        >
          <label>
            <span>{t('name')}</span>
            <input
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
            />
          </label>
          <button
            type="submit"
            disabled={disabled || !valid || !name.trim() || duplicate || presets.length >= 30}
          >
            {t('confirm')}
          </button>
          <button type="button" disabled={busy} onClick={() => setNaming(false)}>
            {t('cancel')}
          </button>
          {duplicate || presets.length >= 30 ? (
            <p role="status">{t(duplicate ? 'duplicate' : 'limit')}</p>
          ) : null}
        </form>
      ) : null}
      {status ? <p role="status">{t(status)}</p> : null}
      {error || preferences.error ? (
        <FormAlert message={problemMessage(problemCodeOf(error ?? preferences.error))} />
      ) : null}
      {preferences.error ? (
        <button type="button" onClick={() => void preferences.refetch()}>
          {t('retry')}
        </button>
      ) : null}
    </div>
  );
}
