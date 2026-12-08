/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl, restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { type Bundle, type CodeableConcept, conceptText, entries } from './fhir-types';
import { useTrackedSWR } from './use-tracked-swr';

// Immunizations on the summary (TASK-0022; owner go-ahead 2026-12-04). Same API as
// @openmrs/esm-patient-immunizations-app: the vaccines are the ANSWERS of the configured coded concept (CIEL:984),
// history is FHIR Immunization?patient=, and a new dose is ONE FHIR Immunization POST. fhir2 requires an encounter
// reference; like the O3 app we pass the active visit ("Encounter/{visitUuid}") and fhir2 files it in that visit.
// Verified live 2026-12-04. No schedule or due-date logic here (that would be a clinical rule).

export interface VaccineOption {
  uuid: string;
  display: string;
}

/** CIEL 1107 "None" is an answer of CIEL:984 but not a vaccine. */
const NONE_CONCEPT = '1107AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export function mapVaccines(raw: { results?: Array<{ answers?: Array<{ uuid: string; display: string }> }> } | undefined): Array<VaccineOption> {
  return (raw?.results?.[0]?.answers ?? [])
    .filter((a) => a.uuid !== NONE_CONCEPT)
    .map((a) => ({ uuid: a.uuid, display: a.display }))
    .sort((a, b) => a.display.localeCompare(b.display));
}

export function useVaccineOptions(reference: string | undefined, enabled: boolean) {
  return useTrackedSWR<{ results: Array<{ answers?: Array<{ uuid: string; display: string }> }> }, Array<VaccineOption>>(
    enabled && reference ? `${restBaseUrl}/concept?references=${encodeURIComponent(reference)}&v=custom:(uuid,display,answers:(uuid,display))` : null,
    mapVaccines,
  );
}

interface FhirImmunization {
  id: string;
  status?: string;
  vaccineCode?: CodeableConcept;
  occurrenceDateTime?: string;
  lotNumber?: string;
  protocolApplied?: Array<{ doseNumberPositiveInt?: number }>;
}

export interface ImmunizationItem {
  id: string;
  vaccine: string;
  vaccineUuid?: string;
  date?: string;
  dose?: number;
  lot?: string;
}

/** Newest first. */
export function mapImmunizations(bundle: Bundle<FhirImmunization>): Array<ImmunizationItem> {
  return entries(bundle)
    .filter((i) => !i.status || i.status === 'completed')
    .map((i) => ({
      id: i.id,
      vaccine: conceptText(i.vaccineCode),
      vaccineUuid: i.vaccineCode?.coding?.find((c) => !c.system)?.code,
      date: i.occurrenceDateTime,
      dose: i.protocolApplied?.[0]?.doseNumberPositiveInt,
      lot: i.lotNumber || undefined,
    }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

export function useImmunizations(patientUuid: string) {
  return useTrackedSWR<Bundle<FhirImmunization>, Array<ImmunizationItem>>(
    patientUuid ? `${fhirBaseUrl}/Immunization?patient=${patientUuid}&_count=100&_summary=data` : null,
    mapImmunizations,
  );
}

export interface ImmunizationDraft {
  vaccine?: VaccineOption;
  /** YYYY-MM-DD, not in the future. */
  date: string;
  doseNumber?: number;
  lot?: string;
}

export function immunizationDraftErrors(
  d: ImmunizationDraft,
  today = new Date().toISOString().slice(0, 10),
): { vaccine?: true; date?: 'missing' | 'future'; dose?: true } {
  return {
    ...(!d.vaccine ? { vaccine: true as const } : {}),
    ...(!d.date ? { date: 'missing' as const } : d.date > today ? { date: 'future' as const } : {}),
    ...(d.doseNumber !== undefined && (!Number.isInteger(d.doseNumber) || d.doseNumber < 1 || d.doseNumber > 20) ? { dose: true as const } : {}),
  };
}

/** FHIR body (the O3 immunizations-app shape without manufacturer/expiry, verified live). */
export function buildImmunizationPayload(args: {
  patientUuid: string;
  visitUuid: string;
  locationUuid?: string;
  providerUuid?: string;
  draft: ImmunizationDraft;
}) {
  const { patientUuid, visitUuid, locationUuid, providerUuid, draft } = args;
  return {
    resourceType: 'Immunization',
    status: 'completed',
    vaccineCode: { coding: [{ code: draft.vaccine!.uuid, display: draft.vaccine!.display }] },
    patient: { type: 'Patient', reference: `Patient/${patientUuid}` },
    encounter: { type: 'Encounter', reference: `Encounter/${visitUuid}` },
    ...(locationUuid ? { location: { type: 'Location', reference: `Location/${locationUuid}` } } : {}),
    occurrenceDateTime: draft.date,
    ...(providerUuid ? { performer: [{ actor: { type: 'Practitioner', reference: `Practitioner/${providerUuid}` } }] } : {}),
    ...(draft.lot?.trim() ? { lotNumber: draft.lot.trim() } : {}),
    ...(draft.doseNumber ? { protocolApplied: [{ doseNumberPositiveInt: draft.doseNumber }] } : {}),
  };
}

/** The ONE write. Called only from the Add immunization sheet's Save tap; the caller revalidates. */
// SEC[P2|AUTHZ|SEC-0342]: immunization writes rely on server privileges only; no persona check on the phone (owner: persona/security)
export function saveImmunization(body: ReturnType<typeof buildImmunizationPayload>, signal?: AbortSignal) {
  return openmrsFetch(`${fhirBaseUrl}/Immunization`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  });
}
