import { bundledApps } from '../plugins/bundled.js';
import { useDemoReadOnly } from '../auth/session.js';
import { LocalPluginRoute } from '../plugins/local-app.js';
import { ValuationProvider } from './display-money.js';
import { Navigate, useSearchParams } from 'react-router';
import { JournalWorkspace } from './journal-workspace.js';
import { useRef, useState, type ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { Space } from '../api/generated/valtally.js';
import { DraftPluginBoundary } from '../plugins/draft-boundary.js';
import { usePluginEnabled } from '../plugins/provider.js';
import type { PromotionPhase } from './import-promotion.js';
import { AccountSetup } from './account-setup.js';
import { WorkspaceNavigation } from './workspace-navigation.js';
import { SignedInPanel } from './signed-in.js';
import { ManagementNavigation, ManagementPage, accountToolsMessages } from './management-page.js';
import styles from './workspace.module.css';

function SpaceSetupRoute({ space }: { readonly space: Space }): ReactNode {
  const intl = useIntl();
  const [params, setParams] = useSearchParams();
  const financePages = useRef<{ resetImportPages(): Promise<void> }>(null);
  const [promotion, setPromotion] = useState<PromotionPhase>('idle');
  const [creationPending, setCreationPending] = useState(false);
  const imports = usePluginEnabled(bundledApps.imports.id);
  // A paused preview cannot be cancelled from the hidden editor. Only an
  // unresolved commit must keep guarding navigation after access is removed.
  const promotionFrozen = promotion === 'commit' || (imports && promotion !== 'idle');
  const frozen = promotionFrozen || creationPending;
  const panel =
    (['create', 'imports'] as const).find((value) => value === params.get('panel')) ?? 'create';
  return (
    <SignedInPanel
      heading="Valtally"
      wide
      navigation={<WorkspaceNavigation active="accounts" />}
      destination="settings"
    >
      <ManagementNavigation
        value={{ section: 'accounts', navigate: (section) => setParams({ view: section }) }}
      >
        <ManagementPage
          title={intl.formatMessage(accountToolsMessages.title)}
          onClose={() => setParams({ view: 'accounts' })}
          canClose={!frozen}
        >
          {imports ? (
            <nav
              className={styles['setupActions']}
              aria-label={intl.formatMessage(accountToolsMessages.title)}
            >
              {(['create', 'imports'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  data-setup-panel={value}
                  disabled={frozen}
                  aria-current={panel === value ? 'page' : undefined}
                  onClick={() =>
                    setParams((previous) => {
                      const next = new URLSearchParams(previous);
                      next.set('panel', value);
                      return next;
                    })
                  }
                >
                  {intl.formatMessage(accountToolsMessages[value])}
                </button>
              ))}
            </nav>
          ) : null}
          <div className={styles['setupContent']}>
            <fieldset hidden={panel === 'imports'} disabled={promotionFrozen}>
              <AccountSetup
                ref={financePages}
                space={space}
                section="create"
                onPendingChange={setCreationPending}
                onCreated={(account) => setParams({ view: 'accounts', account: account.id })}
              />
            </fieldset>
            <DraftPluginBoundary id={bundledApps.imports.id} visible={panel === 'imports'}>
              {(active) => (
                <bundledApps.imports.Workspace
                  space={space}
                  active={active}
                  onPhaseChange={setPromotion}
                  onViewFinances={() =>
                    setParams((previous) => {
                      const next = new URLSearchParams(previous);
                      next.set('view', 'accounts');
                      next.delete('panel');
                      return next;
                    })
                  }
                  onResetFinance={async () => {
                    await financePages.current?.resetImportPages();
                  }}
                />
              )}
            </DraftPluginBoundary>
          </div>
        </ManagementPage>
      </ManagementNavigation>
    </SignedInPanel>
  );
}

export function SpaceRoute({ space }: { readonly space: Space }): ReactNode {
  const readOnly = useDemoReadOnly();
  const [params] = useSearchParams();
  if (readOnly && params.get('view') === 'references')
    return <Navigate to="/?view=accounts" replace />;
  return (
    <ValuationProvider space={space}>
      {!readOnly && params.get('view') === 'plugin' ? (
        <LocalPluginRoute id={params.get('plugin') ?? ''} space={space} />
      ) : !readOnly && params.get('view') === 'setup' ? (
        <SpaceSetupRoute space={space} />
      ) : (
        <JournalWorkspace space={space} />
      )}
    </ValuationProvider>
  );
}
