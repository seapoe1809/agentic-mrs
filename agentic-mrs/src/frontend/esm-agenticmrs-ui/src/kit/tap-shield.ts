/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

/**
 * BUG-0461: the second tap of a double tap must not reach what a closing (or opening) sheet uncovers: the bottom tabs, a
 * list row, a button of the next sheet. When a sheet or drawer appears or goes away, one empty layer lies over the whole
 * screen for TAP_SHIELD_MS and takes pointer input. It is put there in the same commit, so there is no moment without it.
 *
 * - Pointer only. Focus, keys and the clicks assistive technology sends to an element don't go through hit testing, and
 *   the layer is hidden from the accessibility tree.
 * - It belongs to no component: its own timer takes it away, whatever happens to the sheet or the screen.
 * - A finger that is down when the time is over: its tap would land on whatever is there when it is lifted, so the layer
 *   waits for that, at most HOLD_MAX_MS longer.
 * - The page was busy until the end of the time: a tap made meanwhile is still queued and comes AFTER the timer, so the
 *   layer stays CATCH_UP_MS more, once.
 */
export const TAP_SHIELD_MS = 450;
export const HOLD_MAX_MS = 1000;
/** After the finger is lifted the browser still sends that tap's mouse events and click. */
const SETTLE_MS = 60;
const RECHECK_MS = 25;
/** The timer ran this much too late: the page was busy. Small on purpose: a needless catch-up only costs CATCH_UP_MS. */
const LATE_MS = 4;
const CATCH_UP_MS = 100;
const PROBE_MS = 40;

let layer: HTMLElement | null = null;
let until = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastUp = -Infinity;
let caughtUp = false;
const down = new Set<number>();

// not the wall clock: that can be set back, and the layer would stay
const now = () => performance.now();

const onDown = (e: Event) => down.add((e as PointerEvent).pointerId);
const onUp = (e: Event) => {
  if (down.delete((e as PointerEvent).pointerId)) {
    lastUp = now();
  }
};
// always on: a finger may go down on the sheet just before it closes
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', onDown, { capture: true, passive: true });
  window.addEventListener('pointerup', onUp, { capture: true, passive: true });
  window.addEventListener('pointercancel', onUp, { capture: true, passive: true });
}

const swallow = (e: Event) => {
  e.stopPropagation();
  if (e.cancelable) {
    e.preventDefault(); // also keeps the focus where the sheet put it
  }
};

function makeLayer(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('data-testid', 'tap-shield');
  // above the sheets (9401) and the toasts (9500: "Undo" may appear under the finger)
  Object.assign(el.style, { position: 'fixed', top: '0', right: '0', bottom: '0', left: '0', zIndex: '9600', touchAction: 'none' });
  ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'touchstart', 'touchend'].forEach((n) => el.addEventListener(n, swallow, { passive: false }));
  return el;
}

/** Chromium: a tap that is waiting because the page was busy counts too. */
const tapWaiting = () => {
  const s = (navigator as { scheduling?: { isInputPending?: () => boolean } }).scheduling;
  return Boolean(s?.isInputPending?.());
};

function lower() {
  clearTimeout(timer);
  timer = undefined;
  layer?.remove();
  layer = null;
}

function catchUp() {
  caughtUp = true;
  until = now() + CATCH_UP_MS;
  timer = setTimeout(check, CATCH_UP_MS);
}

/** Shortly before the end: late means that the page was busy until now, and what waited may come after the end. */
function probe() {
  if (now() - (until - PROBE_MS) > LATE_MS) {
    catchUp();
  } else {
    check();
  }
}

function check() {
  const left = until - now();
  // more than a full time left = the clock jumped: that never keeps the layer
  if (left > 0 && left <= TAP_SHIELD_MS) {
    timer = setTimeout(check, left);
    return;
  }
  if (-left > LATE_MS && !caughtUp) {
    catchUp();
    return;
  }
  caughtUp = true;
  const sinceUp = now() - lastUp;
  const busy = down.size > 0 || (sinceUp >= 0 && sinceUp < SETTLE_MS) || tapWaiting();
  if (busy && -left < HOLD_MAX_MS) {
    timer = setTimeout(check, RECHECK_MS);
    return;
  }
  down.clear(); // a lift that was never reported must not count next time
  lower();
}

/** Ignore taps from now for TAP_SHIELD_MS. Called again: from the new moment. */
export function raiseTapShield(): void {
  if (typeof document === 'undefined' || !document.body) {
    return;
  }
  until = now() + TAP_SHIELD_MS;
  caughtUp = false;
  if (!layer?.isConnected) {
    layer = layer ?? makeLayer();
    document.body.appendChild(layer);
  }
  clearTimeout(timer);
  timer = setTimeout(probe, TAP_SHIELD_MS - PROBE_MS);
}
