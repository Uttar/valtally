import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import {
  listServiceProviders,
  type ListServiceProviders200ItemsItem as Provider,
} from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { SearchableSelect } from './searchable-select.js';
import { ServiceIcon } from './service-icon.js';
import { walletMessages as messages } from './wallet-messages.js';
import { messages as common } from './workspace-messages.js';
import styles from './workspace.module.css';

export function ServiceProviderPicker({
  spaceId,
  code,
  name,
  disabled,
  onSelect,
  onCustom,
}: {
  spaceId: string;
  code: string;
  name: string;
  disabled?: boolean;
  onSelect: (provider: Provider) => void;
  onCustom: () => void;
}) {
  const intl = useIntl();
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const query = useInfiniteQuery({
    queryKey: spaceQueryKey(spaceId, 'service-providers', search),
    initialPageParam: undefined as string | undefined,
    retry: false,
    enabled: open,
    queryFn: async ({ pageParam, signal }) => {
      const result = await listServiceProviders(
        spaceId,
        { search, limit: '30', ...(pageParam ? { cursor: pageParam } : {}) },
        { signal },
      );
      if (result.status !== 200) throw new Error('provider catalog unavailable');
      return result.data;
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const providers =
    query.data?.pages
      .flatMap((page) => page.items)
      .filter((provider) => !provider.archived || provider.code === code) ?? [];
  return (
    <SearchableSelect
      name="service-provider"
      label={t('provider')}
      value={code}
      maxLength={80}
      disabled={disabled ?? false}
      selectedLabel={name || undefined}
      search={search}
      onSearch={setSearch}
      onOpenChange={setOpen}
      loading={query.isFetching}
      options={providers.map((provider) => ({
        id: provider.code,
        name: provider.name,
        content: (
          <span className={styles['providerChoice']}>
            <ServiceIcon name={provider.name} url={provider.icon_url} />
            <span>
              <bdi>{provider.name}</bdi>
              <small>
                <bdi>{provider.custom ? t('customProvider') : provider.region}</bdi>
              </small>
            </span>
          </span>
        ),
      }))}
      onChange={(id) => {
        const provider = providers.find((candidate) => candidate.code === id);
        if (provider) onSelect(provider);
      }}
      onEndReached={
        query.hasNextPage
          ? () => {
              void query.fetchNextPage({ cancelRefetch: false });
            }
          : undefined
      }
      error={
        query.isError ? (
          <>
            <FormAlert message={problemMessage(problemCodeOf(query.error))} />
            <button type="button" onClick={() => void query.refetch()}>
              {intl.formatMessage(common.retry)}
            </button>
          </>
        ) : undefined
      }
      footer={
        <button type="button" onClick={onCustom}>
          {t('addCustomProvider')}
        </button>
      }
    />
  );
}
