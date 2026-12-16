/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { flagLevel } from '../components/clinical-value.component';
import {
  type OrderItem,
  type ResultItem,
  useActiveOrders,
  usePatientLabResults,
} from '../resources/chart-lists.resource';
import { type MedicineRow, useMedicineHistory } from '../resources/medicines-history.resource';
import { type VisitNoteRow, useVisitNotes } from '../resources/notes.resource';
import { usePatientVisits } from '../resources/visits-history.resource';
import { newResultsSince } from '../chart/chart-lists.component';

/**
 * TASK-0038 #6: "What changed since the last visit?" answered on the phone from the chart's own lists (no AI call, no
 * write). Window = the same "New" window as Results (start of the previous visit; none: the last 24 hours). Counts only;
 * the links open the lists, where the clinician reads the facts themselves.
 */

/**
 * The question, in the words clinicians use (English + common Hinglish). Chart scope only (the caller checks). Either it
 * names the window ("since the last visit") or it is a short general ask ("what's new?", "any changes?"); a question
 * about one thing ("what changed in her potassium?") goes to the assistant as before.
 */
const SINCE_VISIT =
  /\bsince\s+(?:the\s+|my\s+|her\s+|his\s+|their\s+)?(?:last|previous|prior)\s+(?:visit|time|consult(?:ation)?)\b/i;
const ASK =
  /\b(?:what(?:'?s| is| has)?\s+(?:changed|new|happened|different)|(?:anything|something)\s+new|any\s+(?:changes|updates)|changes|updates|kya\s+(?:badla|naya))\b/i;
const NAMES_A_THING =
  /\b(?:in|with|about|for)\s+(?:the\s+|her\s+|his\s+|their\s+)?(?!him\b|her\b|them\b|this\b|the\s+patient\b|patient\b)[a-z]/i;

export function isWhatChangedQuestion(message: string): boolean {
  const m = (message ?? '').trim().replace(/[?.!]+$/, '');
  if (!m || m.length > 160 || !ASK.test(m)) {
    return false;
  }
  return SINCE_VISIT.test(m) || (m.split(/\s+/).length <= 7 && !NAMES_A_THING.test(m));
}

export interface ChartChanges {
  since: string;
  byVisit: boolean;
  /** undefined = that list did not load (said so, never guessed). */
  results?: { count: number; flagged: number; more: boolean };
  notes?: { count: number };
  orders?: { count: number };
  /**
   * The rows behind the counts (newest first, flagged results first), for the gateway's chart context
   * (chart-context.ts changesForGateway). Same lists, same window; never shown as is.
   */
  rows?: {
    results?: Array<ResultItem>;
    notes?: Array<VisitNoteRow>;
    orders?: Array<{ name: string; activated?: string }>;
  };
}

const NOT_FLAGGED = new Set(['normal', 'none']);

export function summarizeChanges(args: {
  since: string;
  byVisit: boolean;
  results?: Array<ResultItem>;
  resultsHasMore?: boolean;
  criticalCodes: Array<string>;
  notes?: Array<VisitNoteRow>;
  orders?: Array<OrderItem>;
  medicines?: Array<MedicineRow>;
}): ChartChanges {
  const from = new Date(args.since).getTime();
  const after = (iso?: string) => Boolean(iso) && new Date(iso!).getTime() >= from;
  const out: ChartChanges = { since: args.since, byVisit: args.byVisit };
  const rows: NonNullable<ChartChanges['rows']> = {};
  const newest = (a?: string, b?: string) => (b ?? '').localeCompare(a ?? '');
  if (args.results) {
    const fresh = args.results.filter((r) => after(r.effective));
    const isFlagged = (r: ResultItem) => !NOT_FLAGGED.has(flagLevel(r.interpretationCode, args.criticalCodes));
    rows.results = [...fresh].sort(
      (a, b) => Number(isFlagged(b)) - Number(isFlagged(a)) || newest(a.effective, b.effective),
    );
    out.results = {
      count: fresh.length,
      flagged: fresh.filter(isFlagged).length,
      // every loaded result is in the window and the server has more: the count is a floor
      more: Boolean(args.resultsHasMore) && fresh.length === args.results.length,
    };
  }
  if (args.notes) {
    rows.notes = args.notes.filter((n) => after(n.datetime)).sort((a, b) => newest(a.datetime, b.datetime));
    out.notes = { count: rows.notes.length };
  }
  if (args.orders || args.medicines) {
    const byId = new Map<string, { name: string; activated?: string }>();
    for (const o of [...(args.orders ?? []), ...(args.medicines ?? [])]) {
      if (after(o.activated) && !byId.has(o.uuid)) {
        byId.set(o.uuid, { name: o.name, activated: o.activated });
      }
    }
    rows.orders = [...byId.values()].sort((a, b) => newest(a.activated, b.activated));
    out.orders = { count: byId.size };
  }
  out.rows = rows;
  return out;
}

/** Loads the lists while `enabled` (the assistant sheet is open in a chart); undefined until the visits are known. */
export function useChartChanges(patientUuid: string, enabled: boolean): ChartChanges | undefined {
  const config = useConfig<AgenticConfig>();
  const id = enabled ? patientUuid : '';
  const visits = usePatientVisits(id, 5);
  const results = usePatientLabResults(id, config?.results?.pageSize ?? 100);
  const notes = useVisitNotes(id, config?.visitNote ?? ({} as AgenticConfig['visitNote']));
  const orders = useActiveOrders(id, config?.orders?.careSettingUuid ?? '', config?.paging?.listMaxPages);
  const meds = useMedicineHistory(
    id,
    config?.orders?.careSettingUuid ?? '',
    config?.orders?.drugOrderTypeUuid ?? '',
    config?.paging?.listMaxPages,
  );
  return useMemo(() => {
    if (!id || (!visits.data && !visits.error)) {
      return undefined;
    }
    const w = newResultsSince(visits.data);
    return summarizeChanges({
      since: w.since,
      byVisit: w.byVisit,
      results: results.data,
      resultsHasMore: results.hasMore,
      criticalCodes: config?.criticalInterpretationCodes ?? [],
      notes: notes.data,
      orders: orders.data,
      medicines: meds.data,
    });
  }, [
    id,
    visits.data,
    visits.error,
    results.data,
    results.hasMore,
    notes.data,
    orders.data,
    meds.data,
    config?.criticalInterpretationCodes,
  ]);
}
