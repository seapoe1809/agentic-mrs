/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { useTrackedSWR } from './use-tracked-swr';

// Recording allergies from the phone (TASK-0022, W-15; owner go-ahead 2026-12-04). Same REST call as
// @openmrs/esm-patient-allergies-app: POST /patient/{uuid}/allergy. Allergens and reactions are the members of the
// configured concept sets (the server's allergy.concept.* settings); free text uses the "Other" concept plus
// nonCodedAllergen / reactionNonCoded. Payload shapes verified live 2026-12-04. Nothing is written except from the
// sheet's Save tap.
//
// "No known allergies": the server keeps patient.allergyStatus ("Unknown" / "No known allergies" / "See list") and
// GET shows it, but webservices.rest 3.6.0 offers no way to SET it (allergyStatus is read-only; verified live), so
// the phone shows the recorded status and does not offer the action (harness/board/DEFERRED.md, W-15).

// TASK-0038 #17: OTHER is the fourth FHIR/O3 allergen type (latex, contrast, ...), chosen by the clinician for free text
export type AllergenType = 'DRUG' | 'FOOD' | 'ENVIRONMENT' | 'OTHER';
export const ALLERGEN_TYPES: ReadonlyArray<AllergenType> = ['DRUG', 'FOOD', 'ENVIRONMENT', 'OTHER'];
export type AllergySeverity = 'mild' | 'moderate' | 'severe';

export interface AllergenOption {
  uuid: string;
  display: string;
  type: AllergenType;
}

export interface ReactionOption {
  uuid: string;
  display: string;
}

type EditingConfig = AgenticConfig['summaryEditing'];

interface RawSet {
  setMembers?: Array<{ uuid: string; display: string; retired?: boolean }>;
}

const setUrl = (uuid: string) => `${restBaseUrl}/concept/${uuid}?v=custom:(uuid,setMembers:(uuid,display,retired))`;

const members = (raw: RawSet | undefined) =>
  (raw?.setMembers ?? []).filter((m) => !m.retired).map((m) => ({ uuid: m.uuid, display: m.display }));

/** All coded allergens (drug, food, environment sets), A–Z, each with its type. Loaded only while the sheet is open. */
export function useAllergenOptions(cfg: EditingConfig | undefined, enabled: boolean) {
  const sets = cfg?.allergenConceptSets;
  const drug = useTrackedSWR<RawSet, Array<AllergenOption>>(enabled && sets?.DRUG ? setUrl(sets.DRUG) : null, (r) => members(r).map((m) => ({ ...m, type: 'DRUG' as const })));
  const food = useTrackedSWR<RawSet, Array<AllergenOption>>(enabled && sets?.FOOD ? setUrl(sets.FOOD) : null, (r) => members(r).map((m) => ({ ...m, type: 'FOOD' as const })));
  const env = useTrackedSWR<RawSet, Array<AllergenOption>>(
    enabled && sets?.ENVIRONMENT ? setUrl(sets.ENVIRONMENT) : null,
    (r) => members(r).map((m) => ({ ...m, type: 'ENVIRONMENT' as const })),
  );
  const parts = [drug, food, env];
  const error = parts.find((p) => p.error)?.error;
  const ready = parts.every((p) => p.data);
  return {
    data: ready ? parts.flatMap((p) => p.data!).sort((a, b) => a.display.localeCompare(b.display)) : undefined,
    error,
    isLoading: !ready && !error,
    retry: () => parts.forEach((p) => p.error && p.retry()),
  };
}

export function useReactionOptions(cfg: EditingConfig | undefined, enabled: boolean) {
  return useTrackedSWR<RawSet, Array<ReactionOption>>(
    enabled && cfg?.allergyReactionsConceptSetUuid ? setUrl(cfg.allergyReactionsConceptSetUuid) : null,
    (r) => members(r).sort((a, b) => a.display.localeCompare(b.display)),
  );
}

export type AllergyStatus = 'unknown' | 'none' | 'list';

export function mapAllergyStatus(raw: { allergyStatus?: string } | undefined): AllergyStatus {
  const s = raw?.allergyStatus;
  return s === 'No known allergies' ? 'none' : s === 'See list' ? 'list' : 'unknown';
}

/** The patient's recorded allergy status (REST; FHIR has no "no known allergies" marker). */
/** TASK-0049: shared by the hook and the summary's early start. */
export const allergyStatusUrl = (patientUuid: string) => `${restBaseUrl}/patient/${patientUuid}?v=custom:(uuid,allergyStatus)`;

export function useAllergyStatus(patientUuid: string) {
  return useTrackedSWR<{ allergyStatus?: string }, AllergyStatus>(
    patientUuid ? allergyStatusUrl(patientUuid) : null,
    mapAllergyStatus,
  );
}

export interface AllergyDraft {
  /** Coded allergen, or free text (then `freeTextType` says which kind). */
  allergen?: AllergenOption;
  freeText?: string;
  freeTextType?: AllergenType;
  reactions: Array<ReactionOption>;
  /** Extra reaction typed by the clinician (stored as "Other" + reactionNonCoded). */
  otherReaction?: string;
  severity?: AllergySeverity;
  comment?: string;
}

export function allergyDraftErrors(d: AllergyDraft): Partial<Record<'allergen' | 'severity', true>> {
  return {
    ...(!d.allergen && !d.freeText?.trim() ? { allergen: true as const } : {}),
    ...(!d.severity ? { severity: true as const } : {}),
  };
}

/**
 * BUG-0013: true when an edit draft says the same as the recorded allergy (after trimming), so Save
 * writes nothing. Reaction order does not matter; an empty comment / other reaction equals none.
 */
export function allergyDraftUnchanged(a: AllergyDraft, b: AllergyDraft): boolean {
  const norm = (d: AllergyDraft) => ({
    allergen: d.allergen ? `c:${d.allergen.uuid}` : `t:${(d.freeText ?? '').trim().toLowerCase()}:${d.freeTextType ?? 'DRUG'}`,
    reactions: d.reactions.map((r) => r.uuid).sort().join(','),
    other: (d.otherReaction ?? '').trim(),
    severity: d.severity ?? '',
    comment: (d.comment ?? '').trim(),
  });
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** REST body for POST /patient/{uuid}/allergy (verified live). `uuid`: TASK-0052 client uuid, new allergies only. */
export function buildAllergyPayload(d: AllergyDraft, cfg: EditingConfig, uuid?: string) {
  const other = cfg.otherNonCodedConceptUuid;
  const allergen = d.allergen
    ? { allergenType: d.allergen.type, codedAllergen: { uuid: d.allergen.uuid } }
    : { allergenType: d.freeTextType ?? 'DRUG', codedAllergen: { uuid: other }, nonCodedAllergen: d.freeText!.trim() };
  const reactions: Array<Record<string, unknown>> = d.reactions.map((r) => ({ reaction: { uuid: r.uuid } }));
  if (d.otherReaction?.trim()) {
    reactions.push({ reaction: { uuid: other }, reactionNonCoded: d.otherReaction.trim() });
  }
  return {
    ...(uuid ? { uuid } : {}),
    allergen,
    severity: { uuid: cfg.allergySeverityConceptUuids[d.severity!] },
    ...(d.comment?.trim() ? { comment: d.comment.trim() } : {}),
    reactions,
  };
}

/** The ONE write. Called only from the Add allergy sheet's Save tap; the caller revalidates (useRevalidatePatient). */
// SEC[P2|AUTHZ|SEC-0341]: allergy writes rely on server privileges only ("Edit Allergies"); no persona check on the phone (owner: persona/security)
export function saveAllergy(patientUuid: string, body: ReturnType<typeof buildAllergyPayload>, signal?: AbortSignal) {
  return openmrsFetch(`${restBaseUrl}/patient/${patientUuid}/allergy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  });
}

// ---------------- edit / delete (TASK-0026 P5; desktop allergies "Edit" / "Delete") ----------------
// REST, verified live 2026-12-05: POST /patient/{p}/allergy/{a} with the same body as add (replaces allergen,
// severity, reactions, comment); DELETE /patient/{p}/allergy/{a} voids it. One write per confirm tap.

export interface AllergyRecord {
  uuid: string;
  /** What the patient reacts to, as recorded (free text shown as typed). */
  name: string;
  type: AllergenType;
  codedUuid?: string;
  freeText?: string;
  severity?: AllergySeverity;
  severityText?: string;
  reactions: Array<{ uuid: string; display: string; nonCoded?: string }>;
  comment?: string;
}

interface RestAllergy {
  uuid: string;
  voided?: boolean;
  allergen?: { allergenType?: string; codedAllergen?: { uuid?: string; display?: string } | null; nonCodedAllergen?: string | null };
  severity?: { uuid?: string; display?: string } | null;
  comment?: string | null;
  reactions?: Array<{ reaction?: { uuid?: string; display?: string }; reactionNonCoded?: string | null }>;
}

export const ALLERGY_REP =
  'custom:(uuid,voided,allergen:(allergenType,codedAllergen:(uuid,display),nonCodedAllergen),severity:(uuid,display),comment,reactions:(reaction:(uuid,display),reactionNonCoded))';

const SEVERITY_RANK: Record<string, number> = { severe: 0, moderate: 1, mild: 2 };

export function mapAllergyRecords(raw: { results?: Array<RestAllergy> } | undefined, cfg: EditingConfig | undefined): Array<AllergyRecord> {
  const sev = cfg?.allergySeverityConceptUuids ?? ({} as Record<AllergySeverity, string>);
  return (raw?.results ?? [])
    .filter((a) => !a.voided)
    .map((a) => {
      const free = a.allergen?.nonCodedAllergen?.trim() || undefined;
      const type = (ALLERGEN_TYPES as ReadonlyArray<string>).includes(a.allergen?.allergenType ?? '')
        ? (a.allergen!.allergenType as AllergenType)
        : 'DRUG';
      const severity = (Object.keys(sev) as Array<AllergySeverity>).find((k) => sev[k] === a.severity?.uuid);
      return {
        uuid: a.uuid,
        name: free ?? a.allergen?.codedAllergen?.display ?? '',
        type,
        codedUuid: a.allergen?.codedAllergen?.uuid,
        freeText: free,
        severity,
        severityText: a.severity?.display,
        reactions: (a.reactions ?? []).map((r) => ({
          uuid: r.reaction?.uuid ?? '',
          display: r.reactionNonCoded?.trim() || r.reaction?.display || '',
          ...(r.reactionNonCoded?.trim() ? { nonCoded: r.reactionNonCoded.trim() } : {}),
        })),
        comment: a.comment?.trim() || undefined,
      };
    })
    .sort((x, y) => (SEVERITY_RANK[x.severity ?? ''] ?? 3) - (SEVERITY_RANK[y.severity ?? ''] ?? 3) || x.name.localeCompare(y.name));
}

/** Every recorded allergy with what editing needs (REST: severity and reaction uuids, free text). */
export function useAllergyRecords(patientUuid: string, cfg: EditingConfig | undefined) {
  return useTrackedSWR<{ results?: Array<RestAllergy> }, Array<AllergyRecord>>(
    patientUuid ? `${restBaseUrl}/patient/${patientUuid}/allergy?v=${ALLERGY_REP}` : null,
    (raw) => mapAllergyRecords(raw, cfg),
  );
}

/** A recorded allergy as the Add/Edit sheet's draft (free text and "Other" reactions stay free text). */
export function recordToDraft(r: AllergyRecord): AllergyDraft {
  const other = r.reactions.find((x) => x.nonCoded);
  return {
    ...(r.freeText
      ? { freeText: r.freeText, freeTextType: r.type }
      : { allergen: { uuid: r.codedUuid ?? '', display: r.name, type: r.type } }),
    reactions: r.reactions.filter((x) => !x.nonCoded).map((x) => ({ uuid: x.uuid, display: x.display })),
    ...(other ? { otherReaction: other.nonCoded } : {}),
    severity: r.severity,
    ...(r.comment ? { comment: r.comment } : {}),
  };
}

// SEC[P2|AUTHZ|SEC-0489]: allergy edit / delete from the phone rely on the server's "Edit Allergies" privilege only (buttons are display only); a delete is a void with no reason asked and no audit beyond core voided-by — review with W-20 (audit) before production
/** The ONE write of the Edit allergy sheet. */
export function updateAllergy(patientUuid: string, allergyUuid: string, body: ReturnType<typeof buildAllergyPayload>) {
  return openmrsFetch(`${restBaseUrl}/patient/${patientUuid}/allergy/${allergyUuid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
}

/** The ONE write of the Delete confirm (the server voids the allergy). */
export function deleteAllergy(patientUuid: string, allergyUuid: string) {
  return openmrsFetch(`${restBaseUrl}/patient/${patientUuid}/allergy/${allergyUuid}`, { method: 'DELETE' });
}
