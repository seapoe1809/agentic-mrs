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
import type { AllergyItem, ConditionSummary, MedicationSummary } from '../resources/patient-summary.resource';
import { useActiveMedications, useConditions } from '../resources/patient-summary.resource';
import { type ObjectiveFact, notePreview } from '../resources/clinical-note.resource';
import { type VisitNoteRow, useVisitNotes } from '../resources/notes.resource';
import type { ChartFacts } from './charting-client';

/**
 * The patient context "Draft with AI" sends (TASK-0023): read by the PHONE through the normal REST/FHIR calls with the
 * user's own session, then sent as plain lines. The gateway never reads the chart itself (ADR 0006).
 * Lists that have not loaded are left out (unknown); a loaded empty list is sent as [] ("none recorded").
 */
export function buildChartFacts(args: {
  conditions?: ConditionSummary;
  medications?: MedicationSummary;
  allergies?: Array<AllergyItem>;
  facts?: Array<ObjectiveFact>;
  notes?: Array<VisitNoteRow>;
  birthDate?: string;
  gender?: string;
  today?: Date;
}): ChartFacts {
  const out: ChartFacts = {};
  if (args.conditions) {
    out.conditions = args.conditions.active.map((c) => c.name).filter(Boolean).slice(0, 20);
  }
  if (args.medications) {
    out.medications = args.medications.active
      .map((m) => [m.name, m.dose, m.route, m.frequency].filter(Boolean).join(' '))
      .filter(Boolean)
      .slice(0, 20);
  }
  if (args.allergies) {
    out.allergies = args.allergies
      .map((a) => `${a.allergen}${a.severity && a.severity !== 'unknown' ? ` (${a.severity})` : ''}${a.reactions?.length ? `: ${a.reactions.join(', ')}` : ''}`)
      .slice(0, 20);
  }
  if (args.facts) {
    out.vitals = args.facts.filter((f) => f.kind === 'vitals').map((f) => f.text);
    out.labs = args.facts.filter((f) => f.kind === 'lab').map((f) => f.text);
  }
  const last = args.notes?.[0];
  if (last?.text) {
    out.lastNote = notePreview(last.text, 600).preview;
  }
  const patient: ChartFacts['patient'] = {};
  if (args.birthDate) {
    const b = new Date(args.birthDate);
    const now = args.today ?? new Date();
    if (!Number.isNaN(b.getTime())) {
      let age = now.getUTCFullYear() - b.getUTCFullYear();
      if (now.getUTCMonth() < b.getUTCMonth() || (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())) {
        age -= 1;
      }
      if (age >= 0 && age <= 130) {
        patient.age = age;
      }
    }
  }
  if (args.gender === 'male' || args.gender === 'female' || args.gender === 'other' || args.gender === 'unknown') {
    patient.sex = args.gender;
  }
  if (Object.keys(patient).length) {
    out.patient = patient;
  }
  return out;
}

/** Conditions, active medicines and the last note for the draft (the compose screen already has allergies + facts). */
export function useChartFacts(patientUuid: string, extra: { allergies?: Array<AllergyItem>; facts?: Array<ObjectiveFact>; birthDate?: string; gender?: string }) {
  const config = useConfig<AgenticConfig>();
  const conditions = useConditions(patientUuid);
  const meds = useActiveMedications(patientUuid, config.highAlertMedicationConceptUuids ?? [], config.paging?.listMaxPages);
  const notes = useVisitNotes(patientUuid, config.visitNote);
  return useMemo(
    () =>
      buildChartFacts({
        conditions: conditions.data,
        medications: meds.data,
        allergies: extra.allergies,
        facts: extra.facts,
        notes: notes.data,
        birthDate: extra.birthDate,
        gender: extra.gender,
      }),
    [conditions.data, meds.data, notes.data, extra.allergies, extra.facts, extra.birthDate, extra.gender],
  );
}
