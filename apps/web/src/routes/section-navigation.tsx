import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useMedia } from '../appearance/provider.js';
import styles from './section-navigation.module.css';

/** Keep the same links and actions when a labelled section list folds on a phone. */
export function SectionNavigation({
  label,
  current,
  summaryLabel = current,
  className,
  children,
}: {
  readonly label: string;
  readonly current: string;
  readonly summaryLabel?: string;
  readonly className: string | undefined;
  readonly children: ReactNode;
}) {
  const phone = useMedia('(max-width: 600px)');
  const navigation = useRef<HTMLElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (details.current) details.current.open = false;
    const nav = navigation.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!phone && nav && active && nav.scrollWidth > nav.clientWidth) {
      nav.scrollLeft += active.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    }
  }, [current, phone]);

  function close() {
    if (details.current) details.current.open = false;
    summary.current?.focus({ preventScroll: true });
  }

  return (
    <nav ref={navigation} aria-label={label} className={phone ? styles['navigation'] : className}>
      {phone ? (
        <details
          ref={details}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && details.current?.open) {
              event.preventDefault();
              close();
            }
          }}
        >
          <summary ref={summary}>
            <strong>{summaryLabel}</strong>
          </summary>
          <div
            className={styles['choices']}
            onClick={(event) => {
              if (event.target instanceof Element && event.target.closest('a, button:enabled'))
                close();
            }}
          >
            {children}
          </div>
        </details>
      ) : (
        children
      )}
    </nav>
  );
}
