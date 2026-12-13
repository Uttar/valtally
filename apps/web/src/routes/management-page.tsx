import { usePluginEnabled } from '../plugins/provider.js';
import { bundledApps } from '../plugins/bundled.js';
import { SectionNavigation } from './section-navigation.js';
import { useDemoReadOnly } from '../auth/session.js';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { useNavigationGuard } from './navigation-guard.js';
import { defineMessages, useIntl } from 'react-intl';
import styles from './workspace.module.css';
import { PageHeading } from './page-heading.js';

export const accountToolsMessages = defineMessages({
  title: {
    defaultMessage: 'Account setup',
    description: 'Account creation, opening balances and import tools.',
  },
  create: { defaultMessage: 'Add account', description: 'Open the account creation form.' },
  imports: {
    defaultMessage: 'Import history',
    description: 'Review staged history imports from account settings.',
  },
});

export const managementMessages = defineMessages({
  household: {
    defaultMessage: 'Participants',
    description: 'Household people and account ownership management section.',
  },
  fields: {
    defaultMessage: 'Transaction fields',
    description: 'Optional transaction field management section.',
  },
  accounts: { defaultMessage: 'Accounts & wallets', description: 'Account management section.' },
  services: {
    defaultMessage: 'Services & wallets',
    description: 'Service hierarchy management section.',
  },
  property: {
    defaultMessage: 'Property',
    description: 'Management tab for individually valued property objects.',
  },
  references: {
    defaultMessage: 'Categories & tags',
    description: 'Category and tag management section.',
  },
  switchSection: {
    defaultMessage: 'Switch section',
    description: 'Open the mobile section menu when the page heading already names the section.',
  },
  navigation: {
    defaultMessage: 'Manage your finances',
    description: 'Management section navigation label.',
  },
  search: {
    defaultMessage: 'Find a service or wallet',
    description: 'Filter the loaded service and wallet hierarchy.',
  },
  contents: {
    defaultMessage: 'Wallets and accounts',
    description: 'Expand the contents of a service instance.',
  },
});
export type ManagementSection =
  'accounts' | 'services' | 'property' | 'references' | 'household' | 'fields';
export const ManagementNavigation = createContext<
  | {
      section: ManagementSection;
      navigate: (section: ManagementSection) => void;
    }
  | undefined
>(undefined);

type ManagementPageProps = {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
  readonly canClose?: boolean;
  readonly editor?: boolean;
  readonly compact?: boolean;
  readonly embedded?: boolean;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string;
};

export function ManagementPage(props: ManagementPageProps): ReactNode {
  const intl = useIntl();
  const heading = useRef<HTMLHeadingElement>(null);
  const showHeading = !!(props.embedded && props.editor && props.onBack);
  useEffect(() => {
    if (showHeading) heading.current?.focus();
  }, [showHeading, props.title, props.backLabel]);
  if (props.embedded)
    return (
      <div>
        {props.editor && props.onBack ? (
          <div className={styles['managementEditorHeading']}>
            <button type="button" disabled={props.canClose === false} onClick={props.onBack}>
              {props.backLabel ??
                intl.formatMessage({
                  defaultMessage: 'Back',
                  description: 'Return from a management editor to the account list.',
                })}
            </button>
            <h2 ref={heading} tabIndex={-1}>
              <bdi>{props.title}</bdi>
            </h2>
          </div>
        ) : null}
        {props.children}
      </div>
    );
  return <ManagementFrame {...props} />;
}

function ManagementFrame({
  title,
  children,
  canClose = true,
  editor = false,
  onBack,
  compact = false,
}: ManagementPageProps): ReactNode {
  const readOnly = useDemoReadOnly();
  const property = usePluginEnabled(bundledApps.property.id);
  const intl = useIntl();
  const navigation = useContext(ManagementNavigation);
  const current = intl.formatMessage(
    managementMessages[
      navigation?.section === 'services' ? 'accounts' : (navigation?.section ?? 'accounts')
    ],
  );
  const heading = useRef<HTMLHeadingElement>(null);
  useNavigationGuard(!canClose);
  useEffect(() => {
    heading.current?.focus();
    window.scrollTo({ top: 0 });
  }, [editor, title]);

  return (
    <section data-management-page className={`${styles['workspace']} ${styles['managementPage']}`}>
      <PageHeading title={<bdi>{title}</bdi>} headingRef={heading} />
      <SectionNavigation
        current={current}
        summaryLabel={
          title === current ? intl.formatMessage(managementMessages.switchSection) : current
        }
        className={styles['managementTabs']}
        label={intl.formatMessage(managementMessages.navigation)}
      >
        {(['accounts', 'property', 'references', 'household', 'fields'] as const)
          .filter((section) => property || section !== 'property')
          .filter((section) => !readOnly || section !== 'references')
          .map((section) => (
            <button
              key={section}
              type="button"
              disabled={!canClose}
              aria-current={
                navigation?.section === section ||
                (section === 'accounts' && navigation?.section === 'services')
                  ? 'page'
                  : undefined
              }
              onClick={() =>
                section === navigation?.section && editor
                  ? onBack?.()
                  : navigation?.navigate(section)
              }
            >
              {intl.formatMessage(managementMessages[section])}
            </button>
          ))}
      </SectionNavigation>
      <div
        className={`${editor ? styles['managementEditor'] : styles['managementList']} ${compact ? styles['compactManagement'] : ''}`}
      >
        {children}
      </div>
    </section>
  );
}
