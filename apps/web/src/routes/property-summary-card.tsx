import { useIntl } from 'react-intl';
import { Link } from 'react-router';
import type { GetAccountGroupSummary200 } from '../api/generated/valtally.js';
import { CategoryDecoration } from './category-appearance.js';
import { groupMoney } from './account-groups.js';
import { itemAtoms, itemAmountFromAtoms } from './transaction-items.js';
import { SummaryAmount } from './display-money.js';
import { share } from './overview-data.js';
import { overviewMessages } from './overview-messages.js';
import {
  categoryLabel,
  presetCategory,
  presetIcons,
  propertyMessages as m,
} from './property-presentation.js';
import styles from './property.module.css';

type Group = GetAccountGroupSummary200['property']['categories'][number];
export function propertyGroups(groups: readonly Group[], scale: number) {
  const ranked = [...groups].sort((a, b) => {
    const l = itemAtoms(a.subtotal, scale),
      r = itemAtoms(b.subtotal, scale);
    return l === r ? a.category.localeCompare(b.category) : l < r ? 1 : -1;
  });
  if (ranked.length <= 3) return ranked.map((group) => ({ ...group, combined: false }));
  const tail = ranked.slice(2);
  return [
    ...ranked.slice(0, 2).map((group) => ({ ...group, combined: false })),
    {
      combined: true,
      category: 'other',
      count: tail.reduce((n, g) => n + BigInt(g.count), 0n).toString(),
      subtotal: itemAmountFromAtoms(
        tail.reduce((n, g) => n + itemAtoms(g.subtotal, scale), 0n),
        scale,
      ),
      valuation_complete: tail.every((g) => g.valuation_complete),
    },
  ];
}
export function PropertySummaryCard({ data }: { data: GetAccountGroupSummary200 }) {
  const intl = useIntl();
  const prop = data.property;
  const quantity = itemAtoms(prop.subtotal, data.asset.decimal_places);
  return (
    <>
      {prop.count === '0' ? (
        <p>{intl.formatMessage(m.empty)}</p>
      ) : (
        <>
          <div className={styles['subtotal']}>
            <SummaryAmount>{groupMoney(prop.subtotal, data.asset, intl.locale)}</SummaryAmount>
          </div>
          <small>{intl.formatMessage(m.byLatest, { count: Number(prop.count) })}</small>
          {!prop.valuation_complete ? (
            <p role="status">
              {intl.formatMessage(m.partialValuation, {
                currencies: intl.formatList(prop.missing_assets),
              })}
            </p>
          ) : null}
          <ul className={styles['rows']}>
            {propertyGroups(prop.categories, data.asset.decimal_places).map((group) => {
              const percent = prop.valuation_complete
                ? share(itemAtoms(group.subtotal, data.asset.decimal_places), quantity)
                : undefined;
              return (
                <li key={group.combined ? 'combined' : 'type:' + group.category}>
                  <Link
                    className={styles['row']}
                    to={
                      group.combined
                        ? '/?view=property'
                        : '/?view=property&property_category=' + encodeURIComponent(group.category)
                    }
                  >
                    <CategoryDecoration
                      icon={presetCategory(group.category) ? presetIcons[group.category] : 'box'}
                    />
                    <span>
                      <bdi>
                        {group.combined
                          ? intl.formatMessage(m.remaining)
                          : categoryLabel(group.category, intl)}
                      </bdi>
                      <small>{intl.formatMessage(m.count, { count: Number(group.count) })}</small>
                    </span>
                    <span className={styles['end']}>
                      <strong>
                        <bdi>{groupMoney(group.subtotal, data.asset, intl.locale)}</bdi>
                      </strong>
                      {!group.valuation_complete ? (
                        <small>{intl.formatMessage(overviewMessages.partialAmount)}</small>
                      ) : percent !== undefined ? (
                        <small>
                          {intl.formatNumber(percent, {
                            style: 'percent',
                            maximumFractionDigits: 0,
                          })}
                        </small>
                      ) : null}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <Link to="/?view=property">{intl.formatMessage(m.all)}</Link>
    </>
  );
}
