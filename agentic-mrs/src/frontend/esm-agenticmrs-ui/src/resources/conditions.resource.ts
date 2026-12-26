/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import useSWR from 'swr';
import { ending } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { readFresh, saveAndSettle } from '../utils/settle';
import type { ConditionItem, ConditionSummary } from './patient-summary.resource';
import { useTrackedSWR } from './use-tracked-swr';
import { ownedBy, verifyCondition } from './verify.resource';
import { saveOnce } from '../utils/client-uuid';

// Diagnoses / problem list (TASK-0022, W-21 "edit conditions"; owner go-ahead 2026-12-04). SHARED: TASK-0023 (AI
// charting) imports searchDiagnoses + addConditions to save diagnoses the clinician accepted from a note. Keep the
// exported signatures stable.
//
// Search is the REST concept search limited to the Diagnosis concept class (as @openmrs/esm-patient-conditions-app).
// Writes go to core REST POST /condition for coded ({condition: {coded}}) and free text ({condition: {nonCoded}})
// alike (TASK-0052, ADR 0014: fhir2 4.3.0 ignores a client id on POST /Condition, so a retry made a duplicate; REST
// keeps the client uuid). Free text was never kept by fhir2 4.3.0 either (it drops code.text without a coding;
// verified live 2026-12-04). Both land in the same condition table, so fhir2 reads still list them. Reads use REST /condition for the same reason
// (FHIR returns code=null for non-coded rows). Nothing here decides a diagnosis: the caller passes what a human chose,
// and nothing is written except from addConditions, which the UI calls only from an explicit Save tap.

/** CIEL / core "Diagnosis" concept class (O3 conditions-app default `conditionConceptClassUuid`). */
export const DIAGNOSIS_CONCEPT_CLASS_UUID = '8d4918b0-c2cc-11de-8d13-0010c6dffd0f';

export interface DiagnosisOption {
  /** Concept uuid. */
  uuid: string;
  display: string;
  /** TASK-0041 #3: the code that found it ("E11.9"), when the query was a code. */
  code?: string;
}

export type ConditionStatus = 'active' | 'inactive';

/** One diagnosis to record. Exactly one of `concept` (coded) or `freeText` (non-coded) must be set. */
export interface ConditionInput {
  concept?: DiagnosisOption;
  freeText?: string;
  status: ConditionStatus;
  /** Onset as a calendar date, YYYY-MM-DD (optional). */
  onsetDate?: string;
  /** TASK-0052: client uuid, minted when the item is picked and kept across retries (ADR 0014). */
  uuid?: string;
}

export interface AddConditionsResult {
  /** In input order; `uuid` is the new condition's uuid. */
  saved: Array<{ input: ConditionInput; uuid: string; /** TASK-0052: `already-saved` = a lost reply, found by uuid. */ outcome?: 'saved' | 'already-saved' }>;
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

// ---------------- TASK-0041 #3: code search (ICD-10 "E11.9" finds Diabetes mellitus, type 2) ----------------
// The name search only finds a code when it is part of the name. A code-shaped query ALSO asks core REST for the
// concept mapped to that code (`concept?code=&source=`, exact match, verified live 2026-12-10), in each configured
// source; a 3-character ICD-10 category ("E11") also tries its ".9" (unspecified) code. Matches go first, de-duplicated.

/** "E11", "e11.9", "I10", "J45.909": ICD-10 shaped (letter, 2 digits, optional decimals). */
export const ICD_CODE_SHAPE = /^[A-Z]\d{2}(?:\.\d{1,4})?$/i;

export function isCodeQuery(q: string): boolean {
  return ICD_CODE_SHAPE.test(q.trim());
}

/** Codes to look up for a code-shaped query ("e11" -> ["E11", "E11.9"]). */
export function codeCandidates(q: string): Array<string> {
  const c = q.trim().toUpperCase();
  if (!isCodeQuery(c)) {
    return [];
  }
  return c.includes('.') ? [c] : [c, `${c}.9`];
}

export function codeSearchUrl(code: string, source: string): string {
  return `${restBaseUrl}/concept?code=${encodeURIComponent(code)}&source=${encodeURIComponent(source)}&v=custom:(uuid,display,conceptClass:(uuid))`;
}

/** Code hits first (only Diagnosis-class concepts), then name hits, each concept once. */
export function mergeDiagnosisOptions(
  byCode: Array<DiagnosisOption>,
  byName: Array<DiagnosisOption> | undefined,
): Array<DiagnosisOption> {
  const seen = new Set<string>();
  return [...byCode, ...(byName ?? [])].filter((o) => (seen.has(o.uuid) ? false : (seen.add(o.uuid), true)));
}

/** The same search as an SWR hook for pickers (cached per query). Code-shaped queries also search by code. */
export function useDiagnosisSearch(q: string, conceptClassUuid?: string) {
  const query = q.trim();
  const config = useConfig<{ problems?: { codeSources?: Array<string> } }>();
  const sources = config?.problems?.codeSources?.length ? config.problems.codeSources : ['ICD-10-WHO'];
  const klass = conceptClassUuid || DIAGNOSIS_CONCEPT_CLASS_UUID;
  const byName = useTrackedSWR<{ results: Array<{ uuid: string; display: string }> }, Array<DiagnosisOption>>(
    query.length >= 2 ? diagnosisSearchUrl(query, klass) : null,
    mapDiagnosisOptions,
  );
  const codes = codeCandidates(query);
  const byCode = useSWR<Array<DiagnosisOption>>(
    codes.length ? ['amrs-dx-code', klass, ...codes, '|', ...sources] : null,
    async () => {
      const hits = await Promise.all(
        codes.flatMap((code) =>
          sources.map((src) =>
            openmrsFetch<{ results?: Array<{ uuid: string; display: string; conceptClass?: { uuid?: string } }> }>(
              codeSearchUrl(code, src),
            )
              .then((r) =>
                (r.data?.results ?? [])
                  .filter((c) => !c.conceptClass?.uuid || c.conceptClass.uuid === klass)
                  .map((c) => ({ uuid: c.uuid, display: c.display, code })),
              )
              .catch(() => [] as Array<DiagnosisOption>),
          ),
        ),
      );
      return hits.flat();
    },
    { shouldRetryOnError: false },
  );
  if (!codes.length) {
    return byName;
  }
  const waiting = !byCode.data && !byCode.error;
  return {
    ...byName,
    // Name search failed but a code matched: still offer the code match.
    error: byCode.data?.length ? undefined : byName.error,
    data: waiting || (!byName.data && !byName.error) ? undefined : mergeDiagnosisOptions(byCode.data ?? [], byName.data),
    isLoading: byName.isLoading || waiting,
  };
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

/**
 * TASK-0052: core REST condition for a CODED diagnosis (verified live 2026-12-16: the client uuid is kept; a retry gets
 * a duplicate-key reply). The recorder and recorded date are the server's creator and date created, as with FHIR.
 */
export function buildRestCodedCondition(patientUuid: string, i: ConditionInput) {
  return {
    ...(i.uuid ? { uuid: i.uuid } : {}),
    patient: patientUuid,
    condition: { coded: i.concept!.uuid },
    clinicalStatus: i.status === 'active' ? 'ACTIVE' : 'INACTIVE',
    ...(i.onsetDate ? { onsetDate: i.onsetDate } : {}),
  };
}

/** Core REST condition for a NON-CODED (free text) diagnosis (verified live). */
export function buildRestNonCodedCondition(patientUuid: string, i: ConditionInput) {
  return {
    ...(i.uuid ? { uuid: i.uuid } : {}),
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
      // TASK-0052: coded and free text both go to REST POST /condition (client uuid kept; FHIR ignored it)
      const post = () =>
        openmrsFetch<{ uuid: string }>(`${restBaseUrl}/condition`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: input.concept ? buildRestCodedCondition(patientUuid, input) : buildRestNonCodedCondition(patientUuid, input),
          signal: opts.signal,
        });
      if (input.uuid) {
        // ADR 0014: a lost reply is read back by uuid; found for this patient = saved, so Try again cannot duplicate it
        const res = await saveOnce({ uuid: input.uuid, post, verify: verifyCondition, sameRecord: ownedBy(patientUuid), signal: opts.signal });
        result.saved.push({ input, uuid: input.uuid, outcome: res.outcome });
      } else {
        const { data } = await post();
        result.saved.push({ input, uuid: data?.uuid as string, outcome: 'saved' });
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

/**
 * The toast outcome of an Add diagnoses save (copy guide §3.1): `already-saved` only when every saved row had reached
 * the server on an earlier try (then "Saved. It reached the server the first time."); any new row = the usual count text.
 */
export function conditionsOutcome(res: Pick<AddConditionsResult, 'saved'>): 'saved' | 'already-saved' {
  return res.saved.length > 0 && res.saved.every((s) => s.outcome === 'already-saved') ? 'already-saved' : 'saved';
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
      ...(c.condition?.coded?.uuid ? { conceptUuid: c.condition.coded.uuid } : {}),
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
  /** TASK-0041 #3: reference codes mapped on the concept ("ICD-10-WHO" -> "E11.9"), as on the server. */
  codes?: Array<{ source: string; code: string }>;
  /** TASK-0041 #3: who recorded it (person name, else user name) and when (ISO). */
  recordedBy?: string;
  recordedOn?: string;
}

interface RestConditionRecord extends RestCondition {
  endDate?: string | null;
  dateCreated?: string | null;
  creator?: { display?: string; person?: { display?: string } | null } | null;
  condition?: {
    coded?: {
      uuid?: string;
      display?: string;
      mappings?: Array<{ conceptReferenceTerm?: { code?: string; conceptSource?: { name?: string } | null } | null }>;
    } | null;
    nonCoded?: string | null;
  };
}

export const CONDITION_RECORD_REP =
  'custom:(uuid,display,clinicalStatus,onsetDate,endDate,voided,dateCreated,creator:(display,person:(display)),condition:(coded:(uuid,display,mappings:(conceptReferenceTerm:(code,conceptSource:(name)))),nonCoded))';

/** TASK-0041 #3: the first code from `sources` (in that order) on a problem, e.g. "E11.9". */
export function problemCode(c: Pick<ConditionRecord, 'codes'>, sources: Array<string>): string | undefined {
  for (const src of sources) {
    const hit = c.codes?.find((x) => x.source.toLowerCase() === src.toLowerCase());
    if (hit) {
      return hit.code;
    }
  }
  return undefined;
}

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
      ...(() => {
        const codes = (c.condition?.coded?.mappings ?? [])
          .map((m) => ({ source: m.conceptReferenceTerm?.conceptSource?.name ?? '', code: m.conceptReferenceTerm?.code ?? '' }))
          .filter((m) => m.source && m.code);
        return codes.length ? { codes } : {};
      })(),
      ...(c.creator?.person?.display || c.creator?.display
        ? { recordedBy: (c.creator?.person?.display || c.creator?.display) as string }
        : {}),
      ...(c.dateCreated ? { recordedOn: c.dateCreated } : {}),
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
/**
 * After a lost reply: core voids the old row on every edit and delete, so a voided (or gone) row = a write is there. What
 * the last sent tap asked for is kept, so a second tap that asks for something else is never called saved.
 */
const asked = new Map<string, string>();
const replaced = (conditionUuid: string, init: { method: string; headers?: Record<string, string>; body?: unknown }) => {
  const wants = `${init.method}|${JSON.stringify(init.body ?? null)}`;
  const old = (c: { voided?: boolean } | undefined) => !c || c.voided === true;
  // BUG-0478: core voids this row, so nothing more can be done with it
  return ending(conditionUuid, saveAndSettle({
    key: `condition|${conditionUuid}`,
    post: () => {
      asked.set(conditionUuid, wants);
      return openmrsFetch(`${restBaseUrl}/condition/${conditionUuid}`, init as Parameters<typeof openmrsFetch>[1]);
    },
    read: () => readFresh<{ voided?: boolean }>(`${restBaseUrl}/condition/${conditionUuid}?v=custom:(uuid,voided)`),
    done: (c) => old(c) && asked.get(conditionUuid) === wants,
    replaced: old,
  }));
};

/** The ONE write of "Mark resolved" (endDate = the day it resolved) or "Mark active again" (no endDate). */
export function setConditionStatus(conditionUuid: string, status: 'ACTIVE' | 'INACTIVE', endDate?: string) {
  return replaced(conditionUuid, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: status === 'INACTIVE' ? { clinicalStatus: 'INACTIVE', endDate } : { clinicalStatus: 'ACTIVE', endDate: null },
  });
}

/**
 * TASK-0041 #3: the ONE write of the Edit sheet: onset (calendar date or none) and status, in one POST. Core voids the
 * old row and returns a new version (see above), so callers re-read the list. Ending a problem keeps the "Mark
 * resolved" path (it asks the end date); Edit to inactive without a date sends no endDate.
 */
export function updateCondition(
  conditionUuid: string,
  patch: { onsetDate: string | null; status: 'ACTIVE' | 'INACTIVE' },
) {
  return replaced(conditionUuid, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {
      onsetDate: patch.onsetDate,
      clinicalStatus: patch.status,
      ...(patch.status === 'ACTIVE' ? { endDate: null } : {}),
    },
  });
}

/** The ONE write of the Delete confirm (the server voids the condition). */
export function deleteCondition(conditionUuid: string) {
  return replaced(conditionUuid, { method: 'DELETE' });
}
