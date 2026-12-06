/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import classNames from 'classnames';
import styles from './kit.scss';

/**
 * Smoother kit primitives (docs/design/patterns/mobile-kit.md): pill buttons, cards, the dark "glow" hero,
 * KPI tiles, deltas, avatars. Presentation only: no data fetching, no clinical decisions.
 */

export type ButtonVariant = 'primary' | 'secondary' | 'moss' | 'ghost' | 'glass' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  iconOnly?: boolean;
}

const variantClass: Record<ButtonVariant, string> = {
  primary: styles.primary,
  secondary: styles.secondary,
  moss: styles.moss,
  ghost: styles.ghost,
  glass: styles.glassBtn,
  danger: styles.danger,
};

export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', block = false, iconOnly = false) {
  return classNames(styles.btn, variantClass[variant], {
    [styles.sm]: size === 'sm',
    [styles.lg]: size === 'lg',
    [styles.block]: block,
    [styles.iconOnly]: iconOnly,
  });
}

/** Smoother pill button. One `primary` per screen, in the thumb zone. */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', block, iconOnly, className, type = 'button', ...rest },
  ref,
) {
  return <button ref={ref} type={type} className={classNames(buttonClass(variant, size, block, iconOnly), className)} {...rest} />;
});

export function Card({ children, flat, className, ...rest }: React.HTMLAttributes<HTMLDivElement> & { flat?: boolean }) {
  return (
    <div className={classNames(flat ? styles.cardFlat : styles.card, className)} {...rest}>
      {children}
    </div>
  );
}

/** Dark ember hero card (Smoother .card-glow): one big number, a meta line, optional bars. Same in light and dark. */
export function GlowCard({
  label,
  value,
  unit,
  meta,
  badge,
  children,
  className,
  ...rest
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  unit?: React.ReactNode;
  meta?: React.ReactNode;
  badge?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLElement>, 'children'>) {
  return (
    <section className={classNames(styles.glow, className)} {...rest}>
      <div className={styles.between}>
        <span className={styles.label}>{label}</span>
        {badge ? <span className={styles.glowBadge}>{badge}</span> : null}
      </div>
      <div className={styles.baseline} style={{ marginTop: 6 }}>
        <span className={styles.bignum} style={{ fontSize: 48 }}>
          {value}
        </span>
        {unit ? <span className={styles.glowMeta}>{unit}</span> : null}
      </div>
      {meta ? <div className={styles.glowMeta}>{meta}</div> : null}
      {children}
    </section>
  );
}

interface TileProps {
  label: React.ReactNode;
  value: React.ReactNode;
  /** Small unit after the number, Fraunces, e.g. "%" or "/12". */
  unit?: React.ReactNode;
  /** Right side of the number row: a delta, a short note, or an AlertBadge. */
  aside?: React.ReactNode;
  /** Bottom: Sparkline, ProgressBar or a meta line. */
  children?: React.ReactNode;
  /** Critical tile: danger ring (shows in greyscale too). The caller must also show an icon + word. */
  critical?: boolean;
  tone?: string;
  onClick?: () => void;
  ariaLabel?: string;
  className?: string;
}

/** KPI tile (Smoother .tile): label, Fraunces big number, then the supporting detail. */
export function Tile({ label, value, unit, aside, children, critical, tone, onClick, ariaLabel, className }: TileProps) {
  const body = (
    <>
      <span className={styles.label}>{label}</span>
      <span className={classNames(styles.between, styles.tileRow)}>
        <span className={styles.bignum}>
          {value}
          {unit ? <small className={styles.unit}>{unit}</small> : null}
        </span>
        {aside}
      </span>
      {children}
    </>
  );
  const cls = classNames(styles.tile, { [styles.tileCritical]: critical }, className);
  const style = tone ? ({ '--tone': tone } as React.CSSProperties) : undefined;
  if (onClick) {
    return (
      <button type="button" className={classNames(cls, styles.tileLink)} style={style} onClick={onClick} aria-label={ariaLabel}>
        {body}
      </button>
    );
  }
  return (
    <div className={cls} style={style} aria-label={ariaLabel} role={ariaLabel ? 'group' : undefined}>
      {body}
    </div>
  );
}

export function Delta({ children, direction }: { children: React.ReactNode; direction?: 'up' | 'down' }) {
  return (
    <span className={classNames(styles.delta, { [styles.deltaUp]: direction === 'up', [styles.deltaDown]: direction === 'down' })}>
      {children}
    </span>
  );
}

const TONES = ['--terracotta', '--moss-tone', '--olive', '--clay', '--sage', '--ochre', '--stone', '--bark'];

/** Stable tone per key (patient uuid), so a patient's avatar keeps its colour across screens. Decorative only. */
export function toneFor(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) {
    h = (h * 31 + key.charCodeAt(i)) | 0;
  }
  return `var(${TONES[Math.abs(h) % TONES.length]})`;
}

export function initials(name: string): string {
  const parts = name
    .replace(/[0-9]+/g, '')
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) {
    return '?';
  }
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? '' : '';
  return (first + last).toUpperCase();
}

/** Rounded-square initials avatar (Smoother .avatar). Decorative: the name is always written next to it. */
export function Avatar({ name, toneKey, size = 'md', round, className }: { name: string; toneKey?: string; size?: 'md' | 'lg'; round?: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={classNames(styles.avatar, { [styles.avatarLg]: size === 'lg', [styles.avatarRound]: round }, className)}
      style={round ? undefined : ({ '--tone': toneFor(toneKey ?? name) } as React.CSSProperties)}
    >
      {initials(name)}
    </span>
  );
}

export function Label({ children, className, as: Tag = 'span' }: { children: React.ReactNode; className?: string; as?: 'span' | 'p' | 'h2' | 'h3' }) {
  return <Tag className={classNames(styles.label, className)}>{children}</Tag>;
}

export function VisuallyHidden({ children, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={styles.srOnly} {...rest}>
      {children}
    </span>
  );
}

export { styles as kitStyles };
