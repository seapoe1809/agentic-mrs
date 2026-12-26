/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { readFresh, saveAndSettle } from '../utils/settle';
import { useTrackedSWR } from './use-tracked-swr';
import { endedOnce, patientEnrolmentsUrl } from './programs.resource';
import { saveOnce } from '../utils/client-uuid';
import { ownedBy, verifyEnrolment } from './verify.resource';

// Episodes of care and care plans (TASK-0029 on the TASK-0031 contracts, ADR 0009). Both are core program enrollments
// (FHIR EpisodeOfCare / CarePlan header): the "Episode of care" program and the care plan programs, with program
// attributes for the title, description and goals. Encounter <-> episode links live in the agenticmrs-episodes module
// (H2); when that resource is missing the phone groups by dates only.

export interface PatientChartCfg {
  episodeProgramUuid?: string;
  episodeTitleAttributeTypeUuid?: string;
  episodeEncounterPath?: string;
  carePlanProgramUuids?: Array<string>;
  carePlanDescriptionAttributeTypeUuid?: string;
  carePlanGoalAttributeTypeUuid?: string;
}

export interface Episode {
  uuid: string;
  title?: string;
  /** YYYY-MM-DD */
  start: string;
  end?: string;
  open: boolean;
}

export interface CarePlan {
  uuid: string;
  programUuid: string;
  type: string;
  title?: string;
  description?: string;
  goals: Array<string>;
  start: string;
  end?: string;
  active: boolean;
}

interface RawAttr {
  uuid?: string;
  voided?: boolean;
  attributeType?: { uuid?: string };
  value?: unknown;
}
interface RawEnrollment {
  uuid: string;
  voided?: boolean;
  program?: { uuid?: string; name?: string; display?: string };
  dateEnrolled?: string | null;
  dateCompleted?: string | null;
  attributes?: Array<RawAttr>;
}

// TASK-0042: the same key as Programs (one read per chart open); the rep is the union, defined in programs.resource.ts
export const enrollmentsUrl = patientEnrolmentsUrl;

const day = (s?: string | null) => (s ? s.slice(0, 10) : undefined);
const attrs = (e: RawEnrollment, type?: string) =>
  !type ? [] : (e.attributes ?? []).filter((a) => !a.voided && a.attributeType?.uuid === type && typeof a.value === 'string' && a.value.trim()).map((a) => (a.value as string).trim()); // BUG-0022 / TASK-0034: already decoded once by utils/server-text openmrsFetch

export function mapEpisodes(raw: { results?: Array<RawEnrollment> } | undefined, cfg: PatientChartCfg): Array<Episode> {
  return (raw?.results ?? [])
    .filter((e) => !e.voided && cfg.episodeProgramUuid && e.program?.uuid === cfg.episodeProgramUuid && e.dateEnrolled)
    .map((e) => ({ uuid: e.uuid, title: attrs(e, cfg.episodeTitleAttributeTypeUuid)[0], start: day(e.dateEnrolled)!, end: day(e.dateCompleted), open: !e.dateCompleted }))
    .sort((a, b) => Number(b.open) - Number(a.open) || b.start.localeCompare(a.start));
}

export function mapCarePlans(raw: { results?: Array<RawEnrollment> } | undefined, cfg: PatientChartCfg): Array<CarePlan> {
  const ids = cfg.carePlanProgramUuids ?? [];
  return (raw?.results ?? [])
    .filter((e) => !e.voided && ids.includes(e.program?.uuid ?? '') && e.dateEnrolled)
    .map((e) => ({
      uuid: e.uuid,
      programUuid: e.program!.uuid!,
      type: e.program?.name ?? e.program?.display ?? '',
      title: attrs(e, cfg.episodeTitleAttributeTypeUuid)[0],
      description: attrs(e, cfg.carePlanDescriptionAttributeTypeUuid)[0],
      goals: attrs(e, cfg.carePlanGoalAttributeTypeUuid),
      start: day(e.dateEnrolled)!,
      end: day(e.dateCompleted),
      active: !e.dateCompleted,
    }))
    .sort((a, b) => Number(b.active) - Number(a.active) || b.start.localeCompare(a.start));
}

// SEC[P3|PHI-ACCESS|SEC-0733]: episodes and care plans (titles, descriptions, goals: free text that can name sensitive conditions, e.g. oncology) are shown to everyone who can open the chart; no per-persona or sensitive-program restriction — review with the persona matrix before production
export function useEpisodes(patientUuid: string, cfg: PatientChartCfg) {
  return useTrackedSWR<{ results?: Array<RawEnrollment> }, Array<Episode>>(
    patientUuid && cfg.episodeProgramUuid ? enrollmentsUrl(patientUuid) : null,
    (raw) => mapEpisodes(raw, cfg),
  );
}

export function useCarePlans(patientUuid: string, cfg: PatientChartCfg) {
  return useTrackedSWR<{ results?: Array<RawEnrollment> }, Array<CarePlan>>(
    patientUuid && cfg.carePlanProgramUuids?.length ? enrollmentsUrl(patientUuid) : null,
    (raw) => mapCarePlans(raw, cfg),
  );
}

export interface CarePlanType {
  uuid: string;
  name: string;
}

/** Care plan types = the configured programs, with their names from the server. */
export function useCarePlanTypes(cfg: PatientChartCfg, enabled: boolean) {
  const ids = cfg.carePlanProgramUuids ?? [];
  return useTrackedSWR<{ results?: Array<{ uuid: string; name?: string; display?: string; retired?: boolean }> }, Array<CarePlanType>>(
    enabled && ids.length ? `${restBaseUrl}/program?v=custom:(uuid,name,retired)` : null,
    (raw) =>
      ids
        .map((id) => (raw?.results ?? []).find((p) => p.uuid === id && !p.retired))
        .filter(Boolean)
        .map((p) => ({ uuid: p!.uuid, name: p!.name ?? p!.display ?? '' })),
  );
}

const post = (url: string, body: unknown) => openmrsFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

/** Start an episode (one POST /programenrollment). Called only from the sheet's Start tap. */
export async function startEpisode(args: { patientUuid: string; cfg: PatientChartCfg; date: string; locationUuid?: string; title?: string; uuid?: string }) {
  const title = args.title?.trim();
  const res = await post(`${restBaseUrl}/programenrollment`, {
    ...(args.uuid ? { uuid: args.uuid } : {}), // TASK-0052: client uuid (ADR 0014)
    patient: args.patientUuid,
    program: args.cfg.episodeProgramUuid,
    dateEnrolled: args.date,
    ...(args.locationUuid ? { location: args.locationUuid } : {}),
    ...(title && args.cfg.episodeTitleAttributeTypeUuid ? { attributes: [{ attributeType: args.cfg.episodeTitleAttributeTypeUuid, value: title.slice(0, 255) }] } : {}),
  });
  return res.data as { uuid: string };
}

export const changeEpisodeStart = (uuid: string, date: string) =>
  saveAndSettle({
    key: `enrolment-start|${uuid}`,
    post: () => post(`${restBaseUrl}/programenrollment/${uuid}`, { dateEnrolled: date }),
    read: () => readFresh<{ dateEnrolled?: string }>(`${restBaseUrl}/programenrollment/${uuid}?v=custom:(uuid,dateEnrolled)`),
    done: (e) => e?.dateEnrolled?.slice(0, 10) === date.slice(0, 10),
  });
export const endEnrollment = (uuid: string, date: string) =>
  endedOnce(uuid, () => post(`${restBaseUrl}/programenrollment/${uuid}`, { dateCompleted: date }));

/** Add a care plan (one POST /programenrollment with description + goals). Called only from the Save tap. */
export async function addCarePlan(args: { patientUuid: string; cfg: PatientChartCfg; programUuid: string; date: string; locationUuid?: string; description?: string; goals: Array<string>; uuid?: string }) {
  const attributes = [
    ...(args.description?.trim() && args.cfg.carePlanDescriptionAttributeTypeUuid
      ? [{ attributeType: args.cfg.carePlanDescriptionAttributeTypeUuid, value: args.description.trim() }]
      : []),
    ...(args.cfg.carePlanGoalAttributeTypeUuid
      ? args.goals
          .map((g) => g.trim())
          .filter(Boolean)
          .slice(0, 5)
          .map((g) => ({ attributeType: args.cfg.carePlanGoalAttributeTypeUuid, value: g.slice(0, 255) }))
      : []),
  ];
  const res = await post(`${restBaseUrl}/programenrollment`, {
    ...(args.uuid ? { uuid: args.uuid } : {}), // TASK-0052: client uuid (ADR 0014)
    patient: args.patientUuid,
    program: args.programUuid,
    dateEnrolled: args.date,
    ...(args.locationUuid ? { location: args.locationUuid } : {}),
    ...(attributes.length ? { attributes } : {}),
  });
  return res.data as { uuid: string };
}

// ---------------- re-check right before the write (BUG-0017 / BUG-0018) ----------------
// Core accepts overlapping enrollments (TASK-0031 H1), so a sheet opened before someone else started an episode or a
// plan would write a second one. The phone re-reads the enrollments (fresh GET, not the SWR cache) just before the POST
// and refuses if the picture changed. A server-side guard is being added by the schema agent (BUG-0021); this keeps
// the phone honest until then and gives a clear message either way.

export class EnrollmentConflictError extends Error {
  constructor(public readonly kind: 'episode' | 'carePlan') {
    super(kind === 'episode' ? 'episode-open-elsewhere' : 'care-plan-active');
    this.name = 'EnrollmentConflictError';
  }
}

export const isEnrollmentConflict = (e: unknown): e is EnrollmentConflictError => e instanceof EnrollmentConflictError;

async function fetchEnrollments(patientUuid: string) {
  const res = await openmrsFetch<{ results?: Array<RawEnrollment> }>(enrollmentsUrl(patientUuid));
  return res.data;
}

/**
 * Start an episode only if the open episodes on the server are exactly the ones the user saw: none, or the one being
 * replaced ("End current and start", which then ends it first). Otherwise throw EnrollmentConflictError, nothing written.
 */
export async function startEpisodeChecked(args: { patientUuid: string; cfg: PatientChartCfg; date: string; locationUuid?: string; title?: string; replacing?: Episode; uuid?: string }) {
  const open = mapEpisodes(await fetchEnrollments(args.patientUuid), args.cfg).filter((e) => e.open);
  if (args.uuid && open.some((e) => e.uuid === args.uuid)) {
    // TASK-0052: this Start tap's own episode (an earlier try whose reply was lost) is already open: saved, not a conflict
    return { uuid: args.uuid, outcome: 'already-saved' as const };
  }
  const expected = args.replacing ? [args.replacing.uuid] : [];
  if (open.length !== expected.length || open.some((e) => !expected.includes(e.uuid))) {
    throw new EnrollmentConflictError('episode');
  }
  if (args.replacing) {
    await endEnrollment(args.replacing.uuid, args.date);
  }
  return enrolOnce(args.uuid, args.patientUuid, () => startEpisode(args));
}

/** TASK-0052 (ADR 0014): one enrolment POST with its client uuid; a lost reply is read back by uuid. */
async function enrolOnce(uuid: string | undefined, patientUuid: string, post: () => Promise<{ uuid: string }>) {
  if (!uuid) {
    return { ...(await post()), outcome: 'saved' as const };
  }
  const res = await saveOnce({ uuid, post, verify: verifyEnrolment, sameRecord: ownedBy(patientUuid) });
  return { uuid, outcome: res.outcome };
}

/** Add a care plan only if no active plan of that type exists on the server right now; else EnrollmentConflictError. */
export async function addCarePlanChecked(args: Parameters<typeof addCarePlan>[0]) {
  const active = mapCarePlans(await fetchEnrollments(args.patientUuid), args.cfg).filter((p) => p.active && p.programUuid === args.programUuid);
  if (args.uuid && active.some((p) => p.uuid === args.uuid)) {
    return { uuid: args.uuid, outcome: 'already-saved' as const }; // TASK-0052: this Save's own plan, from a lost reply
  }
  if (active.length) {
    throw new EnrollmentConflictError('carePlan');
  }
  return enrolOnce(args.uuid, args.patientUuid, () => addCarePlan(args));
}

// ---------------- encounter <-> episode links (H2) and grouping ----------------

export interface EpisodeLink {
  uuid: string;
  episodeUuid: string;
  encounterUuid: string;
}

interface RawLink {
  uuid: string;
  voided?: boolean;
  episode?: { uuid?: string };
  encounter?: { uuid?: string };
}

export function mapLinks(raw: { results?: Array<RawLink> } | undefined): Array<EpisodeLink> {
  return (raw?.results ?? [])
    .filter((l) => !l.voided && l.episode?.uuid && l.encounter?.uuid)
    .map((l) => ({ uuid: l.uuid, episodeUuid: l.episode!.uuid!, encounterUuid: l.encounter!.uuid! }));
}

/** Links for one patient (explicit rep: the list's ref rep has no episode/encounter, seen live). A missing module (404) or any error = no links: grouping falls back to dates. */
export function useEpisodeLinks(patientUuid: string, cfg: PatientChartCfg) {
  return useTrackedSWR<{ results?: Array<RawLink> }, Array<EpisodeLink>>(
    patientUuid && cfg.episodeProgramUuid && cfg.episodeEncounterPath ? `${restBaseUrl}${cfg.episodeEncounterPath}?patient=${patientUuid}&v=custom:(uuid,voided,episode:(uuid),encounter:(uuid))` : null,
    mapLinks,
  );
}

/** Link one encounter to an episode (idempotent on the server). After a note is saved while an episode is open. */
export const linkEncounterToEpisode = (cfg: PatientChartCfg, episodeUuid: string, encounterUuid: string) =>
  post(`${restBaseUrl}${cfg.episodeEncounterPath}`, { episode: episodeUuid, encounter: encounterUuid });

export interface EpisodeGroup<T> {
  /** null = not in any episode. */
  episode: Episode | null;
  items: Array<T>;
}

/** Is a local date-time within the episode's days (start day 00:00 to end day 23:59, open = no end)? */
export function inEpisodeDates(datetime: string, e: Episode): boolean {
  const d = datetime.slice(0, 10);
  return d >= e.start && (!e.end || d <= e.end);
}

/** The most recent episode whose dates contain this date-time (the date rule), if any. */
export function episodeByDate(datetime: string, episodes: Array<Episode>): Episode | undefined {
  return [...episodes].sort((a, b) => b.start.localeCompare(a.start)).find((e) => inEpisodeDates(datetime, e));
}

/**
 * THE episode rule (notes, results, orders): the episodes an encounter belongs to. An explicit link wins (an encounter
 * may be in several episodes); an unlinked encounter goes to the most recent episode whose dates contain it; [] = none.
 */
export function episodeIdsFor(encounterUuid: string | undefined, datetime: string | undefined, episodes: Array<Episode>, links: Array<EpisodeLink> = []): Array<string> {
  const known = new Set(episodes.map((e) => e.uuid));
  const linked = encounterUuid ? links.filter((l) => l.encounterUuid === encounterUuid && known.has(l.episodeUuid)).map((l) => l.episodeUuid) : [];
  if (linked.length) {
    return [...new Set(linked)];
  }
  const hit = datetime ? episodeByDate(datetime, episodes) : undefined;
  return hit ? [hit.uuid] : [];
}

/** Episode filter value: every item, one episode (its uuid), or items in no episode. */
export type EpisodeFilterKey = 'all' | 'none' | string;

/** Keep the items in the chosen episode (same rule as the notes). `all` keeps everything. */
export function filterByEpisode<T>(
  items: Array<T>,
  key: EpisodeFilterKey,
  episodes: Array<Episode>,
  links: Array<EpisodeLink>,
  of: (it: T) => { encounterUuid?: string; datetime?: string },
): Array<T> {
  if (key === 'all') {
    return items;
  }
  return items.filter((it) => {
    const { encounterUuid, datetime } = of(it);
    const ids = episodeIdsFor(encounterUuid, datetime, episodes, links);
    return key === 'none' ? ids.length === 0 : ids.includes(key);
  });
}

/**
 * Move one encounter (a note) to another episode, or out of every episode (`target` null). Explicit links only, via the
 * existing link resource (TASK-0031 H2): first link it to the target (idempotent), then void (DELETE, not purge: the
 * history is kept, with a reason) its other links to episodes. Called only from the Move sheet's confirm tap.
 * Moving out only makes sense when no episode's dates contain the note (else the date rule puts it back): the sheet
 * offers "Not in an episode" only then.
 */
// SEC[P3|AUTHZ|SEC-0841]: any user who sees "Move" (buttons.json note.write) can re-file another clinician's note under a different episode; the link resource checks only the module's privilege, not note authorship — review with the persona matrix before production
export async function moveEncounterToEpisode(cfg: PatientChartCfg, encounterUuid: string, target: string | null, links: Array<EpisodeLink>, episodes: Array<Episode>) {
  const known = new Set(episodes.map((e) => e.uuid));
  const current = links.filter((l) => l.encounterUuid === encounterUuid && known.has(l.episodeUuid));
  if (target && !current.some((l) => l.episodeUuid === target)) {
    await linkEncounterToEpisode(cfg, target, encounterUuid);
  }
  // TASK-0038 #16: the void reason is read back as the move history ("moved to Pregnancy"); it holds only the episode
  // title (no patient details: voidReason is visible to everyone who can read links). Capped below the 255-char column.
  const targetTitle = target ? episodes.find((e) => e.uuid === target)?.title?.trim() : undefined;
  const reason = target ? (targetTitle ? `moved to ${targetTitle}`.slice(0, 200) : 'moved to another episode') : 'Removed from episode';
  for (const l of current.filter((x) => x.episodeUuid !== target)) {
    await openmrsFetch(`${restBaseUrl}${cfg.episodeEncounterPath}/${l.uuid}?reason=${encodeURIComponent(reason)}`, { method: 'DELETE' });
  }
}

/**
 * Group encounters (notes, tests) by episode (`episodeIdsFor`). Groups are ordered most recent first: an open episode
 * first, then by the newest item (or the episode's end/start).
 */
export function groupByEpisode<T extends { uuid: string; datetime: string }>(items: Array<T>, episodes: Array<Episode>, links: Array<EpisodeLink> = []): Array<EpisodeGroup<T>> {
  const byEpisode = new Map<string, Array<T>>();
  const none: Array<T> = [];
  for (const it of items) {
    const targets = episodeIdsFor(it.uuid, it.datetime, episodes, links);
    if (!targets.length) {
      none.push(it);
    }
    for (const id of targets) {
      byEpisode.set(id, [...(byEpisode.get(id) ?? []), it]);
    }
  }
  const newest = (xs: Array<T>) => xs.reduce((m, x) => (x.datetime > m ? x.datetime : m), '');
  const groups: Array<EpisodeGroup<T> & { key: string }> = episodes.map((e) => {
    const xs = (byEpisode.get(e.uuid) ?? []).sort((a, b) => b.datetime.localeCompare(a.datetime));
    return { episode: e, items: xs, key: e.open ? '9999' : [newest(xs), e.end ?? '', e.start].sort().reverse()[0] };
  });
  if (none.length) {
    const xs = none.sort((a, b) => b.datetime.localeCompare(a.datetime));
    groups.push({ episode: null, items: xs, key: newest(xs) });
  }
  return groups.sort((a, b) => b.key.localeCompare(a.key)).map(({ episode, items: xs }) => ({ episode, items: xs }));
}
