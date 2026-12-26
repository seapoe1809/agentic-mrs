/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useLayoutEffect, useRef } from 'react';
import { ToastHost } from '../kit/overlays.component';
import styles from './toast-place.scss';

const GAP = 12;

/** Height at the bottom of the screen that a toast must stay above: the open sheet's buttons, else the bar, dock and FAB. */
function bottomTaken(): number {
  const vh = window.innerHeight;
  const vv = window.visualViewport;
  const keyboard = vv ? Math.max(0, vh - vv.height - vv.offsetTop) : 0;
  const sheets = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  const sheet = sheets[sheets.length - 1];
  const inWay: Array<Element | null> = [];
  if (sheet) {
    const last = sheet.lastElementChild;
    inWay.push(sheet.querySelector('[data-sheet-foot]') ?? (sheet.children.length > 2 && last?.querySelector('button') && !last.matches('[data-scroll-body]') ? last : null));
  } else {
    const shell = document.querySelector('[data-amrs-shell-root]');
    inWay.push(...Array.from(shell?.children ?? []).filter((x) => x.tagName !== 'HEADER' && x.tagName !== 'MAIN'));
  }
  const taken = inWay.map((x) => x?.getBoundingClientRect()).filter((r) => r && r.height > 0 && r.top > vh * 0.3 && r.top < vh);
  return Math.max(keyboard, ...taken.map((r) => vh - r!.top), 0);
}

/**
 * BUG-0516: a toast never lies on a text field of the open sheet. It then goes over the sheet, on the dimmed page, or, when
 * the sheet leaves no room there, over the field.
 */
function bottomFor(box: HTMLElement): number {
  const usual = bottomTaken() + GAP;
  const vh = window.innerHeight;
  const height = box.getBoundingClientRect().height;
  const sheets = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  const sheet = sheets[sheets.length - 1];
  if (!sheet || !height) {
    return usual;
  }
  const covered = Array.from(sheet.querySelectorAll('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="file"]), select'))
    .map((x) => x.getBoundingClientRect())
    .filter((r) => r.height > 0 && r.top < vh - usual && r.bottom > vh - usual - height);
  if (!covered.length) {
    return usual;
  }
  const over = vh - sheet.getBoundingClientRect().top + GAP;
  const overField = vh - Math.min(...covered.map((r) => r.top)) + GAP;
  return [over, overField].find((b) => b + height + GAP <= vh) ?? usual;
}

/**
 * BUG-0445 / BUG-0450: toasts sit low, above the buttons. At the top they covered the patient's name in the docked
 * header (or in a sheet's head) for up to 8 seconds. Measured while a toast is shown, as a sheet can open or close.
 */
export default function ToastPlace() {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) {
      return undefined;
    }
    let id: ReturnType<typeof setInterval> | undefined;
    const place = () => el.style.setProperty('--toast-bottom', `${Math.round(bottomFor(el))}px`);
    const check = () => {
      const shown = Boolean(el.firstElementChild?.childElementCount);
      if (shown) {
        place();
        id ??= setInterval(place, 200);
      } else {
        clearInterval(id);
        id = undefined;
      }
    };
    const seen = typeof MutationObserver === 'function' ? new MutationObserver(check) : undefined;
    seen?.observe(el, { childList: true, subtree: true });
    check();
    return () => {
      seen?.disconnect();
      clearInterval(id);
    };
  }, []);
  return (
    <div className={styles.place} ref={box} data-testid="toast-place">
      <ToastHost />
    </div>
  );
}
