/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { PAGE_SIZE } from './paging';
import { useTrackedSWR } from './use-tracked-swr';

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

/** Wards from bedmanagement; if that module is missing, the Admission Location tag (same list, no bed counts). */
export function useWards() {
  const beds = useTrackedSWR<{ results?: Array<RestAdmissionLocation> }, Array<Ward>>(
    `${restBaseUrl}/admissionLocation?v=custom:(ward:(uuid,display),totalBeds,occupiedBeds)`,
    mapWards,
  );
  const tagged = useTrackedSWR<{ results?: Array<{ uuid: string; display?: string }> }, Array<Ward>>(
    beds.error ? `${restBaseUrl}/location?tag=${encodeURIComponent('Admission Location')}&limit=${PAGE_SIZE}&v=custom:(uuid,display)` : null,
    (raw) => (raw?.results ?? []).map((l) => ({ uuid: l.uuid, name: l.display ?? '' })).sort((a, b) => a.name.localeCompare(b.name)),
  );
  return beds.error
    ? { data: tagged.data, error: tagged.error, isLoading: tagged.isLoading || (!tagged.data && !tagged.error), retry: tagged.retry, bedsModule: false }
    : { data: beds.data, error: undefined, isLoading: beds.isLoading, retry: beds.retry, bedsModule: true };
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

export function useWardBeds(wardUuid: string | undefined, enabled: boolean) {
  return useTrackedSWR<{ bedLayouts?: Array<RestBedLayout> }, Array<Bed>>(
    wardUuid && enabled
      ? `${restBaseUrl}/admissionLocation/${wardUuid}?v=custom:(bedLayouts:(bedNumber,bedId,bedUuid,status,patients:(uuid,person:(display))))`
      : null,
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
export function useInpatients() {
  return useTrackedSWR<{ results?: Array<RestAdmission> }, Array<Inpatient>>(
    `${restBaseUrl}/emrapi/inpatient/admission?v=${ADMISSION_REP}`,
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
    encounterProviders?: Array<{ provider?: { display?: string } }>;
  } | null;
}

export const REQUEST_REP =
  'custom:(dispositionType,disposition:(display),dispositionLocation:(uuid,display),patient:(uuid,display),visit:(uuid),dispositionEncounter:(uuid,encounterDatetime,location:(display),encounterProviders:(provider:(display))))';

export function mapRequests(raw: { results?: Array<RestRequest> } | undefined): Array<WardRequest> {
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
        requestedBy: e?.encounterProviders?.[0]?.provider?.display?.replace(/^.*? - /, ''),
      };
    })
    .sort((a, b) => (a.requested ?? '').localeCompare(b.requested ?? '')); // first come, first served
}

/** Admission and transfer requests waiting for any ward (one call; filtered per ward on screen). */
export function useWardRequests() {
  return useTrackedSWR<{ results?: Array<RestRequest> }, Array<WardRequest>>(
    `${restBaseUrl}/emrapi/inpatient/request?dispositionType=ADMIT,TRANSFER&v=${REQUEST_REP}`,
    mapRequests,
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
  };
}

export const EMR_CONFIG_REP =
  'custom:(admissionEncounterType:ref,transferWithinHospitalEncounterType:ref,exitFromInpatientEncounterType:ref,transferRequestEncounterType:ref,clinicianEncounterRole:ref,dispositions,dispositionDescriptor:(dispositionSetConcept:ref,dispositionConcept:ref,internalTransferLocationConcept:ref))';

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
  };
}

export function useAdtConfig(enabled = true) {
  return useTrackedSWR<RestEmrConfig, AdtConfig>(enabled ? `${restBaseUrl}/emrapi/configuration?v=${EMR_CONFIG_REP}` : null, mapEmrConfig);
}

/** Which writes this server can do (all needed metadata present). Missing pieces hide the button, never guess. */
export function adtSupport(c: AdtConfig | undefined) {
  return {
    admit: Boolean(c?.admissionType && c.transferType),
    discharge: Boolean(c?.dischargeType),
    transfer: Boolean(c?.transferRequestType && c.dispositionSet && c.dispositionConcept && c.transferLocationConcept && c.transferDisposition),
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
        { concept: c.dispositionConcept, value: c.transferDisposition },
      ],
    },
  ]);
}

const postEncounter = (body: unknown) =>
  openmrsFetch(`${restBaseUrl}/encounter`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body as Record<string, unknown> });

/** The discharge was saved but the bed is still marked taken. */
export class BedNotFreed extends Error {
  constructor(public cause: unknown) {
    super('discharged, bed not freed');
  }
}

// SEC[P2|AUTHZ|SEC-0496]: admit / transfer request / discharge rely on the server's "Add Encounters" privilege only (no ward-nurse or clinician role check, no check that the user works on this ward); review against the nurse/clinician personas (BUG-0012) before production
export function admit(req: WardRequest, wardUuid: string, c: AdtConfig, who: AdtWho) {
  return postEncounter(buildAdmitBody(req, wardUuid, c, who));
}

export function requestTransfer(p: Inpatient, fromWardUuid: string, toWardUuid: string, c: AdtConfig, who: AdtWho) {
  return postEncounter(buildTransferRequestBody(p, fromWardUuid, toWardUuid, c, who));
}

/** ONE "Discharge" tap: the discharge encounter, then (only when the patient is in a bed) free the bed, as desktop. */
export async function discharge(p: Inpatient, wardUuid: string, c: AdtConfig, who: AdtWho, bedId?: number) {
  await postEncounter(buildDischargeBody(p, wardUuid, c, who));
  if (bedId === undefined) {
    return;
  }
  try {
    await openmrsFetch(`${restBaseUrl}/beds/${bedId}?patientUuid=${p.patientUuid}`, { method: 'DELETE' });
  } catch (e) {
    throw new BedNotFreed(e);
  }
}
