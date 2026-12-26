/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef } from 'react';

/**
 * BUG-0475: a sheet can be closed while its save has no answer. The answer then belongs to the opening that was closed:
 * it must not write its error into, or close, what the user has opened since. So each opening is its own instance of the
 * sheet (its own busy flag, entries and error), and an old one's `onClose` does nothing.
 *
 * `item` names the record of a sheet that serves many rows. The same record opened again is the same opening: it still
 * says "Saving…" and cannot be sent twice. A sheet without one (Add …) starts empty each time.
 */
export function perOpening<P extends { onClose: () => void }>(
  Sheet: React.ComponentType<P>,
  item: (props: P) => { open: boolean; item?: string },
): React.FC<P> {
  function PerOpening(props: P) {
    const now = item(props);
    const at = useRef({ open: now.open, n: 0, item: now.item });
    const was = at.current;
    if (now.item === undefined && was.open && !now.open && was.item === undefined) {
      was.n += 1; // closed: the next opening is a new one (its reset effects run now, while it is shut)
    } else if (now.item !== undefined && now.item !== was.item) {
      if (was.item !== undefined || !was.open) {
        was.n += 1; // (its record loading while it is open is not another opening)
      }
      was.item = now.item;
    }
    was.open = now.open;
    const mine = was.n;
    const alive = useRef(false);
    useEffect(() => {
      alive.current = true;
      return () => {
        alive.current = false; // the parent mounts it only while it is open
      };
    }, []);
    return (
      <Sheet
        key={mine}
        {...props}
        onClose={() => {
          if (alive.current && at.current.open && at.current.n === mine) {
            props.onClose();
          }
        }}
      />
    );
  }
  PerOpening.displayName = `PerOpening(${Sheet.displayName ?? Sheet.name})`;
  return PerOpening;
}
