/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import useSWR from 'swr';
import { fetchClaimingEarly } from './early-fetch';

export interface TrackedResult<T> {
  data: T | undefined;
  error: Error | undefined;
  isLoading: boolean;
  /** When this section last loaded from the server (shown as "saved at" while offline). */
  savedAt: Date | undefined;
  retry: () => void;
}

/**
 * SWR + openmrsFetch with a "last loaded" timestamp per section, so every section loads (and fails)
 * on its own: a slow medicines call never hides allergies (copy guide 3.3).
 */
// SEC[P3|PHI-AT-REST|SEC-0070]: chart data lives in the in-memory SWR cache only (no IndexedDB/localStorage); any future offline persistence of these responses needs encrypted storage + wipe on sign-out before it ships
export function useTrackedSWR<Raw, T>(url: string | null, map: (raw: Raw) => T): TrackedResult<T> {
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  // TASK-0049: claims a request the summary already started for this URL (early-fetch.ts), else fetches as before
  const { data, error, isLoading, mutate } = useSWR<{ data: Raw }, Error>(url, fetchClaimingEarly, {
    onSuccess: () => setSavedAt(new Date()),
    shouldRetryOnError: false,
  });
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return {
    data: data ? map(data.data) : undefined,
    error,
    isLoading: Boolean(url) && isLoading,
    savedAt,
    retry,
  };
}
