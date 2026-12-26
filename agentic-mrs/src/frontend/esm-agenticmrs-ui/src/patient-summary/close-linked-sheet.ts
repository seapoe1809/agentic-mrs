/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { markLeaving, previousEntry, samePath } from '../hooks/useLeaveGuard';

/**
 * TASK-0051: closing a sheet opened by `summary?open=…` (visit / discharge summary, admit). Opened on top of the plain
 * summary (menu, chip, or the cold-start back stack), it closes with one step back, so its entry is gone and the next
 * Back leaves the summary (a replace left two summary entries: Back then seemed to do nothing). Opened any other way
 * (a link from another screen), the query is dropped in place. Its own module (BUG-0100) so the real-router tests use
 * the same code as the summary.
 */
export function useCloseLinkedSheet(): () => void {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  // BUG-0450: a save can close its sheet after the user has left the summary (or closed it): then there is no step to take
  const now = useRef({ alive: false, search });
  now.current.search = search;
  useEffect(() => {
    const at = now.current;
    at.alive = true;
    return () => {
      at.alive = false;
    };
  }, []);
  const [, setSearch] = useSearchParams();
  return () => {
    if (!now.current.alive || !/[?&]open=/.test(now.current.search)) {
      return;
    }
    const below = previousEntry();
    if (below && samePath(below, pathname) && !/[?&]open=/.test(below)) {
      // our own step back: a sheet still open on top (a Discard prompt) must not take it as the system Back
      markLeaving();
      navigate(-1);
      return;
    }
    setSearch(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('open');
        return next;
      },
      { replace: true },
    );
  };
}
