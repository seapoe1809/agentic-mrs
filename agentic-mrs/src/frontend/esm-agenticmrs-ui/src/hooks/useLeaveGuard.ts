/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect, useRef } from 'react';
import type { NavigateFunction } from 'react-router-dom';

export interface LeaveGuardOptions {
  /**
   * BUG-0068: called when the phone's back gesture / Android back button / browser Back (a history `popstate`) tries to
   * leave while there is unsaved work. Open the screen's own "Discard …?" sheet here. Without it, system back is not
   * guarded (only reload / close is).
   */
  onBack?: () => void;
}

export interface LeaveGuard {
  /**
   * The "Discard" button. After a system back, it finishes that back (the user goes where Back was taking them);
   * otherwise it runs `fallback` (the screen's own navigation, e.g. `exitForm(navigate, listPath)`). It always leaves:
   * never a trap.
   */
  leave: (fallback: () => void) => void;
  /** "Keep editing" / closing the sheet: forget the pending system back. */
  stay: () => void;
}

/** react-router v6's BrowserRouter keeps its history index in `history.state.idx`. */
function historyIdx(state: unknown): number | undefined {
  const idx = (state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : undefined;
}

/**
 * BUG-0510: this tab's first page has one more entry of itself under it (`putFloor`), so what the user sees as the first
 * entry is idx 1, not 0. Kept for a reload of the tab (a flag, no patient data).
 */
const FLOOR_FLAG = 'amrs-back-floor';
let floor = false;
function setFloor(on: boolean): void {
  floor = on;
  try {
    on ? window.sessionStorage.setItem(FLOOR_FLAG, '1') : window.sessionStorage.removeItem(FLOOR_FLAG);
  } catch {
    // no session storage: the flag lives as long as the page
  }
}

/** How many of the app's own pages are behind this one (0 = it was opened first). Ask this, never `history.state.idx`. */
export function pagesBehind(): number {
  const idx = historyIdx(window.history.state) ?? 0;
  return Math.max(0, floor ? idx - 1 : idx);
}

/**
 * single-spa has started (the O3 app shell): its start() wraps `history.pushState` on the instance and takes over the
 * popstate listeners. Merely loading single-spa (e.g. the framework's jest mock) does not, so this checks the patch,
 * not the `singleSpaNavigate` global.
 */
function underSingleSpa(): boolean {
  return typeof History !== 'undefined' && window.history.pushState !== History.prototype.pushState;
}

function pathOf(url: string | undefined): string {
  if (!url) {
    return '';
  }
  try {
    const u = new URL(url, window.location.origin);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

/**
 * Leaving a form on purpose (Save done, Discard, Cancel with nothing typed): no guard may stop it. A module flag, not
 * hook state, because Save navigates from the screen's wrapper while the guard lives in the form view, and the form
 * can re-arm its guard (saving -> false) before the asynchronous history back arrives.
 */
let exitingUntil = 0;
const exiting = () => Date.now() < exitingUntil;

/**
 * BUG-0068: leave a form screen without leaving an extra history entry. Inside the app (react-router index > 0) this
 * is one step back, so the form entry is not left behind for the next Back to land on an empty form. On a cold start
 * / deep link (the form is the first entry) it replaces the form entry with `path`.
 */
export function exitForm(navigate: NavigateFunction, path: string): void {
  exitingUntil = Date.now() + 2000;
  if (pagesBehind() > 0) {
    navigate(-1);
  } else {
    navigate(path, { replace: true });
  }
}

/** The location's path, without the router basename, matches `path` (an absolute in-app path). */
function atPath(path: string): boolean {
  const want = pathOf(path).split('?')[0];
  let here = window.location.pathname;
  try {
    here = decodeURIComponent(here);
  } catch {
    // keep it as it is
  }
  let wanted = want;
  try {
    wanted = decodeURIComponent(want);
  } catch {
    // keep it as it is
  }
  return here === wanted || here.endsWith(wanted);
}

/**
 * BUG-0075: leave a saved form / "saved" interstitial for a NAMED screen (e.g. "Back to summary") without leaving the
 * form's entry in the history. Inside the app it steps back over the form entry (like `exitForm`); if that lands on
 * `path`, done (the usual case: the form was opened from there). If it lands somewhere else (the form was opened from,
 * say, vitals history or the assistant), it then pushes `path` on top, which also cuts the form entry off the forward
 * stack. On a cold start / deep link (the form is the first entry) it replaces the form entry with `path`.
 * Either way the next system Back never opens the empty form again.
 */
export function exitFormTo(navigate: NavigateFunction, path: string, options: { state?: unknown } = {}): void {
  exitingUntil = Date.now() + 2000;
  stepBackTo(navigate, path, options.state);
}

/** Step back one entry; if that is not `path`, push `path` (cold start: replace). Shared by exitFormTo and goUpTo. */
function stepBackTo(navigate: NavigateFunction, path: string, state?: unknown): void {
  if (!pagesBehind()) {
    navigate(path, { replace: true, state });
    return;
  }
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (done) {
      return;
    }
    done = true;
    window.removeEventListener('popstate', onPop);
    if (timer) {
      clearTimeout(timer);
    }
    if (!atPath(path)) {
      navigate(path, { state });
    }
  };
  // a task after the popstate: react-router (and single-spa) have handled the step back by then
  const onPop = () => setTimeout(finish, 0);
  window.addEventListener('popstate', onPop);
  // never stuck: if no popstate arrives, finish anyway
  timer = setTimeout(finish, 1000);
  navigate(-1);
}

/**
 * BUG-0083: which in-app path each history entry (react-router `idx`) showed, so an "up" chevron can tell whether the
 * entry before this one is its parent without stepping there first. In memory only (paths, no patient data beyond the
 * uuid already in the URL); a reload empties it and `goUpTo` falls back to stepping back and checking.
 */
const trail = new Map<number, string>();
/** The whole address the page above the floor showed last (BUG-0510). */
let aboveFloor = '';

export function samePath(a: string, b: string): boolean {
  const norm = (x: string) => {
    const p = pathOf(x).split('?')[0].replace(/\/+$/, '');
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  };
  return norm(a) === norm(b);
}

/**
 * Record the current entry (call from a component under the router on every location change). TASK-0051: with
 * `search` the entry keeps its query (`summary?open=visit-summary`), so a sheet opened by a link can tell whether the
 * entry below it is the plain summary; a pathname-only call does not drop a query recorded for the same path.
 */
export function useHistoryTrail(pathname: string, search = ''): void {
  useEffect(() => {
    const idx = historyIdx(window.history.state);
    if (idx === 1) {
      aboveFloor = window.location.href;
    }
    if (idx !== undefined) {
      const had = trail.get(idx);
      if (search || had === undefined || !samePath(had, pathname)) {
        trail.set(idx, pathname + search);
      }
    }
  }, [pathname, search]);
}

/** TASK-0051: the in-app path (with query) of the history entry before this one, when known. */
export function previousEntry(): string | undefined {
  return pagesBehind() > 0 ? trail.get(historyIdx(window.history.state)! - 1) : undefined;
}

/**
 * TASK-0051: the screens a chart route sits under, root first (not including itself). Used to build the back stack
 * when the app is opened straight onto a chart screen or sheet (deep link, notification, cold start), so the phone's
 * Back goes up (sheet -> summary -> patient list; form -> its list -> summary -> patient list) instead of out of the
 * app. Same parents as the screens' own app-bar chevrons. `home` is the patient list (the summary's chevron fallback).
 */
export function chartParents(path: string, home = '/patients'): string[] {
  const [pathname, search = ''] = path.split('?');
  const m = pathname.match(/^\/patient\/([^/]+)\/(.+?)\/?$/);
  if (!m) {
    return [];
  }
  const chart = `/patient/${m[1]}`;
  const summary = `${chart}/summary`;
  const rest = m[2];
  if (rest === 'summary') {
    return /(^|&)open=/.test(search) ? [home, summary] : [home];
  }
  if (rest === 'notes/new') {
    return [home, summary, `${chart}/notes`];
  }
  if (rest === 'orders/new') {
    return [home, summary, `${chart}/orders`];
  }
  if (rest === 'consults/new') {
    return [home, summary, `${chart}/consults`];
  }
  if (/^forms\/.+/.test(rest)) {
    return [home, summary, `${chart}/forms`];
  }
  return [home, summary];
}

let backStackSeeded = false;

/**
 * TASK-0051: Android hardware back on a cold start. When the app opens straight onto a chart screen or a sheet, that
 * entry is the first one in the app's history, so Back used to leave the app (Capacitor closes it, a browser tab
 * closes or goes to the previous site) and there was no popstate for the leave guard to see. Android's rule for deep
 * links is to "simulate manual navigation": build the parent entries under the opened screen (Android Developers,
 * Principles of navigation). This does that in the browser history, once per page load and only when the opened entry
 * is the app's first (react-router idx 0 or none; after a reload mid-session the entries are already there):
 * the first entry becomes the top parent, the other parents and the opened screen are pushed on top, all with the
 * unpatched History methods (no single-spa routing event, nothing renders; the URL ends where it started). Back from
 * there is an ordinary in-app popstate, so the leave guard (single-spa `before-routing-event` + `cancelNavigation`)
 * still keeps unsaved text. The parents are recorded in the trail, so `goUpTo` / `exitFormTo` step back to them.
 *
 * Limit (web only): Chromium's history-manipulation intervention lets the browser's own Back skip entries added
 * without a user gesture until the page is touched. The native bridge (`shell/native-back.ts`) calls
 * `history.back()` itself, which is not skipped.
 *
 * `basename` is the router basename (e.g. `/openmrs/spa/agenticmrs`); `path` the in-app path with query and hash.
 * Returns true when it added entries.
 */
export function seedColdStartBackStack(path: string, basename: string, home = '/patients'): boolean {
  if (backStackSeeded) {
    return false;
  }
  backStackSeeded = true;
  const state = window.history.state as { idx?: unknown; key?: unknown; usr?: unknown } | null;
  const idx = historyIdx(state);
  if (idx !== undefined && idx > 0) {
    // the same tab after a reload
    try {
      floor = window.sessionStorage.getItem(FLOOR_FLAG) === '1';
    } catch {
      floor = false;
    }
    if (floor) {
      listenOnFloor();
    }
    return false;
  }
  setFloor(false);
  const parents = chartParents(path.split('#')[0], home);
  if (!parents.length) {
    // a sheet or menu that is open from the start registered before this ran (BUG-0100)
    if (backClosers.length) {
      putFloor();
    }
    return false;
  }
  const base = basename.replace(/\/+$/, '');
  const here = window.location.href;
  const key = () => Math.random().toString(36).slice(2, 10);
  parents.forEach((p, i) => {
    const entry = { usr: null, key: key(), idx: i };
    (i === 0 ? History.prototype.replaceState : History.prototype.pushState).call(window.history, entry, '', base + p);
    trail.set(i, p);
  });
  History.prototype.pushState.call(
    window.history,
    { ...(state ?? {}), usr: state?.usr ?? null, key: typeof state?.key === 'string' ? state.key : key(), idx: parents.length },
    '',
    here,
  );
  trail.set(parents.length, path.split('#')[0]);
  // BUG-0100: a sheet that registered for Back before this ran (a child's effect runs before the frame's) recorded the
  // entry as it was (idx 0); it now lives on the pushed copy
  backClosers.forEach((c) => {
    if (c.current.href === here) {
      c.current = { ...c.current, idx: parents.length };
    }
  });
  return true;
}

/** Tests: allow seeding again. */
export function resetBackStackSeedForTests(): void {
  backStackSeeded = false;
  setFloor(false);
  floorBusy = false;
  window.removeEventListener('popstate', onFloorPop, true);
}

/**
 * TASK-0051: build the cold-start back stack (above) from the first screen the router shows. Call once, high under
 * the router (the screen frame), before the trail is recorded.
 */
export function useColdStartBackStack(pathname: string, search: string, hash: string, basename: string, home = '/patients'): void {
  useEffect(() => {
    seedColdStartBackStack(pathname + search + hash, basename, home);
    // once per page load: later route changes are in-app navigation with their own history
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/**
 * BUG-0510: a page that is the first one of the tab has nothing under it, so Back left the app although a sheet or the
 * menu was open, also in the middle of a save. When the first of them opens there, one more entry of the same page is put
 * under it (the "floor"): Back then lands on the floor, which is ours to answer. Something open: step up again and close
 * it. Nothing open: go on out of the app at once, as Back does on a first page. Made only when something opens (by a tap,
 * so the browser does not skip it), so a page where nothing was opened is left as before.
 *
 * Limit (web only): in a new tab with nothing before the app, `history.back()` cannot leave, so there the page stays for
 * one more Back. The native bridge has no such step (`pagesBehind`).
 */
function putFloor(): void {
  if (!backStackSeeded || floor || (historyIdx(window.history.state) ?? 0) > 0) {
    return;
  }
  const state = (window.history.state ?? {}) as Record<string, unknown>;
  const here = window.location.href;
  // the same key and state in both, so for react-router the two entries are one place
  const same = { usr: null, ...state, key: typeof state.key === 'string' ? state.key : 'default' };
  History.prototype.replaceState.call(window.history, { ...same, idx: 0, amrsFloor: true }, '', here);
  History.prototype.pushState.call(window.history, { ...same, idx: 1 }, '', here);
  const path = trail.get(0);
  if (path !== undefined) {
    trail.set(1, path);
  }
  aboveFloor = here;
  setFloor(true);
  backClosers.forEach((c) => {
    if (c.current.href === here) {
      c.current = { ...c.current, idx: 1 };
    }
  });
  listenOnFloor();
}

function listenOnFloor(): void {
  window.addEventListener('popstate', onFloorPop, true);
}

/** between a Back that landed on the floor and the return to the page */
let floorBusy = false;
function onFloorPop(e: PopStateEvent): void {
  if (!floor || !(e.state as { amrsFloor?: unknown } | null)?.amrsFloor || !e.isTrusted) {
    return;
  }
  // leaving a form on purpose never lands here (`pagesBehind`), so only our own step back is not the user's
  if (backClosers.length && !ownBack) {
    // another address than the sheet's: the listener below undoes it (it must also keep the router from showing it)
    if (pathOf(window.location.href) !== pathOf(backClosers[backClosers.length - 1].current.href)) {
      return;
    }
    if (floorBusy) {
      window.history.go(1); // a second Back before the first was answered: one thing closes, never the app
      return;
    }
    floorBusy = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const up = (up: PopStateEvent) => !(up.state as { amrsFloor?: unknown } | null)?.amrsFloor && finish();
    const finish = () => {
      window.removeEventListener('popstate', up);
      clearTimeout(timer);
      // a task later: the router and single-spa have handled the return by then
      setTimeout(() => {
        floorBusy = false;
        closeTopOverlay();
      }, 0);
    };
    window.addEventListener('popstate', up);
    timer = setTimeout(finish, 1000); // never stuck
    window.history.go(1);
    return;
  }
  // nothing is open: this Back leaves the app. The floor shows what the page above it showed, in case it cannot.
  if (aboveFloor && aboveFloor !== window.location.href) {
    History.prototype.replaceState.call(window.history, window.history.state, '', aboveFloor);
    // the router may have read the address already (single-spa calls it first): let it read it again
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }
  setFloor(false);
  window.history.back();
}

/** Tests: forget the recorded entries. */
export function resetHistoryTrailForTests(): void {
  trail.clear();
}

/**
 * BUG-0083: an app-bar chevron named for a parent screen ("Back to summary", "Back to messages"). Opened from that
 * parent (the usual case), it is one step back, so the next system Back goes where it went before the child was opened,
 * exactly like the bottom "Back to summary" / "Done" (exitFormTo) and the system Back. Opened from somewhere else (a
 * deep link from the assistant, another list), it opens the parent on top (the old push), so nothing is lost. Entry not
 * recorded (after a reload): steps back and checks, like exitFormTo. Cold start (first entry): replaces. Leave guards
 * are not bypassed: screens with unsaved work pass `onBack` instead.
 */
export function goUpTo(navigate: NavigateFunction, path: string): void {
  if (!pagesBehind()) {
    navigate(path, { replace: true });
    return;
  }
  const prev = trail.get(historyIdx(window.history.state)! - 1);
  if (prev === undefined) {
    stepBackTo(navigate, path);
  } else if (samePath(prev, path)) {
    navigate(-1);
  } else {
    navigate(path);
  }
}

interface BeforeRoutingDetail {
  oldUrl?: string;
  newUrl?: string;
  originalEvent?: (Event & { state?: unknown; singleSpa?: boolean }) | undefined;
  cancelNavigation?: (val?: boolean | Promise<boolean>) => void;
}

/**
 * BUG-0068 / TASK-0051 part 2 (single-spa): cancel a real browser popstate seen in `before-routing-event` and put the
 * history back exactly as it was. single-spa restores the old URL on the entry the browser moved to (in microtasks);
 * a task later this gives that entry its own URL back (unpatched `History.prototype.replaceState`, no routing event)
 * and steps back to the entry the screen lives on with `history.go(-delta)` (same path: not cancelled, nothing
 * re-routes). Then `done`. Returns the delta of the swallowed move (e.g. -1), for a later Discard to repeat.
 */
function undoPopstate(
  d: BeforeRoutingDetail,
  homeIdx: number | undefined,
  setTimer: (t: ReturnType<typeof setTimeout>) => void,
  done: () => void,
): number {
  const orig = d.originalEvent;
  const idx = historyIdx(orig?.state);
  const delta = (homeIdx !== undefined && idx !== undefined ? idx - homeIdx : -1) || -1;
  const targetState = orig?.state ?? null;
  const targetUrl = d.newUrl ?? '';
  const formPath = pathOf(d.oldUrl);
  d.cancelNavigation?.(true);
  let tries = 0;
  const restore = () => {
    if (pathOf(window.location.href) !== formPath && tries++ < 20) {
      setTimer(setTimeout(restore, 10));
      return;
    }
    History.prototype.replaceState.call(window.history, targetState, '', targetUrl);
    // BUG-0100: `done` (the sheet's onClose, a Discard prompt) runs only once the browser is back on the screen's entry.
    // Run at once, an onClose that navigates (the summary's closeSheet steps back) raced this history.go(): the two
    // traversals cancelled out, the next popstate was taken for the user's Back, and Back seemed to do nothing.
    let finished = false;
    const finish = () => {
      if (finished) {
        return;
      }
      finished = true;
      window.removeEventListener('popstate', onBackHome);
      done();
    };
    // never stuck: if no popstate comes, finish anyway
    const fallback = setTimeout(finish, 1000);
    setTimer(fallback);
    // a task after the popstate: single-spa and react-router have handled the return by then
    const onBackHome = () => {
      clearTimeout(fallback);
      setTimer(setTimeout(finish, 0));
    };
    window.addEventListener('popstate', onBackHome);
    window.history.go(-delta);
  };
  setTimer(setTimeout(restore, 0));
  return delta;
}

/**
 * Our own step back is coming (Discard repeating a system Back, a sheet closing by stepping back): an open sheet must
 * not take it as the user's Back. Lasts until the next popstate (or 1 s, if none comes).
 */
let ownBack = false;
let ownBackTimer: ReturnType<typeof setTimeout> | undefined;
function ownBackDone(): void {
  ownBack = false;
  window.removeEventListener('popstate', onOwnPop);
  if (ownBackTimer) {
    clearTimeout(ownBackTimer);
    ownBackTimer = undefined;
  }
}
// after every other popstate listener of this event (a task later)
function onOwnPop(): void {
  setTimeout(ownBackDone, 0);
}
export function markLeaving(): void {
  ownBackDone();
  ownBack = true;
  window.addEventListener('popstate', onOwnPop);
  ownBackTimer = setTimeout(ownBackDone, 1000);
}

// ======================= TASK-0051 part 2: system Back closes the top sheet =======================

interface BackCloser {
  close: () => void;
  /** the history entry (react-router idx) and URL the sheet was opened on */
  idx: number | undefined;
  href: string;
}

/** Open sheets / drawers that system Back closes, bottom first (by `order`). */
const backClosers: Array<{ current: BackCloser; order: number }> = [];

let overlayOrder = 0;
/**
 * BUG-0101: a stacking number for an overlay that is opening. Taken while the overlay renders open for the first time
 * (React renders a parent before its children), so a sheet opened inside another sheet in the same commit still ranks
 * above it, although its effect (the registration) runs first.
 */
export function nextOverlayOrder(): number {
  overlayOrder += 1;
  return overlayOrder;
}
let removeBackListener: (() => void) | null = null;

/** A sheet or drawer that system Back would close is open. Leave guards let it take the Back. */
export function overlayBackOpen(): boolean {
  return backClosers.length > 0;
}

/**
 * TASK-0051 part 2: close the top-most open sheet / drawer, as system Back does (the native bridge uses Escape, which
 * runs the same `onClose`). Returns false when none is open.
 */
export function closeTopOverlay(): boolean {
  const top = backClosers[backClosers.length - 1];
  if (!top) {
    return false;
  }
  top.current.close();
  return true;
}

/**
 * TASK-0051 part 2: Android users expect Back to close the sheet on top (Material: "Back dismisses the bottom sheet"),
 * not to leave the screen under it. Sheets opened by a tap (Add allergy, Start visit, Send to…, Discard?) change no
 * URL, so the Back that closes them is a popstate to the entry below. While one is open, that popstate is undone
 * (single-spa: `before-routing-event` + `cancelNavigation`, the BUG-0068 way; without single-spa: a capture-phase
 * popstate listener) and the top sheet's `onClose` runs instead, exactly like its X, Escape or the native bridge. A
 * sheet holding typed text asks in its `onClose` ("Discard …?"), so nothing typed is lost. Sheets opened by the URL
 * (`summary?open=…`) do not register: Back drops the query and that closes them.
 * Not taken: in-app navigation (single-spa marks it), a Back to the same URL, leaving on purpose (`markLeaving`).
 */
export function registerBackClose(close: () => void, order = nextOverlayOrder()): { update: (close: () => void) => void; remove: () => void } {
  putFloor();
  const entry = { current: { close, idx: historyIdx(window.history.state), href: window.location.href }, order };
  // top-most last; a later registration with a lower order (an outer sheet whose effect ran after its child's) goes below
  let at = backClosers.length;
  while (at > 0 && backClosers[at - 1].order > order) {
    at -= 1;
  }
  backClosers.splice(at, 0, entry);
  if (!removeBackListener) {
    removeBackListener = installBackListener();
  }
  return {
    update: (c) => {
      entry.current = { ...entry.current, close: c };
    },
    remove: () => {
      const i = backClosers.indexOf(entry);
      if (i >= 0) {
        backClosers.splice(i, 1);
      }
      if (!backClosers.length && removeBackListener && !backBusy) {
        removeBackListener();
        removeBackListener = null;
      }
    },
  };
}

/** between a swallowed Back and the return to the sheet's entry */
let backBusy = false;

function closeTopAfterBack(): void {
  backBusy = false;
  const top = backClosers[backClosers.length - 1];
  if (top) {
    top.current.close();
  } else if (removeBackListener) {
    removeBackListener();
    removeBackListener = null;
  }
}

function installBackListener(): () => void {
  if (underSingleSpa()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onBeforeRouting = (e: Event) => {
      const d = (e as CustomEvent<BeforeRoutingDetail>).detail;
      const orig = d?.originalEvent;
      if (!backClosers.length || ownBack || exiting() || typeof d?.cancelNavigation !== 'function') {
        return;
      }
      if (!orig || orig.type !== 'popstate' || orig.singleSpa || pathOf(d.oldUrl) === pathOf(d.newUrl)) {
        return;
      }
      if (backBusy) {
        d.cancelNavigation(true);
        return;
      }
      backBusy = true;
      undoPopstate(d, backClosers[backClosers.length - 1].current.idx, (t) => (timer = t), closeTopAfterBack);
    };
    window.addEventListener('single-spa:before-routing-event', onBeforeRouting);
    return () => {
      window.removeEventListener('single-spa:before-routing-event', onBeforeRouting);
      if (timer) {
        clearTimeout(timer);
      }
    };
  }
  const onPopState = (e: PopStateEvent) => {
    if (backBusy) {
      // our own history.go() back to the sheet's entry: nobody else may see it
      e.stopImmediatePropagation();
      closeTopAfterBack();
      return;
    }
    if (!backClosers.length || ownBack || exiting()) {
      return;
    }
    const top = backClosers[backClosers.length - 1].current;
    const idx = historyIdx(e.state);
    const delta = top.idx !== undefined && idx !== undefined ? idx - top.idx : -1;
    if (delta === 0 || window.location.href === top.href) {
      return;
    }
    e.stopImmediatePropagation();
    backBusy = true;
    window.history.go(-delta);
  };
  window.addEventListener('popstate', onPopState, true);
  return () => window.removeEventListener('popstate', onPopState, true);
}

/** Tests: forget open sheets. */
export function resetBackClosersForTests(): void {
  backClosers.length = 0;
  backBusy = false;
  removeBackListener?.();
  removeBackListener = null;
}

/**
 * TASK-0044 #2: while a form holds unsaved work, a reload / tab close / app-WebView unload asks first (the browser's own
 * "Leave site?" prompt; its wording can't be changed). In-app leaving (back chevron, Cancel) uses the screen's own
 * "Discard …?" sheet. Nothing is stored: the guard only asks.
 *
 * BUG-0068: the system back (gesture, Android back button: Capacitor maps it to `history.back()`, browser Back) is a
 * `popstate`. The app uses `<BrowserRouter>` (not a data router), so react-router's `useBlocker` is not available.
 *
 * - **In the O3 app (single-spa).** single-spa patches `window.addEventListener('popstate')` and calls app listeners
 *   itself, in registration order, after its own routing: react-router sees a popstate before any app listener could
 *   stop it. The supported hook is single-spa's `single-spa:before-routing-event` (single-spa >= 5.9, O3 ships 6.x;
 *   esm-core's `before-page-changed` is a re-broadcast of it). The guard calls `detail.cancelNavigation()` for a real
 *   browser popstate to another path: single-spa puts the form's URL back and calls **no** popstate listener, so
 *   react-router never leaves and the typed work stays mounted. single-spa restores the URL on the entry the browser
 *   moved to; the guard then gives that entry its own URL back (unpatched `History.prototype.replaceState`, no routing
 *   event) and steps back to the form's own entry with `history.go(-delta)` (same path: not cancelled, react-router
 *   re-renders the same route), so the history is exactly as before the Back. Then `onBack` opens the sheet.
 * - **Without single-spa** (jest, a plain page): a capture-phase `popstate` listener stops the event and restores the
 *   position with `history.go(-delta)` (that popstate is swallowed too).
 *
 * Discard (`leave`) turns the guard off and repeats the back, so the user always gets out. No sentinel history entries.
 */
export function useLeaveGuard(dirty: boolean, options: LeaveGuardOptions = {}): LeaveGuard {
  const onBackRef = useRef(options.onBack);
  onBackRef.current = options.onBack;
  /** How far the swallowed back went (e.g. -1), so Discard can repeat it. 0 = no system back pending. */
  const pendingDelta = useRef(0);
  /** Set by Discard: the guard lets every navigation through from then on. */
  const released = useRef(false);
  const hasOnBack = Boolean(options.onBack);

  useEffect(() => {
    if (!dirty) {
      return;
    }
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // older browsers need a returnValue
      e.returnValue = '';
      return '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (!dirty || !hasOnBack) {
      return;
    }
    released.current = false;
    // the entry this screen lives on; popstate to anywhere else is a leave
    const homeIdx = historyIdx(window.history.state);
    const deltaTo = (state: unknown) => {
      const idx = historyIdx(state);
      return homeIdx !== undefined && idx !== undefined ? idx - homeIdx : -1;
    };

    if (underSingleSpa()) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      /** between a cancel and the return to the form's entry */
      let busy = false;
      const onBeforeRouting = (e: Event) => {
        const d = (e as CustomEvent<BeforeRoutingDetail>).detail;
        const orig = d?.originalEvent;
        // TASK-0051 part 2: a sheet open on top takes the Back (it closes; its own guard asks)
        if (released.current || exiting() || overlayBackOpen() || typeof d?.cancelNavigation !== 'function') {
          return;
        }
        // only a real browser / gesture back or forward; in-app pushes (react-router has already rendered them,
        // single-spa marks their synthetic popstate) and same-path pops (our own return to the form) pass
        if (!orig || orig.type !== 'popstate' || orig.singleSpa || pathOf(d.oldUrl) === pathOf(d.newUrl)) {
          return;
        }
        if (busy) {
          // a second Back while the first is being undone: keep the work, the sheet is coming
          d.cancelNavigation(true);
          return;
        }
        busy = true;
        pendingDelta.current = undoPopstate(d, homeIdx, (t) => (timer = t), () => {
          busy = false;
          onBackRef.current?.();
        });
      };
      window.addEventListener('single-spa:before-routing-event', onBeforeRouting);
      return () => {
        window.removeEventListener('single-spa:before-routing-event', onBeforeRouting);
        if (timer) {
          clearTimeout(timer);
        }
      };
    }

    let restoring = false;
    const onPopState = (e: PopStateEvent) => {
      if (released.current || exiting()) {
        return;
      }
      if (restoring) {
        // our own history.go() back to the form: react-router must not see it either
        restoring = false;
        e.stopImmediatePropagation();
        onBackRef.current?.();
        return;
      }
      const delta = deltaTo(e.state);
      if (delta === 0 || overlayBackOpen()) {
        return;
      }
      e.stopImmediatePropagation();
      pendingDelta.current = delta;
      restoring = true;
      window.history.go(-delta);
    };
    window.addEventListener('popstate', onPopState, true);
    return () => window.removeEventListener('popstate', onPopState, true);
  }, [dirty, hasOnBack]);

  const leave = useCallback((fallback: () => void) => {
    const delta = pendingDelta.current;
    pendingDelta.current = 0;
    released.current = true;
    if (delta !== 0) {
      // a Discard sheet may still be open while this back runs: it must not take the Back
      markLeaving();
      window.history.go(delta);
    } else {
      fallback();
    }
  }, []);

  const stay = useCallback(() => {
    pendingDelta.current = 0;
  }, []);

  return { leave, stay };
}
