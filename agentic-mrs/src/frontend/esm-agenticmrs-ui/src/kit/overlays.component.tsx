/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../utils/i18n';
import classNames from 'classnames';
import { CheckmarkFilled, Close, InformationFilled, WarningAltFilled, WarningFilled } from '@carbon/react/icons';
import type { AlertLevel } from '../components/alert.component';
import { Button } from './primitives.component';
import styles from './kit.scss';

// ======================= bottom sheet =======================

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  kicker?: React.ReactNode;
  lead?: React.ReactNode;
  children: React.ReactNode;
  /** Buttons at the bottom of the sheet (thumb zone). */
  footer?: React.ReactNode;
  /** Full-height sheet: the body scrolls, the footer stays docked at the bottom (assistant chat). */
  full?: boolean;
  /** Ref to the body (the scroll container in a full sheet). */
  bodyRef?: React.Ref<HTMLDivElement>;
}

/**
 * BUG-0024: while a sheet or drawer is open the page behind is inert, so the O3 page container (#omrs-apps-container)
 * was a scroll region with no focusable content (axe serious "scrollable-region-focusable"). Stop it scrolling while
 * a modal is open (a counter covers nested sheets); its scroll position is kept and restored on close.
 */
let pageLocks = 0;
let pageLockRestore: (() => void) | null = null;
export function lockPageScroll(): () => void {
  pageLocks += 1;
  if (pageLocks === 1) {
    const els = [document.getElementById('omrs-apps-container')].filter((x): x is HTMLElement => Boolean(x));
    const before = els.map((el) => ({ el, overflow: el.style.overflow, top: el.scrollTop }));
    els.forEach((el) => (el.style.overflow = 'hidden'));
    pageLockRestore = () =>
      before.forEach(({ el, overflow, top }) => {
        el.style.overflow = overflow;
        el.scrollTop = top;
      });
  }
  let done = false;
  return () => {
    if (done) {
      return;
    }
    done = true;
    pageLocks = Math.max(0, pageLocks - 1);
    if (pageLocks === 0) {
      pageLockRestore?.();
      pageLockRestore = null;
    }
  };
}

/**
 * Bottom sheet (Smoother .sheet): glass, drag the head down to close, Escape closes, focus moves in and
 * back. Rendered in a portal so it sits above the tab bar. The page behind is inert while open.
 */
export function Sheet({ open, onClose, title, kicker, lead, children, footer, full, bodyRef }: SheetProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const drag = useRef<{ y: number; t: number; id: number } | null>(null);
  const [dy, setDy] = useState(0);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    const last = document.activeElement as HTMLElement | null;
    const shell = document.querySelector<HTMLElement>('[data-amrs-shell-root]');
    shell?.setAttribute('inert', '');
    const unlock = lockPageScroll();
    const id = window.setTimeout(() => ref.current?.focus(), 30);
    return () => {
      window.clearTimeout(id);
      unlock();
      shell?.removeAttribute('inert');
      last?.focus?.();
      setDy(0);
    };
  }, [open]);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) {
      return;
    }
    drag.current = { y: e.clientY, t: e.timeStamp, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current || drag.current.id !== e.pointerId) {
      return;
    }
    const d = e.clientY - drag.current.y;
    setDy(d > 0 ? d : d * 0.2); // resist upward pull
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!drag.current || drag.current.id !== e.pointerId) {
      return;
    }
    const d = e.clientY - drag.current.y;
    const v = d / Math.max(1, e.timeStamp - drag.current.t);
    drag.current = null;
    setDragging(false);
    if (d > (ref.current?.offsetHeight ?? 400) * 0.25 || v > 0.5) {
      onClose();
    } else {
      setDy(0);
    }
  };

  if (!open) {
    return null;
  }
  return createPortal(
    <>
      <div className={styles.scrim} onClick={onClose} data-testid="sheet-scrim" />
      <div
        ref={ref}
        className={classNames(styles.sheet, styles.glassStrong, dragging ? styles.sheetDragging : styles.sheetSettling, { [styles.sheetFull]: full })}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ '--drag': `${dy}px` } as React.CSSProperties}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className={styles.sheetHead} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
          <div className={styles.sheetHandle} aria-hidden="true" />
          <div className={styles.sheetTitleRow}>
            {lead}
            <div style={{ flex: 1, minWidth: 0 }}>
              {kicker ? <span className={styles.label}>{kicker}</span> : null}
              <h2 id={titleId} className={styles.title}>
                {title}
              </h2>
            </div>
            <Button variant="ghost" iconOnly onClick={onClose} aria-label={t('close', 'Close')}>
              <Close size={20} aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div ref={bodyRef} className={classNames(styles.stack, { [styles.sheetBody]: full })}>
          {children}
        </div>
        {footer ? (
          full ? (
            <div className={styles.sheetDock}>{footer}</div>
          ) : (
            <div className={styles.grid2} style={{ marginTop: 16 }}>
              {footer}
            </div>
          )
        ) : null}
      </div>
    </>,
    document.body,
  );
}

// ======================= side drawer =======================

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** Accessible name of the dialog (e.g. "Menu"). */
  label: string;
  /** Sticky top of the drawer (who / where). */
  header?: React.ReactNode;
  children: React.ReactNode;
  /** Pinned to the bottom (Sign out). */
  footer?: React.ReactNode;
}

/**
 * Left glass drawer (Smoother .menu glass on a .sheet frame): slides in from the left edge, scrim behind,
 * swipe left or Escape or scrim tap closes, focus moves in and back, the page behind is inert.
 * Motion comes from the duration tokens, so prefers-reduced-motion makes it instant.
 */
export function Drawer({ open, onClose, label, header, children, footer }: DrawerProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; id: number; horizontal: boolean | null } | null>(null);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) {
      return;
    }
    const last = document.activeElement as HTMLElement | null;
    const shell = document.querySelector<HTMLElement>('[data-amrs-shell-root]');
    shell?.setAttribute('inert', '');
    const unlock = lockPageScroll();
    const id = window.setTimeout(() => ref.current?.focus(), 30);
    // Escape closes even before focus has moved in (keyboard users, switch access).
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    document.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('keydown', onKey);
      unlock();
      shell?.removeAttribute('inert');
      last?.focus?.();
      setDx(0);
    };
  }, [open]);

  const onPointerDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, horizontal: null };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) {
      return;
    }
    const mx = e.clientX - d.x;
    const my = e.clientY - d.y;
    if (d.horizontal === null && Math.abs(mx) + Math.abs(my) > 8) {
      d.horizontal = Math.abs(mx) > Math.abs(my);
      if (d.horizontal) {
        setDragging(true);
      }
    }
    if (d.horizontal) {
      setDx(Math.min(0, mx));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) {
      return;
    }
    drag.current = null;
    setDragging(false);
    if (d.horizontal && e.clientX - d.x < -((ref.current?.offsetWidth ?? 300) * 0.3)) {
      onClose();
    } else {
      setDx(0);
    }
  };

  if (!open) {
    return null;
  }
  return createPortal(
    <>
      <div className={styles.scrim} onClick={onClose} data-testid="drawer-scrim" />
      <div
        ref={ref}
        className={classNames(styles.drawer, styles.glassStrong, dragging ? styles.sheetDragging : styles.sheetSettling)}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        style={{ '--drag-x': `${dx}px` } as React.CSSProperties}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className={styles.drawerHead}>
          <div style={{ flex: 1, minWidth: 0 }}>{header}</div>
          <Button variant="ghost" iconOnly onClick={onClose} aria-label={t('closeMenu', 'Close menu')}>
            <Close size={20} aria-hidden="true" />
          </Button>
        </div>
        <div className={styles.drawerBody}>{children}</div>
        {footer ? <div className={styles.drawerFoot}>{footer}</div> : null}
      </div>
    </>,
    document.body,
  );
}

// ======================= glass popover menu =======================

/** Glass popover (Smoother .menu) anchored to a trigger. Arrow keys move, Escape closes and returns focus. */
export function GlassMenu({
  trigger,
  label,
  children,
}: {
  trigger: (props: { onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup': 'menu'; 'aria-controls': string }) => React.ReactNode;
  label: string;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    const first = wrap.current?.querySelector<HTMLElement>('[role="menu"] button, [role="menu"] a');
    const tid = window.setTimeout(() => first?.focus(), 30);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.clearTimeout(tid);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="menu"] button, [role="menu"] a') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(i + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Escape') {
      setOpen(false);
      wrap.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    }
  };

  return (
    <div ref={wrap} style={{ position: 'relative' }} onKeyDown={onKeyDown}>
      {trigger({ onClick: () => setOpen((o) => !o), 'aria-expanded': open, 'aria-haspopup': 'menu', 'aria-controls': id })}
      {open ? (
        <div id={id} role="menu" aria-label={label} className={classNames(styles.menu, styles.glassStrong)}>
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}

export function MenuItem({ children, onClick, role = 'menuitem' }: { children: React.ReactNode; onClick: () => void; role?: string }) {
  return (
    <button type="button" role={role} className={styles.menuItem} onClick={onClick}>
      {children}
    </button>
  );
}

export function MenuSeparator() {
  return <div className={styles.menuSep} role="separator" />;
}

// ======================= toasts =======================

export interface ToastItem {
  id: number;
  level: AlertLevel;
  text: string;
}

let toasts: Array<ToastItem> = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/**
 * Show a short glass toast (alert pattern: icon + level colour + text). For confirmations only
 * ("Vitals saved."). Errors that need action stay on screen as an Alert, never as a toast.
 */
export function showToast(text: string, level: AlertLevel = 'success', ms = 3200) {
  const item = { id: nextId++, level, text };
  toasts = [...toasts, item];
  emit();
  window.setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== item.id);
    emit();
  }, ms);
}

function useToasts() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => toasts,
  );
}

const TOAST_ICONS = {
  critical: WarningFilled,
  warning: WarningAltFilled,
  info: InformationFilled,
  success: CheckmarkFilled,
  neutral: InformationFilled,
} as const;

const TOAST_CLASS: Record<AlertLevel, string> = {
  critical: styles.toastCritical,
  warning: styles.toastWarning,
  info: styles.toastInfo,
  success: styles.toastSuccess,
  neutral: styles.toastInfo,
};

export function ToastHost() {
  const items = useToasts();
  return (
    <div className={styles.toasts} role="status" aria-live="polite">
      {items.map((x) => {
        const Icon = TOAST_ICONS[x.level];
        return (
          <div key={x.id} className={classNames(styles.toast, styles.glassStrong, TOAST_CLASS[x.level])} data-level={x.level}>
            <Icon size={20} aria-hidden="true" />
            <span>{x.text}</span>
          </div>
        );
      })}
    </div>
  );
}
