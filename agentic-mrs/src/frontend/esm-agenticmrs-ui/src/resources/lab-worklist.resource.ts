/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';
import { useTrackedSWR } from './use-tracked-swr';
import type { LabRange } from './lab-flags';

export type { LabRange } from './lab-flags';

// Laboratory worklist and results entry (TASK-0026 P4; desktop @openmrs/esm-laboratory-app + the tests app's results
// form). Existing REST only, the same calls desktop makes (verified live 2026-12-05):
//   GET  /order?orderTypes=<test>&activatedOnOrAfterDate=…&excludeCanceledAndExpired&excludeDiscontinueOrders
//   POST /order/{uuid}/fulfillerdetails/  {fulfillerStatus: IN_PROGRESS | DECLINED | COMPLETED, fulfillerComment?}
//   POST /encounter/{orderEncounter}      {obs: [...]} — results go on the order's encounter, linked to the order
// The test's fields come from its concept (set members for a panel). Units are the concept's (what the server
// stores). Normal, critical and absolute ranges are the server's: /conceptreferencerange for this patient (the
// knowledgebase labs/reference-ranges.json, synced) or else the concept's own. TASK-0027: the results sheet shows the
// flag while typing from these same ranges (lab-flags.ts); the server still sets the stored interpretation on save,
// and absolute limits are an entry check the server repeats.

export type LabStatus = 'todo' | 'inProgress' | 'done' | 'declined';

export interface LabRequest {
  uuid: string;
  number?: string;
  test: string;
  conceptUuid: string;
  patientUuid: string;
  patientName: string;
  patientId?: string;
  ordered: string;
  urgency?: string;
  orderer?: string;
  instructions?: string;
  status: LabStatus;
  fulfillerComment?: string;
  encounterUuid?: string;
}

interface RestLabOrder {
  uuid: string;
  orderNumber?: string;
  dateActivated: string;
  fulfillerStatus?: string | null;
  fulfillerComment?: string | null;
  urgency?: string;
  instructions?: string | null;
  action?: string;
  voided?: boolean;
  patient?: { uuid: string; display?: string };
  concept?: { uuid: string; display?: string };
  encounter?: { uuid: string } | null;
  orderer?: { display?: string } | null;
}

export const LAB_ORDER_REP =
  'custom:(uuid,orderNumber,dateActivated,fulfillerStatus,fulfillerComment,urgency,instructions,action,voided,patient:(uuid,display),concept:(uuid,display),encounter:(uuid),orderer:(display))';

export function labStatus(fulfillerStatus: string | null | undefined): LabStatus {
  switch (fulfillerStatus) {
    case 'IN_PROGRESS':
      return 'inProgress';
    case 'COMPLETED':
      return 'done';
    case 'DECLINED':
    case 'EXCEPTION':
      return 'declined';
    default:
      return 'todo'; // none yet, RECEIVED, ON_HOLD
  }
}

export function mapLabOrder(o: RestLabOrder): LabRequest {
  // patient display is "10005HN - Solomon Nikolaus": identifier, then name
  const disp = o.patient?.display ?? '';
  const i = disp.indexOf(' - ');
  return {
    uuid: o.uuid,
    number: o.orderNumber,
    test: o.concept?.display ?? '',
    conceptUuid: o.concept?.uuid ?? '',
    patientUuid: o.patient?.uuid ?? '',
    patientName: i >= 0 ? disp.slice(i + 3) : disp,
    patientId: i >= 0 ? disp.slice(0, i) : undefined,
    ordered: o.dateActivated,
    urgency: o.urgency,
    orderer: o.orderer?.display?.replace(/^.*? - /, ''),
    instructions: o.instructions ?? undefined,
    status: labStatus(o.fulfillerStatus),
    fulfillerComment: o.fulfillerComment ?? undefined,
    encounterUuid: o.encounter?.uuid,
  };
}

/** STAT first, then oldest first (first come, first served), as a bench works. */
export function sortWorklist(rows: Array<LabRequest>): Array<LabRequest> {
  return [...rows].sort(
    (a, b) => Number(b.urgency === 'STAT') - Number(a.urgency === 'STAT') || a.ordered.localeCompare(b.ordered),
  );
}

/** YYYY-MM-DD `days` before `now` (local). */
export function sinceDate(days: number, now = new Date()): string {
  const d = new Date(now.getTime() - days * 86400000 - now.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 10);
}

export function worklistUrl(testOrderTypeUuid: string, since: string): string {
  return `${restBaseUrl}/order?orderTypes=${testOrderTypeUuid}&activatedOnOrAfterDate=${since}&excludeCanceledAndExpired=true&excludeDiscontinueOrders=true&limit=${PAGE_SIZE}&totalCount=true&v=${LAB_ORDER_REP}`;
}

// SEC[P2|PHI-ACCESS|SEC-0487]: the lab worklist lists every patient's test orders from the last N days to anyone with "Get Orders" (no location / lab-section scoping, no read audit); scope by location or lab and log reads before production
export function useLabWorklist(testOrderTypeUuid: string, days: number, maxPages = 5): PagedResult<Array<LabRequest>> {
  return usePagedSWR<RestLabOrder, Array<LabRequest>>(
    testOrderTypeUuid ? worklistUrl(testOrderTypeUuid, sinceDate(days)) : null,
    'rest',
    maxPages,
    (rows) => sortWorklist(rows.filter((o) => !o.voided && o.action !== 'DISCONTINUE').map(mapLabOrder)),
  );
}

// ---------------- the test's fields ----------------

export type LabFieldKind = 'numeric' | 'coded' | 'text';


export interface LabField {
  uuid: string;
  name: string;
  kind: LabFieldKind;
  units?: string;
  allowDecimal: boolean;
  normal: LabRange;
  /** Critical (panic) limits from the server (TASK-0027: flag while typing). */
  critical: LabRange;
  absolute: LabRange;
  answers: Array<{ uuid: string; display: string }>;
}

export interface LabTestDefinition {
  uuid: string;
  name: string;
  /** A panel (concept set): results are saved as one group with a member per field. */
  panel: boolean;
  fields: Array<LabField>;
}

interface RestConcept {
  uuid: string;
  display?: string;
  set?: boolean;
  datatype?: { display?: string };
  units?: string | null;
  hiNormal?: number | null;
  lowNormal?: number | null;
  hiCritical?: number | null;
  lowCritical?: number | null;
  hiAbsolute?: number | null;
  lowAbsolute?: number | null;
  allowDecimal?: boolean | null;
  answers?: Array<{ uuid: string; display: string }>;
  setMembers?: Array<RestConcept>;
}

const FIELD = 'uuid,display,datatype:(display),units,hiNormal,lowNormal,hiCritical,lowCritical,hiAbsolute,lowAbsolute,allowDecimal,answers:(uuid,display)';
export const LAB_CONCEPT_REP = `custom:(${FIELD},set,setMembers:(${FIELD}))`;

const num = (v: number | null | undefined) => (typeof v === 'number' ? v : undefined);

function toField(c: RestConcept): LabField | null {
  const dt = c.datatype?.display;
  const kind: LabFieldKind | null = dt === 'Numeric' ? 'numeric' : dt === 'Coded' ? 'coded' : dt === 'Text' ? 'text' : null;
  if (!kind) {
    return null;
  }
  return {
    uuid: c.uuid,
    name: c.display ?? '',
    kind,
    units: c.units ?? undefined,
    allowDecimal: c.allowDecimal !== false,
    normal: { low: num(c.lowNormal), high: num(c.hiNormal) },
    critical: { low: num(c.lowCritical), high: num(c.hiCritical) },
    absolute: { low: num(c.lowAbsolute), high: num(c.hiAbsolute) },
    answers: c.answers ?? [],
  };
}

export function mapLabConcept(c: RestConcept): LabTestDefinition {
  const panel = Boolean(c.set && c.setMembers?.length);
  const fields = (panel ? c.setMembers! : [c]).map(toField).filter(Boolean) as Array<LabField>;
  return { uuid: c.uuid, name: c.display ?? '', panel, fields };
}

interface RestRange {
  concept?: string;
  hiNormal?: number | null;
  lowNormal?: number | null;
  hiCritical?: number | null;
  lowCritical?: number | null;
  hiAbsolute?: number | null;
  lowAbsolute?: number | null;
}

/** Patient-specific ranges from the server (knowledgebase-synced) replace the concept's own where present. */
export function applyRanges(def: LabTestDefinition, ranges: Array<RestRange>): LabTestDefinition {
  return {
    ...def,
    fields: def.fields.map((f) => {
      const r = ranges.find((x) => x.concept === f.uuid);
      return r
        ? {
            ...f,
            normal: { low: num(r.lowNormal), high: num(r.hiNormal) },
            critical: { low: num(r.lowCritical), high: num(r.hiCritical) },
            absolute: { low: num(r.lowAbsolute), high: num(r.hiAbsolute) },
          }
        : f;
    }),
  };
}

/** The ordered test's fields with this patient's ranges. Loaded only while the results sheet is open. */
export function useLabTestDefinition(conceptUuid: string | undefined, patientUuid: string | undefined) {
  const def = useTrackedSWR<RestConcept, LabTestDefinition>(
    conceptUuid ? `${restBaseUrl}/concept/${conceptUuid}?v=${LAB_CONCEPT_REP}` : null,
    mapLabConcept,
  );
  const numeric = (def.data?.fields ?? []).filter((f) => f.kind === 'numeric').map((f) => f.uuid);
  const ranges = useTrackedSWR<{ results?: Array<RestRange> }, Array<RestRange>>(
    patientUuid && numeric.length
      ? `${restBaseUrl}/conceptreferencerange?patient=${patientUuid}&concept=${numeric.join(',')}&v=full`
      : null,
    (raw) => raw?.results ?? [],
  );
  // ranges are a refinement: if they fail, the concept's own ranges are used (the server checks again on save)
  const waiting = numeric.length > 0 && !ranges.data && !ranges.error;
  return {
    data: def.data && !waiting ? applyRanges(def.data, ranges.data ?? []) : undefined,
    error: def.error,
    isLoading: def.isLoading || waiting,
    retry: def.retry,
  };
}

// ---------------- entry checks + payload ----------------

export type LabValues = Record<string, string>;

export type LabFieldProblem = 'notNumber' | 'notWhole' | 'belowAbsolute' | 'aboveAbsolute';

/** Entry checks only (not interpretation): a number where a number is due, within what the server will accept. */
export function fieldProblem(f: LabField, raw: string | undefined): LabFieldProblem | null {
  const v = (raw ?? '').trim();
  if (!v || f.kind !== 'numeric') {
    return null;
  }
  if (!/^-?\d+(\.\d+)?$/.test(v)) {
    return 'notNumber';
  }
  const n = Number(v);
  if (!f.allowDecimal && !Number.isInteger(n)) {
    return 'notWhole';
  }
  if (f.absolute.low !== undefined && n < f.absolute.low) {
    return 'belowAbsolute';
  }
  if (f.absolute.high !== undefined && n > f.absolute.high) {
    return 'aboveAbsolute';
  }
  return null;
}

const filled = (def: LabTestDefinition, values: LabValues) => def.fields.filter((f) => (values[f.uuid] ?? '').trim());

export function labEntryProblems(def: LabTestDefinition, values: LabValues) {
  const problems: Record<string, LabFieldProblem> = {};
  for (const f of def.fields) {
    const p = fieldProblem(f, values[f.uuid]);
    if (p) {
      problems[f.uuid] = p;
    }
  }
  return { problems, empty: filled(def, values).length === 0 };
}

function obsFor(f: LabField, raw: string, orderUuid?: string) {
  const v = raw.trim();
  return {
    concept: { uuid: f.uuid },
    value: f.kind === 'numeric' ? Number(v) : f.kind === 'coded' ? { uuid: v } : v,
    status: 'FINAL',
    ...(orderUuid ? { order: { uuid: orderUuid } } : {}),
  };
}

/**
 * Body for POST /encounter/{orderEncounter}: one obs, or for a panel one group with the filled members.
 * TASK-0030: without an order (a typed outside result) the obs carry no order link.
 */
export function buildLabResultsPayload(def: LabTestDefinition, values: LabValues, orderUuid?: string) {
  const members = filled(def, values).map((f) => obsFor(f, values[f.uuid], orderUuid));
  if (!def.panel) {
    return { obs: members };
  }
  return { obs: [{ concept: { uuid: def.uuid }, status: 'FINAL', ...(orderUuid ? { order: { uuid: orderUuid } } : {}), groupMembers: members }] };
}

const post = (url: string, body: unknown) =>
  openmrsFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

// SEC[P2|AUTHZ|SEC-0488]: lab start / decline / results entry rely on the server's "Edit Orders" / "Add Observations" privileges only; no lab-technician role check, no second-person verification, no e-signature; results are FINAL at once — review against the lab persona and W-19 before production
export function setLabStatus(orderUuid: string, status: 'IN_PROGRESS' | 'DECLINED' | 'COMPLETED', comment?: string) {
  return post(`${restBaseUrl}/order/${orderUuid}/fulfillerdetails/`, {
    fulfillerStatus: status,
    ...(comment?.trim() ? { fulfillerComment: comment.trim() } : {}),
  });
}

/** Thrown when the results were saved but the request could not be marked done (only the status needs a retry). */
export class LabStatusNotSaved extends Error {
  constructor(public cause: unknown) {
    super('results saved, status not updated');
  }
}

/**
 * Saves the results from the ONE "Save results" tap: the obs on the order's encounter, then the request marked
 * done (same two calls as desktop). A failed second call throws LabStatusNotSaved so the results are not re-sent.
 */
export async function saveLabResults(req: LabRequest, def: LabTestDefinition, values: LabValues) {
  if (!req.encounterUuid) {
    throw new Error('order has no encounter');
  }
  await post(`${restBaseUrl}/encounter/${req.encounterUuid}`, buildLabResultsPayload(def, values, req.uuid));
  try {
    await setLabStatus(req.uuid, 'COMPLETED');
  } catch (e) {
    throw new LabStatusNotSaved(e);
  }
}
