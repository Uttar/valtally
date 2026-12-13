import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  calendarDate,
  calendarDays,
  calendarValue,
  moveCalendarDate,
  withinDateBounds,
  formatDateInputValue,
  parseDateInputValue,
  formatMonthInputValue,
  parseMonthInputValue,
} from './date-input-calendar.js';
import styles from './date-input.module.css';

const messages = defineMessages({
  open: { defaultMessage: 'Choose date', description: 'Open the shared calendar picker.' },
  month: { defaultMessage: 'Month', description: 'Calendar month selector.' },
  year: { defaultMessage: 'Year', description: 'Direct calendar year entry.' },
  previous: { defaultMessage: 'Previous month', description: 'Calendar navigation button.' },
  next: { defaultMessage: 'Next month', description: 'Calendar navigation button.' },
  today: { defaultMessage: 'Today', description: 'Choose today in the calendar.' },
  clear: { defaultMessage: 'Clear date', description: 'Clear an optional date field.' },
  close: {
    defaultMessage: 'Close calendar',
    description: 'Dismiss the calendar without changing the field.',
  },
  help: {
    defaultMessage: 'Enter any year. Use arrow keys for days and Page Up or Page Down for months.',
    description: 'Keyboard instructions for the shared calendar.',
  },
  dateFormat: {
    defaultMessage: 'dd/mm/yyyy',
    description: 'Fixed day/month/year input format. Keep the order and slash separators.',
  },
  invalidDate: {
    defaultMessage: 'Enter a valid date in dd/mm/yyyy format within the allowed range.',
    description: 'Invalid, incomplete or out-of-range day-first date entry.',
  },
  monthFormat: {
    defaultMessage: 'mm/yyyy',
    description: 'Fixed numeric month/year format with slash separator.',
  },
  invalidMonth: {
    defaultMessage: 'Enter a valid month in mm/yyyy format within the allowed range.',
    description: 'Invalid or out-of-range month input.',
  },
});

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'onChange' | 'min' | 'max'
> & {
  type: 'date' | 'month' | 'datetime-local';
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  min?: string | undefined;
  max?: string | undefined;
  label?: ReactNode;
  fieldClassName?: string | undefined;
};

/** One calendar owner; day-first date text is converted to ISO at the field boundary. */
export function DateInput({ label, fieldClassName, onChange, ...props }: Props) {
  const intl = useIntl();
  const generatedId = useId();
  const id = props.id ?? generatedId;
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState('2026-01-01');
  const [year, setYear] = useState('');
  const [placement, setPlacement] = useState<CSSProperties>({ visibility: 'hidden' });
  const focusDay = useRef(false);
  const dateOnly = props.type === 'date';
  const monthOnly = props.type === 'month';
  const textDate = dateOnly || monthOnly;
  const formatInput = monthOnly ? formatMonthInputValue : formatDateInputValue;
  const parseInput = monthOnly ? parseMonthInputValue : parseDateInputValue;
  const [dateDraft, setDateDraft] = useState(() => formatInput(props.value));
  const [dateTouched, setDateTouched] = useState(false);
  const emittedValue = useRef(props.value);
  const parsedDate = parseInput(dateDraft);
  const invalidDate =
    textDate &&
    !!dateDraft &&
    (parsedDate === undefined || !withinDateBounds(parsedDate, props.min, props.max));
  const showDateError = invalidDate && dateTouched;
  const t = (key: keyof typeof messages) => intl.formatMessage(messages[key]);
  useLayoutEffect(() => {
    if (props.value !== emittedValue.current) {
      emittedValue.current = props.value;
      setDateDraft(formatInput(props.value));
      setDateTouched(false);
    }
  }, [props.value, formatInput]);
  useLayoutEffect(() => {
    input.current?.setCustomValidity(
      invalidDate ? t(monthOnly ? 'invalidMonth' : 'invalidDate') : '',
    );
  });
  function emit(value: string) {
    emittedValue.current = value;
    if (textDate) setDateDraft(formatInput(value));
    onChange({ target: { value } });
  }
  const locale = new Intl.Locale(intl.locale) as Intl.Locale & {
    getWeekInfo?: () => { firstDay: number };
    weekInfo?: { firstDay: number };
  };
  const firstDay =
    (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? (intl.locale.startsWith('en') ? 7 : 1);
  const days = calendarDays(active.slice(0, 7), firstDay % 7);
  const months = Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1).padStart(2, '0'),
    name: intl.formatDate(new Date(Date.UTC(2024, index, 1)), { month: 'long', timeZone: 'UTC' }),
  }));
  const heading = intl.formatDate(new Date(`${active}T00:00:00Z`), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const today = () => {
    const date = new Date();
    return calendarDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
  };
  function navigate(date: string) {
    setActive(date);
    setYear(date.slice(0, 4));
  }
  function close(restore = true) {
    popup.current?.hidePopover();
    setOpen(false);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }
  function begin() {
    if (input.current?.matches(':disabled') || props.readOnly) return;
    if (open) {
      close();
      return;
    }
    let date = props.value.slice(0, 10);
    if (props.type === 'month' && date) date += '-01';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = today();
    if (props.min && date < props.min.slice(0, 10)) date = props.min.slice(0, 10);
    if (props.max && date > props.max.slice(0, 10)) date = props.max.slice(0, 10);
    if (date.length === 7) date += '-01';
    navigate(date);
    focusDay.current = true;
    popup.current?.showPopover();
    setOpen(true);
  }
  function permitted(day: string) {
    return withinDateBounds(calendarValue(day, props.type, props.value), props.min, props.max);
  }
  function choose(day: string) {
    if (input.current?.matches(':disabled') || props.readOnly || !permitted(day)) return;
    emit(calendarValue(day, props.type, props.value));
    close();
  }
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const anchor = input.current?.getBoundingClientRect();
      if (!anchor) return;
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const left = viewport?.offsetLeft ?? 0;
      const width = Math.min(352, (viewport?.width ?? window.innerWidth) - 16);
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const height = popup.current?.getBoundingClientRect().height ?? 420;
      setPlacement({
        left: Math.max(
          left + 8,
          Math.min(anchor.left, left + (viewport?.width ?? window.innerWidth) - width - 8),
        ),
        top: Math.max(top + 8, Math.min(anchor.bottom + 6, bottom - height - 8)),
        width,
        maxHeight: bottom - top - 16,
      });
    }
    place();
    const observer = new ResizeObserver(place);
    if (popup.current) observer.observe(popup.current);
    if (input.current) observer.observe(input.current);
    // A containing overlay can move without resizing this input or the calendar.
    const movement = new MutationObserver(place);
    for (let parent = input.current?.parentElement; parent; parent = parent.parentElement) {
      movement.observe(parent, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      movement.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !focusDay.current || placement.visibility === 'hidden') return;
    focusDay.current = false;
    popup.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.focus({ preventScroll: true });
  }, [open, active, placement.visibility]);
  useLayoutEffect(() => {
    if (open && input.current?.matches(':disabled')) close(false);
  });
  function dayKey(event: KeyboardEvent, day: string) {
    let next: string | undefined;
    const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() - (firstDay % 7) + 7) % 7;
    switch (event.key) {
      case 'ArrowLeft':
        next = moveCalendarDate(day, -1, 'day');
        break;
      case 'ArrowRight':
        next = moveCalendarDate(day, 1, 'day');
        break;
      case 'ArrowUp':
        next = moveCalendarDate(day, -7, 'day');
        break;
      case 'ArrowDown':
        next = moveCalendarDate(day, 7, 'day');
        break;
      case 'Home':
        next = moveCalendarDate(day, -weekday, 'day');
        break;
      case 'End':
        next = moveCalendarDate(day, 6 - weekday, 'day');
        break;
      case 'PageUp':
        next = moveCalendarDate(day, event.shiftKey ? -12 : -1, 'month');
        break;
      case 'PageDown':
        next = moveCalendarDate(day, event.shiftKey ? 12 : 1, 'month');
        break;
    }
    if (next) {
      event.preventDefault();
      event.stopPropagation();
      focusDay.current = true;
      navigate(next);
    }
  }
  return (
    <div className={fieldClassName ?? styles['field']} data-date-field>
      {label !== undefined ? (
        <label htmlFor={id} data-date-label>
          {label}
        </label>
      ) : null}
      <div className={styles['control']}>
        <input
          {...props}
          type={textDate ? 'text' : props.type}
          value={textDate ? dateDraft : props.value}
          inputMode={textDate ? 'text' : props.inputMode}
          autoComplete={textDate ? 'off' : props.autoComplete}
          placeholder={
            monthOnly ? t('monthFormat') : dateOnly ? t('dateFormat') : props.placeholder
          }
          pattern={
            monthOnly
              ? '[0-9]{2}/[0-9]{4}'
              : dateOnly
                ? '[0-9]{2}/[0-9]{2}/[0-9]{4}'
                : props.pattern
          }
          data-date-input={props.type}
          id={id}
          ref={input}
          className={`${props.className ?? ''} ${styles['input']}`}
          aria-invalid={showDateError || props['aria-invalid']}
          aria-describedby={
            [props['aria-describedby'], showDateError ? `${generatedId}-date-error` : undefined]
              .filter(Boolean)
              .join(' ') || undefined
          }
          onChange={(event) => {
            if (!textDate) {
              onChange(event);
              return;
            }
            const value = event.target.value;
            setDateDraft(value);
            setDateTouched(false);
            const iso = parseInput(value);
            const next = iso && withinDateBounds(iso, props.min, props.max) ? iso : '';
            emittedValue.current = next;
            onChange({ target: { value: next } });
          }}
          onBlur={(event) => {
            setDateTouched(true);
            props.onBlur?.(event);
          }}
          onInvalid={(event) => {
            setDateTouched(true);
            props.onInvalid?.(event);
          }}
          onKeyDown={(event) => {
            props.onKeyDown?.(event);
            if (!event.defaultPrevented && event.altKey && event.key === 'ArrowDown') {
              event.preventDefault();
              event.stopPropagation();
              begin();
            }
          }}
        />
        <button
          className={styles['trigger']}
          type="button"
          ref={trigger}
          disabled={props.disabled || props.readOnly}
          aria-label={t('open')}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={`${generatedId}-calendar`}
          onClick={begin}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M16 3v4M8 3v4M3 11h18" />
          </svg>
        </button>
      </div>
      {showDateError ? (
        <span id={`${generatedId}-date-error`} className={styles['error']} role="alert">
          {t(monthOnly ? 'invalidMonth' : 'invalidDate')}
        </span>
      ) : null}
      <div
        data-date-picker
        popover="auto"
        ref={popup}
        id={`${generatedId}-calendar`}
        role="dialog"
        aria-modal="false"
        aria-labelledby={`${generatedId}-heading`}
        aria-describedby={`${generatedId}-help`}
        className={styles['popup']}
        style={placement}
        onToggle={(event) => setOpen(event.newState === 'open')}
        onBlur={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            !event.currentTarget.contains(event.relatedTarget) &&
            !trigger.current?.contains(event.relatedTarget)
          )
            close(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
          // Picker controls must never submit a surrounding financial form.
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
            event.preventDefault();
        }}
      >
        {open ? (
          <>
            <div className={styles['heading']}>
              <strong id={`${generatedId}-heading`} aria-live="polite">
                {heading}
              </strong>
              <button type="button" aria-label={t('close')} onClick={() => close()}>
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                >
                  <path d="m4 4 8 8m0-8-8 8" />
                </svg>
              </button>
            </div>
            <div className={styles['navigation']}>
              <button
                type="button"
                aria-label={t('previous')}
                onClick={() => navigate(moveCalendarDate(active, -1, 'month'))}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                >
                  <path d="m10 3-5 5 5 5" />
                </svg>
              </button>
              <select
                aria-label={t('month')}
                value={active.slice(5, 7)}
                onChange={(event) => navigate(`${active.slice(0, 4)}-${event.target.value}-01`)}
              >
                {months.map((month) => (
                  <option key={month.value} value={month.value}>
                    {month.name}
                  </option>
                ))}
              </select>
              <input
                aria-label={t('year')}
                type="number"
                inputMode="numeric"
                min="1"
                max="9999"
                value={year}
                onChange={(event) => {
                  const next = event.target.value;
                  setYear(next);
                  if (/^\d{4}$/.test(next) && Number(next) > 0)
                    setActive(`${next}-${active.slice(5, 7)}-01`);
                }}
                onBlur={() => {
                  const next = Number(year);
                  if (Number.isInteger(next) && next >= 1 && next <= 9999)
                    navigate(`${String(next).padStart(4, '0')}-${active.slice(5, 7)}-01`);
                  else setYear(active.slice(0, 4));
                }}
              />
              <button
                type="button"
                aria-label={t('next')}
                onClick={() => navigate(moveCalendarDate(active, 1, 'month'))}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                >
                  <path d="m6 3 5 5-5 5" />
                </svg>
              </button>
            </div>
            {props.type === 'month' ? (
              <div className={styles['months']}>
                {months.map((month) => {
                  const day = `${active.slice(0, 4)}-${month.value}-01`;
                  return (
                    <button
                      type="button"
                      key={day}
                      data-active={day.slice(0, 7) === active.slice(0, 7)}
                      aria-pressed={props.value === day.slice(0, 7)}
                      disabled={!permitted(day)}
                      onClick={() => choose(day)}
                    >
                      {month.name}
                    </button>
                  );
                })}
              </div>
            ) : (
              <table
                role="grid"
                aria-labelledby={`${generatedId}-heading`}
                className={styles['grid']}
              >
                <thead>
                  <tr>
                    {Array.from({ length: 7 }, (_, index) => {
                      const date = new Date(Date.UTC(2024, 0, 7 + ((firstDay + index) % 7)));
                      return (
                        <th
                          key={index}
                          scope="col"
                          abbr={intl.formatDate(date, { weekday: 'long', timeZone: 'UTC' })}
                        >
                          {intl.formatDate(date, { weekday: 'short', timeZone: 'UTC' })}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: days.length / 7 }, (_, row) => (
                    <tr key={row}>
                      {days.slice(row * 7, row * 7 + 7).map((day, index) => (
                        <td
                          key={index}
                          aria-selected={day !== null && props.value.slice(0, 10) === day}
                        >
                          {day ? (
                            <button
                              type="button"
                              data-active={day === active}
                              tabIndex={day === active ? 0 : -1}
                              aria-disabled={!permitted(day)}
                              aria-label={intl.formatDate(new Date(`${day}T00:00:00Z`), {
                                dateStyle: 'full',
                                timeZone: 'UTC',
                              })}
                              aria-current={day === today() ? 'date' : undefined}
                              onFocus={() => navigate(day)}
                              onKeyDown={(event) => dayKey(event, day)}
                              onClick={() => choose(day)}
                            >
                              {Number(day.slice(-2))}
                            </button>
                          ) : null}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className={styles['actions']}>
              <button type="button" disabled={!permitted(today())} onClick={() => choose(today())}>
                {t('today')}
              </button>
              {!props.required ? (
                <button
                  type="button"
                  onClick={() => {
                    if (!input.current?.matches(':disabled') && !props.readOnly) emit('');
                    close();
                  }}
                >
                  {t('clear')}
                </button>
              ) : null}
            </div>
            <p id={`${generatedId}-help`} className={styles['help']}>
              {t('help')}
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}
