import { type ReactNode } from 'react';
import { formatExactDecimal } from '../i18n/money.js';
import { displayDate } from './journal-period.js';
import { CategoryAllocations, itemMessages, TransactionItemsView } from './transaction-items.js';
import { TransferFeeView } from './transfer-fee.js';
import { useQuickEntry } from './use-quick-entry.js';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';
export function EntryConsequences({
  model,
}: {
  readonly model: ReturnType<typeof useQuickEntry>;
}): ReactNode {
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
    source,
    money,
    destinationAsset,
    destination,
  } = model;
  return preview && (phase === 'editing' || phase === 'saving' || phase === 'unknown') ? (
    <section
      className={styles['previewConsequences']}
      tabIndex={0}
      aria-labelledby={`${tagHintId}-confirmation`}
    >
      <h3 id={`${tagHintId}-confirmation`}>{t('confirmation')}</h3>
      <div className={styles['confirmationContext']}>
        <span>{t(mode)}</span>
        <bdi>{displayDate(date, intl.locale)}</bdi>
        {category && mode !== 'transfer' ? <bdi>{category.name}</bdi> : null}
      </div>
      {preview.kind === 'correction'
        ? preview.value.balance_changes.map((balance) => (
            <div className={styles['consequenceRow']} key={balance.account_id}>
              <bdi>
                {accounts.find((a) => a.id === balance.account_id)?.name ?? balance.account_id}
              </bdi>
              <span>{t('projected')}</span>
              <bdi>
                {intl.formatMessage(messages.balanceChange, {
                  before: formatExactDecimal(balance.before, intl.locale),
                  after: formatExactDecimal(balance.after, intl.locale),
                  asset: balance.asset_display_label ?? balance.asset_code,
                })}
              </bdi>
            </div>
          ))
        : null}
      {itemization && preview.kind === 'transaction' ? (
        <>
          <TransactionItemsView
            asset={asset}
            spaceId={space.id}
            items={preview.value.command.items ?? []}
          />
          <CategoryAllocations
            asset={asset}
            spaceId={space.id}
            allocations={preview.value.consequences.flatMap((c) =>
              c !== null &&
              typeof c === 'object' &&
              'leg' in c &&
              c.leg === 'category' &&
              'category_id' in c &&
              typeof c.category_id === 'string' &&
              'quantity' in c &&
              typeof c.quantity === 'string'
                ? [{ id: c.category_id, amount: c.quantity }]
                : [],
            )}
          />
        </>
      ) : null}
      {preview.kind === 'transaction' && asset ? (
        <div className={styles['consequenceRow']}>
          <bdi>{source?.name}</bdi>
          <strong>
            <bdi>{money(preview.value.command.amount.quantity, asset, intl.locale)}</bdi>
          </strong>
          <span>{t('projected')}</span>
          <bdi>{money(preview.value.projected_balance.quantity, asset, intl.locale)}</bdi>
        </div>
      ) : null}
      {itemization && preview.kind === 'correction' ? (
        <>
          <TransactionItemsView
            asset={asset}
            spaceId={space.id}
            items={preview.value.items ?? []}
          />
          <h4>{intl.formatMessage(itemMessages.allocation)}</h4>
          {preview.value.category_allocations?.map((a) => (
            <p key={a.category_id}>
              <bdi>{a.category_name}</bdi>
              {
                // eslint-disable-next-line formatjs/no-literal-string-in-jsx -- Language-neutral layout spacing or separator.
                ' — '
              }
              <bdi>
                {asset
                  ? money(a.amount, asset, intl.locale)
                  : formatExactDecimal(a.amount, intl.locale)}
              </bdi>
            </p>
          ))}
        </>
      ) : null}
      <TransferFeeView
        destinationAsset={destinationAsset}
        categoryName={
          'fee_category_name' in preview.value ? preview.value.fee_category_name : undefined
        }
        fee={
          preview.kind === 'correction'
            ? preview.value.fee
            : preview.kind === 'transfer'
              ? preview.value.command.fee
              : undefined
        }
        asset={asset}
        exchange={
          'source_exchange_quantity' in preview.value
            ? preview.value.source_exchange_quantity
            : undefined
        }
        debit={
          'source_debit_quantity' in preview.value ? preview.value.source_debit_quantity : undefined
        }
        rate={'execution_rate' in preview.value ? preview.value.execution_rate : undefined}
      />
      {preview.kind === 'transfer' && asset && destinationAsset ? (
        <>
          <div className={styles['consequenceRow']}>
            <bdi>{source?.name}</bdi>
            <strong>
              <bdi>
                {money(
                  'source_debit_quantity' in preview.value
                    ? preview.value.source_debit_quantity
                    : preview.value.command.source_amount.quantity,
                  asset,
                  intl.locale,
                )}
              </bdi>
            </strong>
            <span>{t('projected')}</span>
            <bdi>{money(preview.value.projected_balances.source.quantity, asset, intl.locale)}</bdi>
          </div>
          <div className={styles['consequenceRow']}>
            <bdi>{destination?.name}</bdi>
            <strong>
              <bdi>
                {money(
                  preview.value.command.destination_amount.quantity,
                  destinationAsset,
                  intl.locale,
                )}
              </bdi>
            </strong>
            <span>{t('projected')}</span>
            <bdi>
              {money(
                preview.value.projected_balances.destination.quantity,
                destinationAsset,
                intl.locale,
              )}
            </bdi>
          </div>
        </>
      ) : null}
    </section>
  ) : null;
}
