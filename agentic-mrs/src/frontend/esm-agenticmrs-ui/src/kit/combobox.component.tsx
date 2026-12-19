/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import classNames from 'classnames';
import { Button } from './primitives.component';
import { Skeleton } from './collections.component';
import styles from './kit.scss';

/**
 * TASK-0070: type-ahead picker (WAI-ARIA APG "editable combobox with list autocomplete", no automatic selection).
 * Same look as the kit search fields (patient search, family link: `.field` + `.list` rows), so it reads as one more
 * search box, not a new control. Presentation and keyboard only: the caller fetches (debounce, abort) and says which
 * state the results are in.
 *
 * Keys (focus stays in the text box; the active row is `aria-activedescendant`):
 *   typing opens the list; Down / Up move through the rows (wrap); Enter picks the active row; Escape closes the list,
 *   a second Escape clears the text; Home / End stay in the text (APG). Tab leaves as usual and closes the list.
 * Rows are 48 px (ADR 0008; the TASK-0070 ask of 44 px is met). The matched part of each name is bold and underlined,
 * so the match is never shown by colour alone. Loading, empty, offline and error lines sit under the box in a polite
 * live region (never inside the listbox, which holds options only).
 */

export interface ComboboxOption {
  id: string;
  label: string;
  /** Second line (role, location). */
  sub?: string;
}

export type ComboboxStatus = 'idle' | 'loading' | 'ready' | 'error' | 'offline';

export interface ComboboxProps<O extends ComboboxOption> {
  label: React.ReactNode;
  hint?: React.ReactNode;
  placeholder?: string;
  query: string;
  onQueryChange: (q: string) => void;
  options: ReadonlyArray<O>;
  status: ComboboxStatus;
  onSelect: (o: O) => void;
  /** Accessible name of the list ("Who can cosign"). */
  listLabel: string;
  /** Fewer letters than this: no list, the hint says why. */
  minChars?: number;
  loadingText: string;
  emptyText: string;
  offlineText: string;
  errorText: string;
  /** Error state: a Try again button. */
  onRetry?: () => void;
  retryLabel?: string;
  /** Live-region line once results land, e.g. n => "3 people found. Use the arrow keys to choose." */
  countText?: (n: number) => string;
  /** Field error under the box (e.g. "Choose who cosigns."). */
  error?: React.ReactNode;
  disabled?: boolean;
  autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  id?: string;
}

/**
 * The text with every word that starts with `query` emphasised (<mark>, bold + underline). Case-insensitive; the
 * server matches name prefixes (family name first, then given name), so this marks what the server matched.
 */
export function highlightPrefix(text: string, query: string): React.ReactNode {
  const q = query.trim().toLowerCase();
  if (!q) {
    return text;
  }
  const out: Array<React.ReactNode> = [];
  const lower = text.toLowerCase();
  let i = 0;
  let last = 0;
  while (i < text.length) {
    const wordStart = i === 0 || /[\s\-'’(]/.test(text[i - 1]);
    if (wordStart && lower.startsWith(q, i)) {
      if (i > last) {
        out.push(text.slice(last, i));
      }
      out.push(
        <mark key={i} className={styles.comboMark}>
          {text.slice(i, i + q.length)}
        </mark>,
      );
      i += q.length;
      last = i;
    } else {
      i += 1;
    }
  }
  if (!out.length) {
    return text;
  }
  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

function setRef<T>(ref: React.Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref && typeof ref === 'object') {
    (ref as React.MutableRefObject<T | null>).current = value;
  }
}

export function Combobox<O extends ComboboxOption>({
  label,
  hint,
  placeholder,
  query,
  onQueryChange,
  options,
  status,
  onSelect,
  listLabel,
  minChars = 2,
  loadingText,
  emptyText,
  offlineText,
  errorText,
  onRetry,
  retryLabel = 'Try again',
  countText,
  error,
  disabled,
  autoFocus,
  inputRef,
  id,
}: ComboboxProps<O>) {
  const autoId = useId();
  const inputId = id ?? `${autoId}-input`;
  const listId = `${autoId}-list`;
  const hintId = `${autoId}-hint`;
  const optId = (i: number) => `${autoId}-opt-${i}`;
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const long = query.trim().length >= minChars;
  const showList = open && long && status === 'ready' && options.length > 0;
  const showState = open && long && (status !== 'ready' || options.length === 0) && status !== 'idle';

  // a new result list: nothing is active until the user moves (no automatic selection)
  useEffect(() => {
    setActive(-1);
  }, [options]);
  useEffect(() => {
    if (active < 0) {
      return;
    }
    const el = document.getElementById(optId(active));
    el?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // what a screen reader hears when the list changes (polite, after typing settles)
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (!open || !long) {
      setSaid('');
      return;
    }
    const text =
      status === 'loading'
        ? loadingText
        : status === 'offline'
          ? offlineText
          : status === 'error'
            ? errorText
            : status === 'ready'
              ? options.length
                ? (countText?.(options.length) ?? String(options.length))
                : emptyText
              : '';
    const tid = window.setTimeout(() => setSaid(text), 150);
    return () => window.clearTimeout(tid);
  }, [open, long, status, options, loadingText, offlineText, errorText, emptyText, countText]);

  const pick = (o: O) => {
    onSelect(o);
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const n = showList ? options.length : 0;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActive(status === 'ready' && options.length && long ? 0 : -1);
        } else if (n) {
          setActive((a) => (a + 1) % n);
        }
        return;
      case 'ArrowUp':
        e.preventDefault();
        if (n) {
          setActive((a) => (a <= 0 ? n - 1 : a - 1));
        }
        return;
      case 'Enter':
        if (showList && active >= 0 && active < n) {
          e.preventDefault();
          pick(options[active]);
        } else {
          e.preventDefault(); // never submits a surrounding form
        }
        return;
      case 'Escape':
        if (open && (showList || showState)) {
          e.preventDefault();
          e.stopPropagation(); // the list closes; the sheet / screen around it stays
          setOpen(false);
          setActive(-1);
        } else if (query) {
          e.preventDefault();
          e.stopPropagation();
          onQueryChange('');
        }
        return;
      default:
        return;
    }
  };

  const describedBy = [error || hint ? hintId : undefined].filter(Boolean).join(' ') || undefined;

  return (
    <div
      ref={wrap}
      className={classNames(styles.fieldWrap, styles.combo)}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
          setActive(-1);
        }
      }}
    >
      <label className={styles.fieldLabel} htmlFor={inputId}>
        <span>{label}</span>
      </label>
      <div className={styles.fieldBox}>
        <input
          ref={(el) => {
            input.current = el;
            setRef(inputRef, el);
          }}
          id={inputId}
          className={styles.field}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && active >= 0 ? optId(active) : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          autoComplete="off"
          autoCapitalize="words"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          placeholder={placeholder}
          value={query}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => {
            onQueryChange(e.target.value);
            setOpen(true);
            setActive(-1);
          }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
      </div>
      {error ? (
        <span id={hintId} className={classNames(styles.hint, styles.hintError)}>
          {error}
        </span>
      ) : hint ? (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      ) : null}
      {/* the listbox is always in the DOM (aria-controls points at it); empty and hidden while collapsed */}
      <ul id={listId} role="listbox" aria-label={listLabel} className={classNames(styles.list, styles.comboList)} hidden={!showList}>
        {showList
          ? options.map((o, i) => (
              <li
                key={o.id}
                id={optId(i)}
                role="option"
                aria-selected={i === active}
                className={classNames(styles.row, styles.rowNoLead, styles.comboOption)}
                // keep the focus in the text box (a tap on a row must not blur it before the click lands)
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o)}
                onMouseMove={() => (active !== i ? setActive(i) : undefined)}
              >
                <span className={styles.meta}>
                  <b>{highlightPrefix(o.label, query)}</b>
                  {o.sub ? <span>{o.sub}</span> : null}
                </span>
                <span />
              </li>
            ))
          : null}
      </ul>
      {showState ? (
        <div className={styles.comboState} data-testid="combobox-state" data-state={status === 'ready' ? 'empty' : status}>
          {status === 'loading' ? (
            <div className={styles.comboSkeleton} aria-hidden="true">
              <Skeleton width="58%" height={14} />
              <Skeleton width="34%" height={11} />
            </div>
          ) : (
            <p className={classNames(styles.hint, { [styles.hintError]: status === 'error' })} style={{ margin: 0 }}>
              {status === 'offline' ? offlineText : status === 'error' ? errorText : emptyText}
            </p>
          )}
          {status === 'error' && onRetry ? (
            <span>
              <Button size="sm" variant="secondary" onClick={onRetry}>
                {retryLabel}
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}
      <span className={styles.srOnly} role="status" aria-live="polite" data-testid="combobox-live">
        {said}
      </span>
    </div>
  );
}
