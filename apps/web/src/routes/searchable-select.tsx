import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { messages } from './workspace-messages.js';
import styles from './workspace.module.css';

const choiceMessages = defineMessages({
  search: {
    defaultMessage: 'Search…',
    description: 'Search prompt shown by every expanded searchable choice.',
  },
  noMatches: {
    defaultMessage: 'No matching choices.',
    description: 'Empty result of a bounded category or tag search.',
  },
  remove: {
    defaultMessage: 'Remove {name}',
    description: 'Remove one selected choice from a multiple selection.',
  },
});

export type SearchableOption = {
  readonly id: string;
  readonly name: string;
  readonly group?: string;
  readonly section?: string;
  readonly category_name?: string | undefined;
  readonly depth?: number | undefined;
  readonly content?: ReactNode;
};

/** Shared presentation; callers retain ownership of local or remote choice data. */
export function SearchableSelect({
  label,
  value,
  options,
  onChange,
  emptyLabel,
  selectedLabel,
  search,
  onSearch,
  disabled = false,
  invalid = false,
  describedBy,
  errorMessage,
  showLabel = true,
  name,
  loading = false,
  error,
  placeholder,
  keepOpen = false,
  onOpenChange,
  onEndReached,
  allowSingleMatch = false,
  footer,
  maxLength = 120,
  multiple,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly SearchableOption[];
  readonly onChange: (id: string) => void;
  readonly emptyLabel?: string | undefined;
  readonly selectedLabel?: string | undefined;
  readonly search?: string | undefined;
  readonly onSearch?: ((value: string) => void) | undefined;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly describedBy?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly showLabel?: boolean;
  readonly name?: string | undefined;
  readonly loading?: boolean;
  readonly error?: ReactNode;
  readonly placeholder?: string | undefined;
  readonly keepOpen?: boolean;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onEndReached?: (() => void) | undefined;
  readonly allowSingleMatch?: boolean;
  readonly footer?: ReactNode;
  readonly maxLength?: number;
  readonly multiple?: readonly SearchableOption[];
}): ReactNode {
  const intl = useIntl();
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const endRef = useRef<HTMLLIElement>(null);
  const keyboardScroll = useRef(false);
  const [placement, setPlacement] = useState<CSSProperties>({
    top: 0,
    left: 0,
    width: 0,
    maxHeight: 0,
  });
  const [localSearch, setLocalSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | undefined>();
  const expanded = open && !disabled;
  const searchValue = search ?? localSearch;
  const remote = !!onSearch;
  const { groups, values } = useMemo(() => {
    const needle = remote ? '' : searchValue.toLocaleLowerCase(intl.locale);
    const visible = needle
      ? options.filter((option) => option.name.toLocaleLowerCase(intl.locale).includes(needle))
      : options;
    const groups = new Map<string, SearchableOption[]>();
    if (emptyLabel && !searchValue) groups.set('', [{ id: '', name: emptyLabel }]);
    for (const option of new Map(visible.map((option) => [option.id, option])).values()) {
      const group = option.group ?? '';
      const rows = groups.get(group) ?? [];
      rows.push(option);
      groups.set(group, rows);
    }
    return { groups, values: [...groups.values()].flat() };
  }, [options, remote, searchValue, intl.locale, emptyLabel]);
  const active = values.findIndex((option) => option.id === activeId);
  const display = selectedLabel ?? options.find((option) => option.id === value)?.name;
  function updateSearch(next: string) {
    setLocalSearch(next);
    onSearch?.(next);
    setActiveId(undefined);
  }
  function begin() {
    if (expanded || disabled || inputRef.current?.matches(':disabled')) return;
    setOpen(true);
    updateSearch('');
  }
  function close() {
    setOpen(false);
    updateSearch('');
  }
  function choose(option: SearchableOption) {
    if (disabled || inputRef.current?.matches(':disabled')) return;
    onChange(option.id);
    inputRef.current?.focus({ preventScroll: true });
    setOpen(keepOpen || multiple !== undefined);
    updateSearch('');
  }
  useEffect(() => {
    onOpenChange?.(expanded);
  }, [expanded, onOpenChange]);
  useEffect(() => {
    if (disabled) {
      setOpen(false);
      setActiveId(undefined);
    }
  }, [disabled]);
  // Keep the menu inside the dialog's top layer, but outside its layout flow.
  useLayoutEffect(() => {
    if (!expanded) return;
    function place() {
      const input = inputRef.current;
      if (!input) return;
      const rect = input.getBoundingClientRect();
      const anchor = input.closest('[data-picker-selection]')?.getBoundingClientRect() ?? rect;
      const viewport = window.visualViewport;
      const viewportTop = viewport?.offsetTop ?? 0;
      const body = input.closest('[data-drawer-body]')?.getBoundingClientRect();
      const top = Math.max(viewportTop, body?.top ?? viewportTop);
      const bottom = Math.min(
        viewportTop + (viewport?.height ?? window.innerHeight),
        body?.bottom ?? Infinity,
      );
      const below = bottom - anchor.bottom - 12;
      const above = anchor.top - top - 12;
      // A landscape phone keyboard can leave less height than an input and one option.
      // Use the free column beside the field when it can fit a useful list.
      if (
        body &&
        input.closest(`dialog.${styles['transactionDialog']}`) &&
        Math.max(above, below) < 80
      ) {
        const gap = 6;
        const leftSpace = rect.left - body.left - gap;
        const rightSpace = body.right - rect.right - gap;
        const sideSpace = Math.max(leftSpace, rightSpace);
        if (sideSpace >= 112) {
          const width = Math.min(sideSpace, Math.max(rect.width, 112));
          setPlacement({
            top,
            left: rightSpace >= leftSpace ? rect.right + gap : rect.left - gap - width,
            width,
            maxHeight: Math.max(0, bottom - top),
          });
          return;
        }
      }
      const upward = below < 240 && above > below;
      const maxHeight = Math.max(0, Math.min(360, upward ? above : below));
      const popupBounds = body && window.matchMedia('(max-width: 600px)').matches ? body : rect;
      const width = Math.min(popupBounds.width, document.documentElement.clientWidth - 16);
      setPlacement({
        ...(upward ? { bottom: window.innerHeight - anchor.top + 6 } : { top: anchor.bottom + 6 }),
        left: Math.max(
          8,
          Math.min(popupBounds.left, document.documentElement.clientWidth - width - 8),
        ),
        width,
        maxHeight,
      });
    }
    place();
    const observer = new ResizeObserver(place);
    if (inputRef.current) {
      observer.observe(inputRef.current);
      const selection = inputRef.current.closest('[data-picker-selection]');
      if (selection) observer.observe(selection);
      const form = inputRef.current.closest('form');
      if (form) observer.observe(form);
    }
    window.addEventListener('resize', place);
    function onScroll(event: Event) {
      // List scrolling must not reposition the popup or restart keyboard scrolling.
      if (event.target !== listRef.current) place();
    }
    window.addEventListener('scroll', onScroll, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
  }, [expanded, invalid, errorMessage]);
  useEffect(() => {
    if (!keyboardScroll.current) return;
    keyboardScroll.current = false;
    const list = listRef.current;
    const option =
      activeId !== undefined && document.getElementById(`${id}-${encodeURIComponent(activeId)}`);
    if (!expanded || !list || !option) return;
    const bounds = list.getBoundingClientRect();
    const item = option.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [activeId, expanded, id]);
  useEffect(() => {
    const end = endRef.current;
    if (!expanded || !end || !onEndReached || loading || error) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onEndReached();
      },
      { root: listRef.current, rootMargin: '0px 0px 80px 0px' },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [expanded, onEndReached, loading, error, values.length]);
  function handleKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!expanded) begin();
      keyboardScroll.current = true;
      const index =
        active < 0
          ? event.key === 'ArrowDown'
            ? 0
            : values.length - 1
          : Math.max(0, Math.min(values.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)));
      setActiveId(values[index]?.id);
      if (event.key === 'ArrowDown' && active >= values.length - 1 && !loading && !error)
        onEndReached?.();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (expanded && values[active]) choose(values[active]);
      else if (expanded && allowSingleMatch && !loading && !error && values.length === 1)
        choose(values[0]!);
      else if (!expanded) begin();
    }
  }
  return (
    <div
      className={`${styles['picker']} ${styles['choiceField']}`}
      data-searchable-select={name}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        inputRef.current?.focus({ preventScroll: true });
        close();
      }}
      data-picker-selection={multiple || (invalid && errorMessage) ? true : undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <label className={showLabel ? styles['choiceLabel'] : styles['searchLabel']} htmlFor={id}>
        {label}
      </label>
      <input
        ref={inputRef}
        className={styles['choiceInput']}
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-invalid={invalid}
        aria-disabled={disabled}
        aria-describedby={describedBy ?? (invalid && errorMessage ? `${id}-error` : undefined)}
        aria-expanded={expanded}
        aria-controls={expanded ? `${id}-choices` : undefined}
        aria-activedescendant={
          expanded && active >= 0 ? `${id}-${encodeURIComponent(values[active]!.id)}` : undefined
        }
        autoComplete="off"
        maxLength={maxLength}
        data-selected-id={value}
        data-choice-summary={name}
        title={display}
        value={expanded ? searchValue : (display ?? '')}
        placeholder={
          expanded
            ? intl.formatMessage(choiceMessages.search)
            : (placeholder ?? emptyLabel ?? intl.formatMessage(messages.select))
        }
        disabled={disabled}
        onFocus={begin}
        onClick={() => {
          if (!expanded) begin();
        }}
        onChange={(event) => {
          setOpen(true);
          updateSearch(event.target.value);
        }}
        onKeyDown={handleKeys}
      />
      {invalid && errorMessage ? (
        <p id={describedBy ?? `${id}-error`} role="alert">
          {errorMessage}
        </p>
      ) : null}
      {multiple?.length ? (
        <ul className={styles['selectedTags']} aria-label={label}>
          {multiple.map((option) => (
            <li key={option.id}>
              <button
                type="button"
                disabled={disabled}
                aria-label={intl.formatMessage(choiceMessages.remove, { name: option.name })}
                onClick={() => onChange(option.id)}
              >
                <bdi>{option.name}</bdi>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  aria-hidden="true"
                >
                  <path d="M6 6l12 12M6 18 18 6" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {expanded ? (
        <div className={styles['pickerOverlay']} style={placement}>
          <ul
            ref={listRef}
            className={styles['pickerPopup']}
            id={`${id}-choices`}
            role="listbox"
            aria-multiselectable={multiple ? true : undefined}
            aria-busy={loading}
            tabIndex={-1}
            aria-label={label}
            onKeyDown={handleKeys}
          >
            {[...groups].map(([group, rows]) => (
              <li
                key={group}
                role={group ? 'group' : 'presentation'}
                aria-label={group || undefined}
                data-section={rows[0]?.section}
              >
                {group ? <span className={styles['pickerGroup']}>{group}</span> : null}
                <ul role="presentation">
                  {rows.map((option) => (
                    <li
                      key={option.id}
                      id={`${id}-${encodeURIComponent(option.id)}`}
                      role="option"
                      title={option.name}
                      aria-label={option.name}
                      data-option-id={option.id}
                      data-category-depth={!searchValue ? option.depth : undefined}
                      style={
                        !searchValue && option.depth
                          ? ({ '--category-indent': `${option.depth - 1}rem` } as CSSProperties)
                          : undefined
                      }
                      aria-selected={
                        multiple
                          ? multiple.some((item) => item.id === option.id)
                          : value === option.id
                      }
                      data-active={activeId === option.id}
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerMove={(event) => {
                        if (event.pointerType !== 'mouse') return;
                        keyboardScroll.current = false;
                        setActiveId(option.id);
                      }}
                      onClick={() => choose(option)}
                    >
                      {option.content ?? (
                        <bdi>
                          {!searchValue ? (option.category_name ?? option.name) : option.name}
                        </bdi>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
            {onEndReached ? (
              <li
                ref={endRef}
                role="presentation"
                aria-hidden="true"
                className={styles['pickerEnd']}
              />
            ) : null}
          </ul>
          {loading ? <p role="status">{intl.formatMessage(messages.loading)}</p> : null}
          {!loading && !error && !values.length ? (
            <p role="status">{intl.formatMessage(choiceMessages.noMatches)}</p>
          ) : null}
          {error}
          {footer}
        </div>
      ) : null}
    </div>
  );
}
