import { useDemoReadOnly } from '../auth/session.js';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { useSearchParams } from 'react-router';
import {
  getSpace,
  getGetSpaceQueryKey,
  listPropertyObjects,
  listPropertyValuations,
  type Asset,
  type Space,
} from '../api/generated/valtally.js';
import { spaceQueryKey, refreshSpaceQueries } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { formatExactMoney } from '../i18n/money.js';
import { useAccountGroupSummary, groupMoney } from './account-groups.js';
import { CategoryDecoration } from './category-appearance.js';
import { FormAlert } from './credential-form.js';
import { useSpaceValuation } from './display-money.js';
import { displayDate } from './journal-period.js';
import { ManagementPage } from './management-page.js';
import { OwnershipSettings } from './ownership-settings.js';
import { PropertyForm, type PropertyDraft } from './property-form.js';
import {
  categoryLabel,
  propertyMessages as m,
  type PropertyObject,
} from './property-presentation.js';
import { overviewMessages } from './overview-messages.js';
import { messages as common } from './workspace-messages.js';
import styles from './property.module.css';

function originalMoney(value: string, asset: Asset, locale: string) {
  return formatExactMoney(
    value,
    {
      code: asset.code,
      decimalPlaces: asset.decimal_places,
      displayLabel: asset.short_designation ?? asset.display_name,
    },
    locale,
  );
}
function Valuations({
  space,
  object,
  asset,
}: {
  space: Space;
  object: PropertyObject;
  asset: Asset;
}) {
  const intl = useIntl();
  const history = useInfiniteQuery({
    queryKey: spaceQueryKey(space.id, 'property-valuations', object.id),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const result = await listPropertyValuations(
        space.id,
        object.id,
        pageParam ? { cursor: pageParam } : {},
        { signal },
      );
      if (result.status !== 200) throw new Error('property valuations unavailable');
      return result.data;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    retry: false,
  });
  return (
    <section>
      <h3>{intl.formatMessage(m.history)}</h3>
      {history.isError ? (
        <>
          <FormAlert message={problemMessage(problemCodeOf(history.error))} />
          <button
            type="button"
            onClick={() =>
              void (history.isFetchNextPageError ? history.fetchNextPage() : history.refetch())
            }
          >
            {intl.formatMessage(common.retry)}
          </button>
        </>
      ) : null}
      {history.isPending ? <p role="status">{intl.formatMessage(common.loading)}</p> : null}
      <ul className={styles['history']}>
        {history.data?.pages
          .flatMap((page) => page.valuations)
          .map((v) => (
            <li key={v.effective_date}>
              <time dateTime={v.effective_date}>{displayDate(v.effective_date, intl.locale)}</time>
              <strong>
                <bdi>{originalMoney(v.quantity, asset, intl.locale)}</bdi>
              </strong>
            </li>
          ))}
      </ul>
      {history.hasNextPage && !history.isFetchNextPageError ? (
        <button
          type="button"
          disabled={history.isFetching}
          onClick={() => void history.fetchNextPage()}
        >
          {intl.formatMessage(m.more)}
        </button>
      ) : null}
    </section>
  );
}
export function PropertyWorkspace({
  active = true,
  space,
  onClose,
}: {
  active?: boolean;
  space: Space;
  onClose: () => void;
}) {
  const readOnly = useDemoReadOnly();
  const intl = useIntl(),
    client = useQueryClient(),
    [params] = useSearchParams();
  const initialCategory = params.get('property_category') ?? '';
  const [category, setCategory] = useState(initialCategory);
  // A category deep link can select its sole object once. Null explicitly shows the list.
  const [selectedId, setSelectedId] = useState<string | null | undefined>(
    initialCategory ? undefined : null,
  );
  const [draft, setDraft] = useState<PropertyDraft | undefined>(() =>
    !readOnly && params.get('property_create') === '1' ? { asset: space.base_asset } : undefined,
  );
  const [formKey, setFormKey] = useState(0),
    [frozen, setFrozen] = useState(false),
    [ownersPending, setOwnersPending] = useState(false),
    [saved, setSaved] = useState(false);
  const inventory = useQuery({
    enabled: active,
    queryKey: spaceQueryKey(space.id, 'property-objects'),
    retry: false,
    queryFn: async ({ signal }) => {
      const result = await listPropertyObjects(space.id, { signal });
      if (result.status !== 200) throw new Error('property inventory unavailable');
      return result.data.objects;
    },
  });
  const summary = useAccountGroupSummary(space),
    valuation = useSpaceValuation(space);
  const owned = inventory.data ?? [];
  const categories = [...new Set(owned.map((o) => o.category))].sort((a, b) =>
    categoryLabel(a, intl).localeCompare(categoryLabel(b, intl), intl.locale),
  );
  const visible = owned.filter((o) => !category || o.category === category);
  const autoOpenId = selectedId === undefined && visible.length === 1 ? visible[0]?.id : undefined;
  useEffect(() => {
    if (autoOpenId) setSelectedId(autoOpenId);
  }, [autoOpenId]);
  const object = owned.find((o) => o.id === selectedId);
  const assetFor = (assetId: string) =>
    assetId === space.base_asset.id
      ? space.base_asset
      : valuation.data?.rates.find((r) => r.asset.id === assetId)?.asset;
  const unit = object ? assetFor(object.asset_id) : undefined;
  const legacy =
    summary.data?.groups.some((g) => g.account_group === 'property' && g.account_count !== '0') ??
    false;
  const total = category
    ? summary.data?.property?.categories.find((g) => g.category === category)
    : summary.data?.property;
  function clearEditor() {
    setDraft(undefined);
    setSaved(false);
  }
  function showList() {
    clearEditor();
    setSelectedId(null);
  }
  function newObject() {
    setDraft({ asset: space.base_asset, ...(category ? { category } : {}) });
    setSaved(false);
  }
  async function reopen() {
    const [list, updated] = await Promise.all([
      inventory.refetch({ throwOnError: true }),
      getSpace(space.id),
    ]);
    if (updated.status !== 200) throw new Error('space unavailable');
    client.setQueryData(getGetSpaceQueryKey(space.id), updated);
    const latest = draft?.object ? list.data?.find((o) => o.id === draft.object!.id) : undefined;
    if (draft?.object && !latest) {
      showList();
      return;
    }
    setDraft(
      latest && draft
        ? { object: latest, asset: draft.asset }
        : { asset: updated.data.base_asset, ...(category ? { category } : {}) },
    );
    setFormKey((k) => k + 1);
  }
  const missingOriginal = visible.some((o) => !assetFor(o.asset_id));
  const readError = inventory.error ?? (!object ? summary.error : null);
  return (
    <ManagementPage
      title={intl.formatMessage(m.title)}
      onClose={onClose}
      canClose={!frozen}
      editor={!!object || !!draft}
      onBack={draft ? clearEditor : showList}
    >
      <div className={styles['stack']}>
        {draft ? (
          <PropertyForm
            key={formKey}
            space={space}
            draft={draft}
            categories={categories}
            legacy={legacy}
            onBusy={setFrozen}
            onCancel={clearEditor}
            onRefresh={() => refreshSpaceQueries(client, space.id)}
            onDone={(objectId) => {
              clearEditor();
              setSelectedId(objectId);
              setSaved(true);
            }}
            onReload={reopen}
          />
        ) : (
          <>
            {saved ? <p role="status">{intl.formatMessage(m.saved)}</p> : null}
            {readError ? (
              <>
                <FormAlert message={problemMessage(problemCodeOf(readError))} />
                <button
                  type="button"
                  onClick={() => void Promise.all([inventory.refetch(), summary.refetch()])}
                >
                  {intl.formatMessage(common.retry)}
                </button>
              </>
            ) : null}
            {missingOriginal || (object && !unit) ? (
              <p role="status" className={styles['actions']}>
                <span>
                  {valuation.isPending
                    ? intl.formatMessage(common.loading)
                    : intl.formatMessage(m.unavailable)}
                </span>
                {!valuation.isPending ? (
                  <button type="button" onClick={() => void valuation.refetch()}>
                    {intl.formatMessage(common.retry)}
                  </button>
                ) : null}
              </p>
            ) : null}
            {object ? (
              <>
                <div>
                  <button type="button" disabled={frozen} onClick={showList}>
                    {intl.formatMessage(m.back)}
                  </button>
                </div>
                <div className={styles['heading']}>
                  <h2>
                    <CategoryDecoration icon={object.icon} /> <bdi>{object.name}</bdi>
                  </h2>
                  <small>
                    <bdi>{categoryLabel(object.category, intl)}</bdi>
                  </small>
                </div>
                <div className={styles['heading']}>
                  {unit ? (
                    <strong className={styles['subtotal']}>
                      <bdi>{originalMoney(object.latest.quantity, unit, intl.locale)}</bdi>
                    </strong>
                  ) : null}
                  {!readOnly ? (
                    <button
                      type="button"
                      disabled={
                        !unit ||
                        ownersPending ||
                        frozen ||
                        !inventory.isSuccess ||
                        inventory.fetchStatus !== 'idle'
                      }
                      onClick={() => {
                        if (unit) {
                          setDraft({ object, asset: unit });
                          setSaved(false);
                        }
                      }}
                    >
                      {intl.formatMessage(m.update)}
                    </button>
                  ) : null}
                </div>
                <OwnershipSettings
                  key={object.id}
                  spaceId={space.id}
                  target="property"
                  suspended={!active}
                  id={object.id}
                  onPending={setOwnersPending}
                  onWritePending={setFrozen}
                />
                {active && unit ? <Valuations space={space} object={object} asset={unit} /> : null}
              </>
            ) : (
              <>
                <div className={styles['heading']}>
                  <h2>{intl.formatMessage(m.all)}</h2>
                  {!readOnly ? (
                    <button type="button" onClick={newObject}>
                      {intl.formatMessage(m.add)}
                    </button>
                  ) : null}
                </div>
                {owned.length || category ? (
                  <label className={styles['field']}>
                    {intl.formatMessage(m.type)}
                    <select
                      value={category}
                      onChange={(e) => {
                        setCategory(e.target.value);
                        setSelectedId(null);
                        setSaved(false);
                      }}
                    >
                      <option value="">{intl.formatMessage(m.all)}</option>
                      {[...new Set([...categories, ...(category ? [category] : [])])].map((c) => (
                        <option key={c} value={c}>
                          {categoryLabel(c, intl)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {total && total.count !== '0' && summary.data ? (
                  <div className={styles['heading']}>
                    <span>{intl.formatMessage(m.byLatest, { count: Number(total.count) })}</span>
                    <strong>
                      <bdi>{groupMoney(total.subtotal, summary.data.asset, intl.locale)}</bdi>
                    </strong>
                  </div>
                ) : null}
                {total?.valuation_complete === false ? (
                  <small>{intl.formatMessage(overviewMessages.partialAmount)}</small>
                ) : null}
                {inventory.isPending ? (
                  <p role="status">{intl.formatMessage(common.loading)}</p>
                ) : null}
                {inventory.isSuccess && !visible.length ? (
                  <p>{intl.formatMessage(category ? m.noMatches : m.empty)}</p>
                ) : null}
                {legacy ? <p className={styles['muted']}>{intl.formatMessage(m.legacy)}</p> : null}
                <ul className={styles['rows']}>
                  {visible.map((o) => {
                    const asset = assetFor(o.asset_id);
                    return (
                      <li key={o.id}>
                        <button
                          type="button"
                          className={styles['row']}
                          onClick={() => {
                            setSelectedId(o.id);
                            setSaved(false);
                          }}
                        >
                          <CategoryDecoration icon={o.icon} />
                          <span>
                            <bdi>{o.name}</bdi>
                            <small>
                              <bdi>{categoryLabel(o.category, intl)}</bdi>
                            </small>
                          </span>
                          <span className={styles['end']}>
                            {asset ? (
                              <strong>
                                <bdi>{originalMoney(o.latest.quantity, asset, intl.locale)}</bdi>
                              </strong>
                            ) : null}
                            <small>
                              <time dateTime={o.latest.effective_date}>
                                {displayDate(o.latest.effective_date, intl.locale)}
                              </time>
                            </small>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </ManagementPage>
  );
}
