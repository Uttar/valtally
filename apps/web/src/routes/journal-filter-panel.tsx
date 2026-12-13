import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useIntl } from 'react-intl';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';

/** Nonmodal composite filter disclosure; fields retain their existing shared owners. */
export function JournalFilterPanel({
  id,
  title,
  anchor,
  onClose,
  children,
  compact = false,
}: {
  id: string;
  title: string;
  anchor: HTMLElement;
  onClose: (restoreFocus?: boolean) => void;
  children: ReactNode;
  compact?: boolean;
}) {
  const intl = useIntl();
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [placement, setPlacement] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    function place() {
      if (!anchor.isConnected) {
        close.current(false);
        return;
      }
      const bounds = anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const right = document.documentElement.clientWidth;
      if (bounds.bottom < top || bounds.top > bottom || bounds.right < 0 || bounds.left > right) {
        close.current(false);
        return;
      }
      const width = Math.min(compact ? 280 : 360, right - 16);
      const below = bottom - bounds.bottom - 14;
      const above = bounds.top - top - 14;
      const upward = below < 240 && above > below;
      setPlacement({
        left: Math.max(8, Math.min(bounds.left, right - width - 8)),
        width,
        ...(upward ? { bottom: window.innerHeight - bounds.top + 6 } : { top: bounds.bottom + 6 }),
        maxHeight: Math.max(80, upward ? above : below),
      });
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    // Chips resolve reference names independently; their reflow can move the header.
    for (const region of anchor
      .closest('[data-daily-journal]')
      ?.querySelectorAll('[data-workspace-region]') ?? []) {
      observer.observe(region);
    }
    window.addEventListener('resize', place);
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node) || !ref.current?.contains(event.target)) place();
    };
    window.addEventListener('scroll', scroll, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', scroll, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
    // Applied-filter chips can move the anchor even when its own dimensions stay unchanged.
  }, [anchor, compact, children]);
  useLayoutEffect(() => {
    if (placement.visibility === 'hidden') return;
    (
      ref.current?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled)') ??
      ref.current?.querySelector('button')
    )?.focus({ preventScroll: true });
  }, [anchor, placement.visibility]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !ref.current?.contains(event.target) &&
        !anchor.contains(event.target)
      )
        close.current(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [anchor]);
  return (
    <section
      ref={ref}
      id={id}
      role="region"
      aria-labelledby={`${id}-title`}
      className={styles['columnFilterPanel']}
      style={placement}
      data-column-filter
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          close.current();
        }
      }}
      onBlur={(event) => {
        if (
          !event.currentTarget.contains(event.relatedTarget) &&
          !anchor.contains(event.relatedTarget)
        )
          close.current(false);
      }}
    >
      <div className={styles['columnFilterTitle']}>
        <h2 id={`${id}-title`}>{title}</h2>
        <button
          type="button"
          onClick={() => onClose()}
          aria-label={intl.formatMessage(messages.close)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <path d="m6 6 12 12M6 18 18 6" />
          </svg>
        </button>
      </div>
      {children}
    </section>
  );
}
