import { PluginSlot } from './slot.js';
import { pluginLabel } from './bundled.js';
import { useIntl } from 'react-intl';
import type { Space } from '../api/generated/valtally.js';
import { SignedInPanel } from '../routes/signed-in.js';
import { PageHeading } from '../routes/page-heading.js';
import { WorkspaceNavigation } from '../routes/workspace-navigation.js';
import { PluginBoundary, pluginMessages, usePlugins } from './provider.js';

export function LocalPluginRoute({ id, space }: { id: string; space: Space }) {
  const plugin = usePlugins().plugins.find(
    (item) => item.id === id && item.source === 'local' && item.app_url !== null,
  );
  const intl = useIntl();
  const name = plugin ? pluginLabel(plugin, intl).name : intl.formatMessage(pluginMessages.title);
  return (
    <SignedInPanel
      heading={name}
      userTextHeading
      wide
      navigation={<WorkspaceNavigation active={`plugin:${id}`} />}
      destination="overview"
    >
      <PageHeading title={<bdi>{name}</bdi>} />
      <PluginBoundary id={id}>
        {plugin ? <PluginSlot surface="page" id={id} spaceId={space.id} /> : null}
      </PluginBoundary>
    </SignedInPanel>
  );
}
