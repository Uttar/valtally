import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import styles from './page-heading.module.css';

export function PageHeading({
  title,
  description,
  actions,
  id,
  headingRef,
}: {
  readonly title: ReactNode;
  readonly description?: string;
  readonly actions?: ReactNode;
  readonly id?: string;
  readonly headingRef?: Ref<HTMLHeadingElement>;
}): ReactNode {
  const header = useRef<HTMLElement>(null);
  const previousTitle = useRef<string | null>(null);
  useLayoutEffect(() => {
    const currentTitle = header.current!.querySelector('h1')!.textContent;
    if (currentTitle === previousTitle.current) return;
    previousTitle.current = currentTitle;
    header.current!.closest<HTMLElement>('[data-workspace-scroll]')!.scrollTop = 0;
    window.scrollTo({ top: 0 });
  }, [title]);
  return (
    <header ref={header} className={styles['header']} data-page-heading>
      <div className={styles['text']}>
        <h1 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
          {title}
        </h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className={styles['actions']}>{actions}</div> : null}
    </header>
  );
}
