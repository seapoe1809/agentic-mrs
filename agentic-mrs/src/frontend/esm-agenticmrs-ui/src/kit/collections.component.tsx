/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useContext, useId } from 'react';
import classNames from 'classnames';
import { MenuContext } from './menu-context';
import styles from './kit.scss';

// ---------------- chips ----------------

export interface ChipOption<K extends string> {
  key: K;
  label: string;
  count?: number;
  /** Category dot (decorative; the label carries the meaning). */
  tone?: string;
}

/** Single-select filter chips in a horizontal scroller (Smoother .chip-scroller). */
export function ChipFilter<K extends string>({
  options,
  value,
  onChange,
  label,
  wrap,
  after,
}: {
  options: Array<ChipOption<K>>;
  value: K;
  onChange: (key: K) => void;
  label: string;
  /** TASK-0038 #14 (additive): chips wrap onto more rows instead of scrolling sideways (every option visible). */
  wrap?: boolean;
  /** TASK-0038 #14 (additive): one extra control at the end of the row (e.g. "Show all"). */
  after?: React.ReactNode;
}) {
  return (
    <div className={wrap ? styles.chipWrapRow : styles.chipScroller} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          className={styles.chip}
          aria-pressed={o.key === value}
          onClick={() => onChange(o.key)}
          style={o.tone ? ({ '--tone': o.tone } as React.CSSProperties) : undefined}
        >
          {o.tone ? <span className={styles.dot} aria-hidden="true" /> : null}
          {/* long labels (episode titles, TASK-0034) end in "…" on screen; the full text stays in the accessible name */}
          <span className={styles.chipText}>{o.label}</span>
          {o.count !== undefined ? <span className={styles.chipNum}>{o.count}</span> : null}
        </button>
      ))}
      {after}
    </div>
  );
}

// ---------------- section + lists ----------------

/** Sticky glass section head (Smoother .section-head): heading left, uppercase meta right. */
export function SectionHead({
  id,
  title,
  meta,
  action,
  as: Tag = 'h2',
}: {
  id?: string;
  title: React.ReactNode;
  meta?: React.ReactNode;
  /** TASK-0036 #9: one trailing action (a sm Button: Add, Book, Record), 48 px hit area. */
  action?: React.ReactNode;
  as?: 'h2' | 'h3';
}) {
  return (
    <div className={classNames(styles.sectionHead, { [styles.sectionHeadWithAction]: Boolean(action) })}>
      <Tag id={id}>{title}</Tag>
      {meta || action ? (
        <span className={styles.sectionHeadEnd}>
          {meta ? <span className={styles.label}>{meta}</span> : null}
          {action}
        </span>
      ) : null}
    </div>
  );
}

/** A labelled region: sticky head + content. */
export function Section({ title, meta, children, className }: { title: React.ReactNode; meta?: React.ReactNode; children: React.ReactNode; className?: string }) {
  const id = useId();
  return (
    <section className={classNames(styles.section, className)} aria-labelledby={id}>
      <SectionHead id={id} title={title} meta={meta} />
      {children}
    </section>
  );
}

export function List({ children, label, className }: { children: React.ReactNode; label?: string; className?: string }) {
  return (
    <ul className={classNames(styles.list, className)} aria-label={label}>
      {children}
    </ul>
  );
}

interface ListRowProps {
  lead?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  end?: React.ReactNode;
  endSub?: React.ReactNode;
  /** Badges under the text (safety indicators: icon + word). */
  extra?: React.ReactNode;
  /** BUG-0423: longer text (an order's dose, route, instructions) under everything else, as wide as the whole row. */
  details?: React.ReactNode;
  onClick?: () => void;
  href?: string;
  ariaLabel?: string;
  /** A separate action beside the row (e.g. "Check in"): its own 44 px button, never nested in the row button. */
  trailing?: React.ReactNode;
  /** TASK-0028: put `trailing` on the right of the row (one compact button) instead of on a line below it. */
  trailingSide?: boolean;
  /** DOM id on the <li> (scroll target). */
  id?: string;
  /**
   * TASK-0037: the row the assistant pointed at: accent ring + soft fill. Never the only signal: pair it with a
   * badge word ("From Assistant") in `extra`.
   */
  highlight?: boolean;
}

/** Dense list row (Smoother .list-row): avatar square, two lines, right-aligned time/value. The whole row is one target. */
/**
 * BUG-0038: let long names wrap at "/" (combination drugs, "Oxycodone/Acetaminophen") instead of mid-word.
 * Inserts a <wbr> after each slash; text content, copy/paste and screen-reader output are unchanged.
 */
export function breakAtSlash(text: React.ReactNode): React.ReactNode {
  if (typeof text !== 'string' || !text.includes('/')) {
    return text;
  }
  const parts = text.split('/');
  return parts.map((part, i) => (
    <React.Fragment key={i}>
      {part}
      {i < parts.length - 1 ? (
        <>
          /<wbr />
        </>
      ) : null}
    </React.Fragment>
  ));
}

export function ListRow({ lead, title, subtitle, end, endSub, extra, details, onClick, href, ariaLabel, trailing, trailingSide, id, highlight }: ListRowProps) {
  const inner = (
    <>
      {lead}
      <span className={styles.meta}>
        <b>{breakAtSlash(title)}</b>
        {subtitle ? <span>{subtitle}</span> : null}
      </span>
      {end !== undefined || endSub !== undefined ? (
        <span className={styles.end}>
          {end}
          {endSub ? <small>{endSub}</small> : null}
        </span>
      ) : (
        <span />
      )}
      {extra ? <span className={styles.rowExtra}>{extra}</span> : null}
      {details ? <span className={styles.rowDetails}>{details}</span> : null}
    </>
  );
  const cls = classNames(styles.row, { [styles.rowNoLead]: !lead });
  const li = highlight ? styles.rowHighlight : undefined;
  if (href) {
    return (
      <li id={id} className={li}>
        <a className={classNames(cls, styles.rowAction)} href={href} aria-label={ariaLabel} onClick={onClick ? (e) => { e.preventDefault(); onClick(); } : undefined}>
          {inner}
        </a>
      </li>
    );
  }
  if (onClick) {
    return (
      <li id={id} className={classNames(trailing ? (trailingSide ? styles.rowWithTrailingSide : styles.rowWithTrailing) : undefined, li)}>
        <button type="button" className={classNames(cls, styles.rowAction)} onClick={onClick} aria-label={ariaLabel}>
          {inner}
        </button>
        {trailing ? <span className={trailingSide ? styles.rowTrailingSide : styles.rowTrailing}>{trailing}</span> : null}
      </li>
    );
  }
  if (trailing) {
    // BUG-0229: a row that can't be tapped keeps its trailing action (Family: "Unlink" on a relative who is not a
    // patient), laid out like the tappable row's: the row content, then the action under it (or on the side)
    return (
      <li id={id} className={classNames(trailingSide ? styles.rowWithTrailingSide : styles.rowWithTrailing, li)} aria-label={ariaLabel}>
        <div className={cls}>{inner}</div>
        <span className={trailingSide ? styles.rowTrailingSide : styles.rowTrailing}>{trailing}</span>
      </li>
    );
  }
  return (
    <li id={id} className={classNames(cls, li)} aria-label={ariaLabel}>
      {inner}
    </li>
  );
}

// ---------------- fields ----------------

interface FieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label: React.ReactNode;
  /** Right side of the label row, e.g. "Last: 120 · 2 d ago". */
  labelAside?: React.ReactNode;
  unit?: string;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  /** Extra node under the field (inline alert, critical check). */
  below?: React.ReactNode;
  hideLabel?: boolean;
}

/** Text/number field (Smoother .field): 48 px, 16 px text (no iOS zoom), unit inside on the right. */
export const Field = React.forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, labelAside, unit, hint, error, below, hideLabel, id, className, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = `${inputId}-hint`;
  return (
    <div className={classNames(styles.fieldWrap, className)}>
      <label className={classNames(styles.fieldLabel, { [styles.srOnly]: hideLabel })} htmlFor={inputId}>
        <span>{label}</span>
        {labelAside ? <span className={styles.fieldAside}>{labelAside}</span> : null}
      </label>
      <div className={styles.fieldBox}>
        <input
          ref={ref}
          id={inputId}
          className={classNames(styles.field, { [styles.fieldWithUnit]: unit })}
          aria-invalid={error ? true : undefined}
          aria-describedby={hint || error ? hintId : undefined}
          {...rest}
        />
        {unit ? (
          <span className={styles.fieldUnit} aria-hidden="true">
            {unit}
          </span>
        ) : null}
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
      {below}
    </div>
  );
});

interface TextAreaFieldProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
}

/**
 * TASK-0070 (additive): several lines of text (a reason, a note) with the Field look: same label row, 16 px text, hint
 * or error under it. Grows by dragging; starts at 3 lines.
 */
export const TextAreaField = React.forwardRef<HTMLTextAreaElement, TextAreaFieldProps>(function TextAreaField(
  { label, hint, error, id, className, rows = 3, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const hintId = `${inputId}-hint`;
  return (
    <div className={classNames(styles.fieldWrap, className)}>
      <label className={styles.fieldLabel} htmlFor={inputId}>
        <span>{label}</span>
      </label>
      <textarea
        ref={ref}
        id={inputId}
        rows={rows}
        className={classNames(styles.field, styles.fieldArea)}
        aria-invalid={error ? true : undefined}
        aria-describedby={hint || error ? hintId : undefined}
        {...rest}
      />
      {error ? (
        <span id={hintId} className={classNames(styles.hint, styles.hintError)}>
          {error}
        </span>
      ) : hint ? (
        <span id={hintId} className={styles.hint}>
          {hint}
        </span>
      ) : null}
    </div>
  );
});

// ---------------- toggles ----------------

/**
 * An on/off row. BUG-0405: a menu may hold only menuitem roles, so inside a GlassMenu it is a `menuitemcheckbox`; the
 * state is said through `aria-checked` in both. Everywhere else it stays a switch.
 */
export function SwitchRow({ label, checked, onChange }: { label: React.ReactNode; checked: boolean; onChange: (next: boolean) => void }) {
  const inMenu = useContext(MenuContext);
  return (
    <button type="button" role={inMenu ? 'menuitemcheckbox' : 'switch'} aria-checked={checked} className={styles.menuItem} onClick={() => onChange(!checked)}>
      <span>{label}</span>
      <span className={styles.switch} aria-hidden="true" />
    </button>
  );
}

/**
 * BUG-0088: rough width (in em of the option text) that `labels` need to sit on ONE row as equal segments: every
 * segment as wide as the longest word of any label (x 0.55 em, Inter 600) + 0.9 em side padding, plus gaps and track
 * padding. Deliberately lean: it only nudges the layout into tidy rows of 2 (kit.scss `@container amrs-seg`); whether a
 * label really fits is decided by the browser (flex wrap on each option's own min-content), so a low guess never cuts
 * a word, and at 100 % text the controls stay on one row. Clamped to the range kit.scss has rules for.
 */
export const SEG_NEED_MIN = 6;
export const SEG_NEED_MAX = 48;
export function segNeedEm(labels: string[]): number {
  const n = labels.length;
  const longestWord = Math.max(0, ...labels.flatMap((l) => l.split(/\s+/).map((w) => Array.from(w).length)));
  const need = n * (longestWord * 0.55 + 0.9) + Math.max(0, n - 1) * 0.3 + 0.6;
  return Math.min(SEG_NEED_MAX, Math.max(SEG_NEED_MIN, Math.ceil(need)));
}

/**
 * Segmented single choice (radio group semantics, WAI-ARIA APG radio group keys: one tab stop on the chosen option,
 * arrows / Home / End move and choose).
 * BUG-0088: equal segments that wrap instead of overflowing. Each option grows from 0 (equal widths) but never shrinks
 * below its own longest word, and the row wraps when they do not fit, so the group is never wider than its card and a
 * word is never cut. The group also sits in a size container (`.segBox`): when its width in em (its own text size, so
 * it reacts to 200 % text whichever way the phone enlarges it) is below `data-need` (segNeedEm), options go 2 per row
 * (or one per row when 2 do not fit) instead of a ragged 3 + 1.
 */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  label,
  wrap,
}: {
  /** `lang` (BUG-0074, additive): an option named in its own language, e.g. { label: 'हिन्दी', lang: 'hi' } (WCAG 3.1.2). */
  options: Array<{ key: K; label: string; lang?: string }>;
  value: K;
  onChange: (key: K) => void;
  label: string;
  /** TASK-0041 #14 (additive): options wrap onto more lines instead of overflowing (200 % text, long names). */
  wrap?: boolean;
}) {
  const chosen = options.findIndex((o) => o.key === value);
  const tabStop = chosen >= 0 ? chosen : 0;
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const n = options.length;
    if (!n) {
      return;
    }
    const at = Math.max(0, options.findIndex((o) => o.key === value));
    let next: number;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (at + 1) % n;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (at - 1 + n) % n;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = n - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    const radios = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    radios[next]?.focus();
    if (options[next].key !== value) {
      onChange(options[next].key);
    }
  };
  return (
    <div className={styles.segBox}>
      <div
        className={wrap ? `${styles.segmented} ${styles.segWrap}` : styles.segmented}
        role="radiogroup"
        aria-label={label}
        data-need={segNeedEm(options.map((o) => o.label))}
        onKeyDown={onKeyDown}
      >
        {options.map((o, i) => (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={o.key === value}
            tabIndex={i === tabStop ? 0 : -1}
            className={styles.segOption}
            lang={o.lang}
            onClick={() => onChange(o.key)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Single choice as full-width rows (radio semantics, 48 px rows, check mark + selected weight, so colour is never
 * the only signal). For pickers inside a sheet: visit type, queue, service.
 */
export function ChoiceList<K extends string>({
  options,
  value,
  onChange,
  label,
}: {
  /** `badge` (TASK-0039, additive): an AlertBadge (icon + words) under the label, e.g. "Allergy: Penicillins". */
  options: Array<{ key: K; label: string; sub?: string; badge?: React.ReactNode }>;
  value: K | undefined;
  onChange: (key: K) => void;
  label: string;
}) {
  return (
    <div className={styles.choiceList} role="radiogroup" aria-label={label}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <button key={o.key} type="button" role="radio" aria-checked={on} className={styles.choice} onClick={() => onChange(o.key)}>
            <span className={styles.choiceText}>
              <span>{o.label}</span>
              {o.sub ? <small>{o.sub}</small> : null}
              {o.badge ? <span className={styles.choiceBadge}>{o.badge}</span> : null}
            </span>
            <span className={styles.choiceMark} aria-hidden="true">
              {on ? '✓' : ''}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ---------------- skeletons ----------------

export function Skeleton({ width = '100%', height = 14, radius }: { width?: number | string; height?: number; radius?: string }) {
  return <span className={styles.skel} style={{ width, height, borderRadius: radius }} />;
}

/**
 * BUG-0161: loading rows with ChoiceList geometry (same `.choiceList` / `.choice` boxes, a one-line label, the empty
 * check mark), so a picker that lands with `rows` one-line options moves nothing. Busy, with a spoken label.
 */
export function ChoiceListSkeleton({ rows = 2, label }: { rows?: number; label: string }) {
  return (
    <div className={styles.choiceList} aria-busy="true" aria-label={label} role="status" data-testid="choice-skeleton">
      {Array.from({ length: Math.max(1, rows) }, (_, i) => (
        <div key={i} className={styles.choice}>
          <span className={styles.choiceText}>
            {/* one text line (the real label's line box), the bar drawn over it */}
            <span style={{ position: 'relative' }}>
              {'\u00a0'}
              <span style={{ position: 'absolute', left: 0, right: 0, top: '50%', transform: 'translateY(-50%)' }}>
                <Skeleton width={`${62 - (i % 3) * 12}%`} height={14} />
              </span>
            </span>
          </span>
          <span className={styles.choiceMark} aria-hidden="true" />
        </div>
      ))}
    </div>
  );
}

/** BUG-0161: a one-row Segmented while its options load (same `.segBox` / `.segmented` / `.segOption` boxes). */
export function SegmentedSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className={styles.segBox} aria-hidden="true" data-testid="segmented-skeleton">
      <div className={styles.segmented}>
        {Array.from({ length: Math.max(1, count) }, (_, i) => (
          <span key={i} className={styles.segOption} style={{ display: 'grid', placeItems: 'center' }}>
            {'\u00a0'}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Loading rows that match ListRow geometry (no layout jump when data lands). */
export function SkeletonList({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div className={styles.list} aria-busy="true" aria-label={label} role="status" data-testid="skeleton-list">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={styles.skelRow}>
          <Skeleton width={36} height={36} radius="12px" />
          <span className={styles.skelLines}>
            <Skeleton width={`${70 - (i % 3) * 12}%`} height={14} />
            <Skeleton width="45%" height={11} />
          </span>
          <Skeleton width={44} height={14} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonTiles({ count = 4, label }: { count?: number; label: string }) {
  return (
    <div className={styles.grid2} aria-busy="true" aria-label={label} role="status" data-testid="skeleton-tiles">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className={styles.tile}>
          <Skeleton width="60%" height={11} />
          <Skeleton width="40%" height={26} />
          <Skeleton width="100%" height={6} />
        </div>
      ))}
    </div>
  );
}
