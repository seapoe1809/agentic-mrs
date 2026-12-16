/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import useSWR from 'swr';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import type { LabGroup } from './lab-review.resource';
import { isFlagged } from './lab-review.resource';
import { LAB_ORDER_REP, type LabRequest, mapLabOrder } from './lab-worklist.resource';
import { useTrackedSWR } from './use-tracked-swr';

// Results groups (TASK-0030): Chemistry, Hematology, Pathology, Radiology, Microbiology, Other. Which test belongs where
// is the concept dictionary's: members (at any depth up to 4) of the configured concept sets, or the configured concept
// class (config results.groups; sets per TASK-0031). The phone holds no list of tests. Pending = the patient's test
// orders that are not done or declined (same order search as the lab worklist).

export interface ResultGroupConfig {
  id: string;
  label: string;
  conceptSets?: Array<string>;
  conceptClasses?: Array<string>;
}

export interface Membership {
  /** concept uuid -> group ids whose sets contain it */
  bySet: Map<string, Array<string>>;
  /** concept uuid -> concept class name */
  classOf: Map<string, string>;
}

interface RawSetNode {
  uuid: string;
  setMembers?: Array<RawSetNode>;
}

const SET_REP = 'custom:(uuid,setMembers:(uuid,setMembers:(uuid,setMembers:(uuid,setMembers:(uuid)))))';

function collect(node: RawSetNode | undefined, out: Set<string>) {
  for (const m of node?.setMembers ?? []) {
    out.add(m.uuid);
    collect(m, out);
  }
}

/** concept uuid -> group ids, from each group's sets (members of members count). */
export function mapSetMembership(groups: Array<ResultGroupConfig>, sets: Record<string, RawSetNode | undefined>): Map<string, Array<string>> {
  const out = new Map<string, Array<string>>();
  for (const g of groups) {
    for (const s of g.conceptSets ?? []) {
      const members = new Set<string>();
      collect(sets[s], members);
      members.forEach((uuid) => out.set(uuid, [...(out.get(uuid) ?? []), g.id]));
    }
  }
  return out;
}

/** The first configured group that claims the concept (set membership, then class); else "other". */
export function groupOf(conceptUuid: string | undefined, groups: Array<ResultGroupConfig>, m: Membership | undefined): string {
  if (!conceptUuid || !m) {
    return 'other';
  }
  const bySet = m.bySet.get(conceptUuid) ?? [];
  const cls = m.classOf.get(conceptUuid);
  // explicit groups first; the "Other" set only claims what no other group does
  const hit =
    groups.find((g) => g.id !== 'other' && (bySet.includes(g.id) || (cls !== undefined && (g.conceptClasses ?? []).includes(cls)))) ??
    groups.find((g) => g.id === 'other' && bySet.includes(g.id));
  return hit?.id ?? 'other';
}

/**
 * Set members of every configured set, and the concept class of each result concept (one request each; failures
 * leave the results under "Other", never hidden).
 */
export function useResultMembership(groups: Array<ResultGroupConfig>, conceptUuids: Array<string>) {
  const setIds = [...new Set(groups.flatMap((g) => g.conceptSets ?? []))].sort();
  const sets = useSWR(setIds.length ? ['amrs-result-sets', ...setIds] : null, async () => {
    const rows = await Promise.all(
      setIds.map((id) =>
        openmrsFetch<RawSetNode>(`${restBaseUrl}/concept/${id}?v=${SET_REP}`)
          .then((r) => r.data)
          .catch(() => undefined),
      ),
    );
    return Object.fromEntries(setIds.map((id, i) => [id, rows[i]]));
  });
  const wantClass = groups.some((g) => (g.conceptClasses ?? []).length);
  const ids = [...new Set(conceptUuids.filter(Boolean))].sort();
  const classes = useTrackedSWR<{ results?: Array<{ uuid: string; conceptClass?: { display?: string } }> }, Map<string, string>>(
    wantClass && ids.length ? `${restBaseUrl}/concept?references=${ids.join(',')}&v=custom:(uuid,conceptClass:(display))` : null,
    (raw) => new Map((raw?.results ?? []).map((c) => [c.uuid, c.conceptClass?.display ?? ''])),
  );
  const ready = (!setIds.length || sets.data !== undefined || sets.error) && (!wantClass || !ids.length || classes.data || classes.error);
  const data: Membership | undefined = ready
    ? { bySet: mapSetMembership(groups, sets.data ?? {}), classOf: classes.data ?? new Map() }
    : undefined;
  return { data, isLoading: !ready };
}

export interface ResultSection {
  id: string;
  label: string;
  tests: Array<LabGroup>;
  flagged: number;
  critical: number;
  newest?: string;
}

const isCritical = (g: LabGroup) => g.level.startsWith('critical') || g.earlierCritical;

/**
 * Tests into sections, in config order, "Other" last; empty sections are dropped. Inside a section: critical, then
 * abnormal, then newest first.
 */
export function sectionResults(
  tests: Array<LabGroup>,
  groups: Array<ResultGroupConfig>,
  m: Membership | undefined,
  otherLabel: string,
): Array<ResultSection> {
  const all = groups.some((g) => g.id === 'other') ? groups : [...groups, { id: 'other', label: otherLabel }];
  const rank = (g: LabGroup) => (isCritical(g) ? 0 : isFlagged(g.level) ? 1 : 2);
  return all
    .map((cfg) => {
      const mine = tests
        .filter((x) => groupOf(x.latest.conceptUuid, groups, m) === cfg.id)
        .sort((a, b) => rank(a) - rank(b) || (b.latest.effective ?? '').localeCompare(a.latest.effective ?? ''));
      return {
        id: cfg.id,
        label: cfg.label,
        tests: mine,
        flagged: mine.filter((x) => isFlagged(x.level) || x.earlierCritical).length,
        critical: mine.filter(isCritical).length,
        newest: mine.map((x) => x.latest.effective ?? '').sort().pop() || undefined,
      };
    })
    .filter((s) => s.tests.length);
}

interface RawGroupsSet {
  setMembers?: Array<{ uuid: string; display?: string; names?: Array<{ name?: string; conceptNameType?: string | null }> }>;
}

/**
 * TASK-0031 H9: the "Result groups" set -> one group per member set, headed by its SHORT name, in set order. A member
 * called like the Other label becomes the "Other" group (unmatched results join it).
 */
export function mapGroupsSet(raw: RawGroupsSet | undefined, otherLabel: string): Array<ResultGroupConfig> {
  return (raw?.setMembers ?? []).map((m) => {
    const short = m.names?.find((n) => n.conceptNameType === 'SHORT')?.name;
    const label = short ?? m.display ?? '';
    return { id: label.trim().toLowerCase() === otherLabel.trim().toLowerCase() ? 'other' : m.uuid, label, conceptSets: [m.uuid] };
  });
}

/** Groups from the configured "Result groups" set, else the explicit config list. */
export function useResultGroups(setUuid: string | undefined, fallback: Array<ResultGroupConfig>, otherLabel: string) {
  const res = useTrackedSWR<RawGroupsSet, Array<ResultGroupConfig>>(
    setUuid ? `${restBaseUrl}/concept/${setUuid}?v=custom:(setMembers:(uuid,display,names:(name,conceptNameType)))` : null,
    (raw) => mapGroupsSet(raw, otherLabel),
  );
  if (!setUuid) {
    return fallback;
  }
  // until (or unless) the set loads, everything is under "Other": results are never hidden
  return res.data?.length ? res.data : fallback;
}

export const criticalTests = (tests: Array<LabGroup>) => tests.filter(isCritical);

// ---------------- pending (ordered, no result yet) ----------------

export function pendingLabUrl(patientUuid: string, testOrderTypeUuid: string) {
  return `${restBaseUrl}/order?patient=${patientUuid}&orderTypes=${testOrderTypeUuid}&excludeCanceledAndExpired=true&excludeDiscontinueOrders=true&limit=100&v=${LAB_ORDER_REP}`;
}

interface RawOrder {
  voided?: boolean;
  action?: string;
  dateStopped?: string | null;
}

/** The patient's test orders still waiting for a result (not done, not declined), newest first. */
export function usePendingLabOrders(patientUuid: string, testOrderTypeUuid: string | undefined) {
  return useTrackedSWR<{ results?: Array<RawOrder & Parameters<typeof mapLabOrder>[0]> }, Array<LabRequest>>(
    patientUuid && testOrderTypeUuid ? pendingLabUrl(patientUuid, testOrderTypeUuid) : null,
    (raw) =>
      (raw?.results ?? [])
        .filter((o) => !o.voided && o.action !== 'DISCONTINUE' && !o.dateStopped)
        .map(mapLabOrder)
        .filter((r) => r.status === 'todo' || r.status === 'inProgress')
        .sort((a, b) => b.ordered.localeCompare(a.ordered)),
  );
}

// ---------------- a typed result without an order ----------------

/**
 * TASK-0034: the report date of an outside result. `YYYY-MM-DD` from the date field. Problems: empty, in the future, or
 * before the patient's birth date. Undefined = fine.
 */
export function reportDateProblem(date: string, birthDate: string | undefined, now = new Date()): 'empty' | 'future' | 'beforeBirth' | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return 'empty';
  }
  const today = localDay(now);
  if (date > today) {
    return 'future';
  }
  if (birthDate && date < birthDate.slice(0, 10)) {
    return 'beforeBirth';
  }
  return undefined;
}

/** YYYY-MM-DD of a local date. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Encounter/obs date-time for a report date: undefined for today (the server stamps "now", as before); an earlier day
 * = 12:00 local time that day (no time is known; noon keeps the day the same in every time zone of the clinic).
 */
export function reportDateTime(date: string | undefined, now = new Date()): string | undefined {
  if (!date || date >= localDay(now)) {
    return undefined;
  }
  const [y, m, d] = date.split('-').map(Number);
  const local = new Date(y, m - 1, d, 12, 0, 0, 0);
  const off = -local.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  return `${date}T12:00:00.000${sign}${hh}${mm}`;
}

/**
 * Body for a typed result that has no order (an outside report): ONE encounter (config results.encounterTypeUuid,
 * "Lab Results") with the result obs, in the active visit when there is one. Panels are one group obs.
 * TASK-0034: a backdated report (`encounterDatetime` set) is the date of the report itself: the encounter and every obs
 * carry it, and it is NOT put in today's visit (a visit cannot hold an encounter from before it started).
 */
export function buildStandaloneResultEncounter(args: {
  /** TASK-0052: client uuid (ADR 0014). */
  uuid?: string;
  patientUuid: string;
  encounterTypeUuid: string;
  visitUuid?: string;
  locationUuid?: string;
  providerUuid?: string;
  encounterRoleUuid?: string;
  obs: Array<Record<string, unknown>>;
  encounterDatetime?: string;
}) {
  const at = args.encounterDatetime;
  const stamp = (o: Record<string, unknown>): Record<string, unknown> => ({
    ...o,
    obsDatetime: at,
    ...(Array.isArray(o.groupMembers) ? { groupMembers: (o.groupMembers as Array<Record<string, unknown>>).map(stamp) } : {}),
  });
  return {
    ...(args.uuid ? { uuid: args.uuid } : {}),
    patient: args.patientUuid,
    encounterType: args.encounterTypeUuid,
    ...(at ? { encounterDatetime: at } : {}),
    ...(args.visitUuid && !at ? { visit: args.visitUuid } : {}),
    ...(args.locationUuid ? { location: args.locationUuid } : {}),
    ...(args.providerUuid && args.encounterRoleUuid
      ? { encounterProviders: [{ provider: args.providerUuid, encounterRole: args.encounterRoleUuid }] }
      : {}),
    obs: at ? args.obs.map(stamp) : args.obs,
  };
}

/** ONE POST /encounter from the "Save results" tap of a typed result without an order. */
// SEC[P2|AUTHZ|SEC-0779]: typed outside lab results are saved FINAL by anyone with "Add Encounters"/"Add Observations" (no lab-role check, no second-person verification, no source document link); review with W-19 before production
export function saveTypedResult(payload: ReturnType<typeof buildStandaloneResultEncounter>) {
  return openmrsFetch(`${restBaseUrl}/encounter`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
}
