import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useIntl } from 'react-intl';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';
import { useNavigationGuard } from './navigation-guard.js';

const DrawerSession = createContext<HTMLDialogElement | null | undefined>(undefined);

/** Keep the native modal and its opener alive while a workflow changes views. */
export function OperationDrawerSession({ children }: { readonly children: ReactNode }): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);
  const [element, setElement] = useState<HTMLDialogElement | null>(null);
  const attach = useCallback((dialog: HTMLDialogElement | null) => {
    ref.current = dialog;
    setElement(dialog);
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog ref={attach}>
      <DrawerSession.Provider value={element}>{children}</DrawerSession.Provider>
    </dialog>
  );
}

interface OperationDrawerProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
  readonly canClose?: boolean;
  readonly footer?: ReactNode;
  readonly centered?: boolean;
  readonly compact?: boolean;
  readonly className?: string | undefined;
}

export function OperationDrawer(props: OperationDrawerProps): ReactNode {
  const session = useContext(DrawerSession);
  const content = <OperationDrawerContent {...props} />;
  return session === undefined ? (
    <OperationDrawerSession>{content}</OperationDrawerSession>
  ) : (
    content
  );
}

function OperationDrawerContent({
  title,
  children,
  onClose,
  canClose = true,
  footer,
  centered = false,
  compact = false,
  className = '',
}: OperationDrawerProps): ReactNode {
  const dialog = useContext(DrawerSession);
  const titleId = useId();
  const intl = useIntl();
  useNavigationGuard(!canClose);
  useLayoutEffect(() => {
    if (!dialog) return;
    dialog.className = `${styles['dialog']} ${footer ? styles['dialogWithFooter'] : ''} ${centered ? styles['entryDialog'] : ''} ${compact ? styles['compactDialog'] : ''} ${className}`;
    dialog.setAttribute('aria-labelledby', titleId);
    const cancel = (event: Event) => {
      event.preventDefault();
      if (canClose) onClose();
    };
    dialog.addEventListener('cancel', cancel);
    return () => {
      dialog.removeEventListener('cancel', cancel);
    };
  }, [dialog, titleId, footer, centered, compact, className, canClose, onClose]);
  return (
    // A genuinely nested drawer still owns a separate native modal.
    <DrawerSession.Provider value={undefined}>
      <div className={styles['titlebar']}>
        <h2 id={titleId}>{title}</h2>
        <button type="button" disabled={!canClose} onClick={onClose}>
          {intl.formatMessage(messages.close)}
        </button>
      </div>
      {footer ? (
        <>
          <div className={styles['drawerBody']} data-drawer-body>
            {children}
          </div>
          <div className={styles['drawerActions']}>{footer}</div>
        </>
      ) : (
        children
      )}
    </DrawerSession.Provider>
  );
}
