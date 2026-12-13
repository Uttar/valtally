import { useIntl } from 'react-intl';
import { workflowMessages as m } from '../enable-banking/review-summary.js';
import { SearchableSelect } from '../../routes/searchable-select.js';
export function SyncIntervalField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const f = useIntl().formatMessage;
  return (
    <label>
      {f(m.frequency)}
      <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        {['manual', '6', '12', '24', '168'].map((hours) => (
          <option key={hours} value={hours}>
            {f(m.interval, { hours })}
          </option>
        ))}
      </select>
    </label>
  );
}
export function IntegrationAccountField({
  name,
  value,
  options,
  disabled,
  onChange,
}: {
  name: string;
  value: string;
  options: { id: string; name: string }[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const f = useIntl().formatMessage;
  return (
    <SearchableSelect
      name={name}
      label={f(m.account)}
      value={value}
      options={options}
      emptyLabel={f(m.choose)}
      disabled={disabled}
      onChange={onChange}
    />
  );
}
