import { useIntl } from 'react-intl';
import type { AccountAsset } from '../../api/generated/valtally.js';
import { useDisplayMoney } from '../../routes/display-money.js';
import { categoryColor, chartAtoms } from './charts.js';
import { reportMessages } from './messages.js';
import styles from './view.module.css';

/** Tags can overlap, so their bars compare amounts rather than parts of a pie. */
export function TagBreakdown({
  rows,
  asset,
  selected,
  onSelect,
}: {
  readonly rows: readonly {
    id: string | null;
    name: string | null;
    expense: string | null;
    incomplete: boolean;
  }[];
  readonly asset: AccountAsset;
  readonly selected: string | null | undefined;
  readonly onSelect: (id: string | null, name: string) => void;
}) {
  const intl = useIntl();
  const displayMoney = useDisplayMoney();
  const maximum = rows.reduce((max, row) => {
    const value = row.expense === null ? 0n : chartAtoms(row.expense, asset.decimal_places);
    return value > max ? value : max;
  }, 0n);
  return (
    <div className={styles['tagBreakdown']}>
      {rows.length ? (
        <table aria-label={intl.formatMessage(reportMessages.tagBreakdown)}>
          <caption>{intl.formatMessage(reportMessages.tagOrder)}</caption>
          <thead>
            <tr>
              <th scope="col">{intl.formatMessage(reportMessages.tagColumn)}</th>
              <th scope="col">{intl.formatMessage(reportMessages.expense)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const value =
                row.expense === null ? 0n : chartAtoms(row.expense, asset.decimal_places);
              const width = maximum > 0n ? Number((value * 10000n) / maximum) / 100 : 0;
              const name = row.name ?? intl.formatMessage(reportMessages.untagged);
              return (
                <tr key={row.id ?? 'untagged'}>
                  <th scope="row">
                    <button
                      type="button"
                      aria-pressed={selected === row.id}
                      onClick={() => onSelect(row.id, name)}
                    >
                      <span
                        className={styles['swatch']}
                        style={{ background: categoryColor(row.id ?? 'untagged') }}
                        aria-hidden="true"
                      />
                      <span className={styles['tagName']}>
                        <bdi>{name}</bdi>
                        <span className={styles['categoryTrack']} aria-hidden="true">
                          <span
                            style={{
                              width: `${width}%`,
                              background: categoryColor(row.id ?? 'untagged'),
                            }}
                          />
                        </span>
                      </span>
                    </button>
                  </th>
                  <td>
                    {row.expense === null ? (
                      intl.formatMessage(reportMessages.emptyAmount)
                    ) : (
                      <bdi>{displayMoney(row.expense, asset, intl.locale)}</bdi>
                    )}
                    {row.incomplete ? (
                      <small>
                        {intl.formatMessage(
                          row.expense === null
                            ? reportMessages.tagUnknown
                            : reportMessages.tagPartial,
                        )}
                      </small>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p role="status">{intl.formatMessage(reportMessages.empty)}</p>
      )}
    </div>
  );
}
