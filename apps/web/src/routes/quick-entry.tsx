import { PluginSlot } from '../plugins/slot.js';
import { useMedia } from '../appearance/provider.js';
import { DateInput } from './date-input.js';
import { AccountSetup } from './account-setup.js';
import { EntryCategoryField, EntryCommentField, EntryMerchantField } from './entry-edit-fields.js';
import { EntryConsequences } from './entry-consequences.js';
import { feeMessages, TransferFeeView } from './transfer-fee.js';
import { calendarMessages } from '../plugins/calendar/messages.js';
import { accountGroupMessages, accountGroups, groupOf } from './account-groups.js';
import { TransactionItemsEditor } from './transaction-items.js';
import { TransactionFields, TransactionParticipant } from './household-fields.js';
import { EntryPicker } from './entry-picker.js';
import { assetDesignation } from './personal-setup.js';
import { SearchableSelect } from './searchable-select.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { defineMessages } from 'react-intl';

import { ApiProblem } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { formatExactDecimal, MoneyField, parseExactMoneyExpression } from '../i18n/money.js';
import { FormAlert } from './credential-form.js';
import { OperationDrawer } from './operation-drawer.js';
import { useNavigationGuard } from './navigation-guard.js';
import { displayDate, localToday } from './journal-period.js';
import { messages } from './workspace-messages.js';
import { useQuickEntry, type QuickEntryProps } from './use-quick-entry.js';
import styles from './workspace.module.css';

const quickEntryMessages = defineMessages({
  discard: {
    defaultMessage: 'Discard this transaction’s unsaved changes and close?',
    description: 'Confirm dismissal of an edited operation draft.',
  },
  selectAccountFirst: {
    defaultMessage: 'The account determines the currency.',
    description: 'Explain the disabled amount before an account is selected.',
  },
  details: {
    defaultMessage: 'Details',
    description: 'Compact operation-details button in the operation editor footer.',
  },
  additionalDetails: {
    defaultMessage: 'Additional details',
    description: 'Disclosure for optional merchant, participant and custom operation fields.',
  },
  additionalDetailsFilled: {
    defaultMessage: 'Additional details ({count, number})',
    description: 'Disclosure showing how many optional operation metadata fields have a value.',
  },
  backToOperation: {
    defaultMessage: 'Back to transaction',
    description: 'Return from account creation to the preserved operation draft.',
  },
  createAccount: {
    defaultMessage: 'Create account',
    description: 'Create a first account without discarding the operation draft.',
  },
  positiveAmount: {
    defaultMessage: 'Enter an amount greater than zero.',
    description: 'Inline validation for a missing, zero or negative operation amount.',
  },
  categoryRequired: {
    defaultMessage: 'Choose a category.',
    description: 'Inline validation for a missing expense or income category.',
  },
  accountRequired: {
    defaultMessage: 'Choose an account.',
    description: 'Inline validation for a missing operation account.',
  },
  itemsSummary: {
    defaultMessage: 'Items ({count, number})',
    description: 'Collapsed operation itemization with the number of retained draft items.',
  },
  discardForDetails: {
    defaultMessage: 'Discard unsaved changes and open transaction details?',
    description: 'Confirm leaving an edited journal draft for history and other actions.',
  },
  discardForDeletion: {
    defaultMessage: 'Discard unsaved changes and review deleting this transaction?',
    description: 'Confirm leaving an edited draft before reviewing deletion of its saved revision.',
  },
  duplicate: {
    defaultMessage: 'Duplicate',
    description: 'Start a separate unsaved transaction copied from the saved revision.',
  },
  duplicateTitle: {
    defaultMessage: 'New transaction copy',
    description: 'Title of the create-mode transaction draft opened by Duplicate.',
  },
  duplicateHint: {
    defaultMessage:
      'Copied from the saved transaction. This is a new transaction; review the fields and save it.',
    description: 'Explain that the copied transaction has not been saved and can be edited.',
  },
  discardForDuplication: {
    defaultMessage: 'Discard unsaved changes and duplicate the saved transaction?',
    description: 'Confirm replacing an edited draft with a new copy of its saved revision.',
  },
  add: { defaultMessage: 'Add', description: 'Create a new operation with one action.' },
  save: {
    defaultMessage: 'Save',
    description: 'Check and save an edited operation in one action.',
  },
  adding: { defaultMessage: 'Adding…', description: 'An operation is being checked and saved.' },
  added: {
    defaultMessage: 'Transaction added. Edit the fields to add another.',
    description: 'Successful creation, with the form retained for the next operation.',
  },
  retryAdd: {
    defaultMessage: 'The transaction could not be added. Try again.',
    description: 'A rejected or expired creation receipt is safe to replace on another Add action.',
  },
  retryEdit: {
    defaultMessage: 'The transaction could not be saved. Try again.',
    description: 'A rejected or expired edit receipt can be replaced on another Save action.',
  },
});

export function QuickEntry(props: QuickEntryProps): ReactNode {
  const model = useQuickEntry(props);
  const touchKeyboard = useMedia('(max-width: 600px), (pointer: coarse)');

  const {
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
    money,
    destinationAsset,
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
    loadCurrent,
    loadedCurrent,
    invalidAttempt,
    error,
    refresh,
  } = model;

  const [creatingAccount, setCreatingAccount] = useState(false);
  const [accountContextActive, setAccountContextActive] = useState(false);
  const [accountSetupPending, setAccountSetupPending] = useState(false);
  const invalid = invalidAttempt > 0;
  const unsaved = model.dirty && !model.unchangedAfterSave;
  useNavigationGuard(unsaved);
  const itemsDisclosure = useRef<HTMLDetailsElement>(null);
  const metadataCount = (merchant ? 1 : 0) + (participantId ? 1 : 0) + customFields.length;
  const [metadataOpen, setMetadataOpen] = useState(metadataCount > 0);
  const parsedAmount = asset
    ? parseExactMoneyExpression(quantity, intl.locale, asset.decimal_places)
    : undefined;
  const amountInvalid =
    invalid && !!asset && (!parsedAmount || parsedAmount === '0' || parsedAmount.startsWith('-'));
  const parsedDestination = destinationAsset
    ? parseExactMoneyExpression(destinationQuantity, intl.locale, destinationAsset.decimal_places)
    : undefined;
  const destinationInvalid =
    invalid &&
    (!parsedDestination || parsedDestination === '0' || parsedDestination.startsWith('-'));
  useEffect(() => {
    if (!invalidAttempt) return undefined;
    const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    function reveal(target: HTMLElement) {
      for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      target.focus();
    }
    if (field) {
      reveal(field);
      if (field.matches('[data-item-toggle]')) {
        field.click();
        const frame = requestAnimationFrame(() => {
          const panel = document.getElementById(field.getAttribute('aria-controls') ?? '');
          const input = panel?.querySelector<HTMLElement>('[aria-invalid="true"]');
          if (input) reveal(input);
        });
        return () => cancelAnimationFrame(frame);
      }
    } else if (itemsDisclosure.current) itemsDisclosure.current.open = true;
    return undefined;
  }, [invalidAttempt, formRef]);
  const previewConsequences = <EntryConsequences model={model} />;
  const groupOrder: readonly string[] =
    mode === 'transfer'
      ? accountGroups
      : ['money', 'liabilities', 'receivables', 'investments', 'property'];
  const accountChoices = accounts
    .filter((account) =>
      account.name
        .toLocaleLowerCase(intl.locale)
        .includes(accountSearchQuery.toLocaleLowerCase(intl.locale)),
    )
    .sort((left, right) => groupOrder.indexOf(groupOf(left)) - groupOrder.indexOf(groupOf(right)))
    .map((account) => ({
      id: account.id,
      name: account.name,
      group: intl.formatMessage(accountGroupMessages[groupOf(account)]),
      assetId: account.asset_policy.asset.id,
    }));
  const accountError = accountsQuery.isError ? (
    <>
      <FormAlert message={problemMessage(problemCodeOf(accountsQuery.error))} />
      <button
        type="button"
        onClick={() => {
          if (accountsQuery.isFetchNextPageError)
            void accountsQuery.fetchNextPage({ cancelRefetch: false });
          else void accountsQuery.refetch();
        }}
      >
        {t('retry')}
      </button>
    </>
  ) : null;
  return (
    <OperationDrawer
      className={styles['transactionDialog']}
      centered
      title={
        props.scheduleEdit
          ? intl.formatMessage(calendarMessages.editSchedule)
          : scheduled && !initial
            ? intl.formatMessage(calendarMessages.schedule)
            : props.duplicateSource
              ? intl.formatMessage(quickEntryMessages.duplicateTitle)
              : t(initial ? 'edit' : 'add')
      }
      onClose={() => {
        if (!unsaved || window.confirm(intl.formatMessage(quickEntryMessages.discard))) onClose();
      }}
      canClose={!accountSetupPending && (phase === 'editing' || phase === 'saved')}
      footer={
        creatingAccount ? (
          // Keep the footer truthy so OperationDrawer does not remount the account draft.
          <>
            {!accountContextActive ? (
              <button
                type="button"
                disabled={accountSetupPending}
                onClick={() => setCreatingAccount(false)}
              >
                {intl.formatMessage(quickEntryMessages.backToOperation)}
              </button>
            ) : null}
          </>
        ) : (
          <>
            <div className={styles['entrySecondaryActions']}>
              {initial && props.onDetails ? (
                <button
                  type="button"
                  disabled={phase !== 'editing'}
                  aria-label={t('details')}
                  onClick={() => {
                    if (
                      !model.dirty ||
                      window.confirm(intl.formatMessage(quickEntryMessages.discardForDetails))
                    )
                      props.onDetails?.();
                  }}
                >
                  {intl.formatMessage(quickEntryMessages.details)}
                </button>
              ) : null}
              {baseline?.state === 'posted' && baseline.kind !== 'opening' && props.onDuplicate ? (
                <button
                  type="button"
                  disabled={phase !== 'editing'}
                  onClick={() => {
                    if (
                      !model.dirty ||
                      window.confirm(intl.formatMessage(quickEntryMessages.discardForDuplication))
                    )
                      props.onDuplicate?.(baseline);
                  }}
                >
                  {intl.formatMessage(quickEntryMessages.duplicate)}
                </button>
              ) : null}
              {baseline?.state === 'posted' && baseline.kind !== 'opening' && props.onDelete ? (
                <button
                  type="button"
                  className={styles['dangerAction']}
                  disabled={phase !== 'editing'}
                  onClick={() => {
                    if (
                      !model.dirty ||
                      window.confirm(intl.formatMessage(quickEntryMessages.discardForDeletion))
                    )
                      props.onDelete?.(baseline);
                  }}
                >
                  {t('deleteEntry')}
                </button>
              ) : null}
            </div>
            {!initial && added ? (
              <p className={styles['entrySuccess']} role="status">
                <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20">
                  <path d="m4 10 4 4 8-8" fill="none" stroke="currentColor" strokeWidth="2" />
                </svg>
                {intl.formatMessage(
                  scheduled ? calendarMessages.scheduled : quickEntryMessages.added,
                )}
              </p>
            ) : null}

            {!initial && phase === 'unknown' ? (
              <button
                className={styles['primary']}
                type="button"
                onClick={() => void (scheduled && !initial ? persistSchedule() : save())}
              >
                {t('retrySave')}
              </button>
            ) : !initial &&
              preview?.kind === 'transfer' &&
              preview.value.command.fee &&
              (phase === 'editing' || phase === 'saving') ? (
              <button
                className={styles['primary']}
                type="button"
                disabled={phase === 'saving'}
                onClick={() => void save()}
              >
                {t('confirm')}
              </button>
            ) : !initial &&
              (phase === 'editing' || phase === 'previewing' || phase === 'saving') ? (
              <button
                className={styles['primary']}
                type="submit"
                form={`${tagHintId}-form`}
                disabled={
                  locked ||
                  unchangedAfterSave ||
                  model.scheduleStale ||
                  (!accountSearchQuery && accountsQuery.isSuccess && accounts.length === 0)
                }
              >
                {intl.formatMessage(
                  phase === 'editing'
                    ? props.scheduleEdit
                      ? calendarMessages.saveSchedule
                      : scheduled
                        ? calendarMessages.schedule
                        : props.duplicateSource
                          ? quickEntryMessages.save
                          : quickEntryMessages.add
                    : quickEntryMessages.adding,
                )}
              </button>
            ) : initial && phase === 'unknown' ? (
              <button className={styles['primary']} type="button" onClick={() => void save()}>
                {t('retrySave')}
              </button>
            ) : initial && (phase === 'editing' || phase === 'previewing' || phase === 'saving') ? (
              <button
                className={styles['primary']}
                type="submit"
                form={`${tagHintId}-form`}
                disabled={locked}
              >
                {intl.formatMessage(quickEntryMessages.save)}
              </button>
            ) : null}
          </>
        )
      }
    >
      {creatingAccount ? (
        <AccountSetup
          space={space}
          section="create"
          onPendingChange={setAccountSetupPending}
          onContextChange={setAccountContextActive}
          onCreated={(account) => {
            selectAccount(account.id, 'source', account);
            void accountsQuery.refetch();
            setCreatingAccount(false);
          }}
        />
      ) : (
        <>
          {props.scheduleEdit ? (
            <p role="status">{intl.formatMessage(calendarMessages.editHint)}</p>
          ) : null}
          {props.duplicateSource && !added ? (
            <p role="status">{intl.formatMessage(quickEntryMessages.duplicateHint)}</p>
          ) : null}
          {!accountSearchQuery && accountsQuery.isSuccess && accounts.length === 0 ? (
            <div role="status">
              <p>{t('noAccounts')}</p>
              <button type="button" onClick={() => setCreatingAccount(true)}>
                {intl.formatMessage(quickEntryMessages.createAccount)}
              </button>
            </div>
          ) : null}
          <form
            className={styles['operationForm']}
            id={`${tagHintId}-form`}
            ref={formRef}
            onSubmit={(event) => {
              void review(event);
            }}
          >
            <fieldset className={styles['entryFields']} disabled={locked}>
              <div className={styles['entryModes']} data-mode={mode}>
                {(['expense', 'income', 'transfer'] as const).map((value) => (
                  <button
                    type="button"
                    key={value}
                    disabled={
                      (value === 'transfer' && items.length > 0) ||
                      (!!baseline?.fee && value !== 'transfer')
                    }
                    aria-pressed={value === mode}
                    onClick={() => {
                      if (value === mode) return;
                      change(() => {
                        setMode(value);
                        if (!initial && value !== 'transfer') {
                          setFeeQuantity('');
                          setFeeTouched(false);
                        }
                        setCustomFields([]);
                        setFieldsTouched(true);
                        setCategory(undefined);
                      });
                    }}
                  >
                    {t(value)}
                  </button>
                ))}
              </div>
              <div className={styles['entryHero']}>
                <div className={styles['entryAmount']}>
                  <MoneyField
                    name="entry-amount"
                    allowExpressions
                    offerFormulaKeyboard={touchKeyboard}
                    placeholder={formatExactDecimal('0', intl.locale)}
                    label={
                      asset
                        ? intl.formatMessage(
                            mode === 'transfer'
                              ? draftHasFee
                                ? feeIncluded
                                  ? feeMessages.enteredIncluded
                                  : feeMessages.enteredAdditional
                                : messages.sentAsset
                              : messages.amountAsset,
                            { asset: assetDesignation(asset) },
                          )
                        : t('amount')
                    }
                    value={quantity}
                    decimalPlaces={asset?.decimal_places ?? 30}
                    disabled={!asset}
                    invalid={amountInvalid}
                    errorMessage={
                      amountInvalid && parsedAmount !== undefined
                        ? intl.formatMessage(quickEntryMessages.positiveAmount)
                        : undefined
                    }
                    onChange={(value) =>
                      change(() => {
                        setQuantity(value);
                        setQuantityTouched(true);
                      })
                    }
                  />
                  {!asset ? (
                    <small>{intl.formatMessage(quickEntryMessages.selectAccountFirst)}</small>
                  ) : null}
                </div>
                <DateInput
                  fieldClassName={styles['field']}
                  label={
                    <>
                      {scheduled
                        ? intl.formatMessage(
                            props.scheduleEdit
                              ? calendarMessages.nextPayment
                              : calendarMessages.firstDate,
                          )
                        : t('date')}
                    </>
                  }
                  name="entry-date"
                  aria-invalid={invalid && !date}
                  type="date"
                  required
                  value={date}
                  max={scheduled ? undefined : localToday(space.timezone)}
                  min={
                    scheduled ? (props.scheduleEdit?.date ?? localToday(space.timezone)) : undefined
                  }
                  onChange={(event) => change(() => setDate(event.target.value))}
                />
              </div>
              <SearchableSelect
                name="entry-source"
                label={t(mode === 'transfer' ? 'source' : 'account')}
                value={accountId}
                selectedLabel={accounts.find((account) => account.id === accountId)?.name}
                options={accountChoices.filter(
                  (account) => !baseline?.fee || account.assetId === baseline.fee.asset_id,
                )}
                search={accountSearch}
                onSearch={setAccountSearch}
                onChange={(value) => selectAccount(value, 'source')}
                disabled={locked}
                invalid={invalid && !asset}
                describedBy={invalid && !asset ? `${tagHintId}-account-error` : undefined}
                errorMessage={
                  invalid && !asset
                    ? intl.formatMessage(quickEntryMessages.accountRequired)
                    : undefined
                }
                onEndReached={
                  accountsQuery.hasNextPage
                    ? () => {
                        void accountsQuery.fetchNextPage({ cancelRefetch: false });
                      }
                    : undefined
                }
                loading={accountsQuery.isFetching || accountSearch !== accountSearchQuery}
                error={accountError}
              />
              {mode === 'transfer' ? (
                <>
                  <SearchableSelect
                    name="entry-destination"
                    label={t('destination')}
                    value={destinationId}
                    selectedLabel={accounts.find((account) => account.id === destinationId)?.name}
                    options={accountChoices.filter(
                      (account) =>
                        account.id !== accountId &&
                        (!baseline?.fee ||
                          account.assetId ===
                            baseline.legs.find((leg) => !leg.quantity.startsWith('-'))?.asset.id),
                    )}
                    search={accountSearch}
                    onSearch={setAccountSearch}
                    onChange={(value) => selectAccount(value, 'destination')}
                    disabled={locked}
                    invalid={invalid && !destinationAsset}
                    describedBy={
                      invalid && !destinationAsset ? `${tagHintId}-destination-error` : undefined
                    }
                    errorMessage={
                      invalid && !destinationAsset
                        ? intl.formatMessage(quickEntryMessages.accountRequired)
                        : undefined
                    }
                    onEndReached={
                      accountsQuery.hasNextPage
                        ? () => {
                            void accountsQuery.fetchNextPage({ cancelRefetch: false });
                          }
                        : undefined
                    }
                    loading={accountsQuery.isFetching || accountSearch !== accountSearchQuery}
                    error={accountError}
                  />
                  {feesEnabled && asset && destinationAsset ? (
                    <details
                      open={
                        !!baseline?.fee || !!props.duplicateSource?.fee || !!props.scheduleEdit?.fee
                      }
                    >
                      <summary>{intl.formatMessage(feeMessages.fee)}</summary>
                      <MoneyField
                        name="entry-fee"
                        allowExpressions
                        offerFormulaKeyboard={touchKeyboard}
                        required={false}
                        label={intl.formatMessage(feeMessages.amount, {
                          asset: assetDesignation(asset),
                        })}
                        value={feeQuantity}
                        decimalPlaces={asset.decimal_places}
                        onChange={(value) =>
                          change(() => {
                            setFeeQuantity(value);
                            setFeeTouched(true);
                          })
                        }
                      />
                      <EntryPicker
                        spaceId={space.id}
                        kind="expense"
                        label={intl.formatMessage(feeMessages.category)}
                        selected={feeCategory}
                        onSelect={(value) =>
                          change(() => {
                            setFeeCategory(value);
                            setFeeTouched(true);
                          })
                        }
                      />
                      <label className={styles['checkboxField']}>
                        <input
                          type="checkbox"
                          checked={feeIncluded}
                          onChange={(event) =>
                            change(() => {
                              setFeeIncluded(event.target.checked);
                              setFeeTouched(true);
                            })
                          }
                        />
                        {intl.formatMessage(feeMessages.included)}
                      </label>
                    </details>
                  ) : null}
                  {destinationAsset && destinationAsset.id !== asset?.id ? (
                    <MoneyField
                      name="entry-received"
                      allowExpressions
                      offerFormulaKeyboard={touchKeyboard}
                      invalid={destinationInvalid}
                      errorMessage={
                        destinationInvalid && parsedDestination !== undefined
                          ? intl.formatMessage(quickEntryMessages.positiveAmount)
                          : undefined
                      }
                      label={intl.formatMessage(messages.receivedAsset, {
                        asset: assetDesignation(destinationAsset),
                      })}
                      value={destinationQuantity}
                      decimalPlaces={destinationAsset.decimal_places}
                      onChange={(value) => change(() => setDestinationQuantity(value))}
                    />
                  ) : null}
                </>
              ) : null}
              {mode !== 'transfer' ? (
                <EntryCategoryField
                  key={mode}
                  spaceId={space.id}
                  kind={mode === 'income' ? 'income' : 'expense'}
                  selected={category}
                  disabled={locked}
                  invalid={invalid && !category}
                  errorMessage={intl.formatMessage(quickEntryMessages.categoryRequired)}
                  onSelect={(value) =>
                    change(() =>
                      setCategory({
                        ...value,
                        direction: mode === 'income' ? 'income' : 'expense',
                      }),
                    )
                  }
                />
              ) : null}
              <div
                className={`${styles['wideField']} ${styles['entryTags']}`}
                data-picker-selection
              >
                <EntryPicker
                  spaceId={space.id}
                  kind="tag"
                  label={t('tags')}
                  keepOpen
                  excludedNames={[...tags, ...selectedTags.map((tag) => tag.name)]}
                  onCreate={(name) => change(() => setTags([...tags, name]))}
                  excluded={selectedTags.map((tag) => tag.id)}
                  disabled={locked || selectedTags.length + tags.length >= 16}
                  onSelect={(tag) => change(() => setSelectedTags([...selectedTags, tag]))}
                />
                <ul className={styles['selectedTags']}>
                  {selectedTags.map((tag) => (
                    <li key={tag.id}>
                      <bdi>{tag.name}</bdi>
                      <button
                        type="button"
                        aria-label={t('removeTag')}
                        onClick={() =>
                          change(() =>
                            setSelectedTags(selectedTags.filter((value) => value.id !== tag.id)),
                          )
                        }
                      >
                        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
                          <path d="M3 3L11 11M11 3L3 11" stroke="currentColor" strokeWidth="1.5" />
                        </svg>
                      </button>
                    </li>
                  ))}
                  {tags.map((tag) => (
                    <li key={tag}>
                      <bdi>{tag}</bdi>
                      <button
                        type="button"
                        aria-label={t('removeTag')}
                        onClick={() => change(() => setTags(tags.filter((value) => value !== tag)))}
                      >
                        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
                          <path d="M3 3L11 11M11 3L3 11" stroke="currentColor" strokeWidth="1.5" />
                        </svg>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <EntryCommentField
                value={comment}
                maxLength={initial ? Math.max(2000, baseline?.comment?.length ?? 0) : 2000}
                onChange={(value) => change(() => setComment(value))}
              />
              {!initial && !locked && !props.scheduleEdit && !scheduled ? (
                <PluginSlot
                  surface="entry"
                  spaceId={space.id}
                  draft={{ mode, merchant, comment }}
                  accept={(value) => change(() => setComment(value))}
                />
              ) : null}
              <details
                className={styles['entryAdditional']}
                data-entry-additional
                open={metadataOpen}
                onToggle={(event) => {
                  if (event.target === event.currentTarget)
                    setMetadataOpen(event.currentTarget.open);
                }}
                onInvalidCapture={() => setMetadataOpen(true)}
              >
                <summary>
                  {intl.formatMessage(
                    metadataCount
                      ? quickEntryMessages.additionalDetailsFilled
                      : quickEntryMessages.additionalDetails,
                    { count: metadataCount },
                  )}
                </summary>
                <div className={styles['entryMetadata']}>
                  <EntryMerchantField
                    value={merchant}
                    disabled={locked}
                    onChange={(value) => change(() => setMerchant(value))}
                  />
                  <TransactionParticipant
                    spaceId={space.id}
                    value={participantId}
                    disabled={locked}
                    onChange={(value) =>
                      change(() => {
                        setParticipantId(value);
                        setParticipantTouched(true);
                      })
                    }
                  />
                  <TransactionFields
                    spaceId={space.id}
                    kind={mode}
                    value={customFields}
                    disabled={locked}
                    onChange={(value) =>
                      change(() => {
                        setCustomFields(value);
                        setFieldsTouched(true);
                      })
                    }
                  />
                </div>
              </details>
              {itemization && !scheduled && mode !== 'transfer' && asset ? (
                <details
                  ref={itemsDisclosure}
                  className={styles['entryItemization']}
                  onInvalidCapture={(event) => {
                    event.currentTarget.open = true;
                  }}
                >
                  <summary>
                    {intl.formatMessage(quickEntryMessages.itemsSummary, { count: items.length })}
                  </summary>
                  <TransactionItemsEditor
                    spaceId={space.id}
                    categoryId={category?.id}
                    kind={mode}
                    items={items}
                    total={parseExactMoneyExpression(quantity, intl.locale, asset.decimal_places)}
                    asset={asset}
                    showErrors={invalid}
                    onChange={(value) =>
                      change(() => {
                        setItems(value);
                        setItemsTouched(true);
                      })
                    }
                  />
                </details>
              ) : null}
              {!initial && calendarEnabled && items.length === 0 ? (
                <>
                  {!props.scheduleEdit ? (
                    <label className={`${styles['checkboxField']} ${styles['wideField']}`}>
                      <input
                        type="checkbox"
                        checked={scheduled}
                        onChange={(e) => change(() => setScheduled(e.target.checked))}
                      />
                      {intl.formatMessage(calendarMessages.enabled)}
                    </label>
                  ) : null}
                  {scheduled ? (
                    <>
                      {props.scheduleEdit ? (
                        <p className={styles['wideField']}>
                          {intl.formatMessage(calendarMessages.editRecurrenceHint)}
                        </p>
                      ) : null}
                      <label className={styles['field']}>
                        {intl.formatMessage(calendarMessages.frequency)}
                        <select
                          value={frequency}
                          onChange={(e) =>
                            change(() => setFrequency(e.target.value as typeof frequency))
                          }
                        >
                          {(['once', 'daily', 'weekly', 'monthly', 'yearly'] as const).map((f) => (
                            <option key={f} value={f}>
                              {intl.formatMessage(calendarMessages[f])}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className={styles['field']}>
                        {intl.formatMessage(calendarMessages.mode)}
                        <select
                          value={postingMode}
                          onChange={(e) =>
                            change(() => setPostingMode(e.target.value as typeof postingMode))
                          }
                        >
                          {(['confirmation', 'automatic'] as const).map((m) => (
                            <option key={m} value={m}>
                              {intl.formatMessage(calendarMessages[m])}
                            </option>
                          ))}
                        </select>
                      </label>
                      {frequency !== 'once' ? (
                        <DateInput
                          fieldClassName={styles['field']}
                          label={intl.formatMessage(calendarMessages.endDate)}
                          type="date"
                          min={date}
                          value={endDate}
                          onChange={(e) => change(() => setEndDate(e.target.value))}
                        />
                      ) : null}
                    </>
                  ) : null}
                </>
              ) : null}
            </fieldset>
          </form>
          {!preview && baseline?.fee ? (
            <TransferFeeView
              fee={baseline.fee}
              asset={baseline.legs.find((leg) => leg.asset.id === baseline.fee?.asset_id)?.asset}
              categoryName={baseline.fee_category_name}
            />
          ) : null}

          {stale && initial ? (
            <button type="button" disabled={locked} onClick={() => void loadCurrent()}>
              {t('loadCurrent')}
            </button>
          ) : null}
          {loadedCurrent ? (
            <section aria-labelledby={`${tagHintId}-current`}>
              <h3 id={`${tagHintId}-current`}>{t('currentRevision')}</h3>
              <dl className={styles['detail']}>
                <dt>{t('date')}</dt>
                <dd>{displayDate(loadedCurrent.effective_date, intl.locale)}</dd>
                <dt>{t('type')}</dt>
                <dd>{t(loadedCurrent.kind)}</dd>
                <dt>{t('state')}</dt>
                <dd>{t(loadedCurrent.state)}</dd>
                <dt>{t('accounts')}</dt>
                <dd>
                  {loadedCurrent.legs.map((leg) => (
                    <p key={leg.account_id}>
                      <bdi>{leg.account_name}</bdi>
                      <br />
                      <bdi>{money(leg.quantity, leg.asset, intl.locale)}</bdi>
                    </p>
                  ))}
                </dd>
                <dt>{t('category')}</dt>
                <dd className={styles['comment']}>
                  {loadedCurrent.category_name === null ? (
                    t('noCategory')
                  ) : (
                    <bdi>{loadedCurrent.category_name}</bdi>
                  )}
                </dd>
                <dt>{t('tags')}</dt>
                <dd>
                  {loadedCurrent.tags.length === 0
                    ? t('noTags')
                    : loadedCurrent.tags.map((tag) => (
                        <p key={tag.id} className={styles['comment']}>
                          <bdi>{tag.name}</bdi>
                        </p>
                      ))}
                </dd>
                <dt>{t('comment')}</dt>
                <dd className={styles['comment']}>
                  {loadedCurrent.comment === null || loadedCurrent.comment === '' ? (
                    t('noComment')
                  ) : (
                    <bdi>{loadedCurrent.comment}</bdi>
                  )}
                </dd>
              </dl>
            </section>
          ) : null}
          {props.scheduleEdit && model.scheduleStale ? (
            <p role="status">{intl.formatMessage(calendarMessages.editConflict)}</p>
          ) : null}
          {invalid ? <p role="alert">{t('invalid')}</p> : null}
          {error ? (
            <FormAlert
              message={
                error instanceof ApiProblem && error.code.startsWith('preview_receipt_')
                  ? initial
                    ? quickEntryMessages.retryEdit
                    : quickEntryMessages.retryAdd
                  : problemMessage(problemCodeOf(error))
              }
            />
          ) : null}
          {!initial && preview?.kind === 'transfer' && preview.value.command.fee
            ? previewConsequences
            : null}
          {phase === 'unknown' ? <p role="status">{t('unknown')}</p> : null}
          {initial && (phase === 'saved' || phase === 'refreshing') ? (
            <p role="status">{t('saved')}</p>
          ) : null}
          {phase === 'refresh_failed' ? (
            <>
              <p role="status">{t('refreshFailed')}</p>
              <button
                type="button"
                onClick={() => {
                  void refresh();
                }}
              >
                {t('retry')}
              </button>
            </>
          ) : null}
          {phase === 'previewing' || phase === 'saving' || phase === 'refreshing' ? (
            <p role="status">{t('loading')}</p>
          ) : null}
        </>
      )}
    </OperationDrawer>
  );
}
