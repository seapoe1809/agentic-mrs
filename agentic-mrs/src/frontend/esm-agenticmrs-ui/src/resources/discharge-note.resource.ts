/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { type VisitNoteConfig, buildVisitNotePayload, saveVisitNote, withNoteUuids } from './notes.resource';
import { useTrackedSWR } from './use-tracked-swr';

// TASK-0042 #5 (Lane A): the discharge summary is kept in the chart. Until a dedicated encounter type exists (DEFERRED
// 2026-12-10, clinical sign-off), it is a visit note whose text starts with the title line "Discharge summary" (the same
// pattern as the SBAR hand-over title line), saved through the existing visit-note save, only from the clinician's
// "Save to chart" tap. The next open of the discharge summary prefills "Course in hospital" from the newest saved one
// of this visit, so a reprint never means retyping. NABH / MoHFW discharge summary elements: diagnosis, course in
// hospital, treatment on discharge (medicines to take at home), follow-up, signature.

export const DISCHARGE_TITLE = 'Discharge summary';
const COURSE = 'Course in hospital:';
const MEDS = 'Medicines to take at home:';
const FOLLOW = 'Follow-up:';

export interface DischargeNoteInput {
  course: string;
  /** "Metformin 500 mg · Oral · Twice daily" lines. */
  homeMedicines: Array<string>;
  /** BUG-0545: the list did not load, or not all of it: said instead of "None". */
  medicinesNote?: string;
  diagnoses?: Array<string>;
  followUp?: string;
  admitted?: string;
  discharged?: string;
}

/** The stored text: title line first, then labelled blocks (plain text: readable in Notes and on desktop). */
export function dischargeNoteText(d: DischargeNoteInput): string {
  const lines = [DISCHARGE_TITLE];
  if (d.admitted || d.discharged) {
    lines.push(`Stay: ${[d.admitted, d.discharged].filter(Boolean).join(' – ')}`);
  }
  if (d.diagnoses?.length) {
    lines.push(`Diagnoses: ${d.diagnoses.join(', ')}`);
  }
  lines.push('', COURSE, d.course.trim() || '-');
  lines.push('', MEDS, ...[...d.homeMedicines, ...(d.medicinesNote ? [d.medicinesNote] : d.homeMedicines.length ? [] : ['None'])].map((m) => `- ${m}`));
  if (d.followUp) {
    lines.push('', `${FOLLOW} ${d.followUp}`);
  }
  return lines.join('\n');
}

/** Null when the text is not a discharge summary; else the course block (what the clinician typed). */
export function parseDischargeNote(text: string): { course: string } | null {
  const t = (text ?? '').replace(/\r\n/g, '\n');
  if (!t.startsWith(DISCHARGE_TITLE)) {
    return null;
  }
  const i = t.indexOf(`\n${COURSE}\n`);
  if (i < 0) {
    return { course: '' };
  }
  const rest = t.slice(i + COURSE.length + 2);
  const end = rest.search(/\n\n(Medicines to take at home:|Follow-up:)/);
  const course = (end >= 0 ? rest.slice(0, end) : rest).trim();
  return { course: course === '-' ? '' : course };
}

export interface SavedDischarge {
  uuid: string;
  datetime: string;
  course: string;
  visitUuid?: string;
}

interface RawNoteEnc {
  uuid: string;
  encounterDatetime: string;
  voided?: boolean;
  visit?: { uuid: string } | null;
  obs?: Array<{ concept?: { uuid?: string }; value?: unknown; voided?: boolean }>;
}

/** Newest saved discharge summary of this visit (or of any visit when visitUuid is not given). */
export function mapLatestDischarge(raw: { results?: Array<RawNoteEnc> } | undefined, noteConceptUuid: string, visitUuid?: string): SavedDischarge | null {
  const rows = (raw?.results ?? [])
    .filter((e) => !e.voided && (!visitUuid || e.visit?.uuid === visitUuid))
    .map((e) => {
      const ob = e.obs?.find((o) => !o.voided && o.concept?.uuid === noteConceptUuid && typeof o.value === 'string');
      const parsed = typeof ob?.value === 'string' ? parseDischargeNote(ob.value) : null;
      return parsed ? { uuid: e.uuid, datetime: e.encounterDatetime, course: parsed.course, ...(e.visit?.uuid ? { visitUuid: e.visit.uuid } : {}) } : null;
    })
    .filter(Boolean) as Array<SavedDischarge>;
  return rows.sort((a, b) => b.datetime.localeCompare(a.datetime))[0] ?? null;
}

const DISCHARGE_REP = 'custom:(uuid,encounterDatetime,voided,visit:(uuid),obs:(concept:(uuid),value,voided))';

export const dischargeNotesUrl = (patientUuid: string, cfg: Pick<VisitNoteConfig, 'encounterTypeUuid'>) =>
  `${restBaseUrl}/encounter?patient=${patientUuid}&encounterType=${cfg.encounterTypeUuid}&order=desc&limit=20&v=${DISCHARGE_REP}`;

/** The newest discharge summary saved in this visit (null = none yet). Loads only when `enabled`. */
export function useLatestDischarge(patientUuid: string, visitUuid: string | undefined, cfg: VisitNoteConfig | undefined, enabled = true) {
  return useTrackedSWR<{ results?: Array<RawNoteEnc> }, SavedDischarge | null>(
    enabled && patientUuid && visitUuid && cfg?.encounterTypeUuid ? dischargeNotesUrl(patientUuid, cfg) : null,
    (raw) => mapLatestDischarge(raw, cfg?.noteConceptUuid ?? '', visitUuid),
  );
}

/** One POST (the visit-note save), only from the clinician's "Save to chart" tap. */
// SEC[P3|AUDIT|SEC-1172]: the discharge summary is stored as a plain visit note found by its title line (no dedicated encounter type, no signature/version record; a re-save adds a new note and the newest wins); give it its own encounter type and an amendment trail before production (DEFERRED 2026-12-10)
export function saveDischargeNote(args: {
  patientUuid: string;
  visitUuid: string;
  cfg: VisitNoteConfig;
  text: string;
  locationUuid?: string;
  providerUuid?: string;
  /** ADR 0014: client uuids of the note and its obs, the same on every try of this text. */
  uuid: string;
  obsUuid: (key: string) => string;
}) {
  return saveVisitNote(
    withNoteUuids(buildVisitNotePayload({
      patientUuid: args.patientUuid,
      visitUuid: args.visitUuid,
      text: args.text,
      cfg: args.cfg,
      locationUuid: args.locationUuid,
      providerUuid: args.providerUuid,
    }), args.uuid, args.obsUuid),
  );
}
