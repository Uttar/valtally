import { useQuery } from '@tanstack/react-query';
import { defineMessages, useIntl } from 'react-intl';
import { getAccountBilling } from '../api/generated/valtally.js';
import { problemCodeOf, useSession } from '../auth/session.js';
import { problemMessage } from '../auth/problems.js';
import { FormAlert } from '../routes/credential-form.js';
import { usePlugins } from './provider.js';
import styles from '../styles/form.module.css';

const messages = defineMessages({
  title: { defaultMessage: 'Plugin access', description: 'Account plugin entitlement settings.' },
  granted: {
    defaultMessage: 'Pro has been granted by an administrator and remains active until revoked.',
    description: 'Account has a complimentary Pro grant.',
  },
  request: {
    defaultMessage: 'Contact an administrator to request Pro access.',
    description:
      'Pro is available through administrator grants when payment checkout is not configured.',
  },
  active: {
    defaultMessage: 'Pro access is active.',
    description: 'Current account has an active Pro entitlement.',
  },
  loading: {
    defaultMessage: 'Loading plugin access…',
    description: 'Plugin entitlement loading state.',
  },
});

export function EntitlementSettings() {
  const intl = useIntl();
  const session = useSession();
  const plugins = usePlugins();
  const query = useQuery({
    queryKey: ['account-billing', session.data?.data.user?.id],
    queryFn: () => getAccountBilling(),
    refetchOnWindowFocus: true,
  });
  if (query.isPending) return <p role="status">{intl.formatMessage(messages.loading)}</p>;
  if (query.isError) return <FormAlert message={problemMessage(problemCodeOf(query.error))} />;
  const account = query.data?.status === 200 ? query.data.data : undefined;
  if (!account || (account.plan !== 'pro' && !plugins.plugins.some((p) => p.requires_pro)))
    return null;
  return (
    <section
      id="subscription"
      className={styles['settingsCard']}
      aria-labelledby="subscription-heading"
    >
      <h2 id="subscription-heading">{intl.formatMessage(messages.title)}</h2>
      <p role="status">
        {intl.formatMessage(
          account.complimentary_pro
            ? messages.granted
            : account.plan === 'pro'
              ? messages.active
              : messages.request,
        )}
      </p>
    </section>
  );
}
