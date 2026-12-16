/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0042 #7 / #16: sheets opened by `summary?open=…` (patient menu "Admit to ward…", assistant targets, chips).
// BUG-0094: their code chunks are started as soon as the route is known (the loading shell while the summary chunk
// downloads, or the summary's first render), BEFORE the summary's own reads. On HTTP/1.1 a phone keeps 6 requests in
// flight per host; on slow 3G the sheet's chunks used to queue behind ~20 summary reads and the sheet opened ~12.7 s
// after the summary. Each import starts once per page load (the promise is kept); React.lazy uses the same promise.
// Kept small and free of React / UI imports so the loading shell can use it without pulling in the summary.

export type SummaryOpen = 'admit' | 'visit-summary' | 'discharge-summary';
export const SUMMARY_OPEN: ReadonlyArray<SummaryOpen> = ['admit', 'visit-summary', 'discharge-summary'];

/** The `import()` calls (an object so tests can spy on them). The two summary sheets share one chunk. */
export const sheetImports = {
  admit: () => import('../chart/admit-sheet.component'),
  visitSummary: () => import('../chart/visit-summary.component'),
};

const started: { admit?: ReturnType<typeof sheetImports.admit>; visitSummary?: ReturnType<typeof sheetImports.visitSummary> } = {};

export function loadAdmitSheet() {
  started.admit ??= sheetImports.admit();
  return started.admit;
}

export function loadVisitSummarySheet() {
  started.visitSummary ??= sheetImports.visitSummary();
  return started.visitSummary;
}

/** The `?open=` value of a URL search string, when it names a summary sheet. */
export function summaryOpenOf(search: string): SummaryOpen | null {
  const v = new URLSearchParams(search).get('open');
  return v && (SUMMARY_OPEN as ReadonlyArray<string>).includes(v) ? (v as SummaryOpen) : null;
}

/** Starts the code of the sheet `open` names (idempotent). Returns the import promise, or null when nothing to load. */
export function preloadSummarySheet(open: SummaryOpen | null): Promise<unknown> | null {
  if (!open) {
    return null;
  }
  const p: Promise<unknown> = open === 'admit' ? loadAdmitSheet() : loadVisitSummarySheet();
  // a failed chunk is shown by the screen's error boundary when the sheet renders; not an unhandled rejection here
  p.catch(() => undefined);
  return p;
}

/** Tests only: forget the started imports. */
export function resetSheetPreloadForTests() {
  delete started.admit;
  delete started.visitSummary;
}
