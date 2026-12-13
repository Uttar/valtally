import { useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { Link, useSearchParams } from 'react-router';
import type { Space } from '../../api/generated/valtally.js';
import { SignedInPanel } from '../../routes/signed-in.js';
import { PageHeading } from '../../routes/page-heading.js';
import { WorkspaceNavigation } from '../../routes/workspace-navigation.js';
import { appearanceMessages } from '../../appearance/controls.js';
import { bundledApps } from '../bundled.js';
import { PluginBoundary, usePluginEnabled, usePlugins } from '../provider.js';
import { integrationMessages as m } from './messages.js';
import css from '../../routes/workspace.module.css';
export function IntegrationSettingsRoute({
  space,
  initialSection,
  callback = false,
}: {
  space: Space;
  initialSection?: 'bank' | 'crypto';
  callback?: boolean;
}) {
  const f = useIntl().formatMessage,
    bank = usePluginEnabled('enable-banking'),
    crypto = usePluginEnabled('crypto'),
    [params] = useSearchParams();
  const plugins = usePlugins();
  const [chosenSection, setSection] = useState<'bank' | 'crypto' | undefined>(
    callback
      ? 'bank'
      : (initialSection ?? (params.get('section') === 'crypto' ? 'crypto' : undefined)),
  );
  const section = chosenSection ?? (bank ? 'bank' : 'crypto');
  const [visited, setVisited] = useState<string[]>([]);
  useEffect(() => {
    if (!plugins.ready || (section === 'bank' ? !bank : !crypto)) return;
    setSection((current) => current ?? section);
    setVisited((old) => (old.includes(section) ? old : [...old, section]));
  }, [plugins.ready, section, bank, crypto]);
  function choose(value: 'bank' | 'crypto') {
    setSection(value);
    setVisited((old) => [...new Set([...old, section, value])]);
  }
  return (
    <SignedInPanel wide heading="Valtally" navigation={<WorkspaceNavigation active="settings" />}>
      <PageHeading
        title={f(m.title)}
        actions={<Link to="/settings">{f(appearanceMessages.settings)}</Link>}
      />
      <div className={css['journalTabs']} role="group" aria-label={f(m.title)}>
        {bank ? (
          <button type="button" aria-pressed={section === 'bank'} onClick={() => choose('bank')}>
            {f(m.banks)}
          </button>
        ) : null}
        {crypto ? (
          <button
            type="button"
            aria-pressed={section === 'crypto'}
            onClick={() => choose('crypto')}
          >
            {f(m.crypto)}
          </button>
        ) : null}
      </div>
      {!plugins.ready || !(section === 'bank' ? bank : crypto) ? (
        <PluginBoundary id={section === 'bank' ? 'enable-banking' : 'crypto'}>
          {null}
        </PluginBoundary>
      ) : null}
      {bank && (section === 'bank' || visited.includes('bank')) ? (
        <div hidden={section !== 'bank'}>
          <PluginBoundary id="enable-banking">
            <bundledApps.banking.Settings space={space} callback={callback} embedded />
          </PluginBoundary>
        </div>
      ) : null}
      {crypto && (section === 'crypto' || visited.includes('crypto')) ? (
        <div hidden={section !== 'crypto'}>
          <PluginBoundary id="crypto">
            <bundledApps.crypto.Settings space={space} embedded />
          </PluginBoundary>
        </div>
      ) : null}
    </SignedInPanel>
  );
}
