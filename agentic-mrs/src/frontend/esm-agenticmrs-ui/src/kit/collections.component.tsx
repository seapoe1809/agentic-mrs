/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useId } from 'react';
import classNames from 'classnames';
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
}: {
  options: Array<ChipOption<K>>;
  value: K;
  onChange: (key: K) => void;
  label: string;
}) {
  return (
    <div className={styles.chipScroller} role="group" aria-label={label}>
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
export function ListRow({ lead, title, subtitle, end, endSub, extra, onClick, href, ariaLabel, trailing, trailingSide, id, highlight }: ListRowProps) {
  const inner = (
    <>
      {lead}
      <span className={styles.meta}>
        <b>{title}</b>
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

// ---------------- toggles ----------------

export function SwitchRow({ label, checked, onChange }: { label: React.ReactNode; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className={styles.menuItem} onClick={() => onChange(!checked)}>
      <span>{label}</span>
      <span className={styles.switch} aria-hidden="true" />
    </button>
  );
}

/** Segmented single choice (radio group semantics). */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Array<{ key: K; label: string }>;
  value: K;
  onChange: (key: K) => void;
  label: string;
}) {
  return (
    <div className={styles.segmented} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} type="button" role="radio" aria-checked={o.key === value} className={styles.segOption} onClick={() => onChange(o.key)}>
          {o.label}
        </button>
      ))}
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
  options: Array<{ key: K; label: string; sub?: string }>;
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
