import { useId, type ComponentProps } from 'react';
import { useIntl } from 'react-intl';
import { EntryPicker } from './entry-picker.js';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';

/** Shared editable fields for individual and selected journal operations. */
export function EntryCategoryField(props: Omit<ComponentProps<typeof EntryPicker>, 'label'>) {
  const intl = useIntl();
  return (
    <div className={styles['entryCategory']}>
      <EntryPicker {...props} label={intl.formatMessage(messages.category)} />
    </div>
  );
}

export function EntryCommentField({
  value,
  onChange,
  disabled = false,
  maxLength = 2000,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  maxLength?: number;
  placeholder?: string;
}) {
  const intl = useIntl();
  const id = useId();
  const label = intl.formatMessage(messages.comment);
  return (
    <label className={`${styles['field']} ${styles['wideField']} ${styles['entryComment']}`}>
      <span id={id}>{label}</span>
      <textarea
        aria-labelledby={id}
        maxLength={maxLength}
        rows={1}
        disabled={disabled}
        placeholder={placeholder ?? label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** Optional seller metadata uses the same labelled field style as other entry inputs. */
export function EntryMerchantField({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const intl = useIntl();
  return (
    <label className={`${styles['field']} ${styles['wideField']} ${styles['entryMerchant']}`}>
      <span>{intl.formatMessage(messages.merchant)}</span>
      <input
        value={value}
        maxLength={2000}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
