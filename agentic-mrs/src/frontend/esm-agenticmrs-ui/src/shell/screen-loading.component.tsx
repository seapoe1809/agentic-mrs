/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { lazy } from 'react';
import { useTranslation } from '../utils/i18n';
import { useSlowFlag } from '../hooks/useSlowFlag';
import { Alert } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { SkeletonList } from '../kit/collections.component';

// TASK-0044 #1: screens are code-split. Live 2026-12-15: summary open, connection lost, tap Notes -> the whole app was
// replaced by "An error has occurred" and a toast "Loading CSS chunk 6879 failed (http://…)". Three fixes here:
// (a) a per-screen error boundary with plain words + Try again / Back (no chunk names, no URLs);
// (b) lazy screens that can be loaded again after a failure (React.lazy caches a rejected import for ever);
// (c) chart screens fetched in the background once a chart opens online, so a dropped line mid-visit still works.

type Factory<P> = () => Promise<{ default: React.ComponentType<P> }>;

/** Screens whose code failed to load; Try again re-arms them (never automatically: offline that would loop). */
const failedScreens = new Set<() => void>();

/** Called by Try again: every failed screen gets a fresh lazy loader, so the next render imports its chunk again. */
export function retryFailedScreens() {
  const resets = Array.from(failedScreens);
  failedScreens.clear();
  resets.forEach((r) => r());
}

/**
 * Like React.lazy, but a failed load can be retried: after Try again the next render asks the bundler for the chunk
 * again (React.lazy alone caches the rejection for ever). Webpack/rspack drop a failed chunk from their cache, so a
 * second import() really refetches.
 */
export function lazyScreen<P extends object>(factory: Factory<P>): React.ComponentType<P> {
  let current: React.LazyExoticComponent<React.ComponentType<P>>;
  const make = () => {
    current = lazy(() =>
      factory().catch((e) => {
        failedScreens.add(make);
        throw e;
      }),
    );
  };
  make();
  function Screen(props: P) {
    const C = current as unknown as React.ComponentType<P>;
    return <C {...props} />;
  }
  return Screen;
}

/** A failed dynamic import (JS or CSS chunk), as webpack, rspack and browsers word it. */
export function isChunkLoadError(e: unknown): boolean {
  const err = e as { name?: string; message?: string } | undefined;
  return (
    err?.name === 'ChunkLoadError' ||
    /Loading (?:CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
      err?.message ?? '',
    )
  );
}

// ---------------- background fetch of the chart screens ----------------

const chartFactories: Array<() => Promise<unknown>> = [];
let prefetched = false;

/** Root registers the chart screens' import() calls (no import cycle: the summary never imports root). */
export function registerChartPrefetch(...factories: Array<() => Promise<unknown>>) {
  chartFactories.push(...factories);
}

/**
 * Called when a patient chart opens online: loads the other chart screens' code once per page load, in idle time.
 * Skipped when the phone asks to save data (Data Saver) or is offline. Failures are ignored (the screen loads on tap).
 */
export function prefetchChartScreens(): boolean {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { saveData?: boolean } });
  if (prefetched || !chartFactories.length || nav?.onLine === false || nav?.connection?.saveData) {
    return false;
  }
  prefetched = true;
  const run = () => chartFactories.forEach((f) => void f().catch(() => undefined));
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (typeof w.requestIdleCallback === 'function') {
    w.requestIdleCallback(run, { timeout: 4000 });
  } else {
    setTimeout(run, 1500);
  }
  return true;
}

// BUG-0076: the summary's own chunk, fetched in idle time as soon as a patient row is on screen (Today, Patients,
// search results, queue, tasks), so the tap that opens a chart finds the code already here. On a slow line the chunk,
// not the reads, is what keeps allergies off the screen. index.ts also fetches it once the page is idle; import() is
// deduplicated by the bundler, so this never downloads it twice.
let summaryFactory: (() => Promise<unknown>) | undefined;
let summaryState: 'idle' | 'queued' | 'done' = 'idle';

/** Root registers the summary route's import() (same call as the route: same chunk). */
export function registerSummaryPrefetch(factory: () => Promise<unknown>) {
  summaryFactory = factory;
}

/** Idle-time import() of the summary chunk, once per page load. Skipped offline and with Data Saver; a failure re-arms. */
export function prefetchSummaryChunk(): boolean {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { saveData?: boolean } });
  if (summaryState !== 'idle' || !summaryFactory || nav?.onLine === false || nav?.connection?.saveData) {
    return false;
  }
  summaryState = 'queued';
  const factory = summaryFactory;
  const run = () =>
    void factory().then(
      () => {
        summaryState = 'done';
      },
      () => {
        summaryState = 'idle';
      },
    );
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (typeof w.requestIdleCallback === 'function') {
    w.requestIdleCallback(run, { timeout: 1500 });
  } else {
    setTimeout(run, 200);
  }
  return true;
}

/** Tests only. */
export function resetChartPrefetchForTests() {
  prefetched = false;
  chartFactories.length = 0;
  summaryFactory = undefined;
  summaryState = 'idle';
}

// ---------------- loading + error states ----------------

/** While a screen's code loads: skeleton rows, then (after 4 s) a plain "slow connection" line. */
export function ScreenLoading() {
  const { t } = useTranslation();
  const slow = useSlowFlag(true, 4000);
  return (
    <div style={{ padding: 16, display: 'grid', gap: 12 }} data-testid="screen-loading">
      <SkeletonList rows={4} label={t('screenLoading', 'Loading…')} />
      {slow ? (
        <p role="status" style={{ margin: 0 }}>
          {t('screenLoadingSlow', 'Still loading. The connection is slow.')}
        </p>
      ) : null}
    </div>
  );
}

function ScreenErrorView({ chunk, onRetry }: { chunk: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div style={{ padding: 16 }} data-testid="screen-error">
      <Alert
        level="warning"
        role="alert"
        title={
          chunk
            ? t('screenNotOnPhone', "This screen isn't on this phone yet. Connect to the internet, then tap Try again.")
            : t('screenFailed', 'This screen hit a problem. Tap Try again. If it happens again, go back and tell your clinic admin.')
        }
        actions={
          <>
            <Button variant="moss" onClick={onRetry}>
              {t('tryAgain', 'Try again')}
            </Button>
            <Button variant="ghost" onClick={() => window.history.back()}>
              {t('back', 'Back')}
            </Button>
          </>
        }
      />
    </div>
  );
}

interface BoundaryProps {
  /** A new key (the route path) clears the error: moving to another screen just works. */
  resetKey: string;
  /** BUG-0069: wraps the error message (root: the app shell with title, back, patient banner and tab bar). */
  frame?: (content: React.ReactNode) => React.ReactNode;
  children: React.ReactNode;
}

/** Catches a screen's load or render failure so the rest of the app (tab bar, other screens) keeps working. */
export class ScreenBoundary extends React.Component<BoundaryProps, { error: unknown; key: string; attempt: number }> {
  state = { error: null as unknown, key: this.props.resetKey, attempt: 0 };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: { error: unknown; key: string; attempt: number }) {
    if (props.resetKey !== state.key) {
      retryFailedScreens();
      return { error: null, key: props.resetKey };
    }
    return null;
  }

  componentDidCatch() {
    // shown on screen; nothing else to report (no PHI in logs)
  }

  retry = () => {
    retryFailedScreens();
    this.setState((s) => ({ error: null, attempt: s.attempt + 1 }));
  };

  render() {
    if (this.state.error) {
      const view = <ScreenErrorView chunk={isChunkLoadError(this.state.error)} onRetry={this.retry} />;
      return this.props.frame ? this.props.frame(view) : view;
    }
    return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
  }
}
