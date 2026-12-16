/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { chartParents, closeTopOverlay, seedColdStartBackStack } from '../hooks/useLeaveGuard';

// TASK-0051: the Android hardware back button in the native wrapper. There is no Capacitor wrapper in the repo yet
// (handoff to setup, TASK-0051): when it lands, call `registerNativeBack(App)` once with `App` from `@capacitor/app`.
// Typed by shape, so this module adds no dependency. With a `backButton` listener Capacitor does nothing by itself;
// this decides, in the order Android users expect:
//   1. an open sheet or menu closes first: the top one registered for system Back (TASK-0051 part 2, the same `onClose`
//      the web Back runs), else Escape on the top dialog (URL-opened sheets; every kit overlay closes on it). A sheet
//      with typed text asks first; a "Discard …?" sheet treats it as "Keep editing", so nothing typed is lost;
//   2. otherwise one step back in the history (`history.back()`: a real popstate, so single-spa's routing event fires
//      and the leave guard can cancel it and ask). On a cold start the back stack is built first (sheet -> summary ->
//      patient list), so the first Back goes up, not out;
//   3. only on a screen with nothing behind it (a root screen opened first) the app goes to the background.

/** The part of Capacitor's `App` plugin used here. */
export interface NativeAppLike {
  addListener(event: 'backButton', listener: (ev: { canGoBack?: boolean }) => void): unknown;
  /** Capacitor: `App.minimizeApp()` (Android) keeps the app's state; `exitApp()` closes it. */
  minimizeApp?: () => unknown;
  exitApp?: () => unknown;
}

export type NativeBackResult = 'closed-overlay' | 'back' | 'exit';

function historyIdx(): number | undefined {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : undefined;
}

/** The router basename and the in-app path of the current URL. */
function splitBase(basename: string): { base: string; path: string } {
  const base = basename.replace(/\/+$/, '');
  const { pathname, search, hash } = window.location;
  const inApp = base && pathname.startsWith(base) ? pathname.slice(base.length) || '/' : pathname;
  return { base, path: inApp + search + hash };
}

/** The top-most open modal (sheet, drawer, discard prompt), if any. */
function topOverlay(): HTMLElement | null {
  const open = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  return open.length ? open[open.length - 1] : null;
}

/** One hardware back press. `basename` = the router basename (e.g. `${getOpenmrsSpaBase()}agenticmrs`). */
export function handleNativeBack(app: Pick<NativeAppLike, 'minimizeApp' | 'exitApp'>, basename: string): NativeBackResult {
  if (closeTopOverlay()) {
    return 'closed-overlay';
  }
  const overlay = topOverlay();
  if (overlay) {
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return 'closed-overlay';
  }
  const idx = historyIdx();
  if (idx === undefined || idx <= 0) {
    const { base, path } = splitBase(basename);
    if (chartParents(path.split('#')[0]).length) {
      seedColdStartBackStack(path, base);
    }
  }
  const now = historyIdx();
  if (now !== undefined && now > 0) {
    window.history.back();
    return 'back';
  }
  if (app.minimizeApp) {
    app.minimizeApp();
  } else {
    app.exitApp?.();
  }
  return 'exit';
}

/** Bridge Capacitor's `App` 'backButton' to `handleNativeBack`. Call once at start-up in the native wrapper. */
export function registerNativeBack(app: NativeAppLike, basename: string): void {
  app.addListener('backButton', () => {
    handleNativeBack(app, basename);
  });
}
