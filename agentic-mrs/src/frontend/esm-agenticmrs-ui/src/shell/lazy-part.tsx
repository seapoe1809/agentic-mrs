/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';

// TASK-0056: a part of the app shell whose code is fetched only when it is first needed (the assistant sheet, the
// drawer's "Add to queue"), so it is not in the chunk every phone screen downloads first. Unlike React.lazy it never
// throws to an error boundary (the shell has none above it): a failed download shows `failed(retry)`, and Try again
// asks again. Once the code is here the part renders at once, every time.

type Loader<P> = () => Promise<{ default: React.ComponentType<P> }>;

export interface LazyPart<P> {
  /** Starts the download (idempotent). Rejects on failure; a later call tries again. */
  preload: () => Promise<React.ComponentType<P>>;
  /** True once the code has arrived. */
  isLoaded: () => boolean;
  Part: (p: { props: P; loading: React.ReactNode; failed: (retry: () => void) => React.ReactNode }) => React.ReactElement | null;
}

export function lazyPart<P extends object>(load: Loader<P>): LazyPart<P> {
  let loaded: React.ComponentType<P> | null = null;
  let pending: Promise<React.ComponentType<P>> | null = null;

  const preload = () => {
    if (loaded) {
      return Promise.resolve(loaded);
    }
    if (!pending) {
      pending = load().then(
        (m) => {
          loaded = m.default;
          return m.default;
        },
        (e) => {
          pending = null;
          throw e;
        },
      );
    }
    return pending;
  };

  function Part({ props, loading, failed }: { props: P; loading: React.ReactNode; failed: (retry: () => void) => React.ReactNode }) {
    const [, setArrived] = useState(0);
    const [error, setError] = useState(false);
    useEffect(() => {
      if (loaded || error) {
        return;
      }
      let live = true;
      preload().then(
        () => live && setArrived((n) => n + 1),
        () => live && setError(true),
      );
      return () => {
        live = false;
      };
    }, [error]);
    if (loaded) {
      const C = loaded;
      return <C {...props} />;
    }
    return <>{error ? failed(() => setError(false)) : loading}</>;
  }

  return { preload, isLoaded: () => Boolean(loaded), Part };
}

/**
 * Fetches a part's code in idle time `afterMs` after this call (online, no Data Saver), so a first tap rarely waits.
 * Returns a cancel function.
 */
export function prefetchPartWhenIdle(part: { preload: () => Promise<unknown>; isLoaded: () => boolean }, afterMs: number): () => void {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { saveData?: boolean } });
  if (part.isLoaded() || nav?.connection?.saveData) {
    return () => undefined;
  }
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  let idle: number | undefined;
  const timer = window.setTimeout(() => {
    if (nav?.onLine === false) {
      return;
    }
    const run = () => void part.preload().catch(() => undefined);
    if (typeof w.requestIdleCallback === 'function') {
      idle = w.requestIdleCallback(run, { timeout: 4000 });
    } else {
      run();
    }
  }, afterMs);
  return () => {
    window.clearTimeout(timer);
    if (idle !== undefined) {
      w.cancelIdleCallback?.(idle);
    }
  };
}
