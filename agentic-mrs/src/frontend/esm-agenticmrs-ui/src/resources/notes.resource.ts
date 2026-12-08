/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { useTrackedSWR } from './use-tracked-swr';

// Visit notes (docs/design/screens/notes.md). Same conventions as @openmrs/esm-patient-notes-app: a "Visit
// Note" encounter in the active visit, the free text as one obs of the note concept, the signed-in provider
// in the Clinician role. Encounter type, concept and role uuids come from config (visitNote.*).

export interface VisitNoteConfig {
  encounterTypeUuid: string;
  noteConceptUuid: string;
  encounterRoleUuid: string;
  formUuid: string;
  listLimit: number;
}

export interface VisitNoteRow {
  uuid: string;
  datetime: string;
  text: string;
  author?: string;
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
  encounterProviders?: Array<{ provider?: { person?: { display?: string } } }>;
  obs?: Array<{ uuid: string; concept?: { uuid?: string }; value?: unknown; obsDatetime?: string; comment?: string | null }>;
}

export function mapVisitNotes(raw: { results?: Array<RestNoteEncounter> } | undefined, noteConceptUuid: string): Array<VisitNoteRow> {
  return (raw?.results ?? [])
    .map((e) => {
      const ob = e.obs?.find((o) => o.concept?.uuid === noteConceptUuid);
      const text = typeof ob?.value === 'string' ? ob.value : '';
      return {
        uuid: e.uuid,
        datetime: e.encounterDatetime,
        text,
        author: e.encounterProviders?.[0]?.provider?.person?.display,
        visitType: e.visit?.visitType?.display,
        ...(isAiMarker(ob?.comment) ? { aiAssisted: true } : {}),
      };
    })
    .filter((n) => n.text)
    .sort((a, b) => new Date(b.datetime).getTime() - new Date(a.datetime).getTime());
}

export function useVisitNotes(patientUuid: string, cfg: VisitNoteConfig) {
  const v =
    'custom:(uuid,encounterDatetime,visit:(uuid,visitType:(display)),encounterProviders:(provider:(person:(display))),obs:(uuid,concept:(uuid),value,obsDatetime,comment))';
  return useTrackedSWR<{ results: Array<RestNoteEncounter> }, Array<VisitNoteRow>>(
    patientUuid && cfg.encounterTypeUuid
      ? `${restBaseUrl}/encounter?patient=${patientUuid}&encounterType=${cfg.encounterTypeUuid}&order=desc&limit=${cfg.listLimit || 20}&v=${v}`
      : null,
    (raw) => mapVisitNotes(raw, cfg.noteConceptUuid),
  );
}

export interface VisitNotePayload {
  patient: string;
  encounterType: string;
  visit: string;
  location?: string;
  form?: string;
  encounterProviders?: Array<{ provider: string; encounterRole: string }>;
  obs: Array<{ concept: string; value: string; comment?: string }>;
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
}): VisitNotePayload {
  return {
    patient: args.patientUuid,
    encounterType: args.cfg.encounterTypeUuid,
    visit: args.visitUuid,
    ...(args.locationUuid ? { location: args.locationUuid } : {}),
    ...(args.cfg.formUuid ? { form: args.cfg.formUuid } : {}),
    ...(args.providerUuid ? { encounterProviders: [{ provider: args.providerUuid, encounterRole: args.cfg.encounterRoleUuid }] } : {}),
    obs: [{ concept: args.cfg.noteConceptUuid, value: args.text, ...(args.ai ? { comment: aiMarkerComment(args.ai) } : {}) }],
  };
}

/**
 * Creates the visit note encounter. Called ONLY from a human tap: the Notes screen's Save button, or the
 * assistant card's "Confirm & save" (TASK-0018, the full text is shown on the card before the tap).
 */
// SEC[P2|AUDIT|SEC-0132]: AI-drafted notes are marked only by the AIAST text in the note obs comment (TASK-0027); no FHIR meta.security AIAST label or Provenance resource on export, no PDF export and no app-level audit log of the AI draft vs the signed text yet — build with the export/audit features before production
export async function saveVisitNote(payload: VisitNotePayload, signal?: AbortSignal) {
  const res = await openmrsFetch(`${restBaseUrl}/encounter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    signal,
  });
  // BUG-0001: no global `mutate` here (it targets a different cache than O3's SWR provider). The screen revalidates
  // with useRevalidatePatient() after this resolves.
  return res;
}
