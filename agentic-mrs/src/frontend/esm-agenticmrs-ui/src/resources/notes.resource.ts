/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, isSupervisorRefusal } from '../utils/errors';
import { withSupervisor } from './supervisor-session';
import { type TrackedResult, useTrackedSWR } from './use-tracked-swr';
import { type RawEncounterProvider, onePersonInRole, peopleInRole } from './encounter-people';
import { useUserPersonNames, usernameFallback } from './user-names.resource';

// Visit notes (docs/design/screens/notes.md). Same conventions as @openmrs/esm-patient-notes-app: a "Visit
// Note" encounter in the active visit, the free text as one obs of the note concept, the signed-in provider
// in the Clinician role. Encounter type, concept and role uuids come from config (visitNote.*).

export interface VisitNoteConfig {
  encounterTypeUuid: string;
  noteConceptUuid: string;
  /** The author's encounter role ("Clinician"): written on save, and how the author is found when a note is read. */
  encounterRoleUuid: string;
  /** BUG-0400: the "Supervising provider" role (ADR 0016); read only, to label the supervising doctor. */
  supervisorRoleUuid?: string;
  formUuid: string;
  listLimit: number;
}

export interface VisitNoteRow {
  uuid: string;
  datetime: string;
  text: string;
  /** BUG-0400: the one provider in the author role; unset when the record names none or several. */
  author?: string;
  /** Set only when there is no author: who saved the encounter (its creator). */
  recordedBy?: string;
  recordedByUuid?: string;
  /** The provider(s) in the "Supervising provider" role. Never the author. */
  supervisor?: string;
  visitType?: string;
  /** TASK-0027 item 8: saved from an AI draft (the AIAST marker on the note obs). */
  aiAssisted?: boolean;
}

// ---------------- AI provenance (TASK-0027 item 8; research §7b, HL7 AI Transparency on FHIR) ----------------
// A note saved from an AI draft carries a marker in the note obs's own `comment` (existing storage, no new concept):
// "AIAST: Drafted with AI assistant (<engine>)". It is part of the obs row, so it survives export (fhir2 maps obs
// comment to Observation.note) and the encounter/obs audit columns. AIAST is HL7's "Artificial Intelligence asserted"
// security label; the FHIR meta.security mapping itself is not built (SEC-0132 below).

export const AI_MARKER = 'AIAST';

export interface AiProvenance {
  /** "provider/model" or a short engine name, when known. */
  engine?: string;
}

/** Obs comment for the marker (obs.comment is at most 255 characters). */
export function aiMarkerComment(ai: AiProvenance): string {
  const engine = ai.engine?.replace(/[^\w .:/@-]/g, '').slice(0, 120);
  return `${AI_MARKER}: Drafted with AI assistant${engine ? ` (${engine})` : ''}`.slice(0, 255);
}

export const isAiMarker = (comment: unknown) => typeof comment === 'string' && comment.startsWith(`${AI_MARKER}:`);

interface RestNoteEncounter {
  uuid: string;
  encounterDatetime: string;
  visit?: { uuid: string; visitType?: { display?: string } } | null;
  encounterProviders?: Array<RawEncounterProvider>;
  auditInfo?: { creator?: { uuid?: string; display?: string } | null } | null;
  obs?: Array<{ uuid: string; concept?: { uuid?: string }; value?: unknown; obsDatetime?: string; comment?: string | null }>;
}

export function mapVisitNotes(
  raw: { results?: Array<RestNoteEncounter> } | undefined,
  cfg: Pick<VisitNoteConfig, 'noteConceptUuid' | 'encounterRoleUuid' | 'supervisorRoleUuid'>,
): Array<VisitNoteRow> {
  return (raw?.results ?? [])
    .map((e) => {
      const ob = e.obs?.find((o) => o.concept?.uuid === cfg.noteConceptUuid);
      const text = typeof ob?.value === 'string' ? ob.value : '';
      const author = onePersonInRole(e.encounterProviders, [cfg.encounterRoleUuid])?.name;
      const creator = e.auditInfo?.creator;
      const recordedBy = author ? undefined : usernameFallback(creator?.display);
      const supervisor = peopleInRole(e.encounterProviders, [cfg.supervisorRoleUuid])
        .map((p) => p.name)
        .filter(Boolean)
        .join(', ');
      return {
        uuid: e.uuid,
        datetime: e.encounterDatetime,
        text,
        author,
        ...(recordedBy ? { recordedBy, ...(creator?.uuid ? { recordedByUuid: creator.uuid } : {}) } : {}),
        ...(supervisor ? { supervisor } : {}),
        visitType: e.visit?.visitType?.display,
        ...(isAiMarker(ob?.comment) ? { aiAssisted: true } : {}),
      };
    })
    .filter((n) => n.text)
    .sort((a, b) => new Date(b.datetime).getTime() - new Date(a.datetime).getTime());
}

const NOTE_REP =
  'custom:(uuid,encounterDatetime,visit:(uuid,visitType:(display)),encounterProviders:(voided,encounterRole:(uuid),provider:(uuid,person:(display))),auditInfo:(creator:(uuid,display),dateCreated),obs:(uuid,concept:(uuid),value,obsDatetime,comment))';

export const notesUrl = (patientUuid: string, encounterTypeUuid: string, limit: number) =>
  `${restBaseUrl}/encounter?patient=${patientUuid}&encounterType=${encounterTypeUuid}&order=desc&limit=${limit || 20}&v=${NOTE_REP}`;

/** Two lists (visit notes, hand-overs) as one, newest first, at most `limit` rows. */
export function mergeNoteRows(a: Array<VisitNoteRow>, b: Array<VisitNoteRow>, limit: number): Array<VisitNoteRow> {
  const seen = new Set<string>();
  return [...a, ...b]
    .filter((n) => (seen.has(n.uuid) ? false : (seen.add(n.uuid), true)))
    .sort((x, y) => new Date(y.datetime).getTime() - new Date(x.datetime).getTime())
    .slice(0, limit || 20);
}

/**
 * Visit notes, plus hand-over notes (TASK-0042 #11: encounter type "Hand-over (SBAR)", config handover.encounterTypeUuid,
 * TASK-0043) so every notes list shows both. Older hand-overs saved as visit notes ("Hand-over (SBAR)" first line) are
 * in the first list and still parse. A failed hand-over read only leaves hand-overs out; a failed note read is the
 * section's error.
 */
export function useVisitNotes(patientUuid: string, cfg: VisitNoteConfig, limit?: number): TrackedResult<Array<VisitNoteRow>> {
  const config = useConfig<{ handover?: { encounterTypeUuid?: string } }>();
  // TASK-0044 #10: "Show older notes" asks for more rows (the newest `limit` of each list)
  const max = limit || cfg.listLimit;
  const handoverType = config?.handover?.encounterTypeUuid;
  const notes = useTrackedSWR<{ results: Array<RestNoteEncounter> }, Array<VisitNoteRow>>(
    patientUuid && cfg.encounterTypeUuid ? notesUrl(patientUuid, cfg.encounterTypeUuid, max) : null,
    (raw) => mapVisitNotes(raw, cfg),
  );
  const withHandovers = Boolean(patientUuid && handoverType && handoverType !== cfg.encounterTypeUuid);
  const handovers = useTrackedSWR<{ results: Array<RestNoteEncounter> }, Array<VisitNoteRow>>(
    withHandovers ? notesUrl(patientUuid, handoverType!, max) : null,
    (raw) => mapVisitNotes(raw, cfg),
  );
  const waiting = withHandovers && !handovers.data && !handovers.error;
  // (useTrackedSWR maps on every render, so these arrays are new per render either way)
  const rows =
    notes.data && !waiting ? (withHandovers ? mergeNoteRows(notes.data, handovers.data ?? [], max) : notes.data) : undefined;
  // BUG-0400: only for a note without an author: the recorder's name (else the login name, as in BUG-0065)
  const names = useUserPersonNames((rows ?? []).map((n) => n.recordedByUuid));
  const data = rows?.map((n) => (n.recordedByUuid && names[n.recordedByUuid] ? { ...n, recordedBy: names[n.recordedByUuid] } : n));
  return {
    data,
    error: notes.error,
    isLoading: notes.isLoading || waiting,
    savedAt: notes.savedAt,
    retry: () => {
      notes.retry();
      handovers.retry();
    },
  };
}

export interface VisitNotePayload {
  /** TASK-0052: client uuid (ADR 0014). */
  uuid?: string;
  patient: string;
  encounterType: string;
  visit: string;
  location?: string;
  form?: string;
  encounterProviders?: Array<{ provider: string; encounterRole: string }>;
  obs: Array<{ concept: string; value: string; comment?: string; uuid?: string }>;
}

/** Same shape as esm-patient-notes-app's visit note POST /encounter (without diagnoses or images). */
export function buildVisitNotePayload(args: {
  patientUuid: string;
  visitUuid: string;
  text: string;
  cfg: VisitNoteConfig;
  locationUuid?: string;
  providerUuid?: string;
  /** Set when the text came from an AI draft: the note obs carries the AIAST marker. */
  ai?: AiProvenance;
  /** TASK-0042 #11: another encounter type (hand-over); the Visit Note form is then left out (it belongs to visit notes). */
  encounterTypeUuid?: string;
  /** TASK-0052: encounter uuid and note obs uuid, minted when the form opens (ADR 0014). */
  uuid?: string;
  obsUuid?: string;
}): VisitNotePayload {
  const other = Boolean(args.encounterTypeUuid && args.encounterTypeUuid !== args.cfg.encounterTypeUuid);
  return {
    ...(args.uuid ? { uuid: args.uuid } : {}),
    patient: args.patientUuid,
    encounterType: other ? args.encounterTypeUuid! : args.cfg.encounterTypeUuid,
    visit: args.visitUuid,
    ...(args.locationUuid ? { location: args.locationUuid } : {}),
    ...(args.cfg.formUuid && !other ? { form: args.cfg.formUuid } : {}),
    ...(args.providerUuid ? { encounterProviders: [{ provider: args.providerUuid, encounterRole: args.cfg.encounterRoleUuid }] } : {}),
    obs: [
      {
        concept: args.cfg.noteConceptUuid,
        value: args.text,
        ...(args.ai ? { comment: aiMarkerComment(args.ai) } : {}),
        ...(args.obsUuid ? { uuid: args.obsUuid } : {}),
      },
    ],
  };
}

/**
 * TASK-0052 (ADR 0014): the encounter uuid and one uuid per note obs (keyed by concept, so the same section keeps its
 * uuid on every retry). Body otherwise unchanged.
 */
export function withNoteUuids(payload: VisitNotePayload, uuid: string, obsUuid: (key: string) => string): VisitNotePayload {
  return { ...payload, uuid, obs: payload.obs.map((o) => ({ ...o, uuid: o.uuid ?? obsUuid(`obs:${o.concept}`) })) };
}

/**
 * Creates the visit note encounter. Called ONLY from a human tap: the Notes screen's Save button, or the
 * Save note tap on the screen the assistant card opens (TASK-0018, the full text is shown on the card before the tap).
 */
// SEC[P2|AUDIT|SEC-0132]: AI-drafted notes are marked only by the AIAST text in the note obs comment (TASK-0027); no FHIR meta.security AIAST label or Provenance resource on export, no PDF export and no app-level audit log of the AI draft vs the signed text yet — build with the export/audit features before production
export async function saveVisitNote(payload: VisitNotePayload, signal?: AbortSignal) {
  // TASK-0071 (ADR 0016): a mid-level's note (visit note, hand-over, clinician note, discharge, referral letter) also
  // names the supervising doctor (unchanged for everyone else)
  const res = await openmrsFetch(`${restBaseUrl}/encounter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: withSupervisor(payload),
    signal,
  });
  // BUG-0001: no global `mutate` here (it targets a different cache than O3's SWR provider). The screen revalidates
  // with useRevalidatePatient() after this resolves.
  return res;
}

/**
 * TASK-0042 #11: saves a hand-over under its own encounter type. A server that does not know the type yet (TASK-0043
 * Initializer not loaded: 400) gets it once more as a visit note; the text's first line "Hand-over (SBAR)" keeps it a
 * hand-over in every list. A 400 means nothing was saved, so the retry cannot make a second copy.
 */
export async function saveHandoverNote(args: Parameters<typeof buildVisitNotePayload>[0], signal?: AbortSignal) {
  const typed = Boolean(args.encounterTypeUuid && args.encounterTypeUuid !== args.cfg.encounterTypeUuid);
  try {
    return await saveVisitNote(buildVisitNotePayload(args), signal);
  } catch (e) {
    // TASK-0071: a supervisor refusal is not an unknown type: the visit-note copy would be refused the same way
    if (!typed || httpStatus(e) !== 400 || isSupervisorRefusal(e)) {
      throw e;
    }
    return saveVisitNote(buildVisitNotePayload({ ...args, encounterTypeUuid: undefined }), signal);
  }
}
