/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl, restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import type { ConditionItem, ConditionSummary } from './patient-summary.resource';
import { useTrackedSWR } from './use-tracked-swr';

// Diagnoses / problem list (TASK-0022, W-21 "edit conditions"; owner go-ahead 2026-12-04). SHARED: TASK-0023 (AI
// charting) imports searchDiagnoses + addConditions to save diagnoses the clinician accepted from a note. Keep the
// exported signatures stable.
//
// Same API as @openmrs/esm-patient-conditions-app: coded diagnoses are a FHIR R4 Condition POST; search is the REST
// concept search limited to the Diagnosis concept class. Free text ("non-coded") is NOT kept by fhir2 4.3.0 (it drops
// code.text without a coding; verified live 2026-12-04), so a non-coded diagnosis goes to core REST POST /condition
// {condition: {nonCoded}}, which stores the same condition table row. Reads use REST /condition for the same reason
// (FHIR returns code=null for non-coded rows). Nothing here decides a diagnosis: the caller passes what a human chose,
// and nothing is written except from addConditions, which the UI calls only from an explicit Save tap.

/** CIEL / core "Diagnosis" concept class (O3 conditions-app default `conditionConceptClassUuid`). */
export const DIAGNOSIS_CONCEPT_CLASS_UUID = '8d4918b0-c2cc-11de-8d13-0010c6dffd0f';

export interface DiagnosisOption {
  /** Concept uuid. */
  uuid: string;
  display: string;
}

export type ConditionStatus = 'active' | 'inactive';

/** One diagnosis to record. Exactly one of `concept` (coded) or `freeText` (non-coded) must be set. */
export interface ConditionInput {
  concept?: DiagnosisOption;
  freeText?: string;
  status: ConditionStatus;
  /** Onset as a calendar date, YYYY-MM-DD (optional). */
  onsetDate?: string;
}

export interface AddConditionsResult {
  /** In input order; `uuid` is the new condition's uuid. */
  saved: Array<{ input: ConditionInput; uuid: string }>;
  /** In input order; nothing is retried automatically (a retry must not duplicate the saved ones). */
  failed: Array<{ input: ConditionInput; error: unknown }>;
}

export interface SearchDiagnosesOptions {
  conceptClassUuid?: string;
  limit?: number;
  signal?: AbortSignal;
}

/** Concept search URL (2+ characters, fuzzy, Diagnosis class), as the O3 conditions app builds it. */
export function diagnosisSearchUrl(q: string, conceptClassUuid = DIAGNOSIS_CONCEPT_CLASS_UUID, limit = 20): string {
  return `${restBaseUrl}/concept?name=${encodeURIComponent(q.trim())}&searchType=fuzzy&class=${conceptClassUuid}&limit=${limit}&v=custom:(uuid,display)`;
}

export function mapDiagnosisOptions(raw: { results?: Array<{ uuid: string; display: string }> } | undefined): Array<DiagnosisOption> {
  return (raw?.results ?? []).map((c) => ({ uuid: c.uuid, display: c.display }));
}

/** Diagnosis concepts matching `q` (fewer than 2 characters: empty list, no request). */
export async function searchDiagnoses(q: string, opts: SearchDiagnosesOptions = {}): Promise<Array<DiagnosisOption>> {
  if (q.trim().length < 2) {
    return [];
  }
  const { data } = await openmrsFetch<{ results: Array<{ uuid: string; display: string }> }>(
    diagnosisSearchUrl(q, opts.conceptClassUuid, opts.limit),
    { signal: opts.signal },
  );
  return mapDiagnosisOptions(data);
}

/** The same search as an SWR hook for pickers (cached per query). */
export function useDiagnosisSearch(q: string, conceptClassUuid?: string) {
  const query = q.trim();
  return useTrackedSWR<{ results: Array<{ uuid: string; display: string }> }, Array<DiagnosisOption>>(
    query.length >= 2 ? diagnosisSearchUrl(query, conceptClassUuid || DIAGNOSIS_CONCEPT_CLASS_UUID) : null,
    mapDiagnosisOptions,
  );
}

export function validateConditionInput(i: ConditionInput): 'missing' | 'both' | 'future' | null {
  const text = i.freeText?.trim();
  if (!i.concept && !text) {
    return 'missing';
  }
  if (i.concept && text) {
    return 'both';
  }
  if (i.onsetDate && i.onsetDate > new Date().toISOString().slice(0, 10)) {
    return 'future';
  }
  return null;
}

/** FHIR Condition for a CODED diagnosis: the shape esm-patient-conditions-app posts (verified live). */
export function buildFhirCondition(patientUuid: string, i: ConditionInput, recorderProviderUuid?: string) {
  return {
    resourceType: 'Condition',
    clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: i.status }] },
    code: { coding: [{ code: i.concept!.uuid, display: i.concept!.display }] },
    ...(i.onsetDate ? { onsetDateTime: i.onsetDate } : {}),
    ...(recorderProviderUuid ? { recorder: { reference: `Practitioner/${recorderProviderUuid}` } } : {}),
    recordedDate: new Date().toISOString(),
    subject: { reference: `Patient/${patientUuid}` },
  };
}

/** Core REST condition for a NON-CODED (free text) diagnosis (verified live). */
export function buildRestNonCodedCondition(patientUuid: string, i: ConditionInput) {
  return {
    patient: patientUuid,
    condition: { nonCoded: i.freeText!.trim() },
    clinicalStatus: i.status === 'active' ? 'ACTIVE' : 'INACTIVE',
    ...(i.onsetDate ? { onsetDate: i.onsetDate } : {}),
  };
}

/**
 * Records diagnoses for one patient: one POST per item, in order (no batch endpoint exists). Call ONLY from a human's
 * explicit Save/Confirm tap (CLAUDE.md rule 3). Never throws for a per-item failure: check `failed` (an abort still
 * rejects). Invalid items (see validateConditionInput) are returned in `failed` without a request.
 * Lists are NOT refreshed here: the caller runs `useRevalidatePatient()(patientUuid)` from ./revalidate (BUG-0001,
 * the global swr mutate does not reach O3's provider cache).
 */
// SEC[P2|AUTHZ|SEC-0340]: relies on server privileges only ("Edit Conditions"); no client-side persona check before writing the problem list (owner: persona/security)
export async function addConditions(
  patientUuid: string,
  items: Array<ConditionInput>,
  opts: { recorderProviderUuid?: string; signal?: AbortSignal } = {},
): Promise<AddConditionsResult> {
  const result: AddConditionsResult = { saved: [], failed: [] };
  for (const input of items) {
    const invalid = validateConditionInput(input);
    if (invalid) {
      result.failed.push({ input, error: new Error(`invalid condition input: ${invalid}`) });
      continue;
    }
    try {
      if (input.concept) {
        const { data } = await openmrsFetch<{ id: string }>(`${fhirBaseUrl}/Condition`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: buildFhirCondition(patientUuid, input, opts.recorderProviderUuid),
          signal: opts.signal,
        });
        result.saved.push({ input, uuid: data?.id });
      } else {
        const { data } = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/condition`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: buildRestNonCodedCondition(patientUuid, input),
          signal: opts.signal,
        });
        result.saved.push({ input, uuid: data?.uuid });
      }
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') {
        throw error;
      }
      result.failed.push({ input, error });
    }
  }
  return result;
}

// ---------------- read (summary) ----------------

interface RestCondition {
  uuid: string;
  display?: string;
  clinicalStatus?: string;
  onsetDate?: string | null;
  voided?: boolean;
  condition?: { coded?: { uuid?: string; display?: string } | null; nonCoded?: string | null };
}

export const CONDITION_REP = 'custom:(uuid,display,clinicalStatus,onsetDate,voided,condition:(coded:(uuid,display),nonCoded))';

export function conditionListUrl(patientUuid: string): string {
  return `${restBaseUrl}/condition?patientUuid=${patientUuid}&includeInactive=true&v=${CONDITION_REP}`;
}

/** REST condition list -> summary (active ones, newest onset first; free text shown as typed). */
export function mapRestConditions(raw: { results?: Array<RestCondition> } | undefined): ConditionSummary {
  const all = (raw?.results ?? []).filter((c) => !c.voided);
  const active: Array<ConditionItem> = all
    .filter((c) => c.clinicalStatus === 'ACTIVE')
    .map((c) => ({
      id: c.uuid,
      name: c.condition?.coded?.display || c.condition?.nonCoded || c.display || '',
      since: c.onsetDate ?? undefined,
      ...(c.condition?.nonCoded && !c.condition?.coded ? { nonCoded: true } : {}),
    }))
    .sort((a, b) => (b.since ?? '').localeCompare(a.since ?? ''));
  return { active, everRecorded: all.length > 0 };
}

// ---------------- resolve / reactivate / delete (TASK-0026 P5; desktop conditions "Edit" / "Delete") ----------------
// Core REST for coded and free-text rows alike (verified live 2026-12-05): POST /condition/{uuid}
// {clinicalStatus: INACTIVE, endDate} resolves, {clinicalStatus: ACTIVE, endDate: null} makes it active again;
// DELETE /condition/{uuid} voids it. Core keeps history: an update voids the old row and returns a NEW version
// (new uuid, previousVersion = old), so the list is re-read after every write (never patch a uuid kept on the phone).
// Whether a problem is resolved is the clinician's call: the phone only records it.

export interface ConditionRecord {
  uuid: string;
  name: string;
  active: boolean;
  onset?: string;
  ended?: string;
  nonCoded?: boolean;
}

interface RestConditionRecord extends RestCondition {
  endDate?: string | null;
}

export const CONDITION_RECORD_REP =
  'custom:(uuid,display,clinicalStatus,onsetDate,endDate,voided,condition:(coded:(uuid,display),nonCoded))';

/** Active first (newest onset first), then resolved (most recently ended first). */
export function mapConditionRecords(raw: { results?: Array<RestConditionRecord> } | undefined): Array<ConditionRecord> {
  return (raw?.results ?? [])
    .filter((c) => !c.voided)
    .map((c) => ({
      uuid: c.uuid,
      name: c.condition?.coded?.display || c.condition?.nonCoded || c.display || '',
      active: c.clinicalStatus === 'ACTIVE',
      onset: c.onsetDate ?? undefined,
      ended: c.endDate ?? undefined,
      ...(c.condition?.nonCoded && !c.condition?.coded ? { nonCoded: true } : {}),
    }))
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        (b.ended ?? '').localeCompare(a.ended ?? '') ||
        (b.onset ?? '').localeCompare(a.onset ?? ''),
    );
}

export function useConditionRecords(patientUuid: string) {
  return useTrackedSWR<{ results?: Array<RestConditionRecord> }, Array<ConditionRecord>>(
    patientUuid ? `${restBaseUrl}/condition?patientUuid=${patientUuid}&includeInactive=true&v=${CONDITION_RECORD_REP}` : null,
    mapConditionRecords,
  );
}

// SEC[P2|AUTHZ|SEC-0490]: resolving / reactivating / deleting a problem from the phone relies on the server's "Edit Conditions" privilege only (buttons are display only); a delete is a void with no reason asked and no audit beyond core — review with W-20 (audit) before production
/** The ONE write of "Mark resolved" (endDate = the day it resolved) or "Mark active again" (no endDate). */
export function setConditionStatus(conditionUuid: string, status: 'ACTIVE' | 'INACTIVE', endDate?: string) {
  return openmrsFetch(`${restBaseUrl}/condition/${conditionUuid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: status === 'INACTIVE' ? { clinicalStatus: 'INACTIVE', endDate } : { clinicalStatus: 'ACTIVE', endDate: null },
  });
}

/** The ONE write of the Delete confirm (the server voids the condition). */
export function deleteCondition(conditionUuid: string) {
  return openmrsFetch(`${restBaseUrl}/condition/${conditionUuid}`, { method: 'DELETE' });
}
