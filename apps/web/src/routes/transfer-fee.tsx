import { defineMessages, useIntl } from 'react-intl';
import type {
  AccountAsset,
  ListJournalHistory200RevisionsItem,
  TransferCommand,
} from '../api/generated/valtally.js';
import { formatExactDecimal } from '../i18n/money.js';
import { assetDesignation } from './personal-setup.js';
import { itemAmountFromAtoms, itemAtoms } from './transaction-items.js';

export const feeMessages = defineMessages({
  fee: {
    defaultMessage: 'Transfer fee',
    description: 'Explicit expense charged for a same-currency or currency exchange transfer.',
  },
  category: {
    defaultMessage: 'Fee expense category',
    description: 'Expense category assigned to the explicit transfer fee.',
  },
  included: {
    defaultMessage: 'Fee included in the source amount',
    description: 'The entered source amount includes the commission.',
  },
  additional: {
    defaultMessage: 'Fee added to the transfer amount',
    description: 'The commission is charged on top of the transferred principal.',
  },
  enteredIncluded: {
    defaultMessage: 'Total to debit, including fee ({asset})',
    description: 'Source amount label for included transfer commission.',
  },
  enteredAdditional: {
    defaultMessage: 'Amount to transfer, fee added ({asset})',
    description: 'Source amount label for additional transfer commission.',
  },
  amount: {
    defaultMessage: 'Fee ({asset})',
    description: 'Explicit fee input in the source account currency.',
  },
  exchanged: {
    defaultMessage: 'Amount transferred',
    description: 'Transferred principal excluding the commission.',
  },
  total: {
    defaultMessage: 'Total source debit',
    description: 'Complete source account decrease including commission.',
  },
  exactAmount: {
    defaultMessage: '{amount} {asset}',
    description: 'Exact fee-related amount followed by its source currency label.',
  },
  rate: {
    defaultMessage: 'Execution rate: {numerator} / {denominator} {destination} per {source}',
    description: 'Exact destination units per source unit exchanged, excluding commission.',
  },
});

/** History contains total debit. Reopening an additional-fee transfer must not charge twice. */
export function transferInputQuantity(revision: ListJournalHistory200RevisionsItem): string {
  const source = revision.legs.find(
    (l) => revision.kind !== 'transfer' || l.quantity.startsWith('-'),
  );
  if (!source) return '';
  const total = source.quantity.replace(/^-/u, '');
  return revision.fee && !revision.fee.included_in_source
    ? itemAmountFromAtoms(
        itemAtoms(total, source.asset.decimal_places) -
          itemAtoms(revision.fee.quantity, source.asset.decimal_places),
        source.asset.decimal_places,
      )
    : total;
}

/** Saved financial facts remain visible even when editing controls are switched off. */
export function TransferFeeView({
  fee,
  asset,
  exchange,
  debit,
  rate,
  categoryName,
  destinationAsset,
}: {
  readonly fee: TransferCommand['fee'];
  readonly asset: AccountAsset | undefined;
  readonly categoryName?: string | null | undefined;
  readonly destinationAsset?: AccountAsset | undefined;
  readonly exchange?: string | undefined;
  readonly debit?: string | undefined;
  readonly rate?: { numerator: string; denominator: string } | null | undefined;
}) {
  const intl = useIntl();
  if (!fee) return null;
  const amount = (value: string) =>
    intl.formatMessage(feeMessages.exactAmount, {
      amount: formatExactDecimal(value, intl.locale),
      asset: asset ? assetDesignation(asset) : '',
    });
  return (
    <section aria-label={intl.formatMessage(feeMessages.fee)}>
      <dl>
        <dt>{intl.formatMessage(feeMessages.fee)}</dt>
        <dd>
          <bdi>{amount(fee.quantity)}</bdi>
        </dd>
      </dl>
      {categoryName ? (
        <dl>
          <dt>{intl.formatMessage(feeMessages.category)}</dt>
          <dd>
            <bdi>{categoryName}</bdi>
          </dd>
        </dl>
      ) : null}
      <p>
        {intl.formatMessage(fee.included_in_source ? feeMessages.included : feeMessages.additional)}
      </p>
      {exchange === undefined ? null : (
        <dl>
          <dt>{intl.formatMessage(feeMessages.exchanged)}</dt>
          <dd>
            <bdi>{amount(exchange)}</bdi>
          </dd>
        </dl>
      )}
      {debit === undefined ? null : (
        <dl>
          <dt>{intl.formatMessage(feeMessages.total)}</dt>
          <dd>
            <bdi>{amount(debit)}</bdi>
          </dd>
        </dl>
      )}
      {rate ? (
        <p>
          <bdi>
            {intl.formatMessage(feeMessages.rate, {
              ...rate,
              source: asset ? assetDesignation(asset) : '',
              destination: destinationAsset ? assetDesignation(destinationAsset) : '',
            })}
          </bdi>
        </p>
      ) : null}
    </section>
  );
}
