/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { ending } from './list-currency';
import { SECOND_STEP_MS, within } from '../utils/within';
import { saveOnce } from '../utils/client-uuid';
import { ownedBy, verifyObs } from './verify.resource';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { readFresh, saveAndSettle } from '../utils/settle';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';
import { useTrackedSWR } from './use-tracked-swr';
import { usernameFallback } from './user-names.resource';
import { type LabRange, interpretLabValue } from './lab-flags';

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
  /** TASK-0042 #13: "F" / "M" / "O" / "U" from the person record. */
  sex?: string;
  /** TASK-0042 #13: age in years from the person record. */
  age?: number;
}

/** TASK-0042 #13: "F 58" (sex letter + age), or '' when neither is known. */
export function sexAge(r: Pick<LabRequest, 'sex' | 'age'>): string {
  return [r.sex, typeof r.age === 'number' ? String(r.age) : undefined].filter(Boolean).join(' ');
}

/** TASK-0042 #13: does the request match the search words (patient name, ID or order number; any order of words)? */
export function labRequestMatches(r: LabRequest, query: string): boolean {
  const hay = [r.patientName, r.patientId, r.number, r.test].filter(Boolean).join(' ').toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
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
  patient?: { uuid: string; display?: string; person?: { gender?: string | null; age?: number | null } | null };
  concept?: { uuid: string; display?: string };
  encounter?: { uuid: string } | null;
  orderer?: { display?: string } | null;
}

export const LAB_ORDER_REP =
  'custom:(uuid,orderNumber,dateActivated,fulfillerStatus,fulfillerComment,urgency,instructions,action,voided,patient:(uuid,display),concept:(uuid,display),encounter:(uuid),orderer:(display))';

/** TASK-0042 #13: the worklist also reads the patient's sex and age (same call, two more fields). */
export const LAB_WORKLIST_REP = LAB_ORDER_REP.replace('patient:(uuid,display)', 'patient:(uuid,display,person:(gender,age))');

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
    ...(o.patient?.person?.gender ? { sex: o.patient.person.gender } : {}),
    ...(typeof o.patient?.person?.age === 'number' ? { age: o.patient.person.age } : {}),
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
  return `${restBaseUrl}/order?orderTypes=${testOrderTypeUuid}&activatedOnOrAfterDate=${since}&excludeCanceledAndExpired=true&excludeDiscontinueOrders=true&limit=${PAGE_SIZE}&totalCount=true&v=${LAB_WORKLIST_REP}`;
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

function obsFor(f: LabField, raw: string, orderUuid?: string, obsUuid?: (key: string) => string) {
  const v = raw.trim();
  return {
    ...(obsUuid ? { uuid: obsUuid(`obs:${f.uuid}`) } : {}),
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
// TASK-0052 (ADR 0014): `obsUuid` gives one client uuid per entered value (and the panel group), the same on every
// retry. POST /encounter/{uuid} with obs uuids already there answers 200 and keeps one obs (verified live), so a retry
// after a lost reply is a no-op instead of a second set of results.
export function buildLabResultsPayload(def: LabTestDefinition, values: LabValues, orderUuid?: string, obsUuid?: (key: string) => string) {
  const members = filled(def, values).map((f) => obsFor(f, values[f.uuid], orderUuid, obsUuid));
  if (!def.panel) {
    return { obs: members };
  }
  return {
    obs: [
      {
        ...(obsUuid ? { uuid: obsUuid(`group:${def.uuid}`) } : {}),
        concept: { uuid: def.uuid },
        status: 'FINAL',
        ...(orderUuid ? { order: { uuid: orderUuid } } : {}),
        groupMembers: members,
      },
    ],
  };
}

const post = (url: string, body: unknown) =>
  openmrsFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

// SEC[P2|AUTHZ|SEC-0488]: lab start / decline / results entry rely on the server's "Edit Orders" / "Add Observations" privileges only; no lab-technician role check, no second-person verification, no e-signature; results are FINAL at once — review against the lab persona and W-19 before production
export function setLabStatus(orderUuid: string, status: 'IN_PROGRESS' | 'DECLINED' | 'COMPLETED', comment?: string) {
  return ending(orderUuid, saveAndSettle({
    key: `lab-status|${orderUuid}`,
    post: () =>
      post(`${restBaseUrl}/order/${orderUuid}/fulfillerdetails/`, {
        fulfillerStatus: status,
        ...(comment?.trim() ? { fulfillerComment: comment.trim() } : {}),
      }),
    read: () => readFresh<{ fulfillerStatus?: string | null }>(`${restBaseUrl}/order/${orderUuid}?v=custom:(uuid,fulfillerStatus)`),
    done: (o) => o?.fulfillerStatus === status,
  }));
}

// ---------------- critical values at the bench (TASK-0042 #2) ----------------

export interface CriticalEntry {
  uuid: string;
  name: string;
  value: number;
  units?: string;
  flag: 'critical-low' | 'critical-high';
}

/** The typed numeric values that fall in the critical (panic) range, from the same server ranges as the entry flags. */
export function criticalEntries(def: LabTestDefinition, values: LabValues): Array<CriticalEntry> {
  const out: Array<CriticalEntry> = [];
  for (const f of def.fields) {
    const raw = (values[f.uuid] ?? '').trim();
    if (f.kind !== 'numeric' || !/^-?\d+(\.\d+)?$/.test(raw) || fieldProblem(f, raw)) {
      continue;
    }
    const flag = interpretLabValue(Number(raw), f);
    if (flag === 'critical-low' || flag === 'critical-high') {
      out.push({ uuid: f.uuid, name: f.name, value: Number(raw), units: f.units, flag });
    }
  }
  return out;
}

// ---------------- who was told about a critical value (TASK-0046, ADR 0010) ----------------
//
// ONE obs group per notification on the lab order's encounter (obs.order = the lab order, obsDatetime = time told,
// creator = who told): person told (Text), method (Coded), read back (Boolean), note (Text, optional).
//   POST /obs                       {person, encounter, order, concept: group, obsDatetime, groupMembers: [...]}
//   GET  /obs?patient=&concept=group (REST obs search has no `order` parameter: filtered here)
// Obs are not edited: a correction is DELETE /obs/{group}?reason=… (void) and a new POST. Concept uuids come from the
// served config `criticalNotification` (knowledgebase labs/critical-notification.json), never from code.
// Telling is not acknowledging: nothing here calls /agenticmrs/criticalresultack (ADR 0009).

export interface CriticalNotifyMethod {
  id: string;
  uuid: string;
  label: string;
  /** Telephone / in person: read-back is expected (CAP GEN.41330, TJC NPSG.02.03.01). */
  verbal: boolean;
}

export interface CriticalNotificationConfig {
  status: string;
  groupConcept: string;
  personConcept: string;
  methodConcept: string;
  readBackConcept: string;
  noteConcept?: string;
  methods: Array<CriticalNotifyMethod>;
  defaultMethod?: string;
  readBackExpectedForVerbal: boolean;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The served config, or null when it is missing or incomplete (then nothing can be recorded). */
export function normaliseCriticalNotification(raw: unknown): CriticalNotificationConfig | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const c = raw as Record<string, unknown>;
  const methods = (Array.isArray(c.methods) ? c.methods : [])
    .map((m) => m as Record<string, unknown>)
    .filter((m) => str(m?.uuid) && str(m?.label))
    .map((m) => ({ id: str(m.id) ?? str(m.uuid)!, uuid: str(m.uuid)!, label: str(m.label)!, verbal: m.verbal === true }));
  const [groupConcept, personConcept, methodConcept, readBackConcept] = [c.groupConcept, c.personConcept, c.methodConcept, c.readBackConcept].map(str);
  if (!groupConcept || !personConcept || !methodConcept || !readBackConcept || !methods.length) {
    return null;
  }
  return {
    status: str(c.status) ?? 'draft',
    groupConcept,
    personConcept,
    methodConcept,
    readBackConcept,
    noteConcept: str(c.noteConcept),
    methods,
    defaultMethod: str(c.defaultMethod),
    readBackExpectedForVerbal: c.readBackExpectedForVerbal !== false,
  };
}

/** What the lab technician entered on "I told them". */
export interface CriticalNotificationInput {
  person: string;
  methodUuid: string;
  readBack: boolean;
  note?: string;
  /** The time told (the tap). */
  at: Date;
}

/** The person told is free text (covering staff may have no account); the column is TEXT, this keeps it a name. */
export const NOTIFY_PERSON_MAX = 120;
export const NOTIFY_NOTE_MAX = 500;

/** Whole seconds, so a retry can find the same record and a phone clock a few ms ahead is not "in the future". */
export const notifyTime = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000);
const restTime = (d: Date) => d.toISOString().replace('Z', '+0000');

/** Body for POST /obs: the group and its members; each member repeats person, encounter, order and time. */
export function buildCriticalNotificationPayload(
  req: Pick<LabRequest, 'uuid' | 'patientUuid' | 'encounterUuid'>,
  cfg: CriticalNotificationConfig,
  input: CriticalNotificationInput,
  /** TASK-0052: client uuids for the group (key 'group') and each member (key = its concept), kept across retries. */
  obsUuid?: (key: string) => string,
) {
  const base = {
    person: req.patientUuid,
    encounter: req.encounterUuid,
    order: req.uuid,
    obsDatetime: restTime(notifyTime(input.at)),
  };
  const note = input.note?.trim().slice(0, NOTIFY_NOTE_MAX);
  const id = (key: string) => (obsUuid ? { uuid: obsUuid(key) } : {});
  return {
    ...id('group'),
    ...base,
    concept: cfg.groupConcept,
    groupMembers: [
      { ...id(cfg.personConcept), ...base, concept: cfg.personConcept, value: input.person.trim().slice(0, NOTIFY_PERSON_MAX) },
      { ...id(cfg.methodConcept), ...base, concept: cfg.methodConcept, value: input.methodUuid },
      { ...id(cfg.readBackConcept), ...base, concept: cfg.readBackConcept, value: input.readBack },
      ...(note && cfg.noteConcept ? [{ ...id(cfg.noteConcept), ...base, concept: cfg.noteConcept, value: note }] : []),
    ],
  };
}

/**
 * ONE write, on the lab technician's "I told them". The order's COMPLETED status is already set by saving the results;
 * nothing goes into fulfillerComment any more.
 */
export function recordCriticalNotification(req: LabRequest, cfg: CriticalNotificationConfig, input: CriticalNotificationInput, obsUuid?: (key: string) => string) {
  if (!req.encounterUuid) {
    return Promise.reject(new Error('order has no encounter'));
  }
  const body = buildCriticalNotificationPayload(req, cfg, input, obsUuid);
  if (!obsUuid) {
    return post(`${restBaseUrl}/obs`, body);
  }
  // TASK-0052 (ADR 0014): a lost reply is read back by the group's uuid: found for this patient = recorded
  const uuid = obsUuid('group');
  return saveOnce({ uuid, post: () => post(`${restBaseUrl}/obs`, body), verify: verifyObs, sameRecord: ownedBy(req.patientUuid) });
}

/** One stored notification, as shown: "Told Dr X · 10:42 · Telephone · read back". */
export interface CriticalNotice {
  uuid: string;
  orderUuid?: string;
  /** Time told (obsDatetime). */
  at: string;
  /** Who recorded it (the obs creator): the username until the person name is resolved (`byUserUuid`, BUG-0065). */
  by?: string;
  /** The creator's user uuid: `useUserPersonNames` turns it into the person's name. */
  byUserUuid?: string;
  person?: string;
  methodUuid?: string;
  methodLabel?: string;
  verbal?: boolean;
  readBack: boolean;
  note?: string;
}

interface RestNoticeObs {
  uuid: string;
  obsDatetime?: string;
  voided?: boolean;
  order?: { uuid?: string } | null;
  // the server sends `creator: {uuid, display: <username>, person: null}` (person is never expanded inside auditInfo)
  auditInfo?: { creator?: { uuid?: string; display?: string; person?: { display?: string } | null } | null; dateCreated?: string } | null;
  groupMembers?: Array<{ concept?: { uuid?: string } | null; value?: unknown }> | null;
}

export const NOTICE_REP =
  'custom:(uuid,obsDatetime,voided,order:(uuid),auditInfo:(creator:(uuid,display),dateCreated),groupMembers:(concept:(uuid),value))';

export function criticalNoticesUrl(patientUuid: string, cfg: CriticalNotificationConfig) {
  return `${restBaseUrl}/obs?patient=${patientUuid}&concept=${cfg.groupConcept}&limit=100&v=${NOTICE_REP}`;
}

/** The Boolean member comes back as the True/False concept ("True"/"False"), or as a plain boolean. */
function isTrue(v: unknown): boolean {
  if (typeof v === 'boolean') {
    return v;
  }
  if (typeof v === 'string') {
    return /^(true|yes|1)$/i.test(v.trim());
  }
  if (v && typeof v === 'object') {
    const o = v as { uuid?: string; display?: string; name?: { display?: string } };
    return /^(true|yes)$/i.test((o.display ?? o.name?.display ?? '').trim()) || (o.uuid ?? '').startsWith('1065AAAA');
  }
  return false;
}

const textOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' ? ((v as { display?: string }).display ?? undefined) : undefined);

export function mapCriticalNotice(o: RestNoticeObs, cfg: CriticalNotificationConfig): CriticalNotice {
  const member = (concept?: string) => (concept ? o.groupMembers?.find((m) => m.concept?.uuid === concept)?.value : undefined);
  const methodValue = member(cfg.methodConcept) as { uuid?: string; display?: string } | string | undefined;
  const methodUuid = typeof methodValue === 'string' ? methodValue : methodValue?.uuid;
  const method = cfg.methods.find((m) => m.uuid === methodUuid);
  // BUG-0065: REST auditInfo gives only the username; the person's name ("Test Labtech Persona") is resolved from
  // `byUserUuid` by the screen (useUserPersonNames). A person display, if a server ever sends one, is used as is.
  const creator = o.auditInfo?.creator;
  const by = creator?.person?.display?.trim() || usernameFallback(creator?.display);
  const byUserUuid = creator?.uuid;
  const person = textOf(member(cfg.personConcept))?.trim();
  const note = textOf(member(cfg.noteConcept))?.trim();
  return {
    uuid: o.uuid,
    orderUuid: o.order?.uuid,
    at: o.obsDatetime ?? o.auditInfo?.dateCreated ?? '',
    ...(by ? { by } : {}),
    ...(byUserUuid ? { byUserUuid } : {}),
    ...(person ? { person } : {}),
    ...(methodUuid ? { methodUuid } : {}),
    ...(method ? { methodLabel: method.label, verbal: method.verbal } : typeof methodValue === 'object' && methodValue?.display ? { methodLabel: methodValue.display } : {}),
    readBack: isTrue(member(cfg.readBackConcept)),
    ...(note ? { note } : {}),
  };
}

/** Newest first; voided rows are dropped (the REST search already leaves them out). */
export function mapCriticalNotices(raw: { results?: Array<RestNoticeObs> } | undefined, cfg: CriticalNotificationConfig): Array<CriticalNotice> {
  return (raw?.results ?? [])
    .filter((o) => !o.voided)
    .map((o) => mapCriticalNotice(o, cfg))
    .sort((a, b) => restMs(b.at) - restMs(a.at));
}

export type NoticesResult = { data?: Array<CriticalNotice>; error?: Error; isLoading: boolean; retry: () => void };

/** This patient's critical-result notifications (all orders; pick one with `noticesForOrder`). Null patient = no call. */
export function useCriticalNotifications(patientUuid: string | undefined, cfg: CriticalNotificationConfig | null): NoticesResult {
  return useTrackedSWR<{ results?: Array<RestNoticeObs> }, Array<CriticalNotice>>(
    patientUuid && cfg ? criticalNoticesUrl(patientUuid, cfg) : null,
    (raw) => (cfg ? mapCriticalNotices(raw, cfg) : []),
  );
}

export const noticesForOrder = (notices: Array<CriticalNotice> | undefined, orderUuid: string | undefined) =>
  orderUuid ? (notices ?? []).filter((n) => n.orderUuid === orderUuid) : [];

/** "…+0530" (REST) → ms; the server may answer in its own offset, so times are compared as instants, not text. */
const restMs = (iso: string) => Date.parse(iso.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) || 0;

/** A record of this order told at `at` (to the second) is already stored: a retry after a lost reply must not add a second. */
export function alreadyRecorded(notices: Array<CriticalNotice> | undefined, orderUuid: string, at: Date): boolean {
  const want = notifyTime(at).getTime();
  return noticesForOrder(notices, orderUuid).some((n) => Math.abs(restMs(n.at) - want) < 1000);
}

/**
 * Before TASK-0046 the bench wrote "Critical value told to … Read back: …" into the order's fulfillerComment. Those old
 * records stay readable (read-only); they are no longer written.
 */
export const isLegacyCriticalNote = (comment: string | undefined) => Boolean(comment && /^\s*Critical value told to /i.test(comment));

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
export async function saveLabResults(req: LabRequest, def: LabTestDefinition, values: LabValues, obsUuid?: (key: string) => string) {
  if (!req.encounterUuid) {
    throw new Error('order has no encounter');
  }
  await ending(req.uuid, post(`${restBaseUrl}/encounter/${req.encounterUuid}`, buildLabResultsPayload(def, values, req.uuid, obsUuid))); // BUG-0478: not entered twice from the old row
  try {
    await within(setLabStatus(req.uuid, 'COMPLETED'), SECOND_STEP_MS); // BUG-0448: the results are saved already
  } catch (e) {
    throw new LabStatusNotSaved(e);
  }
}
