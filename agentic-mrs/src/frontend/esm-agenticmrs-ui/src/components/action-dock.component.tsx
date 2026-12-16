/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Skeleton } from '../kit/collections.component';
import styles from './action-dock.scss';

/**
 * BUG-0087: after the dock's buttons change (set, order or labels), taps are ignored for this long, so a tap aimed at
 * the old button never lands on the new one in the same place. The new row also fades in over the same time.
 */
export const DOCK_SETTLE_MS = 500;

/** Stable identity of the dock's action set: the children's keys in order (key = action, last = primary). */
function actionSignature(children: React.ReactNode): string {
  return React.Children.toArray(children)
    .map((c) => (React.isValidElement(c) ? String(c.key) : ''))
    .join('|');
}

/**
 * BUG-0079 (docs/design/patterns/thumb-zone.md): the screen's step-starting actions, docked above the tab bar (AppShell
 * `dock`), so a one-handed user reaches them with the thumb. Up to three buttons in one row, the primary LAST (right,
 * nearest a right thumb; same order as BottomActionBar). Pass it only when there is at least one action: an empty
 * glass pill is never shown.
 * BUG-0086: the outer div is a CSS size container; the row stacks (primary at the bottom) when the dock is under 19em of
 * its own text size, so it stacks at large text however the text was enlarged (no JS measuring).
 * BUG-0087: `loading` = the facts the actions depend on (visit, queue, allergies) have not all answered: a skeleton row of
 * the same height, no buttons, so a label never changes in place after paint. When the action set changes later (data
 * answered, a visit started, allergies recorded), taps are ignored for DOCK_SETTLE_MS and the new row fades in.
 */
export default function ActionDock({
  label,
  loading,
  loadingLabel,
  children,
}: {
  label: string;
  loading?: boolean;
  /** Accessible name of the skeleton row (default: the label). */
  loadingLabel?: string;
  children?: React.ReactNode;
}) {
  const sig = loading ? '\u0000loading' : actionSignature(children);
  const shown = useRef(sig);
  const guardUntil = useRef(0);
  const [settling, setSettling] = useState(false);
  // layout effect: the guard is on before the browser paints the new labels
  useLayoutEffect(() => {
    if (shown.current === sig) {
      return;
    }
    shown.current = sig;
    guardUntil.current = Date.now() + DOCK_SETTLE_MS;
    setSettling(true);
  }, [sig]);
  useEffect(() => {
    if (!settling) {
      return;
    }
    const timer = setTimeout(() => setSettling(false), DOCK_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling, sig]);

  if (loading) {
    return (
      <div className={styles.dock}>
        <div className={styles.row} aria-busy="true" role="status" aria-label={loadingLabel ?? label} data-testid="action-dock-loading">
          <span className={styles.placeholder}>
            <Skeleton width="70%" height={14} />
          </span>
          <span className={styles.placeholder}>
            <Skeleton width="60%" height={14} />
          </span>
        </div>
      </div>
    );
  }
  const ignoreWhileSettling = (e: React.SyntheticEvent) => {
    if (Date.now() < guardUntil.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  return (
    <div className={styles.dock}>
      <div
        className={styles.row}
        role="group"
        aria-label={label}
        data-testid="action-dock"
        data-settling={settling ? 'true' : undefined}
        onClickCapture={ignoreWhileSettling}
      >
        {children}
      </div>
    </div>
  );
}
