import { composition } from '../edition/index.js';
import { problemMessage } from '../auth/problems.js';
import { Link } from 'react-router';
import { AppearanceControls, appearanceMessages } from '../appearance/controls.js';
import shellStyles from '../appearance/shell.module.css';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useIntl, type MessageDescriptor } from 'react-intl';

import { LocaleSwitcher } from '../i18n/locale-switcher.js';
import styles from '../styles/form.module.css';

/**
 * One accessible text field. The label, the hint, and the error are associated with
 * the control itself, so a screen reader announces the same thing a sighted person
 * reads and the browser's own validation styling is never the only signal.
 */
export function Field({
  name,
  label,
  hint,
  type = 'text',
  autoComplete,
  invalid,
  errorMessage,
  required = true,
}: {
  readonly name: string;
  readonly label: MessageDescriptor;
  readonly hint?: MessageDescriptor;
  readonly type?: 'text' | 'password';
  readonly autoComplete?: string;
  readonly invalid?: boolean;
  readonly errorMessage?: MessageDescriptor;
  readonly required?: boolean;
}): ReactNode {
  const intl = useIntl();
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const described = [
    hint === undefined ? undefined : hintId,
    invalid === true ? errorId : undefined,
  ]
    .filter((value) => value !== undefined)
    .join(' ');

  return (
    <div className={styles['field']}>
      <label className={styles['label']} htmlFor={id}>
        {intl.formatMessage(label)}
      </label>
      {hint === undefined ? null : (
        <span className={styles['hint']} id={hintId}>
          {intl.formatMessage(hint)}
        </span>
      )}
      <input
        className={styles['input']}
        id={id}
        name={name}
        type={type}
        required={required}
        aria-invalid={invalid === true}
        {...(described === '' ? {} : { 'aria-describedby': described })}
        {...(autoComplete === undefined ? {} : { autoComplete })}
      />
      {invalid === true && errorMessage !== undefined ? (
        <span className={styles['fieldError']} id={errorId}>
          {intl.formatMessage(errorMessage)}
        </span>
      ) : null}
    </div>
  );
}

/** The page-level failure notice. It is a live region, so it is announced when it appears. */
export function FormAlert({ message }: { readonly message: MessageDescriptor }): ReactNode {
  const intl = useIntl();
  return (
    <p className={styles['alert']} role="alert">
      {intl.formatMessage(message)}
      {composition.BillingSettings && message === problemMessage('operation_limit_reached') ? (
        <>
          {' '}
          <Link to="/settings#subscription" target="_blank" rel="noopener noreferrer">
            {intl.formatMessage({
              defaultMessage: 'Manage subscription',
              description:
                'Open the edition subscription settings after an operation quota rejection.',
            })}
          </Link>
        </>
      ) : null}
    </p>
  );
}

/**
 * The chrome every screen shares. The language switcher comes first, before the heading
 * and before any field: someone who cannot read the page yet has to be able to change it
 * without tabbing through a form in a language they do not speak.
 */
export function Panel({
  heading,
  wide = false,
  showAppearance = true,
  navigation,
  mobileAction,
  userTextHeading = false,
  lede,
  children,
}: {
  readonly heading: string;
  readonly wide?: boolean;
  readonly showAppearance?: boolean;
  readonly navigation?: ReactNode;
  readonly mobileAction?: ReactNode;
  readonly userTextHeading?: boolean;
  readonly lede?: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const intl = useIntl();
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!wide || !viewport) return;
    const element = page.current!;
    const update = () => {
      element.toggleAttribute('data-short-viewport', viewport.height < 160);
      element.style.setProperty('--workspace-viewport-height', `${viewport.height}px`);
      element.style.setProperty('--workspace-viewport-top', `${viewport.offsetTop}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      element.removeAttribute('data-short-viewport');
      element.style.removeProperty('--workspace-viewport-height');
      element.style.removeProperty('--workspace-viewport-top');
    };
  }, [wide]);
  return (
    <div ref={page} className={wide ? styles['widePage'] : styles['page']}>
      <main className={wide ? styles['widePanel'] : styles['panel']}>
        {wide ? (
          <header className={styles['workspaceHeader']}>
            <Link
              to="/"
              className={shellStyles['brand']}
              aria-label={intl.formatMessage(appearanceMessages.brand)}
            >
              <img alt="" className={shellStyles['mark']} src="/favicon.svg" />
              <span>{intl.formatMessage(appearanceMessages.brand)}</span>
            </Link>
            {navigation}
            {userTextHeading ||
            (heading !== appearanceMessages.brand.defaultMessage &&
              heading !== intl.formatMessage(appearanceMessages.brand)) ? (
              <p className={styles['workspaceLabel']} title={heading}>
                <bdi dir={userTextHeading ? 'auto' : undefined}>{heading}</bdi>
              </p>
            ) : null}
          </header>
        ) : (
          <>
            <header className={styles['accessHeader']}>
              <span className={shellStyles['brand']}>
                <img alt="" className={shellStyles['mark']} src="/favicon.svg" />
                <span>{intl.formatMessage(appearanceMessages.brand)}</span>
              </span>
              <LocaleSwitcher />
            </header>
            <h1 className={styles['title']}>
              {userTextHeading ? <bdi dir="auto">{heading}</bdi> : heading}
            </h1>
          </>
        )}
        {wide ? (
          <div className={styles['workspaceContent']} data-workspace-scroll>
            <div className={styles['workspaceBody']} data-workspace-body>
              {lede === undefined ? null : <p className={styles['lede']}>{lede}</p>}
              {children}
            </div>
          </div>
        ) : (
          <>
            {lede === undefined ? null : <p className={styles['lede']}>{lede}</p>}
            {children}
          </>
        )}
        {wide && mobileAction ? <div className={styles['mobileAction']}>{mobileAction}</div> : null}
        {!wide && showAppearance ? <AppearanceControls /> : null}
      </main>
    </div>
  );
}

export function FormPanel({
  title,
  lede,
  showAppearance = true,
  children,
}: {
  readonly title: MessageDescriptor;
  readonly lede?: MessageDescriptor;
  readonly showAppearance?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const intl = useIntl();
  return (
    <Panel
      heading={intl.formatMessage(title)}
      lede={lede ? intl.formatMessage(lede) : undefined}
      showAppearance={showAppearance}
    >
      {children}
    </Panel>
  );
}

/** One accessible choice from a list, which is what a native select already is. */
export function ChoiceField({
  name,
  label,
  value,
  options,
  onChange,
  disabled,
  invalid,
  errorMessage,
}: {
  readonly name: string;
  readonly label: MessageDescriptor;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly errorMessage?: MessageDescriptor;
}): ReactNode {
  const intl = useIntl();
  const id = useId();
  const errorId = `${id}-error`;

  return (
    <div className={styles['field']}>
      <label className={styles['label']} htmlFor={id}>
        {intl.formatMessage(label)}
      </label>
      <select
        className={styles['input']}
        id={id}
        name={name}
        value={value}
        disabled={disabled}
        aria-invalid={invalid === true}
        {...(invalid === true ? { 'aria-describedby': errorId } : {})}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {invalid === true && errorMessage !== undefined ? (
        <span className={styles['fieldError']} id={errorId}>
          {intl.formatMessage(errorMessage)}
        </span>
      ) : null}
    </div>
  );
}

/** One accessible text field whose value is held in state, so a re-render keeps it. */
export function TextField({
  name,
  label,
  value,
  direction,
  onChange,
  disabled,
  invalid,
  errorMessage,
  required = true,
}: {
  readonly name: string;
  readonly label: MessageDescriptor;
  readonly value: string;
  readonly direction?: 'auto';
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly errorMessage?: MessageDescriptor;
  readonly required?: boolean;
}): ReactNode {
  const intl = useIntl();
  const id = useId();
  const errorId = `${id}-error`;

  return (
    <div className={styles['field']}>
      <label className={styles['label']} htmlFor={id}>
        {intl.formatMessage(label)}
      </label>
      <input
        className={styles['input']}
        id={id}
        name={name}
        type="text"
        dir={direction}
        value={value}
        disabled={disabled}
        required={required}
        aria-invalid={invalid === true}
        {...(invalid === true ? { 'aria-describedby': errorId } : {})}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {invalid === true && errorMessage !== undefined ? (
        <span className={styles['fieldError']} id={errorId}>
          {intl.formatMessage(errorMessage)}
        </span>
      ) : null}
    </div>
  );
}

export function SubmitButton({
  label,
  busy,
}: {
  readonly label: MessageDescriptor;
  readonly busy: boolean;
}): ReactNode {
  const intl = useIntl();
  return (
    <button className={styles['submit']} type="submit" disabled={busy}>
      {intl.formatMessage(label)}
    </button>
  );
}
