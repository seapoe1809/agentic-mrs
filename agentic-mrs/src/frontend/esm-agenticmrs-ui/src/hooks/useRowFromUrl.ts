/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

/** The list `path`, with this row open: for "Open" in a message about it. */
export const rowInList = (path: string, id: string) => `${path}?show=${encodeURIComponent(id)}`;

/**
 * BUG-0480: `/dispensing?show=<uuid>` opens that row, on the tab it is in. A row that was just saved moves to its new tab
 * when the new list answers; the screen goes with it until the user closes the row or chooses a tab.
 */
export function useRowFromUrl<T>(rows: Array<T> | undefined, idOf: (row: T) => string, tabOf: (row: T) => string, show: (row: T) => void) {
  const [params, setParams] = useSearchParams();
  const id = params.get('show') ?? undefined;
  const row = id ? rows?.find((r) => idOf(r) === id) : undefined;
  const now = useRef({ row, show });
  now.current = { row, show };
  const tab = row ? tabOf(row) : undefined;
  useEffect(() => {
    if (now.current.row) {
      now.current.show(now.current.row);
    }
  }, [id, tab]);
  const clear = useCallback(() => {
    if (id) {
      setParams(
        (p) => {
          p.delete('show');
          return p;
        },
        { replace: true },
      );
    }
  }, [id, setParams]);
  return { clear, missing: Boolean(id && rows && !row) };
}
