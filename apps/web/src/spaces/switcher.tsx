import { useContext } from 'react';
import { ActiveSpaceContext } from './current-space.js';
import { useIntl } from 'react-intl';
import { useSession } from '../auth/session.js';
import { useListSpaces } from '../api/generated/valtally.js';
import { openSpace, readMembershipPage } from './selection.js';
import { sharingMessages as m } from './sharing-messages.js';
import { SearchableSelect } from '../routes/searchable-select.js';
export function SpaceSwitcher({ unavailableId }: { unavailableId?: string } = {}) {
  const intl = useIntl();
  const actor = useSession().data?.data.user?.id ?? '';
  const listed = useListSpaces(
    { limit: '100' },
    { query: { enabled: Boolean(actor), queryFn: readMembershipPage } },
  );
  const current = useContext(ActiveSpaceContext);
  const options =
    listed.data?.status === 200
      ? listed.data.data.spaces
          .filter((space) => space.id !== unavailableId)
          .map(({ id, name }) => ({ id, name }))
      : [];
  if (current && !options.some((space) => space.id === current.id))
    options.push({ id: current.id, name: current.name });
  if (options.length < (unavailableId === undefined ? 2 : 1)) return null;
  return (
    <SearchableSelect
      name="space-switcher"
      label={intl.formatMessage(m.selection)}
      value={current?.id ?? ''}
      options={options}
      onChange={(id) => openSpace(actor, id)}
    />
  );
}
