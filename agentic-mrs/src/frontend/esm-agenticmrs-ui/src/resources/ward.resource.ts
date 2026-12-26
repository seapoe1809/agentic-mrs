/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { readFresh, saveAndSettle } from '../utils/settle';
import { SECOND_STEP_MS, within } from '../utils/within';
import { saveOnce } from '../utils/client-uuid';
import { ownedBy, verifyEncounter } from './verify.resource';
import { useMemo } from 'react';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverMessage } from '../utils/errors';
import { PAGE_SIZE } from './paging';
import { useTrackedSWR } from './use-tracked-swr';
import { type RawEncounterProvider, onePersonInRole } from './encounter-people';

// Wards and beds (TASK-0026 P8; desktop @openmrs/esm-ward-app 12.1 + bedmanagement 7.2 + emrapi 3.5). Existing REST
// only, the calls desktop makes (read from the served bundle, checked live 2026-12-06):
//   GET  /admissionLocation                       wards (Admission Location tag) with bed counts (bedmanagement)
//   GET  /admissionLocation/{ward}?v=…bedLayouts   beds and who is in them
//   GET  /location?tag=Admission Location          wards when bedmanagement is not installed (no bed counts)
//   GET  /emrapi/inpatient/admission               who is admitted, where, since when, any open transfer/discharge request
//   GET  /emrapi/inpatient/request                 admission / transfer requests waiting for a ward
//   GET  /emrapi/configuration                     encounter types, encounter role, disposition concepts (no hard-coding)
//   POST /encounter                                admit (Admission type) / accept transfer (Transfer type) / discharge
//                                                  (Discharge type) at the ward, in the patient's visit; transfer request
//                                                  (Transfer Request type + the disposition obs group), as desktop
//   DELETE /beds/{bedId}?patientUuid=              frees the bed on discharge (only when the patient is in a bed)
// A transfer is two steps, as on desktop: the current ward requests it; the receiving ward accepts it (Admit).

export interface Ward {
  uuid: string;
  name: string;
  totalBeds?: number;
  occupiedBeds?: number;
}

interface RestAdmissionLocation {
  ward?: { uuid: string; display?: string };
  totalBeds?: number;
  occupiedBeds?: number;
}

export function mapWards(raw: { results?: Array<RestAdmissionLocation> } | undefined): Array<Ward> {
  return (raw?.results ?? [])
    .filter((w) => w.ward?.uuid)
    .map((w) => ({ uuid: w.ward!.uuid, name: w.ward!.display ?? '', totalBeds: w.totalBeds, occupiedBeds: w.occupiedBeds }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * BUG-0060: true only when the server says the bedmanagement resource does not exist (404, or REST "Unknown resource").
 * A 500, timeout or dropped connection is a transient error, not a missing module.
 */
export function bedModuleMissing(error: unknown): boolean {
  if (!error) {
    return false;
  }
  return httpStatus(error) === 404 || /unknown resource/i.test(serverMessage(error) ?? '');
}

/**
 * Wards from bedmanagement; if that module is missing (404), the Admission Location tag (same list, no bed counts).
 * Any other error is returned as `error` (the screen shows "Wards didn't load" + Try again; beds are never dropped).
 */
export function useWards() {
  const beds = useTrackedSWR<{ results?: Array<RestAdmissionLocation> }, Array<Ward>>(
    `${restBaseUrl}/admissionLocation?v=custom:(ward:(uuid,display),totalBeds,occupiedBeds)`,
    mapWards,
  );
  const noModule = bedModuleMissing(beds.error);
  const tagged = useTrackedSWR<{ results?: Array<{ uuid: string; display?: string }> }, Array<Ward>>(
    noModule ? `${restBaseUrl}/location?tag=${encodeURIComponent('Admission Location')}&limit=${PAGE_SIZE}&v=custom:(uuid,display)` : null,
    (raw) => (raw?.results ?? []).map((l) => ({ uuid: l.uuid, name: l.display ?? '' })).sort((a, b) => a.name.localeCompare(b.name)),
  );
  if (noModule) {
    return { data: tagged.data, error: tagged.error, isLoading: tagged.isLoading || (!tagged.data && !tagged.error), retry: tagged.retry, bedsModule: false };
  }
  return { data: beds.data, error: beds.error, isLoading: beds.isLoading, retry: beds.retry, bedsModule: true };
}

export interface Bed {
  id?: number;
  uuid: string;
  number: string;
  status?: string;
  patients: Array<{ uuid: string; name: string }>;
}

interface RestBedLayout {
  bedId?: number;
  bedUuid?: string;
  bedNumber?: string;
  status?: string;
  patients?: Array<{ uuid: string; person?: { display?: string } }>;
}

export function mapBeds(raw: { bedLayouts?: Array<RestBedLayout> } | undefined): Array<Bed> {
  return (raw?.bedLayouts ?? [])
    .filter((b) => b.bedUuid)
    .map((b) => ({
      id: b.bedId,
      uuid: b.bedUuid!,
      number: b.bedNumber ?? '',
      status: b.status,
      patients: (b.patients ?? []).map((p) => ({ uuid: p.uuid, name: p.person?.display ?? '' })),
    }))
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
}

const bedsUrl = (wardUuid: string) =>
  `${restBaseUrl}/admissionLocation/${wardUuid}?v=custom:(bedLayouts:(bedNumber,bedId,bedUuid,status,patients:(uuid,person:(display))))`;

export function useWardBeds(wardUuid: string | undefined, enabled: boolean) {
  return useTrackedSWR<{ bedLayouts?: Array<RestBedLayout> }, Array<Bed>>(
    wardUuid && enabled ? bedsUrl(wardUuid) : null,
    mapBeds,
  );
}

const splitDisplay = (disp = '') => {
  const i = disp.indexOf(' - ');
  return i >= 0 ? { name: disp.slice(i + 3), id: disp.slice(0, i) } : { name: disp, id: undefined };
};

export interface Inpatient {
  patientUuid: string;
  patientName: string;
  patientId?: string;
  visitUuid?: string;
  wardUuid?: string;
  wardName?: string;
  /** On this ward since (the admission or transfer encounter that put them here). */
  since?: string;
  admitted?: string;
  request?: { type: 'TRANSFER' | 'DISCHARGE' | 'ADMIT' | string; to?: string };
}

interface RestAdmission {
  visit?: { uuid: string };
  patient?: { uuid: string; display?: string };
  currentInpatientLocation?: { uuid: string; display?: string };
  encounterAssigningToCurrentInpatientLocation?: { encounterDatetime?: string };
  firstAdmissionOrTransferEncounter?: { encounterDatetime?: string };
  currentInpatientRequest?: { dispositionType?: string; dispositionLocation?: { display?: string } | null } | null;
}

export const ADMISSION_REP =
  'custom:(visit:(uuid),patient:(uuid,display),currentInpatientLocation:(uuid,display),encounterAssigningToCurrentInpatientLocation:(encounterDatetime),firstAdmissionOrTransferEncounter:(encounterDatetime),currentInpatientRequest:(dispositionType,dispositionLocation:(display)))';

export function mapAdmissions(raw: { results?: Array<RestAdmission> } | undefined): Array<Inpatient> {
  return (raw?.results ?? [])
    .filter((a) => a.patient?.uuid)
    .map((a) => {
      const who = splitDisplay(a.patient!.display);
      const r = a.currentInpatientRequest;
      return {
        patientUuid: a.patient!.uuid,
        patientName: who.name,
        patientId: who.id,
        visitUuid: a.visit?.uuid,
        wardUuid: a.currentInpatientLocation?.uuid,
        wardName: a.currentInpatientLocation?.display,
        since: a.encounterAssigningToCurrentInpatientLocation?.encounterDatetime,
        admitted: a.firstAdmissionOrTransferEncounter?.encounterDatetime,
        request: r?.dispositionType ? { type: r.dispositionType, to: r.dispositionLocation?.display } : undefined,
      };
    })
    .sort((a, b) => a.patientName.localeCompare(b.patientName));
}

// SEC[P2|PHI-ACCESS|SEC-0495]: the ward screens list every admitted patient and every admission/transfer request in all wards to anyone with "Get Visits"/"Get Encounters" (no ward-assignment scope, no read audit); scope by the user's ward and log reads before production
/** Everyone admitted, in every ward (one call; the ward list counts from it, the ward screen filters it). */
export function useInpatients(enabled = true) {
  return useTrackedSWR<{ results?: Array<RestAdmission> }, Array<Inpatient>>(
    enabled ? `${restBaseUrl}/emrapi/inpatient/admission?v=${ADMISSION_REP}` : null,
    mapAdmissions,
  );
}

export interface WardRequest {
  key: string;
  type: 'ADMIT' | 'TRANSFER' | string;
  disposition?: string;
  patientUuid: string;
  patientName: string;
  patientId?: string;
  visitUuid?: string;
  toUuid?: string;
  toName?: string;
  fromName?: string;
  requested?: string;
  requestedBy?: string;
}

interface RestRequest {
  dispositionType?: string;
  disposition?: { display?: string };
  dispositionLocation?: { uuid: string; display?: string } | null;
  patient?: { uuid: string; display?: string };
  visit?: { uuid: string } | null;
  dispositionEncounter?: {
    uuid?: string;
    encounterDatetime?: string;
    location?: { display?: string } | null;
    encounterProviders?: Array<RawEncounterProvider>;
  } | null;
}

export const REQUEST_REP =
  'custom:(dispositionType,disposition:(display),dispositionLocation:(uuid,display),patient:(uuid,display),visit:(uuid),dispositionEncounter:(uuid,encounterDatetime,location:(display),encounterProviders:(voided,encounterRole:(uuid),provider:(uuid,display))))';

/** `requesterRoles`: encounter roles that mean "asked for it" (BUG-0400: by role; none or several = no name). */
export function mapRequests(raw: { results?: Array<RestRequest> } | undefined, requesterRoles: Array<string | undefined>): Array<WardRequest> {
  return (raw?.results ?? [])
    .filter((r) => r.patient?.uuid)
    .map((r) => {
      const who = splitDisplay(r.patient!.display);
      const e = r.dispositionEncounter;
      return {
        key: e?.uuid ?? `${r.patient!.uuid}-${r.dispositionType}`,
        type: r.dispositionType ?? '',
        disposition: r.disposition?.display,
        patientUuid: r.patient!.uuid,
        patientName: who.name,
        patientId: who.id,
        visitUuid: r.visit?.uuid,
        toUuid: r.dispositionLocation?.uuid,
        toName: r.dispositionLocation?.display,
        fromName: e?.location?.display,
        requested: e?.encounterDatetime,
        requestedBy: onePersonInRole(e?.encounterProviders, requesterRoles)?.name,
      };
    })
    .sort((a, b) => (a.requested ?? '').localeCompare(b.requested ?? '')); // first come, first served
}

/**
 * Admission and transfer requests waiting for any ward (one call; filtered per ward on screen). `adtRole` = the role the
 * phone's own requests are saved with (emrapi clinicianEncounterRole); a desktop request sits on a note (Clinician).
 */
export function useWardRequests(adtRole?: string) {
  const config = useConfig<AgenticConfig>();
  return useTrackedSWR<{ results?: Array<RestRequest> }, Array<WardRequest>>(
    `${restBaseUrl}/emrapi/inpatient/request?dispositionType=ADMIT,TRANSFER&v=${REQUEST_REP}`,
    (raw) => mapRequests(raw, [adtRole, config?.visitNote?.encounterRoleUuid]),
  );
}

// ---------------- emrapi configuration (encounter types, role, disposition concepts) ----------------

export interface AdtConfig {
  admissionType?: string;
  transferType?: string;
  dischargeType?: string;
  transferRequestType?: string;
  encounterRole?: string;
  dispositionSet?: string;
  dispositionConcept?: string;
  transferLocationConcept?: string;
  /** Disposition answer for "transfer within the hospital", as the server's dispositions list it (e.g. CIEL:167731). */
  transferDisposition?: string;
  /** TASK-0042 #7: disposition answer for "admit", as the server lists it (e.g. CIEL:168619). */
  admitDisposition?: string;
  /** TASK-0042 #7: the concept that carries the ward of an admission request (dispositionDescriptor). */
  admissionLocationConcept?: string;
  /** Encounter type for an admission request made on the phone (emrapi visitNoteEncounterType is NOT used: see below). */
  admissionRequestType?: string;
  /**
   * TASK-0042 (coordinator check 2026-12-10): the disposition answers' concept UUIDS on this server (code -> uuid), read
   * from the disposition concept's answers. Obs values are sent as uuids; the code is only a fallback.
   */
  dispositionUuids?: Record<string, string>;
}

interface RestEmrConfig {
  admissionEncounterType?: { uuid: string };
  transferWithinHospitalEncounterType?: { uuid: string };
  exitFromInpatientEncounterType?: { uuid: string };
  transferRequestEncounterType?: { uuid: string };
  clinicianEncounterRole?: { uuid: string };
  dispositions?: Array<{ type?: string; conceptCode?: string }>;
  dispositionDescriptor?: {
    dispositionSetConcept?: { uuid: string };
    dispositionConcept?: { uuid: string };
    internalTransferLocationConcept?: { uuid: string };
    admissionLocationConcept?: { uuid: string };
  };
}

export const EMR_CONFIG_REP =
  'custom:(admissionEncounterType:ref,transferWithinHospitalEncounterType:ref,exitFromInpatientEncounterType:ref,transferRequestEncounterType:ref,clinicianEncounterRole:ref,dispositions,dispositionDescriptor:(dispositionSetConcept:ref,dispositionConcept:ref,internalTransferLocationConcept:ref,admissionLocationConcept:ref))';

export function mapEmrConfig(c: RestEmrConfig | undefined): AdtConfig {
  const d = c?.dispositionDescriptor;
  return {
    admissionType: c?.admissionEncounterType?.uuid,
    transferType: c?.transferWithinHospitalEncounterType?.uuid,
    dischargeType: c?.exitFromInpatientEncounterType?.uuid,
    transferRequestType: c?.transferRequestEncounterType?.uuid,
    encounterRole: c?.clinicianEncounterRole?.uuid,
    dispositionSet: d?.dispositionSetConcept?.uuid,
    dispositionConcept: d?.dispositionConcept?.uuid,
    transferLocationConcept: d?.internalTransferLocationConcept?.uuid,
    transferDisposition: c?.dispositions?.find((x) => x.type === 'TRANSFER')?.conceptCode,
    admitDisposition: c?.dispositions?.find((x) => x.type === 'ADMIT')?.conceptCode,
    admissionLocationConcept: d?.admissionLocationConcept?.uuid,
    // TASK-0042 #7: an admission request is a disposition (emrapi finds the newest disposition obs of the visit, any
    // encounter type). The phone files it under the Transfer Request type (an ADT request, not a clinical note, so it
    // never counts as a note in Finish visit or Notes). A dedicated "Admission Request" type = DEFERRED 2026-12-10.
    admissionRequestType: c?.transferRequestEncounterType?.uuid,
  };
}

/** "CIEL: 167731" / "CIEL:167731" -> "CIEL:167731" (mapping display vs disposition conceptCode). */
const normCode = (s: string) => s.replace(/\s+/g, '').toUpperCase();

/** Disposition concept answers -> { "CIEL:167731": "<answer concept uuid>" }. */
export function mapDispositionAnswers(raw: { answers?: Array<{ uuid: string; mappings?: Array<{ display?: string }> }> } | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of raw?.answers ?? []) {
    for (const m of a.mappings ?? []) {
      if (m.display) {
        out[normCode(m.display)] = a.uuid;
      }
    }
  }
  return out;
}

/** The answer concept uuid for a disposition code; the code itself when the server did not list it (REST resolves codes). */
export function dispositionValue(code: string | undefined, c: AdtConfig): string | undefined {
  return code ? (c.dispositionUuids?.[normCode(code)] ?? code) : undefined;
}

export function useAdtConfig(enabled = true) {
  const base = useTrackedSWR<RestEmrConfig, AdtConfig>(enabled ? `${restBaseUrl}/emrapi/configuration?v=${EMR_CONFIG_REP}` : null, mapEmrConfig);
  const answers = useTrackedSWR<Parameters<typeof mapDispositionAnswers>[0], Record<string, string>>(
    base.data?.dispositionConcept ? `${restBaseUrl}/concept/${base.data.dispositionConcept}?v=custom:(answers:(uuid,mappings:(display)))` : null,
    mapDispositionAnswers,
  );
  const data = useMemo(
    () => (base.data ? { ...base.data, ...(answers.data ? { dispositionUuids: answers.data } : {}) } : undefined),
    [base.data, answers.data],
  );
  return { ...base, data };
}

/** Which writes this server can do (all needed metadata present). Missing pieces hide the button, never guess. */
export function adtSupport(c: AdtConfig | undefined) {
  return {
    admit: Boolean(c?.admissionType && c.transferType),
    discharge: Boolean(c?.dischargeType),
    transfer: Boolean(c?.transferRequestType && c.dispositionSet && c.dispositionConcept && c.transferLocationConcept && c.transferDisposition),
    /** TASK-0042 #7: an admission request from the phone needs the ADMIT disposition and the admission-location concept. */
    request: Boolean(c?.admissionRequestType && c.dispositionSet && c.dispositionConcept && c.admissionLocationConcept && c.admitDisposition),
  };
}

// ---------------- writes ----------------

export interface AdtWho {
  providerUuid?: string;
}

function encounterBody(patientUuid: string, type: string, wardUuid: string, visitUuid: string | undefined, c: AdtConfig, who: AdtWho, obs?: Array<unknown>) {
  return {
    patient: patientUuid,
    encounterType: type,
    location: wardUuid,
    ...(visitUuid ? { visit: visitUuid } : {}),
    ...(who.providerUuid && c.encounterRole ? { encounterProviders: [{ provider: who.providerUuid, encounterRole: c.encounterRole }] } : {}),
    ...(obs ? { obs } : {}),
  };
}

/** Admit (ADMIT request) or accept a transfer (TRANSFER request) into this ward: one encounter. */
export function buildAdmitBody(req: WardRequest, wardUuid: string, c: AdtConfig, who: AdtWho) {
  return encounterBody(req.patientUuid, req.type === 'TRANSFER' ? c.transferType! : c.admissionType!, wardUuid, req.visitUuid, c, who);
}

export function buildDischargeBody(p: Inpatient, wardUuid: string, c: AdtConfig, who: AdtWho) {
  return encounterBody(p.patientUuid, c.dischargeType!, wardUuid, p.visitUuid, c, who);
}

/** Transfer request from this ward to another (desktop's disposition obs group). */
export function buildTransferRequestBody(p: Inpatient, fromWardUuid: string, toWardUuid: string, c: AdtConfig, who: AdtWho) {
  return encounterBody(p.patientUuid, c.transferRequestType!, fromWardUuid, p.visitUuid, c, who, [
    {
      concept: c.dispositionSet,
      groupMembers: [
        { concept: c.transferLocationConcept, value: toWardUuid },
        { concept: c.dispositionConcept, value: dispositionValue(c.transferDisposition, c) },
      ],
    },
  ]);
}

/**
 * TASK-0042 #7: admission request from the chart (the patient is not on a ward yet): the disposition obs group with the
 * ADMIT answer and the ward, in the patient's active visit, at the session location. The ward's Requests tab lists it.
 */
export function buildAdmissionRequestBody(
  p: { patientUuid: string; visitUuid: string },
  toWardUuid: string,
  locationUuid: string | undefined,
  c: AdtConfig,
  who: AdtWho,
) {
  return encounterBody(p.patientUuid, c.admissionRequestType!, locationUuid ?? toWardUuid, p.visitUuid, c, who, [
    {
      concept: c.dispositionSet,
      groupMembers: [
        { concept: c.admissionLocationConcept, value: toWardUuid },
        { concept: c.dispositionConcept, value: dispositionValue(c.admitDisposition, c) },
      ],
    },
  ]);
}

const postEncounter = (body: unknown) =>
  openmrsFetch(`${restBaseUrl}/encounter`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body as Record<string, unknown> });

/** TASK-0052: client uuids for one ward tap, by step ('admit', 'request', 'transfer', 'discharge'). */
export type WardUuids = (step: string) => string;

/**
 * TASK-0052 (ADR 0014): one ADT encounter with its client uuid; a lost reply is read back by uuid (found for this
 * patient = saved). Without `uuids` the body and the call are as before.
 */
async function postEncounterOnce(body: { patient: string }, step: string, uuids?: WardUuids) {
  if (!uuids) {
    await postEncounter(body);
    return 'saved' as const;
  }
  const uuid = uuids(step);
  const res = await saveOnce({ uuid, post: () => postEncounter({ ...body, uuid }), verify: verifyEncounter, sameRecord: ownedBy(body.patient) });
  return res.outcome;
}

/** The discharge was saved but the bed is still marked taken. */
export class BedNotFreed extends Error {
  constructor(public cause: unknown) {
    super('discharged, bed not freed');
  }
}

// SEC[P2|AUTHZ|SEC-0496]: admit / transfer request / discharge rely on the server's "Add Encounters" privilege only (no ward-nurse or clinician role check, no check that the user works on this ward); review against the nurse/clinician personas (BUG-0012) before production
export function admit(req: WardRequest, wardUuid: string, c: AdtConfig, who: AdtWho, uuids?: WardUuids) {
  return postEncounterOnce(buildAdmitBody(req, wardUuid, c, who), 'admit', uuids);
}

export function requestTransfer(p: Inpatient, fromWardUuid: string, toWardUuid: string, c: AdtConfig, who: AdtWho, uuids?: WardUuids) {
  return postEncounterOnce(buildTransferRequestBody(p, fromWardUuid, toWardUuid, c, who), 'transfer', uuids);
}

/**
 * TASK-0042 #7: one tap. "Request" = the request encounter only (the ward admits). "Admit now" (users with ward.admit) =
 * the request, then the Admission encounter at the ward (2 calls on one tap, as desktop's "admit" after a request).
 * If the second call fails the request still stands and the ward can admit from its Requests tab.
 */
// SEC[P2|AUTHZ|SEC-1140]: admission request / "Admit now" from the chart rely on the server's "Add Encounters" privilege and the phone's ward.admit button only (no admitting-clinician role, no check that the ward accepts admissions); review with the persona matrix (BUG-0012) before production
export async function requestAdmission(
  p: { patientUuid: string; visitUuid: string },
  toWardUuid: string,
  locationUuid: string | undefined,
  c: AdtConfig,
  who: AdtWho,
  now = false,
  uuids?: WardUuids,
) {
  // TASK-0052: each of the two calls has its own uuid; a retry of the whole tap finds the request already saved (by
  // uuid) and goes on to the admission, so neither is written twice
  let outcome = await postEncounterOnce(buildAdmissionRequestBody(p, toWardUuid, locationUuid, c, who), 'request', uuids);
  if (now) {
    try {
      outcome = await postEncounterOnce(encounterBody(p.patientUuid, c.admissionType!, toWardUuid, p.visitUuid, c, who), 'admit', uuids);
    } catch (e) {
      throw new AdmitAfterRequestFailed(e);
    }
  }
  return outcome;
}

/** The admission request was saved; the admission itself was not (the ward admits from Requests). */
export class AdmitAfterRequestFailed extends Error {
  constructor(public cause: unknown) {
    super('request saved, admission not saved');
  }
}

// ---------------- TASK-0042 #3: is this patient admitted? ----------------

export interface PatientStay extends Inpatient {
  /** Day of stay: the admission day is day 1 (calendar days, local time). */
  day?: number;
}

/** Day of stay, admission day = 1. */
export function dayOfStay(admitted: string | undefined, now = new Date()): number | undefined {
  const a = admitted ? new Date(admitted) : undefined;
  if (!a || Number.isNaN(a.getTime())) {
    return undefined;
  }
  const d0 = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const d1 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.max(1, Math.round((d1 - d0) / 86_400_000) + 1);
}

/**
 * The patient's current stay, or null when not admitted. Reuses the all-wards list (same SWR key as the ward screens:
 * no extra call when they were open; emrapi 3.5 has no per-patient filter checked live, 2026-12-10).
 */
// SEC[P2|PHI-ACCESS|SEC-1171]: every chart open (summary header, assistant context) reads the hospital-wide inpatient list to find ONE patient's stay, so any chart viewer's browser receives every admitted patient's name, ward and requests; needs a per-patient server filter (or a patient-scoped endpoint) and read audit before production
export function usePatientStay(patientUuid: string, now?: Date): { data: PatientStay | null | undefined; error?: Error } {
  const all = useInpatients(Boolean(patientUuid));
  const list = all.data;
  const at = now?.getTime();
  const data = useMemo(() => {
    if (list === undefined) {
      return undefined;
    }
    const stay = list.find((p) => p.patientUuid === patientUuid);
    return stay ? { ...stay, day: dayOfStay(stay.admitted ?? stay.since, at === undefined ? new Date() : new Date(at)) } : null;
  }, [list, patientUuid, at]);
  return { data, error: all.error };
}

/** Bed of one patient on a ward (only fetched for an admitted patient on a ward with beds). */
export function bedOfPatient(beds: Array<Bed> | undefined, patientUuid: string): Bed | undefined {
  return (beds ?? []).find((b) => b.patients.some((x) => x.uuid === patientUuid));
}

// ---------------- TASK-0042 #8: who needs attention on a ward ----------------

export type WardVitalsState = 'none' | 'due' | 'ok';

/** "Vitals due" when the newest vitals are older than `dueHours` (or none since yesterday). */
export function wardVitalsState(lastAt: string | undefined, dueHours: number, now = new Date()): { state: WardVitalsState; hours?: number } {
  if (!lastAt) {
    return { state: 'none' };
  }
  const hours = Math.max(0, Math.floor((now.getTime() - new Date(lastAt).getTime()) / 3_600_000));
  return { state: hours >= dueHours ? 'due' : 'ok', hours };
}

/**
 * Takes one patient out of a bed. BUG-0448: the discharge is saved already, so each step has a time limit. After a lost
 * reply the ward's beds are read: the patient is not in the bed = freed. The same tap again looks first.
 */
export function freeBed(bedId: number, patientUuid: string, wardUuid: string) {
  return saveAndSettle({
    key: `free-bed|${bedId}|${patientUuid}`,
    // SEC[P4|INPUT|SEC-1185]: patientUuid goes into the query string without encodeURIComponent (server-sourced uuid today); encode it like the other ward calls
    post: () => within(openmrsFetch(`${restBaseUrl}/beds/${bedId}?patientUuid=${patientUuid}`, { method: 'DELETE' }), SECOND_STEP_MS),
    read: async () => {
      const raw = await within(readFresh<{ bedLayouts?: Array<RestBedLayout> }>(bedsUrl(wardUuid)), SECOND_STEP_MS);
      if (!Array.isArray(raw?.bedLayouts)) {
        throw new Error('no beds in the reply');
      }
      return mapBeds(raw);
    },
    done: (beds) => Boolean(beds) && !beds!.some((b) => b.id === bedId && b.patients.some((x) => x.uuid === patientUuid)),
  });
}

/** ONE "Discharge" tap: the discharge encounter, then (only when the patient is in a bed) free the bed, as desktop. */
export async function discharge(p: Inpatient, wardUuid: string, c: AdtConfig, who: AdtWho, bedId?: number, uuids?: WardUuids) {
  const outcome = await postEncounterOnce(buildDischargeBody(p, wardUuid, c, who), 'discharge', uuids);
  if (bedId === undefined) {
    return outcome;
  }
  try {
    await freeBed(bedId, p.patientUuid, wardUuid);
  } catch (e) {
    throw new BedNotFreed(e);
  }
  return outcome;
}
