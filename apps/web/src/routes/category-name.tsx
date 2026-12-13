import { defineMessages, useIntl } from 'react-intl';

const messages = defineMessages({
  uncategorized: {
    defaultMessage: 'Uncategorized',
    description:
      'Readable display label for the legacy imported unassigned income category; its saved name is unchanged.',
  },
});

export function CategoryName({
  id,
  name,
  direction,
}: {
  id?: string;
  name: string;
  direction?: 'expense' | 'income' | undefined;
}) {
  const intl = useIntl();
  const label =
    direction === 'income'
      ? name
          .split(' › ')
          .map((part) =>
            part === 'Не определена.Для доходов'
              ? intl.formatMessage(messages.uncategorized)
              : part,
          )
          .join(' › ')
      : name;
  return (
    <bdi id={id} title={name}>
      {label}
    </bdi>
  );
}
