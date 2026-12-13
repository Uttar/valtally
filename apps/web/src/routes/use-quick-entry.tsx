import { listJournalHistory } from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { useOptionalFeature } from './feature-preferences.js';
import { feeMessages, transferInputQuantity } from './transfer-fee.js';
import { nextMonthlyPaymentDate } from '../plugins/calendar/dates.js';
import { usePluginEnabled } from '../plugins/provider.js';
import { setSchedule, type SetScheduleBody } from '../api/generated/valtally.js';
import {
  itemAtoms,
  itemAmountFromAtoms,
  itemDrafts,
  localizeItemDraft,
  parseItemDrafts,
  useItemization,
  type ItemDraft,
} from './transaction-items.js';
import { type FieldSelection } from './household-fields.js';
import { useDisplayMoney } from './display-money.js';
import { useSession } from '../auth/session.js';
import { useEffect, useId, useReducer, useRef, useState, type FormEvent } from 'react';
import { useIntl } from 'react-intl';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  commitFeeTransfer,
  commitItemizedTransaction,
  commitJournalCorrection,
  commitTransaction,
  commitTransfer,
  getAccount,
  listAccounts,
  previewFeeTransfer,
  previewItemizedTransaction,
  previewJournalCorrection,
  previewTransaction,
  previewTransfer,
  type Account,
  type Category,
  type FeeTransferPreview,
  type ItemizedTransactionPreview,
  type ListJournalHistory200RevisionsItem,
  type PreviewJournalCorrection200,
  type PreviewJournalCorrectionBody,
  type Space,
  type TransactionPreview,
  type TransferPreview,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { formatExactDecimal, parseExactMoneyExpression } from '../i18n/money.js';
import { localToday } from './journal-period.js';
import { messages } from './workspace-messages.js';
import type { DuplicateEntrySeed } from './duplicate-entry.js';
import {
  scheduleReplacementBody,
  type ScheduleEditSeed,
  type ScheduleReplacementBody,
} from '../plugins/calendar/schedule-edit.js';

type Preview =
  | {
      kind: 'correction';
      value: PreviewJournalCorrection200;
      command: PreviewJournalCorrectionBody;
    }
  | { kind: 'transaction'; value: TransactionPreview | ItemizedTransactionPreview }
  | { kind: 'transfer'; value: TransferPreview | FeeTransferPreview };

/** Editing permits changes; previewing/saving freeze inputs. Unknown retains the
 * exact attempt and idempotency key. Refresh failures retry reads only, never writes.
 */
type Phase =
  'editing' | 'previewing' | 'saving' | 'unknown' | 'refreshing' | 'saved' | 'refresh_failed';
export type QuickEntryProps = {
  readonly onDetails?: (() => void) | undefined;
  readonly onDelete?: ((revision: ListJournalHistory200RevisionsItem) => void) | undefined;
  readonly onDuplicate?: ((revision: ListJournalHistory200RevisionsItem) => void) | undefined;
  readonly duplicateSource?: DuplicateEntrySeed | undefined;
  readonly scheduleDate?: string | undefined;
  readonly scheduleEdit?: ScheduleEditSeed | undefined;
  readonly scheduleSource?: ListJournalHistory200RevisionsItem | undefined;
  readonly correction?:
    { revision: ListJournalHistory200RevisionsItem; categoryName: string | undefined } | undefined;
  readonly space: Space;
  readonly initialAccountId?: string | undefined;
  readonly onClose: () => void;
  readonly onSaved: () => Promise<void>;
};
export function useQuickEntry({
  space,
  initialAccountId,
  onClose,
  onSaved,
  correction,
  scheduleDate,
  scheduleSource,
  duplicateSource,
  scheduleEdit,
}: QuickEntryProps) {
  const intl = useIntl();
  const money = useDisplayMoney();
  const queryClient = useQueryClient();
  const session = useSession();
  const lastAccountKey = ['entry-last-account', session.data?.data.user?.id, space.id];
  // A deliberately session-only value: normal query GC is bounded, while this
  // explicit memory must survive closing the drawer and is cleared on sign-out.
  const { data: rememberedAccount } = useQuery<string | null>({
    queryKey: lastAccountKey,
    queryFn: () => null,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const formRef = useRef<HTMLFormElement>(null);
  const [added, setAdded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [unchangedAfterSave, setUnchangedAfterSave] = useState(false);
  const [entryGeneration, setEntryGeneration] = useState(0);
  const tagHintId = useId();
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const initial = correction?.revision;
  const revisionSeed = initial ?? scheduleSource;
  const seed = revisionSeed ?? duplicateSource;
  const calendarEnabled = usePluginEnabled('calendar');
  const [scheduled, setScheduled] = useState(!!scheduleDate || !!scheduleSource || !!scheduleEdit);
  const [frequency, setFrequency] = useState<NonNullable<SetScheduleBody['frequency']>>(
    scheduleEdit?.frequency ?? (scheduleSource ? 'monthly' : 'once'),
  );
  const [postingMode, setPostingMode] = useState<'automatic' | 'confirmation'>(
    scheduleEdit?.postingMode ?? 'confirmation',
  );
  const [endDate, setEndDate] = useState(scheduleEdit?.endDate ?? '');
  const scheduleAttempt = useRef<
    | {
        id: string;
        key: string;
        body: ScheduleReplacementBody;
        committed?: boolean;
        uncertain?: boolean;
      }
    | undefined
  >(undefined);
  const itemization =
    useItemization() || !!duplicateSource?.items?.length || !!scheduleEdit?.items.length;
  const seedFee = scheduleEdit?.fee ?? seed?.fee;
  const feesEnabled =
    useOptionalFeature('fx_fees') ||
    !!scheduleSource?.fee ||
    !!duplicateSource?.fee ||
    !!scheduleEdit?.fee;
  const [feeTouched, setFeeTouched] = useState(false);
  const [feeQuantity, setFeeQuantity] = useState(
    seedFee ? formatExactDecimal(seedFee.quantity, intl.locale) : '',
  );
  const [feeIncluded, setFeeIncluded] = useState(seedFee?.included_in_source ?? false);
  const [feeCategory, setFeeCategory] = useState<{ id: string; name: string } | undefined>(
    seedFee
      ? {
          id: seedFee.category_id,
          name:
            scheduleEdit?.feeCategoryName ??
            seed?.fee_category_name ??
            intl.formatMessage(feeMessages.category),
        }
      : undefined,
  );
  const [quantityTouched, setQuantityTouched] = useState(false);
  const [items, setItems] = useState<ItemDraft[]>(() =>
    itemDrafts(scheduleEdit?.items ?? seed?.items ?? [], intl.locale),
  );
  const [itemsTouched, setItemsTouched] = useState(false);
  const sourceLeg = seed?.legs.find(
    (leg) => seed.kind !== 'transfer' || leg.quantity.startsWith('-'),
  );
  const destinationLeg =
    seed?.kind === 'transfer' ? seed.legs.find((leg) => !leg.quantity.startsWith('-')) : undefined;
  const [baseline, setBaseline] = useState(initial);
  const [loadedCurrent, setLoadedCurrent] = useState<ListJournalHistory200RevisionsItem>();
  const [expectedRevisionId, setExpectedRevisionId] = useState(initial?.revision_id);
  const [stale, setStale] = useState(false);
  const [scheduleStale, setScheduleStale] = useState(false);
  const [mode, setMode] = useState<'expense' | 'income' | 'transfer'>(
    scheduleEdit?.mode ?? (seed?.kind === 'opening' ? 'expense' : (seed?.kind ?? 'expense')),
  );
  const [date, setDate] = useState(
    scheduleEdit?.date ??
      scheduleDate ??
      (scheduleSource
        ? nextMonthlyPaymentDate(scheduleSource.effective_date, localToday(space.timezone))
        : seed?.effective_date) ??
      localToday(space.timezone),
  );
  const [accountId, setAccountId] = useState(
    scheduleEdit?.sourceAccountId ??
      sourceLeg?.account_id ??
      (initialAccountId || rememberedAccount) ??
      '',
  );
  const [destinationId, setDestinationId] = useState(
    scheduleEdit?.destinationAccountId ?? destinationLeg?.account_id ?? '',
  );
  const [category, setCategory] = useState<Pick<Category, 'id' | 'name' | 'direction'> | undefined>(
    scheduleEdit?.category ??
      (seed?.category_id
        ? {
            id: seed.category_id,
            name: correction?.categoryName ?? seed.category_name ?? '',
            direction: seed.kind === 'income' ? 'income' : 'expense',
          }
        : undefined),
  );
  const [quantity, setQuantity] = useState(
    scheduleEdit
      ? formatExactDecimal(scheduleEdit.sourceQuantity, intl.locale)
      : revisionSeed
        ? formatExactDecimal(transferInputQuantity(revisionSeed), intl.locale)
        : duplicateSource
          ? formatExactDecimal(duplicateSource.sourceQuantity, intl.locale)
          : '',
  );
  const [destinationQuantity, setDestinationQuantity] = useState(
    scheduleEdit
      ? formatExactDecimal(scheduleEdit.destinationQuantity || '0', intl.locale)
      : destinationLeg
        ? formatExactDecimal(destinationLeg.quantity, intl.locale)
        : '',
  );
  const [customFields, setCustomFields] = useState<FieldSelection[]>(
    scheduleEdit?.customFields ??
      seed?.custom_fields?.map(({ field_id, option_id }) => ({ field_id, option_id })) ??
      [],
  );
  const [participantId, setParticipantId] = useState<string | null>(
    scheduleEdit?.participantId ?? seed?.participant?.id ?? null,
  );
  const [participantTouched, setParticipantTouched] = useState(false);
  const [fieldsTouched, setFieldsTouched] = useState(false);
  const [merchant, setMerchant] = useState(scheduleEdit?.merchant ?? seed?.merchant ?? '');
  const [comment, setComment] = useState(scheduleEdit?.comment ?? seed?.comment ?? '');
  const [tags, setTags] = useState<string[]>(scheduleEdit?.tags ?? []);
  const [selectedTags, setSelectedTags] = useState<{ id: string; name: string }[]>(
    scheduleEdit?.selectedTags ?? seed?.tags ?? [],
  );
  const [accountSearch, setAccountSearch] = useState('');
  const [accountSearchQuery, setAccountSearchQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setAccountSearchQuery(accountSearch), 200);
    return () => clearTimeout(timer);
  }, [accountSearch]);
  const [retainedAccounts, setRetainedAccounts] = useState<Account[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [phase, setPhase] = useState<Phase>('editing');
  const [error, setError] = useState<unknown>();
  // A repeated submit must reveal the invalid field again if its row was collapsed.
  const [invalidAttempt, setInvalid] = useReducer(
    (attempt: number, invalid: boolean) => (invalid ? attempt + 1 : 0),
    0,
  );
  const busy = useRef(false);
  const attempt = useRef<{ preview: Preview; key: string } | undefined>(undefined);
  const accountsQuery = useInfiniteQuery({
    queryKey: spaceQueryKey(
      space.id,
      'entry-accounts',
      'infinite',
      accountSearchQuery,
      initialAccountId,
      rememberedAccount,
      scheduleEdit?.sourceAccountId ?? sourceLeg?.account_id,
      scheduleEdit?.destinationAccountId ?? destinationLeg?.account_id,
      Boolean(initial),
    ),
    initialPageParam: undefined as string | undefined,
    retry: false,
    queryFn: async ({ pageParam, signal }) => {
      const result = await listAccounts(
        space.id,
        {
          limit: '50',
          state: 'active',
          ...(accountSearchQuery ? { search: accountSearchQuery } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal },
      );
      if (result.status !== 200) throw new Error('accounts unavailable');
      for (const selectedId of pageParam
        ? []
        : [
            scheduleEdit?.sourceAccountId ??
              sourceLeg?.account_id ??
              (initialAccountId || rememberedAccount),
            scheduleEdit?.destinationAccountId ?? destinationLeg?.account_id,
          ]) {
        if (selectedId && !result.data.accounts.some((a) => a.id === selectedId)) {
          const selected = await getAccount(space.id, selectedId, { signal });
          if (selected.status === 200 && (!selected.data.archived || initial))
            result.data.accounts.push(selected.data);
        }
      }
      return result.data;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const accounts = [
    ...new Map(
      [
        ...retainedAccounts,
        ...(accountsQuery.data?.pages.flatMap((page) => page.accounts) ?? []),
      ].map((account) => [account.id, account]),
    ).values(),
  ];
  const source = accounts.find((account) => account.id === accountId);
  const destination = accounts.find((account) => account.id === destinationId);
  const asset = source?.asset_policy.asset;
  useEffect(() => {
    if (asset)
      setItems((current) =>
        current.map((d) => localizeItemDraft(d, intl.locale, asset.decimal_places)),
      );
  }, [intl.locale, asset?.decimal_places]);
  const destinationAsset = destination?.asset_policy.asset;
  const focusGeneration = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (focusGeneration.current === entryGeneration) return;
    if (accountId && !asset && accountsQuery.isPending) return;
    const amount = formRef.current?.querySelector<HTMLInputElement>('[name=entry-amount]');
    focusGeneration.current = entryGeneration;
    if (asset) {
      amount?.focus({ preventScroll: true });
      if (entryGeneration > 0) amount?.select();
    } else
      formRef.current
        ?.querySelector<HTMLElement>('[data-choice-summary="entry-source"]')
        ?.focus({ preventScroll: true });
  }, [accountId, accountsQuery.isPending, asset?.id, entryGeneration]);
  const draftHasFee = feeTouched
    ? feeQuantity.trim() !== ''
    : feeQuantity.trim() !== '' || !!baseline?.fee;
  const locked = phase !== 'editing';
  function change(update: () => void) {
    if (locked) return;
    update();
    setDirty(true);
    setUnchangedAfterSave(false);
    setAdded(false);
    setPreview(undefined);
    attempt.current = undefined;
    scheduleAttempt.current = undefined;
    setError(undefined);
    setInvalid(false);
  }
  async function persistSchedule() {
    const pending = scheduleAttempt.current;
    if (!pending || busy.current) return;
    busy.current = true;
    setPhase(pending.committed ? 'refreshing' : 'saving');
    setError(undefined);
    try {
      if (!pending.committed) {
        const response = await setSchedule(space.id, pending.id, pending.body, {
          'idempotency-key': pending.key,
        });
        if (response.status !== 200) throw new Error('schedule unavailable');
        pending.committed = true;
      }
      await queryClient.invalidateQueries({ queryKey: spaceQueryKey(space.id, 'calendar') });
      await onSaved();
      setAdded(true);
      setUnchangedAfterSave(true);
      if (scheduleEdit) {
        setPhase('saved');
        onClose();
      } else setPhase('editing');
    } catch (failure) {
      setError(failure);
      if (pending.committed) {
        setPhase('refresh_failed');
      } else if (
        !pending.uncertain &&
        failure instanceof ApiProblem &&
        ['validation_failed', 'not_found', 'precondition_failed', 'idempotency_conflict'].includes(
          failure.code,
        )
      ) {
        scheduleAttempt.current = undefined;
        if (scheduleEdit && failure.code === 'precondition_failed') {
          setScheduleStale(true);
          void queryClient.invalidateQueries({ queryKey: spaceQueryKey(space.id, 'calendar') });
        }
        setPhase('editing');
      } else {
        pending.uncertain = true;
        setPhase('unknown');
      }
    } finally {
      busy.current = false;
    }
  }
  async function review(event: FormEvent) {
    event.preventDefault();
    if (busy.current || scheduleStale || (!initial && unchangedAfterSave)) return;
    const amount = asset
      ? parseExactMoneyExpression(quantity, intl.locale, asset.decimal_places)
      : undefined;
    let received = destinationAsset
      ? destinationAsset.id === asset?.id
        ? amount
        : parseExactMoneyExpression(
            destinationQuantity,
            intl.locale,
            destinationAsset.decimal_places,
          )
      : undefined;
    if (
      stale ||
      !asset ||
      !amount ||
      amount === '0' ||
      amount.startsWith('-') ||
      !date ||
      (mode !== 'transfer' && !category) ||
      (mode === 'transfer' &&
        (!destinationAsset || !received || received === '0' || received.startsWith('-')))
    ) {
      setInvalid(true);
      return;
    }
    if (scheduled && (initial || !calendarEnabled || items.length > 0)) {
      setInvalid(true);
      return;
    }
    if (scheduleEdit && (!scheduled || date < scheduleEdit.date)) {
      setInvalid(true);
      return;
    }
    const parsedItems = parseItemDrafts(items, asset.decimal_places);
    if (
      mode !== 'transfer' &&
      (!initial || itemsTouched) &&
      (parsedItems === undefined ||
        parsedItems.reduce((a, i) => a + itemAtoms(i.amount, asset.decimal_places), 0n) >
          itemAtoms(amount, asset.decimal_places))
    ) {
      setInvalid(true);
      return;
    }
    const parsedFee =
      feeQuantity.trim() && asset
        ? parseExactMoneyExpression(feeQuantity, intl.locale, asset.decimal_places)
        : undefined;
    const writeFee =
      mode === 'transfer' && (initial ? feeTouched : feesEnabled && feeQuantity.trim() !== '');
    if (
      writeFee &&
      feeQuantity.trim() &&
      (!parsedFee ||
        parsedFee === '0' ||
        parsedFee.startsWith('-') ||
        !feeCategory ||
        (feeIncluded &&
          itemAtoms(parsedFee, asset.decimal_places) >= itemAtoms(amount, asset.decimal_places)))
    ) {
      setInvalid(true);
      return;
    }
    const feeField = writeFee
      ? {
          fee:
            parsedFee && feeCategory
              ? {
                  asset_id: asset.id,
                  quantity: parsedFee,
                  category_id: feeCategory.id,
                  included_in_source: feeIncluded,
                }
              : null,
        }
      : {};
    const effectiveFee = writeFee ? feeField.fee : baseline?.fee;
    if (
      mode === 'transfer' &&
      destinationAsset?.id === asset.id &&
      effectiveFee?.included_in_source
    ) {
      received = itemAmountFromAtoms(
        itemAtoms(amount, asset.decimal_places) -
          itemAtoms(effectiveFee.quantity, asset.decimal_places),
        asset.decimal_places,
      );
      if (received === '0' || received.startsWith('-')) {
        setInvalid(true);
        return;
      }
    }
    if (scheduled && !initial && calendarEnabled && items.length === 0) {
      const metadata = {
        effective_date: date,
        merchant: merchant || null,
        comment,
        tags,
        tag_ids: selectedTags.map((t) => t.id),
        participant_id: participantId,
        custom_fields: customFields,
      };
      const body: SetScheduleBody = {
        expected_version: 0,
        archived: false,
        mode: postingMode,
        frequency,
        ...(endDate ? { end_date: endDate } : {}),
        transaction:
          mode === 'transfer' && destinationAsset && received
            ? {
                ...metadata,
                ...feeField,
                source_account_id: accountId,
                destination_account_id: destinationId,
                source_amount: { asset_id: asset.id, quantity: amount },
                destination_amount: { asset_id: destinationAsset.id, quantity: received },
              }
            : {
                ...metadata,
                direction: mode as 'expense' | 'income',
                account_id: accountId,
                category_id: category!.id,
                amount: { asset_id: asset.id, quantity: amount },
              },
      };
      scheduleAttempt.current ??= {
        id: crypto.randomUUID(),
        key: crypto.randomUUID(),
        body: scheduleEdit ? scheduleReplacementBody(scheduleEdit, body) : body,
      };
      await persistSchedule();
      return;
    }
    busy.current = true;
    setPhase('previewing');
    setError(undefined);
    setInvalid(false);
    const tagsUnchanged =
      baseline &&
      tags.length === 0 &&
      selectedTags.length === baseline.tags.length &&
      selectedTags.every((t) => baseline.tags.some((old) => old.id === t.id));
    const metadata = {
      ...(!baseline || participantTouched ? { participant_id: participantId } : {}),
      ...(!baseline || fieldsTouched ? { custom_fields: customFields } : {}),
      ...(baseline && merchant === (baseline.merchant ?? '') ? {} : { merchant: merchant || null }),
      ...(baseline && comment === (baseline.comment ?? '') ? {} : { comment }),
      ...(tagsUnchanged ? {} : { tags, tag_ids: selectedTags.map((t) => t.id) }),
    };
    let committing = false;
    let prepared: Preview | undefined;
    try {
      if (initial && expectedRevisionId) {
        const identity = {
          entry_id: initial.id,
          expected_revision_id: expectedRevisionId,
          action: 'edit' as const,
        };
        const command: PreviewJournalCorrectionBody =
          mode === 'transfer' && destinationAsset && received
            ? {
                ...identity,
                transfer: {
                  ...feeField,
                  source_account_id: accountId,
                  destination_account_id: destinationId,
                  source_amount: { asset_id: asset.id, quantity: amount },
                  destination_amount: { asset_id: destinationAsset.id, quantity: received },
                  effective_date: date,
                  ...metadata,
                },
              }
            : {
                ...identity,
                transaction: {
                  ...(itemsTouched ? { items: parsedItems! } : {}),
                  direction: mode as 'expense' | 'income',
                  account_id: accountId,
                  category_id: category!.id,
                  amount: { asset_id: asset.id, quantity: amount },
                  effective_date: date,
                  ...metadata,
                },
              };
        const result = await previewJournalCorrection(space.id, command);
        if (result.status !== 200) throw new Error('correction preview unavailable');
        prepared = { kind: 'correction', value: result.data, command };
      } else if (mode === 'transfer' && destinationAsset && received) {
        const result = await (feeField.fee ? previewFeeTransfer : previewTransfer)(space.id, {
          ...feeField,
          source_account_id: accountId,
          destination_account_id: destinationId,
          source_amount: { asset_id: asset.id, quantity: amount },
          destination_amount: { asset_id: destinationAsset.id, quantity: received },
          effective_date: date,
          ...metadata,
        });
        if (result.status !== 200) throw new Error('preview unavailable');
        prepared = { kind: 'transfer', value: result.data };
      } else if (category) {
        const result = await (items.length ? previewItemizedTransaction : previewTransaction)(
          space.id,
          {
            ...(items.length ? { items: parsedItems! } : {}),
            direction: mode as 'expense' | 'income',
            account_id: accountId,
            category_id: category.id,
            amount: { asset_id: asset.id, quantity: amount },
            effective_date: date,
            ...metadata,
          },
        );
        if (result.status !== 200) throw new Error('preview unavailable');
        prepared = { kind: 'transaction', value: result.data };
      }
      if (prepared) {
        setPreview(prepared);
        if (initial || !(prepared.kind === 'transfer' && prepared.value.command.fee)) {
          committing = true;
          await commit(prepared);
        }
      }
    } catch (failure) {
      if (failure instanceof ApiProblem && failure.code === 'journal_revision_conflict')
        setStale(true);
      setError(failure);
    } finally {
      if (!committing) {
        busy.current = false;
        setPhase('editing');
      }
    }
  }
  async function refresh() {
    if (scheduleAttempt.current?.committed) {
      await persistSchedule();
      return;
    }
    setPhase('refreshing');
    try {
      await onSaved();
      if (!initial) {
        setPreview(undefined);
        attempt.current = undefined;
        setUnchangedAfterSave(true);
        setPhase('editing');
        setEntryGeneration((value) => value + 1);
      } else {
        setPhase('saved');
        onClose();
      }
    } catch {
      setPhase('refresh_failed');
    }
  }
  async function save() {
    if (busy.current || !preview || (phase !== 'editing' && phase !== 'unknown')) return;
    busy.current = true;
    await commit(preview);
  }
  async function commit(prepared: Preview) {
    setError(undefined);
    setPhase('saving');
    attempt.current ??= { preview: prepared, key: crypto.randomUUID() };
    const confirmed = attempt.current;
    try {
      const headers = { 'idempotency-key': confirmed.key };
      const result =
        confirmed.preview.kind === 'correction'
          ? await commitJournalCorrection(
              space.id,
              { command: confirmed.preview.command, receipt: confirmed.preview.value.receipt },
              headers,
            )
          : confirmed.preview.kind === 'transaction'
            ? await (
                confirmed.preview.value.command.items?.length
                  ? commitItemizedTransaction
                  : commitTransaction
              )(
                space.id,
                {
                  command: confirmed.preview.value.command,
                  receipt: confirmed.preview.value.receipt,
                },
                headers,
              )
            : await (confirmed.preview.value.command.fee ? commitFeeTransfer : commitTransfer)(
                space.id,
                {
                  command: confirmed.preview.value.command,
                  receipt: confirmed.preview.value.receipt,
                },
                headers,
              );
      if (result.status !== 201) throw new Error('save outcome unavailable');
      if (!initial) {
        setAdded(true);
        setQuantity('');
        setDestinationQuantity('');
        setFeeQuantity('');
        setFeeTouched(false);
      }
      await refresh();
    } catch (failure) {
      setError(failure);
      if (
        failure instanceof ApiProblem &&
        [
          'preview_receipt_invalid',
          'preview_receipt_stale',
          'preview_receipt_expired',
          'validation_failed',
          'not_found',
          'journal_revision_conflict',
          'journal_entry_deleted',
        ].includes(failure.code)
      ) {
        if (failure.code === 'journal_revision_conflict') setStale(true);
        setPreview(undefined);
        attempt.current = undefined;
        setPhase('editing');
      } else setPhase('unknown');
    } finally {
      busy.current = false;
    }
  }
  function selectAccount(value: string, side: 'source' | 'destination', created?: Account) {
    const account = accounts.find((candidate) => candidate.id === value) ?? created;
    if (baseline?.fee && account) {
      const expectedAsset =
        side === 'source'
          ? baseline.fee.asset_id
          : baseline.legs.find((leg) => !leg.quantity.startsWith('-'))?.asset.id;
      if (account.asset_policy.asset.id !== expectedAsset) return;
    }
    change(() => {
      if (account)
        setRetainedAccounts([
          ...accounts.filter(
            (candidate) => candidate.id === accountId || candidate.id === destinationId,
          ),
          account,
        ]);
      if (side === 'source') {
        setAccountId(value);
        if (!initial && account && !account.archived)
          queryClient.setQueryData(lastAccountKey, value);
      } else setDestinationId(value);
    });
  }
  async function loadCurrent() {
    if (!initial || busy.current) return;
    busy.current = true;
    setPhase('previewing');
    try {
      const result = await listJournalHistory(space.id, initial.id, { limit: '1' });
      if (result.status !== 200) throw new Error('current revision unavailable');
      const latest = result.data.revisions[0];
      if (!latest) throw new Error('current revision unavailable');
      if (baseline && merchant === (baseline.merchant ?? '')) setMerchant(latest.merchant ?? '');
      if (baseline && comment === (baseline.comment ?? '')) setComment(latest.comment ?? '');
      if (
        baseline &&
        tags.length === 0 &&
        selectedTags.length === baseline.tags.length &&
        selectedTags.every((t) => baseline.tags.some((old) => old.id === t.id))
      )
        setSelectedTags(latest.tags);
      if (!feeTouched) {
        setFeeQuantity(latest.fee ? formatExactDecimal(latest.fee.quantity, intl.locale) : '');
        setFeeIncluded(latest.fee?.included_in_source ?? false);
        setFeeCategory(
          latest.fee
            ? {
                id: latest.fee.category_id,
                name: latest.fee_category_name ?? intl.formatMessage(feeMessages.category),
              }
            : undefined,
        );
        if (
          !quantityTouched &&
          latest.legs.some(
            (leg) =>
              leg.account_id === accountId &&
              leg.asset.id === asset?.id &&
              leg.quantity.startsWith('-'),
          )
        )
          setQuantity(formatExactDecimal(transferInputQuantity(latest), intl.locale));
      }
      if (!participantTouched) setParticipantId(latest.participant?.id ?? null);
      if (!itemsTouched) setItems(itemDrafts(latest.items ?? [], intl.locale));
      if (!fieldsTouched)
        setCustomFields(
          latest.custom_fields?.map(({ field_id, option_id }) => ({
            field_id,
            option_id,
          })) ?? [],
        );
      setBaseline(latest);
      setLoadedCurrent(latest);
      setExpectedRevisionId(result.data.current_revision_id);
      setStale(false);
      setError(undefined);
      setPreview(undefined);
      attempt.current = undefined;
    } catch (failure) {
      setError(failure);
    } finally {
      busy.current = false;
      setPhase('editing');
    }
  }
  return {
    dirty,
    scheduleStale,
    loadCurrent,
    preview,
    phase,
    tagHintId,
    t,
    mode,
    date,
    intl,
    category,
    accounts,
    itemization,
    asset,
    space,
    source,
    money,
    destinationAsset,
    destination,
    scheduled,
    initial,
    onClose,
    added,
    persistSchedule,
    save,
    locked,
    unchangedAfterSave,
    formRef,
    review,
    items,
    baseline,
    change,
    setMode,
    setFeeQuantity,
    setFeeTouched,
    setCustomFields,
    setFieldsTouched,
    setCategory,
    calendarEnabled,
    setScheduled,
    frequency,
    setFrequency,
    postingMode,
    setPostingMode,
    endDate,
    setEndDate,
    draftHasFee,
    feeIncluded,
    quantity,
    setQuantity,
    setQuantityTouched,
    setDate,
    accountId,
    selectAccount,
    destinationId,
    feesEnabled,
    feeQuantity,
    feeCategory,
    setFeeCategory,
    setFeeIncluded,
    destinationQuantity,
    setDestinationQuantity,
    accountSearch,
    accountSearchQuery,
    setAccountSearch,
    accountsQuery,
    tags,
    selectedTags,
    setTags,
    setSelectedTags,
    merchant,
    setMerchant,
    comment,
    setComment,
    participantId,
    setParticipantId,
    setParticipantTouched,
    customFields,
    setItems,
    setItemsTouched,
    stale,
    loadedCurrent,
    invalidAttempt,
    error,
    refresh,
  };
}
