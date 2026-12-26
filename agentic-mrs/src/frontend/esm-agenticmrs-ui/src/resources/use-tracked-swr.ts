/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import { fetchClaimingEarly, takeEarly } from './early-fetch';
import { readAt, useCurrentSWR } from './list-currency';

export interface TrackedResult<T> {
  data: T | undefined;
  error: Error | undefined;
  isLoading: boolean;
  /** When this section last loaded from the server (shown as "saved at" while offline). */
  savedAt: Date | undefined;
  retry: () => void;
  /**
   * BUG-0445: this data is older than a write from this phone that can have changed it, and the server has not answered
   * since. Never treat it as complete or current. (A list that would then say "none" has `data` undefined instead.)
   */
  updating?: boolean;
  /** `updating` for longer than a fast save takes: say it on screen (sooner it would only flicker). */
  behind?: boolean;
  /** BUG-0447: which write this list was asked for after (list-currency.ts `readAt`). */
  readAt?: number;
}

/**
 * BUG-0445: an EMPTY list (or null, "no active visit") that is behind a write would claim "none" about something that may just have been added. After
 * the moment a fast save takes, it counts as still loading.
 */
export const emptyAndBehind = (behind: boolean, mapped: unknown) => behind && (mapped === null || (Array.isArray(mapped) && !mapped.length));

/**
 * SWR + openmrsFetch with a "last loaded" timestamp per section, so every section loads (and fails)
 * on its own: a slow medicines call never hides allergies (copy guide 3.3).
 */
// SEC[P3|PHI-AT-REST|SEC-0070]: chart data lives in the in-memory SWR cache only (no IndexedDB/localStorage); any future offline persistence of these responses needs encrypted storage + wipe on sign-out before it ships
export function useTrackedSWR<Raw, T>(url: string | null, map: (raw: Raw) => T): TrackedResult<T> {
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  // TASK-0049: claims a request the summary already started for this URL (early-fetch.ts), else fetches as before
  const { data, error, isLoading, mutate, updating, behind } = useCurrentSWR<{ data: Raw }, Error>(url, fetchClaimingEarly, {
    onSuccess: () => setSavedAt(new Date()),
    shouldRetryOnError: false,
  });
  const retry = useCallback(() => {
    if (url) {
      void takeEarly(url); // BUG-0545: "Try again" asks the server, never takes over a request that was sent before (it may have failed)
    }
    mutate();
  }, [mutate, url]);
  const mapped = data ? map(data.data) : undefined;
  const unknown = emptyAndBehind(behind, mapped);
  return {
    data: unknown ? undefined : mapped,
    error,
    isLoading: Boolean(url) && (isLoading || (unknown && !error)),
    savedAt,
    retry,
    updating,
    behind,
    readAt: readAt(data),
  };
}
