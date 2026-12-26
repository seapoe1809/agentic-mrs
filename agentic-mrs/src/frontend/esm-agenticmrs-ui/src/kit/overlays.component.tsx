/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '../utils/i18n';
import classNames from 'classnames';
import { CheckmarkFilled, Close, InformationFilled, WarningAltFilled, WarningFilled } from '@carbon/react/icons';
import type { AlertLevel } from '../components/alert.component';
import { Button } from './primitives.component';
import { SkeletonList } from './collections.component';
import { MenuContext } from './menu-context';
import { nextOverlayOrder, registerBackClose } from '../hooks/useLeaveGuard';
import { raiseTapShield } from './tap-shield';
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
  /**
   * TASK-0051: this is a loading stand-in for a sheet whose code or data is still coming (`SheetSkeleton`); the value
   * is said by a polite live region ("Loading visit summary"). The body is `aria-busy`. When the real sheet replaces it
   * in the same place, focus passes straight to the real sheet (not back to the page for a moment) and the real sheet
   * does not slide in again.
   */
  placeholder?: string;
  /**
   * TASK-0051 part 2: the URL opens and closes this sheet (`summary?open=…`), so system Back is a route change that
   * closes it; it does not take the Back itself. Every other sheet does: while it is open, system Back runs its
   * `onClose` instead of leaving the screen (see `registerBackClose`). Placeholders count as routed.
   */
  routed?: boolean;
  /**
   * BUG-0191 / BUG-0161 (2026-12-18d): false while what the sheet shows is still loading (its options, its checklist).
   * A sheet that opens before then keeps one fixed height for that opening (`sheetHeld`: its top and its footer never
   * move; a longer body scrolls inside), and its body is drawn anew once, when the content arrives, so nothing in it
   * moves either. A real sheet that replaces a held placeholder (`SheetSkeleton hold`) keeps the same height. Undefined
   * (most sheets): no hold, as before.
   */
  ready?: boolean;
}

/**
 * TASK-0051 part 2: while `open`, system Back (gesture, Android back button, browser Back) closes this overlay
 * (runs the latest `onClose`) instead of leaving the screen under it. Top-most first.
 */
export function useBackCloses(open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // BUG-0101: the stacking order is taken when `open` turns true during render (a parent renders before its child),
  // not when the effect runs (a child's effect runs before its parent's). A sheet nested in another sheet that opens
  // in the same commit (ward patient sheet + its discharge summary) is then still above it, so Back closes the inner one.
  const order = useRef(0);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    order.current = nextOverlayOrder();
  }
  wasOpen.current = open;
  useEffect(() => {
    if (!open) {
      return;
    }
    const reg = registerBackClose(() => closeRef.current(), order.current);
    return reg.remove;
  }, [open]);
}

/**
 * BUG-0461: a second tap within the double-tap time never reaches what an opening or closing overlay puts under the
 * finger. A layout effect, so it is there before the browser can deliver the next tap; its cleanup also runs when the
 * overlay is unmounted without being closed. Covers every way to close, as it follows `open`, not the button.
 */
function useTapShield(open: boolean): void {
  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    raiseTapShield();
    return raiseTapShield;
  }, [open]);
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
 * Moves focus into an overlay that has just opened, unless it is already inside (BUG-0043: a quick tap or typing into
 * a field before the 30 ms timer fired had its focus pulled back to the sheet, and the keys were lost).
 */
function focusInto(el: HTMLElement | null) {
  if (el && !el.contains(document.activeElement)) {
    el.focus();
  }
}

/**
 * TASK-0051: placeholder -> real sheet hand-off. A placeholder that closes leaves the element focus should return to
 * here; a sheet that opens in the same commit takes it over (so closing the real sheet still returns focus to the
 * page), and a placeholder that nobody replaces gives focus back itself one task later.
 */
let placeholdersOpen = 0;
/** BUG-0191: held placeholders on screen (a sheet replacing one keeps its height). */
let heldPlaceholdersOpen = 0;
let focusHandoff: { el: HTMLElement | null; timer: ReturnType<typeof setTimeout>; held?: boolean } | null = null;

function takeFocusHandoff(): { el: HTMLElement | null } | null {
  const h = focusHandoff;
  if (h) {
    clearTimeout(h.timer);
    focusHandoff = null;
  }
  return h;
}

/** H4: the body never gets smaller than this many rem (or its content); below it the whole sheet scrolls instead. */
const DOCKED_BODY_MIN_REM = 7;

/**
 * H4 (TASK-0089): a natural-height sheet whose content is taller than the sheet keeps its title and footer in place and
 * scrolls only the body. Returns whether the body scrolls now; a sheet that fits is left exactly as it was. When there is
 * hardly any room between title and footer (very large text, a low viewport), the body keeps a minimum height and the
 * sheet itself scrolls, so nothing becomes unreachable.
 */
function useDockedWhenLong(on: boolean, sheetRef: React.RefObject<HTMLElement>, bodyRef: React.RefObject<HTMLElement>): boolean {
  const [scrolls, setScrolls] = useState(false);
  const now = useRef(false);
  const measure = useCallback(() => {
    const sheet = sheetRef.current;
    const el = bodyRef.current;
    if (!sheet || !el) {
      return;
    }
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    // BUG-0532: on a phone on its side the footer (Save) comes before the third line of the body
    const min = (window.innerHeight <= 480 ? DOCKED_BODY_MIN_REM / 2 : DOCKED_BODY_MIN_REM) * rem;
    let next = true;
    if (now.current && el.scrollHeight > el.clientHeight + 8) {
      // still scrolling: do not touch the scroll position (the user may be mid-swipe)
      el.style.minHeight = `${Math.min(el.scrollHeight, min)}px`;
    } else {
      // the height the body wants, then the height it gets
      const at = [sheet.scrollTop, el.scrollTop];
      el.style.minHeight = '0px';
      el.style.flexShrink = '0';
      const natural = el.getBoundingClientRect().height;
      el.style.minHeight = `${Math.min(natural, min)}px`;
      el.style.flexShrink = '';
      next = natural - el.getBoundingClientRect().height > 0.25; // fractions of a pixel are rounding
      sheet.scrollTop = at[0];
      el.scrollTop = at[1];
    }
    now.current = next;
    setScrolls(next);
  }, [sheetRef, bodyRef]);
  // after every render of the sheet, before paint: no frame with the footer in the wrong place
  useLayoutEffect(() => {
    if (on) {
      measure();
    } else {
      now.current = false;
      setScrolls(false);
    }
  });
  // content that changes by itself (a list lands, a field opens), text size, rotation
  useEffect(() => {
    if (!on || typeof ResizeObserver === 'undefined') {
      return;
    }
    const ro = new ResizeObserver(measure);
    [sheetRef.current, bodyRef.current].forEach((el) => el && ro.observe(el));
    // a body already at its full height does not change size when more is added to it
    const mo = new MutationObserver(measure);
    if (bodyRef.current) {
      mo.observe(bodyRef.current, { childList: true, subtree: true, characterData: true });
    }
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [on, measure, sheetRef, bodyRef]);
  return on && scrolls;
}

/**
 * Bottom sheet (Smoother .sheet): glass, drag the head down to close, Escape closes, focus moves in and
 * back. Rendered in a portal so it sits above the tab bar. The page behind is inert while open.
 */
export function Sheet({ open, onClose, title, kicker, lead, children, footer, full, bodyRef, placeholder, routed, ready }: SheetProps) {
  const { t } = useTranslation();
  useBackCloses(open && !routed && !placeholder, onClose);
  useTapShield(open);
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const drag = useRef<{ y: number; t: number; id: number } | null>(null);
  const [dy, setDy] = useState(0);
  const [dragging, setDragging] = useState(false);
  // TASK-0051: opening while a placeholder is on screen (it is being replaced): appear in place, no second slide-in or
  // scrim fade. Decided when `open` turns true (a sheet instance may be mounted closed long before).
  const wasOpen = useRef(false);
  const still = useRef(false);
  // BUG-0191: held for this opening (latched when `open` turns true); `arrived`: its content has come (latched too)
  const held = useRef(false);
  const arrived = useRef(false);
  if (open && !wasOpen.current) {
    still.current = placeholdersOpen > 0 || focusHandoff !== null;
    held.current = !full && (ready === false || (still.current && (heldPlaceholdersOpen > 0 || Boolean(focusHandoff?.held))));
    arrived.current = false;
  }
  wasOpen.current = open;
  if (open && ready !== false) {
    arrived.current = true;
  }
  // H4: every other sheet docks its title and footer as soon as its content is taller than the sheet
  const natural = !full && !held.current;
  const body = useRef<HTMLDivElement | null>(null);
  const setBody = useCallback(
    (el: HTMLDivElement | null) => {
      body.current = el;
      if (typeof bodyRef === 'function') {
        bodyRef(el);
      } else if (bodyRef) {
        (bodyRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }
    },
    [bodyRef],
  );
  const long = useDockedWhenLong(open && natural, ref, body);
  const bodyScrolls = full || held.current || long;

  useEffect(() => {
    if (!open) {
      return;
    }
    const handoff = takeFocusHandoff();
    const last = handoff ? handoff.el : (document.activeElement as HTMLElement | null);
    const shell = document.querySelector<HTMLElement>('[data-amrs-shell-root]');
    shell?.setAttribute('inert', '');
    const unlock = lockPageScroll();
    const wasHeld = Boolean(placeholder) && held.current;
    if (placeholder) {
      placeholdersOpen += 1;
    }
    if (wasHeld) {
      heldPlaceholdersOpen += 1;
    }
    const id = window.setTimeout(() => focusInto(ref.current), handoff ? 0 : 30);
    return () => {
      window.clearTimeout(id);
      unlock();
      shell?.removeAttribute('inert');
      if (placeholder) {
        placeholdersOpen = Math.max(0, placeholdersOpen - 1);
        if (wasHeld) {
          heldPlaceholdersOpen = Math.max(0, heldPlaceholdersOpen - 1);
        }
        // a real sheet opening in the same commit takes `last` over; otherwise focus goes back one task later
        takeFocusHandoff();
        focusHandoff = {
          el: last,
          held: wasHeld,
          timer: setTimeout(() => {
            focusHandoff = null;
            last?.focus?.();
          }, 0),
        };
      } else {
        last?.focus?.();
      }
      setDy(0);
    };
  }, [open, placeholder]);

  // BUG-0475: the button that was tapped goes off while it saves, and the browser then drops the focus to the page: Escape
  // from there belongs to the sheet on top. (From inside a sheet: onKeyDown below.)
  const closeNow = useRef(onClose);
  closeNow.current = onClose;
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target !== document.body && e.target !== document.documentElement)) {
        return;
      }
      const top = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).pop();
      if (top && top === ref.current) {
        e.preventDefault(); // the sheet under this one hears the same key press
        closeNow.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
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
    }
    // BUG-0123: always spring back. A guarded sheet ("Discard what you entered?" -> Keep editing) stays open, and was
    // left where the finger let go with its Save / Cancel dock below the screen. A sheet that does close unmounts.
    setDy(0);
  };

  if (!open) {
    return null;
  }
  return createPortal(
    <>
      <div className={classNames(styles.scrim, { [styles.still]: still.current })} onClick={onClose} data-testid="sheet-scrim" />
      <div
        ref={ref}
        className={classNames(styles.sheet, styles.glassStrong, dragging ? styles.sheetDragging : styles.sheetSettling, {
          [styles.sheetFull]: full,
          [styles.sheetHeld]: held.current,
          [styles.sheetNatural]: natural,
          [styles.still]: still.current,
        })}
        data-held={held.current ? 'true' : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ '--drag': `${dy}px` } as React.CSSProperties}
        // BUG-0101: only an Escape from inside this sheet. React bubbles keydown through portals to the React parent, so
        // a sheet opened from inside another one (ward patient -> discharge summary, or its "Discard?" prompt) also
        // reached the outer sheet, which closed and took the typed text with it.
        onKeyDown={(e) => e.key === 'Escape' && ref.current?.contains(e.target as Node) && onClose()}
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
        {placeholder ? <PlaceholderStatus text={placeholder} quiet={still.current} /> : null}
        {/* BUG-0052: a full sheet's body scrolls on its own; keyboard and switch users must be able to reach it
            (axe scrollable-region-focusable), so it is a named, focusable region. */}
        <div
          // BUG-0191: a held sheet draws its body anew once, when its content arrives (old rows go, new rows come:
          // nothing that stays on screen moves)
          key={held.current ? (arrived.current ? 'arrived' : 'waiting') : 'body'}
          ref={setBody}
          // BUG-0200: a held sheet's body scrolls on its own too (between the title and the docked footer)
          className={classNames(styles.stack, { [styles.sheetBody]: full || held.current, [styles.sheetBodyLong]: long })}
          data-scroll-body={bodyScrolls ? 'true' : undefined}
          {...(bodyScrolls ? { role: 'region', 'aria-labelledby': titleId, tabIndex: 0 } : {})}
          {...(placeholder ? { 'aria-busy': true } : {})}
        >
          {children}
        </div>
        {footer ? (
          full ? (
            <div className={styles.sheetDock}>{footer}</div>
          ) : (
            // BUG-0200: in a held sheet the footer is the last flex child, docked under the scrolling body
            <div
              className={classNames(styles.grid2, { [styles.sheetHeldFoot]: held.current, [styles.sheetLongFoot]: long })}
              style={held.current || long ? undefined : { marginTop: 16 }}
              data-sheet-foot="true"
            >
              {footer}
            </div>
          )
        ) : null}
      </div>
    </>,
    document.body,
  );
}

/**
 * TASK-0051: the polite "Loading …" line of a placeholder sheet. Filled a moment after the region exists, so screen
 * readers announce it as a change; a placeholder that replaces another one (`quiet`) starts filled, so it is not said
 * twice.
 */
function PlaceholderStatus({ text, quiet }: { text: string; quiet: boolean }) {
  const [said, setSaid] = useState(quiet ? text : '');
  useEffect(() => {
    const id = window.setTimeout(() => setSaid(text), 100);
    return () => window.clearTimeout(id);
  }, [text]);
  return (
    <p role="status" aria-live="polite" className={styles.srOnly} data-testid="sheet-loading-status">
      {said}
    </p>
  );
}

interface SheetSkeletonProps {
  onClose: () => void;
  /** The real sheet's title and patient line (same words, so nothing changes in the head when it arrives). */
  title: React.ReactNode;
  kicker?: React.ReactNode;
  /** Said by the live region, e.g. "Loading visit summary". */
  label: string;
  full?: boolean;
  /** Skeleton rows in the body (match the real sheet's own loading body). */
  rows?: number;
  /** BUG-0161: a body with the real content's shape instead of the rows (hidden from assistive tech, as the rows are). */
  body?: React.ReactNode;
  /** The real sheet's footer button labels, shown disabled (the last is the primary). */
  footer?: string[];
  /**
   * TASK-0051 part 2: the read the sheet waits for failed. This replaces the skeleton (an error with Try again) in the
   * same frame, so nothing moves; the sheet is no longer busy.
   */
  failed?: React.ReactNode;
  /**
   * BUG-0191 / BUG-0161 (2026-12-18d): the real sheet's size is not known yet (a dock sheet tapped before its options
   * have loaded): hold one fixed height (see `Sheet` `ready`); the real sheet that replaces it keeps that height.
   */
  hold?: boolean;
}

/**
 * TASK-0051 (BUG-0094 follow-up): a sheet opened by a link (`summary?open=visit-summary`) while its code or its first
 * read is still on the way. Same `Sheet` frame, title, patient line and footer as the real sheet (buttons disabled),
 * a skeleton body, `aria-busy`, a polite "Loading …". The sheet is `position: fixed`, so nothing on the page moves;
 * the real sheet takes its place without sliding in again. Close works (the link is dropped, nothing loads into view).
 */
export function SheetSkeleton({ onClose, title, kicker, label, full, rows = 3, body, footer, failed, hold }: SheetSkeletonProps) {
  return (
    <Sheet
      open
      routed
      ready={hold ? false : undefined}
      onClose={onClose}
      title={title}
      // an empty patient line keeps its height, so the head does not grow when the name arrives
      kicker={kicker || '\u00a0'}
      full={full}
      placeholder={failed ? undefined : label}
      footer={
        footer?.length ? (
          <>
            {footer.map((f, i) => (
              <Button key={f} variant={i === footer.length - 1 ? 'primary' : 'secondary'} disabled>
                {f}
              </Button>
            ))}
          </>
        ) : undefined
      }
    >
      {failed ? (
        <div data-testid="sheet-failed">{failed}</div>
      ) : (
        <div aria-hidden="true" data-testid="sheet-skeleton" className={body ? styles.stack : undefined}>
          {body ?? <SkeletonList rows={rows} label={label} />}
        </div>
      )}
    </Sheet>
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
  useBackCloses(open, onClose);
  useTapShield(open);

  useEffect(() => {
    if (!open) {
      return;
    }
    const last = document.activeElement as HTMLElement | null;
    const shell = document.querySelector<HTMLElement>('[data-amrs-shell-root]');
    shell?.setAttribute('inert', '');
    const unlock = lockPageScroll();
    const id = window.setTimeout(() => focusInto(ref.current), 30);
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

const MENU_ITEMS = '[role="menu"] button, [role="menu"] a, [role="menu"] [role="menuitem"]';

/** Popover menu (Smoother .menu, solid surface: BUG-0401) anchored to a trigger. Arrow keys move, Escape closes and returns focus. */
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
  useBackCloses(open, close); // BUG-0540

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
    const first = wrap.current?.querySelector<HTMLElement>(MENU_ITEMS);
    const tid = window.setTimeout(() => first?.focus(), 30);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.clearTimeout(tid);
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = Array.from(wrap.current?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? []);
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
        <div id={id} role="menu" aria-label={label} className={styles.menu}>
          <MenuContext.Provider value>{children(close)}</MenuContext.Provider>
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

/**
 * Plain, non-interactive line in a glass menu: says why an item is not there (BUG-0044). BUG-0405: a menu may not hold a
 * note, so it is a disabled menuitem: not a tab stop and does nothing, but the arrow keys reach it, so a screen reader
 * reads it like the rest of the menu.
 */
export function MenuNote({ children }: { children: React.ReactNode }) {
  return (
    <p className={styles.menuNote} role="menuitem" aria-disabled="true" tabIndex={-1}>
      {children}
    </p>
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
  /** BUG-0048: one action ("Undo"). */
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  /** Spoken name when the label alone is not enough ("Undo acknowledgement"). */
  ariaLabel?: string;
  onAction: () => void;
}

/** BUG-0048: a toast with an action stays this long (Material snackbar range 4-10 s); it pauses while focused/hovered. */
export const ACTION_TOAST_MS = 8000;

let toasts: Array<ToastItem> = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const timers = new Map<number, number>();

/** Remove one toast now (its action was used, or it timed out). */
export function dismissToast(id: number) {
  const tm = timers.get(id);
  if (tm !== undefined) {
    window.clearTimeout(tm);
    timers.delete(id);
  }
  if (toasts.some((x) => x.id === id)) {
    toasts = toasts.filter((x) => x.id !== id);
    emit();
  }
}

function armToast(id: number, ms: number) {
  const old = timers.get(id);
  if (old !== undefined) {
    window.clearTimeout(old);
  }
  timers.set(
    id,
    window.setTimeout(() => dismissToast(id), ms),
  );
}

/**
 * Show a short glass toast (alert pattern: icon + level colour + text). For confirmations only
 * ("Vitals saved."). Errors that need action stay on screen as an Alert, never as a toast.
 * BUG-0048: `action` adds one button (Undo) and keeps the toast for ACTION_TOAST_MS unless `ms` says otherwise.
 * Returns the toast id (for dismissToast).
 */
export function showToast(text: string, level: AlertLevel = 'success', ms?: number, action?: ToastAction): number {
  const item: ToastItem = { id: nextId++, level, text, ...(action ? { action } : {}) };
  toasts = [...toasts, item];
  emit();
  armToast(item.id, ms ?? (action ? ACTION_TOAST_MS : 3200));
  return item.id;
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
          <div
            key={x.id}
            className={classNames(styles.toast, styles.glassStrong, TOAST_CLASS[x.level], { [styles.toastWithAction]: x.action })}
            data-level={x.level}
            // WCAG 2.2.1: a toast with an action does not time out while the user is on it
            onPointerEnter={x.action ? () => timers.has(x.id) && (window.clearTimeout(timers.get(x.id)), timers.delete(x.id)) : undefined}
            onPointerLeave={x.action ? () => armToast(x.id, ACTION_TOAST_MS) : undefined}
            onFocus={x.action ? () => timers.has(x.id) && (window.clearTimeout(timers.get(x.id)), timers.delete(x.id)) : undefined}
            onBlur={x.action ? () => armToast(x.id, ACTION_TOAST_MS) : undefined}
          >
            <Icon size={20} aria-hidden="true" />
            <span>{x.text}</span>
            {x.action ? (
              <button
                type="button"
                className={styles.toastAction}
                aria-label={x.action.ariaLabel}
                onClick={() => {
                  dismissToast(x.id);
                  x.action!.onAction();
                }}
              >
                {x.action.label}
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
