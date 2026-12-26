/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import { ending, readAt, useCurrentSWR } from './list-currency';
import dayjs from 'dayjs';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { formatAmount } from '../utils/amount';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverErrorCodes, serverMessage } from '../utils/errors';
import { ClientUuidError, saveOnce } from '../utils/client-uuid';
import { type SessionUserLike, userHasPrivileges } from '../assistant/privileges';
import { ackBase } from './results.resource';

// TASK-0074 (cycle 7b, ADR 0018, docs/design/screens/mar.md): `medicine.administer` = record a dose Given / Not given /
// Held against an active drug order. Backend = episodes module 1.7.0 (MarService + MarGuard):
//   GET    /agenticmrs/mar?patient=<uuid>&from=  the patient's due list (BUG-0356: from = now - late_entry_max_hours, to =
//                                                the server's default now +12 h; <= 72 h)
//   GET    /agenticmrs/mar?location=<uuid>&from= the ward list (counts per patient), same period
//   POST   /encounter                            ONE dose = one encounter (type Medication administration) with one obs
//                                                group linked to the order; client uuid (ADR 0014); the server guard
//                                                decides every rule (R1-R15) and writes timing / warnings / label result
//   DELETE /encounter/{uuid}?reason=             Undo (10 min, this phone) and Entered in error (void with a reason)
// An older module (1.6.x) answers 404 for /mar: the whole feature is hidden. `configured: false` = the rules GP is not
// loaded: the list may show, recording is hidden. The phone never decides a rule: it shows the server's answer (copy
// guide §3.13), and pre-fills only what the order says.

/** Encounter type + roles + concepts (Initializer MAR CSV, TASK-0074 "Build: schema"). */
export const MAR = {
  encounterType: '5c0a1f57-0074-4a10-9a01-000000000001',
  roleSecondChecker: '5c0a1f57-0074-4a10-9a05-000000000002',
  group: '3a7d0174-0000-4000-8000-000000000100',
  outcome: '3a7d0174-0000-4000-8000-000000000101',
  reasonNotGiven: '3a7d0174-0000-4000-8000-000000000102',
  doseGiven: '3a7d0174-0000-4000-8000-000000000103',
  routeGiven: '3a7d0174-0000-4000-8000-000000000104',
  site: '3a7d0174-0000-4000-8000-000000000105',
  scheduledTime: '3a7d0174-0000-4000-8000-000000000106',
  timingReason: '3a7d0174-0000-4000-8000-000000000108',
  givenFor: '3a7d0174-0000-4000-8000-000000000109',
  overrideReason: '3a7d0174-0000-4000-8000-000000000112',
  note: '3a7d0174-0000-4000-8000-000000000113',
  allergyOverride: '3a7d0174-0000-4000-8000-000000000114',
  allergyOverrideNote: '3a7d0174-0000-4000-8000-000000000115',
  /** 111: the server's warnings, `;`-joined text (written by the server only). */
  warnings: '3a7d0174-0000-4000-8000-000000000111',
  labelResult: '3a7d0174-0000-4000-8000-000000000116',
  labelExtracted: '3a7d0174-0000-4000-8000-000000000118',
  labelOverride: '3a7d0174-0000-4000-8000-000000000120',
  labelOverrideNote: '3a7d0174-0000-4000-8000-000000000121',
} as const;

const C = '3a7d0174-0000-4000-8000-000000000';
export const OUTCOME_CONCEPT = { given: `${C}011`, not_given: `${C}012`, held: `${C}013` } as const;
export type DoseOutcome = keyof typeof OUTCOME_CONCEPT;

/** Reason sets (coded answers of field 102). "Other" needs the note (113). */
export const NOT_GIVEN_REASONS = [
  { key: 'refused', uuid: `${C}021` },
  { key: 'notOnWard', uuid: `${C}022` },
  { key: 'nilByMouth', uuid: `${C}023` },
  { key: 'unableToTake', uuid: `${C}024` },
  { key: 'notAvailable', uuid: `${C}025` },
  { key: 'noIvAccess', uuid: `${C}026` },
  { key: 'missed', uuid: `${C}027` },
  { key: 'other', uuid: `${C}028` },
] as const;
export const HELD_REASONS = [
  { key: 'obsOutsideLimits', uuid: `${C}031` },
  { key: 'prescriberAsked', uuid: `${C}032` },
  { key: 'waitingForResult', uuid: `${C}033` },
  { key: 'other', uuid: `${C}034` },
] as const;
export const OTHER_REASON_UUIDS: ReadonlyArray<string> = [`${C}028`, `${C}034`];

/** Allergy soft stop (114), owner decision 2026-12-19: one of three; "Other" needs the text (115). */
export const ALLERGY_OVERRIDES = [
  { key: 'receivedBefore', uuid: `${C}051` },
  { key: 'willMonitor', uuid: `${C}052` },
  { key: 'other', uuid: `${C}053` },
] as const;
export type AllergyOverrideKey = (typeof ALLERGY_OVERRIDES)[number]['key'];

/** Label result answers (116, written by the server) and the mismatch override answer (120). */
export const LABEL_RESULT_CONCEPT = { match: `${C}061`, mismatch: `${C}062`, unreadable: `${C}063`, not_done: `${C}064` } as const;
export type LabelResult = keyof typeof LABEL_RESULT_CONCEPT;
export const LABEL_OVERRIDE_CHECKED = `${C}071`;

export const PRIV_ADMINISTER = 'AgenticMRS: Administer Medications';
export const PRIV_CORRECT = 'AgenticMRS: Correct Medication Administration';
/** Undo window on this phone (proposal §4.6, knowledgebase `undo_minutes`). */
export const UNDO_MINUTES = 10;
/** Own records may be marked in error with Administer Medications for this long (server `own_correction_hours`). */
export const OWN_CORRECTION_HOURS = 24;
export const UNDO_REASON = 'Undone by the recorder within 10 minutes';

// ---------------- the due list (GET /agenticmrs/mar) ----------------

export type MarKind = 'SCHEDULED' | 'PRN' | 'ONE_TIME' | 'UNSCHEDULED';
export type SlotStatus = 'overdue' | 'due_now' | 'due_soon' | 'later' | 'given' | 'not_given' | 'held';
export type SecondCheckMode = 'off' | 'ai_label' | 'optional' | 'required_for_high_alert';

export interface MarRef {
  uuid: string;
  display?: string | null;
}
export interface MarRecord {
  uuid: string;
  outcome: DoseOutcome | string;
  actual?: string | null;
  scheduled?: string | null;
  /** The recorder's name as the server stores it. */
  by?: string | null;
  /**
   * BUG-0352 (module 1.7.6, optional): the order this record was saved on, when the due list also returns the records
   * of earlier orders in the renewal chain (uuid or ref). Absent (1.7.5) = the item's own order.
   */
  order?: string | MarRef | null;
  /** BUG-0352 (optional): the server marks a record of an earlier order in the chain. */
  earlierOrder?: boolean | null;
}
export interface MarSlot {
  scheduled: string;
  windowStart?: string | null;
  windowEnd?: string | null;
  status: SlotStatus;
  notRecorded?: boolean;
  record?: MarRecord | null;
  /**
   * BUG-0360 (module 1.7.7, optional): the order this slot belongs to (uuid or ref). The item's own order for its own
   * slots; an earlier order of the renewal chain for a missed slot carried onto the renewed item. Absent (1.7.6) = the
   * item's order.
   */
  order?: string | MarRef | null;
  /** BUG-0360 (optional): a missed slot of an earlier order in the chain, carried onto the renewed order's item. */
  earlierOrder?: boolean | null;
  /**
   * BUG-0361 (module 1.7.8, optional, on every slot): the dose (null = free text), units, route and number of the order
   * this slot belongs to (the earlier order for a carried slot, else the item's own order), so a dose given before a
   * Change dose is shown and sent as that order had it. Absent on a carried slot = the Given sheet cannot save
   * (`useSlotOrderDose`). The phone uses them for carried slots only (own slots: the item's, the same values).
   */
  dose?: number | null;
  doseUnits?: MarRef | null;
  route?: MarRef | null;
  orderNumber?: string | null;
}
export interface MarPrn {
  last?: MarRecord | null;
  givenLast24h?: number;
  maxPer24h?: number | null;
  nextAllowedAt?: string | null;
  limitReached?: boolean;
}
export interface MarItem {
  order: string;
  orderNumber?: string;
  drug?: { uuid: string; display?: string | null; strength?: string | null; dosageForm?: MarRef | null } | null;
  concept?: MarRef | null;
  dose?: number | null;
  doseUnits?: MarRef | null;
  route?: MarRef | null;
  frequency?: MarRef | null;
  asNeeded?: boolean;
  asNeededCondition?: string | null;
  dosingInstructions?: string | null;
  dateActivated?: string | null;
  /** BUG-0352 (optional): the order this one renewed or changed (REVISE). */
  previousOrder?: string | MarRef | null;
  effectiveStartDate?: string | null;
  effectiveStopDate?: string | null;
  kind: MarKind;
  scheduleKey?: string | null;
  intervalHours?: number | null;
  windowMinutes?: number | null;
  timeCritical?: boolean;
  highAlert?: boolean;
  highAlertClasses?: Array<string>;
  allergyMatch?: boolean;
  warnings?: Array<string>;
  prn?: MarPrn | null;
  slots: Array<MarSlot>;
  records: Array<MarRecord>;
}
export interface MarCounts {
  overdue?: number;
  due_now?: number;
  due_soon?: number;
  prn?: number;
  no_set_times?: number;
  later?: number;
  given?: number;
  not_given?: number;
  held?: number;
}
export interface MarPatientDue {
  patient: string;
  configured: boolean;
  from?: string;
  to?: string;
  now?: string;
  secondCheckMode?: SecondCheckMode | string;
  warnings: Array<string>;
  counts: MarCounts;
  results: Array<MarItem>;
}
export interface MarWardRow {
  patient: { uuid: string; display?: string | null; identifier?: string | null };
  counts: MarCounts;
  highAlert?: boolean;
  timeCritical?: boolean;
  warnings?: Array<string>;
}
export interface MarWardDue {
  location: string;
  configured: boolean;
  now?: string;
  results: Array<MarWardRow>;
}

const arr = <T>(v: unknown): Array<T> => (Array.isArray(v) ? (v as Array<T>) : []);

/** Defensive copy of the server answer (missing arrays become empty; nothing invented). */
export function mapPatientDue(raw: unknown): MarPatientDue {
  const r = (raw ?? {}) as Partial<MarPatientDue>;
  return {
    patient: String(r.patient ?? ''),
    configured: r.configured !== false,
    from: r.from,
    to: r.to,
    now: r.now,
    secondCheckMode: r.secondCheckMode ?? 'off',
    warnings: arr<string>(r.warnings),
    counts: (r.counts ?? {}) as MarCounts,
    results: arr<MarItem>(r.results).map((i) => ({
      ...i,
      kind: (['SCHEDULED', 'PRN', 'ONE_TIME', 'UNSCHEDULED'] as const).includes(i.kind) ? i.kind : 'UNSCHEDULED',
      slots: arr<MarSlot>(i.slots),
      records: arr<MarRecord>(i.records),
      warnings: arr<string>(i.warnings),
      highAlertClasses: arr<string>(i.highAlertClasses),
    })),
  };
}

export function mapWardDue(raw: unknown): MarWardDue {
  const r = (raw ?? {}) as Partial<MarWardDue>;
  return {
    location: String(r.location ?? ''),
    configured: r.configured !== false,
    now: r.now,
    results: arr<MarWardRow>(r.results).filter((x) => x?.patient?.uuid),
  };
}

export const marBase = (path: string | undefined) => `${ackBase(path)}/mar`;
export const marPatientUrl = (path: string | undefined, patientUuid: string) => `${marBase(path)}?patient=${encodeURIComponent(patientUuid)}`;
export const marWardUrl = (path: string | undefined, locationUuid: string) => `${marBase(path)}?location=${encodeURIComponent(locationUuid)}`;
/** The longest period the server serves, and how far ahead it reads when the phone sends no `to` (TASK-0074 contract). */
export const MAR_MAX_PERIOD_HOURS = 72;
export const MAR_DEFAULT_AHEAD_HOURS = 12;

/**
 * BUG-0356: how far back the due list and the counts read, so a dose nobody recorded stays in Overdue ("Not recorded")
 * until someone records Given or Not given (proposal §5.3): `late_entry_max_hours` from the knowledgebase (config
 * `mar.lateEntryMaxHours`, written by tools/kb-frontend-config.mjs), the time the server still accepts a late entry.
 * Not loaded (0 / missing / not a number) = the widest the server serves with its 12 h ahead (60 h), so a missed dose
 * is never hidden by a missing setting. Never more than that (the server refuses a period over 72 h).
 */
export function marLookbackHours(configured: unknown): number {
  const most = MAR_MAX_PERIOD_HOURS - MAR_DEFAULT_AHEAD_HOURS;
  const h = typeof configured === 'number' && Number.isFinite(configured) && configured > 0 ? configured : most;
  return Math.min(h, most);
}

/** The due-list URL as sent: `from` = now − lookback (the server's default `to`, now + 12 h). */
export const marFromUrl = (base: string, lookbackHours: number, now: Date) =>
  `${base}&from=${encodeURIComponent(new Date(now.getTime() - lookbackHours * 3600_000).toISOString())}`;

/** Dose history: the longest period the server allows (72 h) ending now. */
export const marHistoryUrl = (path: string | undefined, patientUuid: string, now: Date) =>
  `${marPatientUrl(path, patientUuid)}&from=${encodeURIComponent(new Date(now.getTime() - 72 * 3600_000).toISOString())}&to=${encodeURIComponent(now.toISOString())}`;

// ---------------- one group per screen section, in the proposal's order (§4.2) ----------------

export type DueGroupKey = 'overdue' | 'dueNow' | 'dueSoon' | 'prn' | 'stat' | 'later' | 'recorded';
export const DUE_GROUP_ORDER: ReadonlyArray<DueGroupKey> = ['overdue', 'dueNow', 'dueSoon', 'prn', 'stat', 'later', 'recorded'];

export interface DueEntry {
  key: string;
  item: MarItem;
  /** The dose time this entry records (scheduled / one-time); none for PRN and "no set times". */
  slot?: MarSlot;
  /** Recorded entries: the record. */
  record?: MarRecord;
}

const RECORDED: ReadonlyArray<string> = ['given', 'not_given', 'held'];
const byTime = (a?: string | null, b?: string | null) => (a ?? '').localeCompare(b ?? '');

/**
 * Sort the server's items into the screen groups. Display only: the statuses come from the server.
 * - Overdue / Due now / Due soon / Later: one entry per scheduled slot with that status (one order can be in two).
 * - Due now also holds "no set times" orders (UNSCHEDULED: free-text or unknown frequency; no dose time is sent).
 * - As needed: one entry per PRN order. STAT: one-time orders with no Given yet (whatever the slot status).
 * - Recorded: every record of the period (Given / Not given / Held), newest first.
 */
export function groupDue(due: MarPatientDue | undefined): Record<DueGroupKey, Array<DueEntry>> {
  const g: Record<DueGroupKey, Array<DueEntry>> = { overdue: [], dueNow: [], dueSoon: [], prn: [], stat: [], later: [], recorded: [] };
  // BUG-0352: a record of an earlier order may come on more than one item (1.7.6): listed once, on its own order if there
  const own = new Set<string>();
  for (const item of due?.results ?? []) {
    item.records.filter((r) => !isEarlierOrderRecord(item, r)).forEach((r) => own.add(r.uuid));
  }
  const seen = new Set<string>();
  for (const item of due?.results ?? []) {
    for (const record of item.records) {
      if (seen.has(record.uuid) || (own.has(record.uuid) && isEarlierOrderRecord(item, record))) {
        continue;
      }
      seen.add(record.uuid);
      g.recorded.push({ key: `rec:${record.uuid}`, item, record });
    }
    if (item.kind === 'PRN') {
      g.prn.push({ key: `prn:${item.order}`, item });
      continue;
    }
    if (item.kind === 'UNSCHEDULED') {
      g.dueNow.push({ key: `nst:${item.order}`, item });
      continue;
    }
    if (item.kind === 'ONE_TIME') {
      if (!item.records.some((r) => r.outcome === 'given')) {
        const slot = item.slots.find((s) => !RECORDED.includes(s.status));
        g.stat.push({ key: `one:${item.order}`, item, ...(slot ? { slot } : {}) });
      }
      continue;
    }
    for (const slot of item.slots) {
      // BUG-0360: a carried slot is keyed by its own order (it can never share a key with the item's own slot)
      const key = `slot:${slotOrder(item, slot)}|${slot.scheduled}`;
      const target: DueGroupKey | undefined =
        slot.status === 'overdue' ? 'overdue' : slot.status === 'due_now' ? 'dueNow' : slot.status === 'due_soon' ? 'dueSoon' : slot.status === 'later' ? 'later' : undefined;
      if (target) {
        g[target].push({ key, item, slot });
      }
    }
  }
  for (const k of ['overdue', 'dueNow', 'dueSoon', 'later'] as const) {
    // timed doses first (by time), then "no set times"
    g[k].sort((a, b) => Number(!a.slot) - Number(!b.slot) || byTime(a.slot?.scheduled, b.slot?.scheduled) || drugName(a.item).localeCompare(drugName(b.item)));
  }
  g.recorded.sort((a, b) => byTime(b.record?.actual, a.record?.actual));
  return g;
}

// ---------------- BUG-0352: doses on another order of the same medicine ----------------

const refUuid = (v: string | MarRef | null | undefined) => (typeof v === 'string' ? v : (v?.uuid ?? undefined)) || undefined;

/**
 * The record was saved on an earlier order of this item's renewal chain (Renew / Change dose = a new order with
 * previousOrder). Module 1.7.6 may return those records on the renewed item, marked `earlierOrder` or with their own
 * `order`; 1.7.5 sends neither, so nothing is marked.
 */
export function isEarlierOrderRecord(item: MarItem, r: MarRecord | null | undefined): boolean {
  if (!r) {
    return false;
  }
  if (r.earlierOrder === true) {
    return true;
  }
  const o = refUuid(r.order);
  return Boolean(o && item.order && o !== item.order);
}

/**
 * BUG-0360 (module 1.7.7): a missed slot of an earlier order in this item's renewal chain, carried onto the renewed
 * order's due item (`earlierOrder`, or its own `order` differs from the item's). 1.7.6 sends neither: nothing is marked.
 */
export function isEarlierOrderSlot(item: MarItem, slot: MarSlot | null | undefined): boolean {
  if (!slot || item.kind === 'PRN') {
    return false;
  }
  if (slot.earlierOrder === true) {
    return true;
  }
  const o = refUuid(slot.order);
  return Boolean(o && item.order && o !== item.order);
}

/**
 * The order a dose is saved on (obs.order) and a label photo is taken for: the slot's own order when the server names
 * one (BUG-0360, 1.7.7; the server also accepts the renewed order), else the item's order (1.7.6, PRN, no slot).
 */
export function slotOrder(item: MarItem, slot: MarSlot | null | undefined): string {
  return (slot && item.kind !== 'PRN' ? refUuid(slot.order) : undefined) ?? item.order;
}

/** BUG-0361: the dose facts of the order a carried slot belongs to (dose null = a free-text order: the nurse types it). */
export interface SlotOrderDose {
  dose: number | null;
  doseUnits: MarRef | null;
  route: MarRef | null;
  orderNumber?: string | null;
}
export type SlotDoseState =
  /** Not a carried slot: the item's own order (as before). */
  | { state: 'own' }
  /** A carried slot: the earlier order's dose, from the due list (module 1.7.8 and later). */
  | ({ state: 'ready'; from: 'slot' } & SlotOrderDose)
  /**
   * A carried slot whose dose the due list does not name (a module older than 1.7.8; the server has been 1.7.10 since
   * 2026-12-24, so this is a fault): nothing may be sent (never the renewed order's dose).
   */
  | { state: 'missing' };

/**
 * 1.7.8 named the order's dose on the slot: a number, or null for a free-text order (1.7.8 sends `orderNumber` on every
 * slot, so a null dose with it is meant).
 */
export const slotNamesDose = (slot: MarSlot | null | undefined) =>
  Boolean(slot) && ((typeof slot!.dose === 'number' && Number.isFinite(slot!.dose)) || (slot!.dose === null && typeof slot!.orderNumber === 'string' && slot!.orderNumber !== ''));

/** BUG-0361: "1 Tablet" from the slot's own order (1.7.8, a number only); undefined when the slot does not say it. */
export function slotDoseText(slot: MarSlot | null | undefined): string | undefined {
  if (!slot || typeof slot.dose !== 'number' || !Number.isFinite(slot.dose)) {
    return undefined;
  }
  return `${formatNumber(slot.dose)} ${slot.doseUnits?.display ?? ''}`.trim();
}

/**
 * BUG-0361: the dose a Given on this slot is shown and sent with. A carried slot (earlierOrder) belongs to the earlier
 * order, whose dose may differ from the renewed item's (Change dose); the due list names it on the slot (1.7.8+). The
 * 1.7.7 fallback (reading GET /order/{uuid}) was removed on 2026-12-24 (TASK-0074 tap budgets): the server is 1.7.10.
 * A carried slot without its dose = `missing`, and the dose sheet cannot save. `needed` is kept for the call sites
 * (Not given / Held need no dose); nothing is read either way.
 */
export function useSlotOrderDose(item: MarItem | undefined, slot: MarSlot | null | undefined, needed: boolean): SlotDoseState {
  void needed;
  const carried = Boolean(item && slot && isEarlierOrderSlot(item, slot));
  if (!carried || !item) {
    return { state: 'own' };
  }
  if (slotNamesDose(slot)) {
    return { state: 'ready', from: 'slot', dose: typeof slot!.dose === 'number' ? slot!.dose : null, doseUnits: slot!.doseUnits ?? null, route: slot!.route ?? null, orderNumber: slot!.orderNumber ?? null };
  }
  const order = slotOrder(item, slot);
  if (!order || order === item.order) {
    // flagged earlierOrder but no other order named: the item's order is the one it is saved on
    return { state: 'own' };
  }
  return { state: 'missing' };
}

/** BUG-0360: the stored warning on a dose saved on the earlier order for its carried slot. Informational only. */
export const SLOT_OF_RENEWED_ORDER = 'SLOT_OF_RENEWED_ORDER';
/** The saved dose was stored on the earlier order of the chain (BUG-0360). */
export const savedOnEarlierOrder = (warnings: ReadonlyArray<string> | undefined) => (warnings ?? []).includes(SLOT_OF_RENEWED_ORDER);

/** The server's item warning: another active order for the same drug concept (R4, soft). */
export const SAME_DRUG_WARNING = 'SAME_DRUG_OTHER_ORDER';
/** Warnings that say the dose is linked to another order: SAME_DRUG_* or a code naming an earlier / previous order. */
// BUG-0360: SLOT_OF_RENEWED_ORDER is not one of them (the dose was due on the earlier order: no double-dose warning)
export const otherOrderWarning = (warnings: ReadonlyArray<string> | undefined) =>
  (warnings ?? []).some((w) => w !== SLOT_OF_RENEWED_ORDER && (w === SAME_DRUG_WARNING || /^SAME_DRUG/.test(w) || /(EARLIER|PREVIOUS)_ORDER/.test(w)));

export interface OtherOrderDose {
  /** Where it was given: an earlier order of this item's chain, or another active order of the same medicine. */
  where: 'earlier' | 'other';
  record: MarRecord;
  /** The medicine name as that order has it. */
  drug: string;
}

const sameMedicine = (a: MarItem, b: MarItem) => {
  const ca = a.concept?.uuid;
  const da = a.drug?.uuid;
  return Boolean((ca && ca === b.concept?.uuid) || (da && da === b.drug?.uuid));
};
const newer = (a: MarRecord | undefined, b: MarRecord) => (!a || (b.actual ?? '') > (a.actual ?? '') ? b : a);

/**
 * The newest Given of this medicine that is not on this order: a record of an earlier order in the chain (1.7.6), or a
 * record on another order of the same drug concept in this list. Display only: the server decides what may be saved.
 */
export function givenOnOtherOrder(item: MarItem, due: MarPatientDue | undefined): OtherOrderDose | undefined {
  let earlier: MarRecord | undefined;
  for (const r of [...item.records, ...item.slots.map((x) => x.record), item.prn?.last]) {
    if (r && r.outcome === 'given' && r.actual && isEarlierOrderRecord(item, r)) {
      earlier = newer(earlier, r);
    }
  }
  let other: MarRecord | undefined;
  let otherItem: MarItem | undefined;
  for (const o of due?.results ?? []) {
    if (o.order === item.order || !sameMedicine(item, o)) {
      continue;
    }
    for (const r of [...o.records, o.prn?.last]) {
      if (r && r.outcome === 'given' && r.actual && newer(other, r) === r && r !== other) {
        other = r;
        otherItem = o;
      }
    }
  }
  if (earlier && (!other || (earlier.actual ?? '') >= (other.actual ?? ''))) {
    return { where: 'earlier', record: earlier, drug: drugName(item) };
  }
  return other && otherItem ? { where: 'other', record: other, drug: drugName(otherItem) } : undefined;
}

/** Drug + strength as ordered ("Paracetamol 500 mg"); the concept name for a concept-only order. */
export function drugName(item: MarItem): string {
  const d = item.drug?.display?.trim();
  return d || item.concept?.display?.trim() || item.orderNumber || '';
}

/** "1 Tablet · Oral · Every 6 hours" as ordered (free text when there is no structured dose). */
export function doseLine(item: MarItem): string {
  const dose = typeof item.dose === 'number' ? `${formatNumber(item.dose)}${item.doseUnits?.display ? ` ${item.doseUnits.display}` : ''}` : '';
  return [dose, item.route?.display, item.frequency?.display].filter(Boolean).join(' · ') || (item.dosingInstructions ?? '').trim();
}

/**
 * A dose as ordered. BUG-0407: exactly (0.0625, not 0.063), the same rule as the order screens. For showing only: what is
 * sent, compared or saved is always the number itself.
 */
export const formatNumber = (n: number): string => formatAmount(n);

/** The next entry to give after a save (Overdue first, then Due now): the "Next due" button. */
export function nextDue(groups: Record<DueGroupKey, Array<DueEntry>>, except?: string): DueEntry | undefined {
  return [...groups.overdue, ...groups.dueNow, ...groups.stat].find((e) => e.key !== except && e.item.kind !== 'UNSCHEDULED');
}

/**
 * On time / Early / Late for a Given at `at` against the slot's window (server values). Display only: the server works
 * it out again on save and answers timingReasonRequired when a reason is missing.
 */
export function timingOf(slot: MarSlot | undefined, at: Date): 'onTime' | 'early' | 'late' | undefined {
  if (!slot?.scheduled) {
    return undefined;
  }
  const start = slot.windowStart ? Date.parse(slot.windowStart) : NaN;
  const end = slot.windowEnd ? Date.parse(slot.windowEnd) : NaN;
  if (Number.isFinite(start) && at.getTime() < start) {
    return 'early';
  }
  if (Number.isFinite(end) && at.getTime() > end) {
    return 'late';
  }
  return Number.isFinite(start) || Number.isFinite(end) ? 'onTime' : undefined;
}

/** Injectable routes get the site chips (Left arm, …). */
export const isInjectionRoute = (route?: string | null) => /intramusc|subcut|intraderm|intraven|inject|\bi\.?m\.?\b|\bs\.?c\.?\b|\bi\.?v\.?\b/i.test(route ?? '');

// ---------------- availability + the reads ----------------

export type MarAvailability = 'off' | 'checking' | 'available' | 'missing' | 'forbidden' | 'error';

// BUG-0210 lesson: a 404 (module older than 1.7.0) is remembered for the tab session per user, so the chart does not
// ask again on every Medicines open (each 404 prints one console line the app cannot silence).
const MISSING_PREFIX = 'agenticmrs.mar.missing:';
const missingMemory = new Set<string>();
const missingKey = (path: string | undefined, who: string | undefined) => `${MISSING_PREFIX}${path ?? ''}:${who ?? ''}`;
export function marKnownMissing(path: string | undefined, who: string | undefined): boolean {
  const k = missingKey(path, who);
  if (missingMemory.has(k)) {
    return true;
  }
  try {
    return window.sessionStorage?.getItem(k) === '1';
  } catch {
    return false;
  }
}
function rememberMissing(path: string | undefined, who: string | undefined) {
  const k = missingKey(path, who);
  missingMemory.add(k);
  try {
    window.sessionStorage?.setItem(k, '1');
  } catch {
    // storage blocked: memory only
  }
}
/** Tests only. */
export function resetMarMissingCache() {
  missingMemory.clear();
  try {
    Object.keys(window.sessionStorage ?? {})
      .filter((k) => k.startsWith(MISSING_PREFIX))
      .forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // ignore
  }
}

export interface MarRead<T> {
  availability: MarAvailability;
  data: T | undefined;
  error: unknown;
  /** When the list last loaded (shown while offline: "the last list from {time}"). */
  savedAt: Date | undefined;
  retry: () => void;
  /** BUG-0447: which write this list was asked for after (list-currency.ts). */
  readAt?: number;
  behind?: boolean;
}

/** Refresh the due list every minute while it is on screen (statuses move with the clock). */
export const MAR_REFRESH_MS = 60_000;

// When each list last came from the server (memory only). SWR hands a cached list to a screen that mounts later without
// saying how old it is; the time belongs to the answer, not to the screen (SEC-REVIEW-2026-12-22 S1: stale counts).
const loadedAt = new Map<string, number>();

/** BUG-0356: the lookback in hours from the served config (see marLookbackHours). */
export function useMarLookbackHours(): number {
  const config = useConfig<AgenticConfig>();
  return marLookbackHours(config?.mar?.lateEntryMaxHours);
}

function useMarRead<T>(url: string | null, path: string | undefined, who: string | undefined, map: (raw: unknown) => T, enabled: boolean): MarRead<T> {
  const [, setLoads] = useState(0); // render again after a load that brought the same list: its time moved
  const missing = enabled && marKnownMissing(path, who);
  const hours = useMarLookbackHours();
  // the key holds the lookback, not the clock (a new key every render would load again and again); `from` is worked out
  // at each load, so every refresh reads the last `hours` up to now. The Due screen, the summary row and the counts
  // share one key per patient / ward.
  const { data, error, mutate, behind } = useCurrentSWR<T, unknown>(
    enabled && !missing && url ? [url, hours] : null,
    ([u, h]: [string, number]) =>
      openmrsFetch(marFromUrl(u, h, new Date())).then(
        (r) => {
          loadedAt.set(u, Date.now());
          return map(r?.data);
        },
        (e) => {
          if (httpStatus(e) === 404) {
            rememberMissing(path, who);
          }
          throw e;
        },
      ),
    { refreshInterval: MAR_REFRESH_MS, shouldRetryOnError: false, onSuccess: () => setLoads((n) => n + 1) },
  );
  const at = data !== undefined && url ? loadedAt.get(url) : undefined;
  const savedAt = at === undefined ? undefined : new Date(at);
  const retry = useCallback(() => void mutate(), [mutate]);
  const status = httpStatus(error);
  const availability: MarAvailability = !enabled
    ? 'off'
    : missing || status === 404
      ? 'missing'
      : data !== undefined
        ? 'available'
        : status === 403 || status === 401
          ? 'forbidden'
          : error
            ? 'error'
            : 'checking';
  return { availability, data, error, savedAt, retry, readAt: readAt(data), behind };
}

/** The patient's due list. `enabled` = the session may read it (Get Orders + Get Observations) and the chart asks. */
export function useMarPatientDue(path: string | undefined, patientUuid: string, enabled: boolean, who?: string): MarRead<MarPatientDue> {
  return useMarRead(patientUuid ? marPatientUrl(path, patientUuid) : null, path, who, mapPatientDue, enabled && Boolean(patientUuid));
}

/** The ward (or work location) list: patients there with their counts. */
export function useMarWardDue(path: string | undefined, locationUuid: string | undefined, enabled: boolean, who?: string): MarRead<MarWardDue> {
  return useMarRead(locationUuid ? marWardUrl(path, locationUuid) : null, path, who, mapWardDue, enabled && Boolean(locationUuid));
}

/** "N doses due" for a ward row / Tasks row: overdue + due now (+ no set times). */
export const dueNowCount = (c: MarCounts | undefined) => (c?.overdue ?? 0) + (c?.due_now ?? 0);

// ---------------- the save body (TASK-0074 "Save") ----------------

export interface DoseDraft {
  outcome: DoseOutcome;
  item: MarItem;
  slot?: MarSlot;
  /** When the dose was given (or not given / held). */
  at: Date;
  /** 102: Not given / Held reason (coded uuid). */
  reason?: string;
  /** 113. */
  note?: string;
  /** 103: Given only. */
  doseGiven?: number;
  /** 105. */
  site?: string;
  /** 108: Early / Late reason. */
  timingReason?: string;
  /** 109: PRN Given. */
  givenFor?: string;
  /** 112: child without a recent weight (server soft stop), route change. */
  overrideReason?: string;
  /** 114 / 115. */
  allergyOverride?: string;
  allergyOverrideNote?: string;
  /** 118: `{"token": …}` from /v1/med-label only (TASK-0075 signed extraction; never loose fields, never a result). */
  labelCheck?: string;
  /** 120 + 121: "I checked, it's correct" after a mismatch. */
  labelOverride?: boolean;
  /** 121: mismatch override note, unreadable / skipped label reason. */
  labelNote?: string;
}

/** ISO with the phone's offset, as the REST examples ("2026-12-19T08:10:00.000+0530"). */
export const restDateTime = (d: Date | string) => dayjs(d).format('YYYY-MM-DDTHH:mm:ss.SSSZZ');

const clean = (s: string | undefined) => (s ?? '').trim();

/** One POST /encounter body for one dose (contract body; the server adds "Administered by" = you). */
export function buildDoseBody(a: { uuid: string; patientUuid: string; visitUuid: string; locationUuid?: string; draft: DoseDraft }) {
  const d = a.draft;
  const given = d.outcome === 'given';
  const members: Array<{ concept: string; value: string | number }> = [{ concept: MAR.outcome, value: OUTCOME_CONCEPT[d.outcome] }];
  const text = (concept: string, v: string | undefined) => {
    if (clean(v)) {
      members.push({ concept, value: clean(v).slice(0, 1000) });
    }
  };
  // never a scheduled time for as-needed doses; only a slot the server listed
  if (d.slot?.scheduled && d.item.kind !== 'PRN') {
    members.push({ concept: MAR.scheduledTime, value: restDateTime(d.slot.scheduled) });
  }
  if (!given && d.reason) {
    members.push({ concept: MAR.reasonNotGiven, value: d.reason });
  }
  if (given && typeof d.doseGiven === 'number' && Number.isFinite(d.doseGiven)) {
    members.push({ concept: MAR.doseGiven, value: d.doseGiven });
  }
  if (given) {
    text(MAR.site, d.site);
    text(MAR.timingReason, d.timingReason);
    text(MAR.givenFor, d.givenFor);
    text(MAR.overrideReason, d.overrideReason);
    if (d.allergyOverride) {
      members.push({ concept: MAR.allergyOverride, value: d.allergyOverride });
      text(MAR.allergyOverrideNote, d.allergyOverrideNote);
    }
  }
  text(MAR.note, d.note);
  if (clean(d.labelCheck)) {
    members.push({ concept: MAR.labelExtracted, value: clean(d.labelCheck) });
  }
  if (given && d.labelOverride) {
    members.push({ concept: MAR.labelOverride, value: LABEL_OVERRIDE_CHECKED });
  }
  if (given) {
    text(MAR.labelOverrideNote, d.labelNote);
  }
  return {
    uuid: a.uuid,
    patient: a.patientUuid,
    visit: a.visitUuid,
    ...(a.locationUuid ? { location: a.locationUuid } : {}),
    encounterType: MAR.encounterType,
    encounterDatetime: restDateTime(d.at),
    // BUG-0360: a carried slot is saved on its own (earlier) order
    obs: [{ concept: MAR.group, order: slotOrder(d.item, d.slot), groupMembers: members }],
  };
}
export type DoseBody = ReturnType<typeof buildDoseBody>;

// ---------------- save, refusals, void ----------------

/** The encounter as read back: enough to check it is ours and to read the server's label result (116). */
export const DOSE_REP = 'custom:(uuid,voided,patient:(uuid),obs:(uuid,concept:(uuid),groupMembers:(concept:(uuid),value:(uuid))))';

export interface SavedDose {
  uuid: string;
  voided?: boolean;
  patient?: { uuid?: string };
  obs?: Array<{ concept?: { uuid?: string }; groupMembers?: Array<{ concept?: { uuid?: string }; value?: unknown }> }>;
}

/** The server's label result on a saved dose (obs 116), or undefined. */
export function savedLabelResult(rec: SavedDose | undefined): LabelResult | undefined {
  const members = (rec?.obs ?? []).find((o) => o?.concept?.uuid === MAR.group)?.groupMembers ?? [];
  const v = members.find((m) => m?.concept?.uuid === MAR.labelResult)?.value as { uuid?: string } | string | undefined;
  const u = typeof v === 'string' ? v : v?.uuid;
  return (Object.keys(LABEL_RESULT_CONCEPT) as Array<LabelResult>).find((k) => LABEL_RESULT_CONCEPT[k] === u);
}

/** The server's warnings on a saved dose (obs 111, `;`-joined text), or []. */
export function savedWarnings(rec: SavedDose | undefined): Array<string> {
  const members = (rec?.obs ?? []).find((o) => o?.concept?.uuid === MAR.group)?.groupMembers ?? [];
  const v = members.find((m) => m?.concept?.uuid === MAR.warnings)?.value;
  const text = typeof v === 'string' ? v : typeof (v as { display?: unknown })?.display === 'string' ? (v as { display: string }).display : '';
  return text
    .split(';')
    .map((w) => w.trim())
    .filter(Boolean);
}

/**
 * Why the server did not count the label check on a saved dose (stored as "not_done"), or undefined:
 * `context` = LABEL_TOKEN_CONTEXT (the photo was taken for another order or patient, module 1.7.4),
 * `invalid` = LABEL_TOKEN_INVALID (expired, replayed or old token).
 */
export function labelNotCounted(rec: SavedDose | undefined): 'context' | 'invalid' | undefined {
  const w = savedWarnings(rec);
  return w.includes('LABEL_TOKEN_CONTEXT') ? 'context' : w.includes('LABEL_TOKEN_INVALID') ? 'invalid' : undefined;
}

/** The module's refusal codes (`agenticmrs.mar.<code>`), as the screen maps them to fields. */
export type MarCode =
  | 'notConfigured'
  | 'invalid'
  | 'alreadySaved'
  | 'orderNotActive'
  | 'duplicate'
  | 'tooSoon'
  | 'prnLimit'
  | 'notDue'
  | 'timingReasonRequired'
  | 'allergyReasonRequired'
  | 'paediatricWeight'
  | 'doseMismatch'
  | 'routeChange'
  | 'timeOutOfBounds'
  | 'administeredBy'
  | 'secondCheck'
  | 'labelCheckRequired'
  | 'labelMismatch'
  | 'labelUnreadable'
  | 'noEdit'
  | 'reasonRequired';
const PREFIX = 'agenticmrs.mar.';

/**
 * A refusal from the MAR guard: the code and the server's own words (shown as they are). 400, and 500 too: the REST
 * layer has answered a module ValidationException with 500 elsewhere (BUG-0355), and a renewal-chain check (BUG-0352,
 * 1.7.6) may travel the same way. Only a body with an `agenticmrs.mar.` code counts.
 */
export function marRefusal(e: unknown): { code: MarCode; message?: string } | undefined {
  const status = httpStatus(e);
  if (status !== 400 && status !== 500) {
    return undefined;
  }
  const hit = serverErrorCodes(e).find((c) => c.startsWith(PREFIX));
  if (!hit) {
    return undefined;
  }
  // BUG-0352: core's generic "[Invalid Submission]" is not a reason a nurse can act on: no words = the screen's own
  const said = serverMessage(e);
  return { code: hit.slice(PREFIX.length) as MarCode, message: said && !/^\[?\s*Invalid Submission/i.test(said) ? said : undefined };
}

export const verifyDoseUrl = (uuid: string) => `${restBaseUrl}/encounter/${encodeURIComponent(uuid)}?v=${DOSE_REP}`;

/**
 * One dose save (ADR 0014): POST with the client uuid; a lost reply reads the encounter back by that uuid. The guard's
 * own "same uuid saved before" (alreadySaved) is a save too: read it back and say so. Throws the server's refusal
 * (use marRefusal), or a ClientUuidError (not-saved: same uuid on Try again; conflict: new uuid).
 */
export async function saveDose(body: DoseBody, signal?: AbortSignal): Promise<{ outcome: 'saved' | 'already-saved'; record?: SavedDose }> {
  const verify = (u: string) => openmrsFetch<SavedDose>(verifyDoseUrl(u), signal ? { signal } : undefined).then((r) => r.data);
  try {
    const res = await saveOnce<{ data: SavedDose }, SavedDose>({
      uuid: body.uuid,
      post: () =>
        openmrsFetch<SavedDose>(`${restBaseUrl}/encounter?v=${DOSE_REP}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          ...(signal ? { signal } : {}),
        }),
      verify,
      sameRecord: (r) => r?.patient?.uuid === body.patient,
      signal,
    });
    return { outcome: res.outcome, record: res.outcome === 'saved' ? res.response?.data : res.record };
  } catch (e) {
    if (marRefusal(e)?.code === 'alreadySaved') {
      try {
        const rec = await verify(body.uuid);
        if (rec && !rec.voided && rec.patient?.uuid === body.patient) {
          return { outcome: 'already-saved', record: rec };
        }
      } catch {
        // cannot read it back: still unknown, keep the uuid
      }
      throw new ClientUuidError('not-saved', true);
    }
    throw e;
  }
}

export type VoidOutcome = { kind: 'done' } | { kind: 'forbidden' } | { kind: 'refused'; message?: string } | { kind: 'unknown' };

/** Undo / Entered in error: void with a reason (the record stays, struck through). */
export async function voidDose(uuid: string, reason: string): Promise<VoidOutcome> {
  try {
    await ending(uuid, openmrsFetch(`${restBaseUrl}/encounter/${encodeURIComponent(uuid)}?reason=${encodeURIComponent(reason.trim().slice(0, 255))}`, { method: 'DELETE' }));
    return { kind: 'done' };
  } catch (e) {
    const s = httpStatus(e);
    if (s === 403) {
      return { kind: 'forbidden' };
    }
    if (s === 400 || s === 404 || s === 409) {
      return { kind: 'refused', message: marRefusal(e)?.message ?? serverMessage(e) };
    }
    return { kind: 'unknown' };
  }
}

// ---------------- who may correct (display only; the server decides) ----------------

/**
 * Core voidEncounter needs Edit Encounters (+ Edit Observations for the obs, + the bedmanagement handler's Get
 * Admission Locations / Get Beds) and the MAR guard needs Administer Medications (own record within 24 h) or Correct
 * Medication Administration (anyone else's, or older). Unknown privileges = allowed (the server decides).
 */
const VOID_CORE = ['Edit Encounters', 'Edit Observations', 'Get Admission Locations', 'Get Beds'];
export function marCorrectAllowed(user: SessionUserLike | undefined | null, own: boolean): boolean {
  if (!user || !Array.isArray(user.privileges)) {
    return true;
  }
  return userHasPrivileges(user, [...VOID_CORE, PRIV_CORRECT]) || (own && userHasPrivileges(user, [...VOID_CORE, PRIV_ADMINISTER]));
}

// ---------------- doses recorded on this phone (Undo for 10 minutes) ----------------

// Memory only (SEC-0070): which records this phone saved and when, so Undo shows on those rows for 10 minutes.
const mine = new Map<string, number>();
export function rememberMyDose(uuid: string, at = Date.now()) {
  mine.set(uuid, at);
}
export function forgetMyDose(uuid: string) {
  mine.delete(uuid);
}
/** Milliseconds of the Undo window left for a record saved here, or 0. */
export function undoLeftMs(uuid: string, now = Date.now()): number {
  const at = mine.get(uuid);
  return at === undefined ? 0 : Math.max(0, at + UNDO_MINUTES * 60_000 - now);
}
/** Tests only. */
export function resetMyDoses() {
  mine.clear();
}
