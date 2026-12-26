/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { fhirBaseUrl } from '@openmrs/esm-framework';
import { ClientUuidError, unknownOutcome } from '../utils/client-uuid';
import { SETTLE_MS, readFresh } from '../utils/settle';
import { SECOND_STEP_MS, within } from '../utils/within';
import { openmrsFetch } from '../utils/server-text';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';
import { useTrackedSWR } from './use-tracked-swr';

// Dispensing (TASK-0026 P7; desktop @openmrs/esm-dispensing-app 1.11). Existing FHIR only, the calls desktop makes
// (read from the served bundle and checked live 2026-12-06):
//   GET   Encounter?_query=encountersWithMedicationRequests&date=ge…  (prescriptions + their MedicationRequest and
//         MedicationDispense resources in one bundle, paged with the "next" link)
//   POST  MedicationDispense   status completed (dispense) | on-hold (pause, with reason) | declined (close, with reason)
//   PATCH MedicationRequest/{id}  merge-patch of the fulfiller-status extension (ON_HOLD / DECLINED, cleared on dispense)
//   GET   Medication/{id}, Medication?code=… (other formulations of the same drug, for substitution)
//   GET   ValueSet/{uuid} (reasons for pause/close, substitution type/reason: CIEL value sets, desktop defaults)
// Quantity units are the order's (dispenseRequest.quantity). No price, bill or stock amount is read or written here:
// billing and stock follow whatever the server does on a dispense (desktop's optional client-side stock call,
// `enableStockDispense`, is off in this distro and is not copied).

export const FULFILLER_STATUS_URL = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus';

export type DispenseStatus = 'toDispense' | 'dispensed' | 'paused' | 'closed';
export type ClosedWhy = 'declined' | 'cancelled' | 'expired' | 'completed';

interface Ref {
  reference?: string;
  display?: string;
}
interface Coding {
  code?: string;
  display?: string;
  system?: string;
}
interface Quantity {
  value?: number;
  unit?: string;
  code?: string;
  system?: string;
}
export interface FhirDosage {
  text?: string;
  timing?: { code?: { text?: string; coding?: Array<Coding> }; repeat?: { duration?: number; durationUnit?: string } };
  asNeededBoolean?: boolean;
  route?: { text?: string; coding?: Array<Coding> };
  doseAndRate?: Array<{ doseQuantity?: Quantity }>;
  additionalInstruction?: Array<{ text?: string }>;
}
export interface FhirMedicationRequest {
  resourceType: 'MedicationRequest';
  id: string;
  status?: string;
  priority?: string;
  identifier?: Array<{ value?: string }>;
  medicationReference?: Ref;
  medicationCodeableConcept?: { text?: string; coding?: Array<Coding> };
  subject?: Ref;
  encounter?: Ref;
  requester?: Ref;
  authoredOn?: string;
  dosageInstruction?: Array<FhirDosage>;
  dispenseRequest?: { quantity?: Quantity; numberOfRepeatsAllowed?: number; validityPeriod?: { start?: string } };
  extension?: Array<{ url?: string; valueCode?: string }>;
}
export interface FhirMedicationDispense {
  resourceType: 'MedicationDispense';
  id?: string;
  status?: string;
  authorizingPrescription?: Array<Ref>;
  medicationReference?: Ref;
  quantity?: Quantity;
  whenHandedOver?: string;
  performer?: Array<{ actor?: Ref }>;
  statusReasonCodeableConcept?: { text?: string; coding?: Array<Coding> };
  substitution?: { wasSubstituted?: boolean };
}
type Resource = FhirMedicationRequest | FhirMedicationDispense | { resourceType: string; id?: string };

export interface DispenseEvent {
  id: string;
  status: string;
  when?: string;
  quantity?: Quantity;
  by?: string;
  reason?: string;
  drug?: string;
  substituted: boolean;
}

export interface Prescription {
  uuid: string;
  number?: string;
  encounterUuid?: string;
  patientUuid: string;
  patientName: string;
  patientId?: string;
  drug: string;
  /** "Medication/{uuid}" when the order is for a formulary drug (needed for substitution). */
  medicationRef?: string;
  authored: string;
  prescriber?: string;
  priority?: string;
  dose?: string;
  instructions?: string;
  quantity?: Quantity;
  refills?: number;
  /** MedicationRequest.status as the server holds it (active, completed, cancelled, …). */
  orderStatus?: string;
  fulfillerStatus?: string;
  status: DispenseStatus;
  closedWhy?: ClosedWhy;
  /** Newest first. */
  dispenses: Array<DispenseEvent>;
  /** Sum of the completed dispenses (same units as the order). */
  dispensed: number;
  raw: FhirMedicationRequest;
}

const idOf = (ref?: string) => (ref?.includes('/') ? ref.split('/')[1] : ref) ?? '';

export function fulfillerStatusOf(r: FhirMedicationRequest): string | undefined {
  return r.extension?.find((e) => e.url === FULFILLER_STATUS_URL)?.valueCode ?? undefined;
}

/** "Nick Example (OpenMRS ID: 10004EY)" → name + ID. */
export function splitPatientDisplay(display = ''): { name: string; id?: string } {
  const m = /^(.*?)\s*\((?:[^:()]+):\s*([^)]+)\)\s*$/.exec(display);
  return m ? { name: m[1], id: m[2] } : { name: display };
}

export function drugName(r: { medicationReference?: Ref; medicationCodeableConcept?: { text?: string; coding?: Array<Coding> } }) {
  return r.medicationReference?.display ?? r.medicationCodeableConcept?.text ?? r.medicationCodeableConcept?.coding?.[0]?.display ?? '';
}

/** Dose — route — frequency — for duration (desktop wording), as written by the prescriber. */
export function doseLine(d: FhirDosage | undefined): string | undefined {
  if (!d) {
    return undefined;
  }
  const q = d.doseAndRate?.[0]?.doseQuantity;
  const dur = d.timing?.repeat?.duration;
  const parts = [
    q?.value !== undefined && q?.value !== null ? `${q.value} ${q.unit ?? ''}`.trim() : undefined,
    d.route?.text,
    d.timing?.code?.text,
    d.asNeededBoolean ? 'as needed' : undefined,
    dur ? `for ${dur} ${d.timing?.repeat?.durationUnit ?? ''}`.trim() : undefined,
  ].filter(Boolean);
  return parts.length ? parts.join(' — ') : undefined;
}

function mapDispense(d: FhirMedicationDispense): DispenseEvent {
  return {
    id: d.id ?? '',
    status: d.status ?? '',
    when: d.whenHandedOver,
    quantity: d.quantity,
    by: d.performer?.[0]?.actor?.display?.replace(/^.*? - /, ''),
    reason: d.statusReasonCodeableConcept?.text ?? d.statusReasonCodeableConcept?.coding?.[0]?.display,
    drug: d.medicationReference?.display,
    substituted: Boolean(d.substitution?.wasSubstituted),
  };
}

const newestFirst = (a: DispenseEvent, b: DispenseEvent) => (b.when ?? '').localeCompare(a.when ?? '') || a.id.localeCompare(b.id);

/**
 * The phone's four buckets, from the same facts desktop uses (order status, validity, fulfiller status, dispenses):
 * closed = closed by pharmacy (DECLINED) or no longer dispensable (cancelled/stopped, expired); paused = ON_HOLD;
 * dispensed = fulfiller COMPLETED, order completed, or the latest event is a completed dispense; else to dispense.
 */
export function dispenseStatus(
  r: FhirMedicationRequest,
  events: Array<DispenseEvent>,
  expiryDays: number,
  now = new Date(),
): { status: DispenseStatus; closedWhy?: ClosedWhy } {
  const fs = fulfillerStatusOf(r);
  if (r.status === 'cancelled' || r.status === 'stopped' || r.status === 'entered-in-error') {
    return { status: 'closed', closedWhy: 'cancelled' };
  }
  if (fs === 'DECLINED') {
    return { status: 'closed', closedWhy: 'declined' };
  }
  if (fs === 'ON_HOLD') {
    return { status: 'paused' };
  }
  if (fs === 'COMPLETED' || r.status === 'completed' || events[0]?.status === 'completed') {
    return { status: 'dispensed' };
  }
  const start = r.dispenseRequest?.validityPeriod?.start;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (start && new Date(start).getTime() < startOfToday - expiryDays * 86400000) {
    return { status: 'closed', closedWhy: 'expired' };
  }
  return { status: 'toDispense' };
}

/** BUG-0542: the ordered quantity, with its refills, has all been given (a substitute is counted in the order's units). */
export function fullySupplied(p: Pick<Prescription, 'quantity' | 'refills' | 'dispensed'>): boolean {
  const ordered = (p.quantity?.value ?? 0) * (1 + (p.refills ?? 0));
  return ordered > 0 && p.dispensed >= ordered - 1e-6;
}

const tidy = (n: number) => Math.round(n * 1e6) / 1e6; // 0.1 + 0.2 = 0.3
/** Everything ordered, refills included, less what was given. Undefined = no ordered quantity. */
export function leftToSupply(p: Pick<Prescription, 'quantity' | 'refills' | 'dispensed'>): number | undefined {
  const q = p.quantity?.value ?? 0;
  return q > 0 ? Math.max(0, tidy(q * (1 + (p.refills ?? 0)) - p.dispensed)) : undefined;
}
/** BUG-0570: what the dispense step starts with: the rest of the fill that was begun, else one whole fill. */
export function suggestedQuantity(p: Pick<Prescription, 'quantity' | 'refills' | 'dispensed'>): number | undefined {
  const q = p.quantity?.value;
  if (q === undefined || q <= 0) {
    return q;
  }
  const begun = tidy(p.dispensed - q * Math.floor(tidy(p.dispensed / q)));
  return tidy(q - begun);
}

/** A dispense is possible while the order is still active (not cancelled/completed/expired/closed) and not all given. */
export function canDispense(p: Prescription): boolean {
  return p.status !== 'closed' && p.orderStatus !== 'completed' && !fullySupplied(p);
}

/**
 * BUG-0510: a dispense, pause or close is two writes: the event, then the prescription's own status. When the page goes
 * away between them the second is never sent, and nobody was told. The newest event says what the status must be (the
 * desktop app keeps the same rule), so the phone sees it on the next open and can send the missing step. Undefined =
 * nothing is missing, or it cannot be told (two different events in the same second).
 */
export function missingStatus(p: Pick<Prescription, 'dispenses' | 'fulfillerStatus' | 'orderStatus' | 'closedWhy'>): { code: 'ON_HOLD' | 'DECLINED' | null } | undefined {
  const [last, before] = p.dispenses;
  if (!last?.when || (before?.when === last.when && before.status !== last.status) || p.orderStatus === 'completed' || p.closedWhy === 'cancelled' || p.closedWhy === 'expired') {
    return undefined;
  }
  const now = p.fulfillerStatus;
  if (last.status === 'on-hold' || last.status === 'declined') {
    const code = last.status === 'on-hold' ? 'ON_HOLD' : 'DECLINED';
    return now === code || now === 'COMPLETED' ? undefined : { code };
  }
  return last.status === 'completed' && (now === 'ON_HOLD' || now === 'DECLINED') ? { code: null } : undefined;
}

export function mapPrescriptions(resources: Array<Resource>, expiryDays: number, now = new Date()): Array<Prescription> {
  const dispenses = resources.filter((r) => r.resourceType === 'MedicationDispense') as Array<FhirMedicationDispense>;
  const requests = resources.filter((r) => r.resourceType === 'MedicationRequest') as Array<FhirMedicationRequest>;
  const seen = new Set<string>();
  const out: Array<Prescription> = [];
  for (const r of requests) {
    if (seen.has(r.id)) {
      continue; // the same request can arrive on two pages
    }
    seen.add(r.id);
    const mine = dispenses
      .filter((d) => d.authorizingPrescription?.some((a) => idOf(a.reference) === r.id))
      .filter((d, i, all) => all.findIndex((x) => x.id === d.id) === i)
      .map(mapDispense)
      .sort(newestFirst);
    const who = splitPatientDisplay(r.subject?.display);
    const d0 = r.dosageInstruction?.[0];
    out.push({
      uuid: r.id,
      number: r.identifier?.[0]?.value,
      encounterUuid: idOf(r.encounter?.reference) || undefined,
      patientUuid: idOf(r.subject?.reference),
      patientName: who.name,
      patientId: who.id,
      drug: drugName(r),
      medicationRef: r.medicationReference?.reference,
      authored: r.authoredOn ?? r.dispenseRequest?.validityPeriod?.start ?? '',
      prescriber: r.requester?.display,
      priority: r.priority,
      dose: doseLine(d0),
      instructions: [d0?.text, d0?.additionalInstruction?.[0]?.text].filter(Boolean).join(' ') || undefined,
      quantity: r.dispenseRequest?.quantity,
      refills: r.dispenseRequest?.numberOfRepeatsAllowed,
      orderStatus: r.status,
      fulfillerStatus: fulfillerStatusOf(r),
      ...dispenseStatus(r, mine, expiryDays, now),
      dispenses: mine,
      dispensed: mine.filter((e) => e.status === 'completed').reduce((s, e) => s + (e.quantity?.value ?? 0), 0),
      raw: r,
    });
  }
  return sortPrescriptions(out);
}

/** Waiting work (to dispense, paused): STAT first, then oldest first. Finished work: newest first. */
export function sortPrescriptions(rows: Array<Prescription>): Array<Prescription> {
  const waiting = (p: Prescription) => p.status === 'toDispense' || p.status === 'paused';
  return [...rows].sort((a, b) => {
    if (waiting(a) !== waiting(b)) {
      return Number(waiting(b)) - Number(waiting(a));
    }
    if (waiting(a)) {
      return Number(b.priority === 'stat') - Number(a.priority === 'stat') || a.authored.localeCompare(b.authored);
    }
    return b.authored.localeCompare(a.authored);
  });
}

/** YYYY-MM-DD `days` before `now` (local). */
export function sinceDate(days: number, now = new Date()): string {
  const d = new Date(now.getTime() - days * 86400000 - now.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 10);
}

export function worklistUrl(since: string): string {
  return `${fhirBaseUrl}/Encounter?_query=encountersWithMedicationRequests&_count=${PAGE_SIZE}&date=ge${since}`;
}

// SEC[P2|PHI-ACCESS|SEC-0493]: the dispensing worklist lists every patient's drug orders of the last N days to anyone who can read encounters/medication requests (no pharmacy-location scope, no read audit; desktop's location filter is off in this distro); scope by pharmacy location and log reads before production
export function useDispensingWorklist(days: number, maxPages = 5, now?: Date): PagedResult<Array<Prescription>> {
  return usePagedSWR<Resource, Array<Prescription>>(worklistUrl(sinceDate(days, now)), 'fhir', maxPages, (items) =>
    mapPrescriptions(items, days, now),
  );
}

// ---------------- reasons and substitution options ----------------

export interface CodeOption {
  code: string;
  display: string;
}

interface FhirValueSet {
  compose?: { include?: Array<{ system?: string; concept?: Array<{ code?: string; display?: string }> }> };
}

/** OpenMRS concept answers (the include with no system: codes are concept UUIDs), de-duplicated. */
export function mapValueSet(vs: FhirValueSet | undefined): Array<CodeOption> {
  const out: Array<CodeOption> = [];
  for (const inc of vs?.compose?.include ?? []) {
    if (inc.system) {
      continue;
    }
    for (const c of inc.concept ?? []) {
      if (c.code && c.display && !out.some((o) => o.code === c.code)) {
        out.push({ code: c.code, display: c.display });
      }
    }
  }
  return out;
}

export function useValueSet(uuid: string | undefined) {
  return useTrackedSWR<FhirValueSet, Array<CodeOption>>(uuid ? `${fhirBaseUrl}/ValueSet/${uuid}` : null, mapValueSet);
}

interface FhirMedication {
  id?: string;
  code?: { coding?: Array<Coding>; text?: string };
  extension?: Array<{ url?: string; extension?: Array<{ url?: string; valueString?: string }> }>;
}

const DRUG_NAME_EXT = 'http://fhir.openmrs.org/ext/medicine';

export function medicationName(m: FhirMedication): string {
  const ext = m.extension?.find((e) => e.url === DRUG_NAME_EXT)?.extension?.find((e) => e.url === `${DRUG_NAME_EXT}#drugName`);
  return ext?.valueString ?? m.code?.text ?? m.code?.coding?.[0]?.display ?? '';
}

/**
 * Other formulations of the ordered drug (same concept), for a substitution. Loaded only when the pharmacist asks
 * to substitute. The concept code is the coding with no system (the concept UUID), as desktop reads it.
 */
export function useSubstitutes(medicationRef: string | undefined) {
  const med = useTrackedSWR<FhirMedication, FhirMedication>(medicationRef ? `${fhirBaseUrl}/${medicationRef}` : null, (m) => m);
  const concept = med.data?.code?.coding?.find((c) => !c.system)?.code;
  const list = useTrackedSWR<{ entry?: Array<{ resource?: FhirMedication }> }, Array<CodeOption>>(
    concept ? `${fhirBaseUrl}/Medication?code=${concept}` : null,
    (b) =>
      (b?.entry ?? [])
        .map((e) => e.resource)
        .filter((m): m is FhirMedication => Boolean(m?.id) && `Medication/${m!.id}` !== medicationRef)
        .map((m) => ({ code: `Medication/${m.id}`, display: medicationName(m) })),
  );
  return {
    data: med.error ? undefined : list.data,
    error: med.error ?? list.error,
    isLoading: med.isLoading || list.isLoading || (Boolean(concept) && !list.data && !list.error),
    retry: () => {
      med.retry();
      list.retry();
    },
  };
}

// ---------------- writes ----------------

export interface DispenseDraft {
  quantity: string;
  substitute: boolean;
  /** "Medication/{uuid}" */
  substituteRef?: string;
  substituteName?: string;
  substitutionType?: string;
  substitutionReason?: string;
}

export interface Who {
  providerUuid?: string;
  locationUuid?: string;
}

export type DispenseProblem = 'quantityMissing' | 'quantityNotNumber' | 'quantityNotPositive' | 'noUnits' | 'substituteMissing' | 'typeMissing' | 'reasonMissing';

export function dispenseProblems(p: Prescription, d: DispenseDraft): Array<DispenseProblem> {
  const out: Array<DispenseProblem> = [];
  const q = d.quantity.trim();
  if (!p.quantity?.unit && !p.quantity?.code) {
    out.push('noUnits');
  }
  if (!q) {
    out.push('quantityMissing');
  } else if (!/^\d+(\.\d+)?$/.test(q)) {
    out.push('quantityNotNumber');
  } else if (Number(q) <= 0) {
    out.push('quantityNotPositive');
  }
  if (d.substitute) {
    if (!d.substituteRef) {
      out.push('substituteMissing');
    }
    if (!d.substitutionType) {
      out.push('typeMissing');
    }
    if (!d.substitutionReason) {
      out.push('reasonMissing');
    }
  }
  return out;
}

function baseDispense(p: Prescription, who: Who, now: Date) {
  const r = p.raw;
  const at = now.toISOString();
  return {
    resourceType: 'MedicationDispense',
    authorizingPrescription: [{ reference: `MedicationRequest/${r.id}`, type: 'MedicationRequest' }],
    medicationReference: r.medicationReference,
    medicationCodeableConcept: r.medicationCodeableConcept,
    subject: r.subject,
    ...(who.providerUuid ? { performer: [{ actor: { reference: `Practitioner/${who.providerUuid}` } }] } : {}),
    ...(who.locationUuid ? { location: { reference: `Location/${who.locationUuid}` } } : {}),
    whenHandedOver: at,
    whenPrepared: at,
  };
}

/** Body for POST MedicationDispense (desktop's "Dispense" form, prescription unchanged apart from quantity). */
export function buildDispensePayload(p: Prescription, d: DispenseDraft, who: Who, now = new Date()) {
  const d0 = p.raw.dosageInstruction?.[0];
  const base = baseDispense(p, who, now);
  return {
    ...base,
    status: 'completed',
    ...(d.substitute && d.substituteRef
      ? { medicationReference: { reference: d.substituteRef, display: d.substituteName }, medicationCodeableConcept: undefined }
      : {}),
    quantity: {
      value: Number(d.quantity.trim()),
      unit: p.quantity?.unit,
      code: p.quantity?.code,
      system: p.quantity?.system,
    },
    dosageInstruction: d0
      ? [
          {
            text: [d0.text, d0.additionalInstruction?.[0]?.text].filter(Boolean).join(' ') || undefined,
            timing: d0.timing,
            asNeededBoolean: Boolean(d0.asNeededBoolean),
            route: d0.route,
            doseAndRate: d0.doseAndRate,
          },
        ]
      : undefined,
    substitution: d.substitute
      ? {
          wasSubstituted: true,
          type: { coding: [{ code: d.substitutionType }] },
          reason: [{ coding: [{ code: d.substitutionReason }] }],
        }
      : { wasSubstituted: false },
  };
}

/** Body for a pause (on-hold) or close (declined) event: reason only, no quantity. */
export function buildStatusDispensePayload(p: Prescription, kind: 'pause' | 'close', reasonCode: string, who: Who, now = new Date()) {
  return {
    ...baseDispense(p, who, now),
    status: kind === 'pause' ? 'on-hold' : 'declined',
    statusReasonCodeableConcept: { coding: [{ code: reasonCode }] },
  };
}

const json = (method: string, url: string, body: unknown, type = 'application/json') =>
  openmrsFetch(url, { method, headers: { 'Content-Type': type }, body: body as Record<string, unknown> });

/** Desktop's merge-patch of the fulfiller-status extension; `null` clears it (a dispense resumes a paused order). */
export function setFulfillerStatus(requestUuid: string, code: 'ON_HOLD' | 'DECLINED' | null) {
  return json('PATCH', `${fhirBaseUrl}/MedicationRequest/${requestUuid}`, { extension: [{ url: FULFILLER_STATUS_URL, valueCode: code }] }, 'application/merge-patch+json');
}

/** The dispense (or pause/close) was saved; only the order's fulfiller status still needs a retry. */
export class FulfillerStatusNotSaved extends Error {
  constructor(
    public cause: unknown,
    public code: 'ON_HOLD' | 'DECLINED' | null,
  ) {
    super('dispense saved, order status not updated');
  }
}

// BUG-0451: a MedicationDispense cannot take a client uuid, so a lost reply is settled by the event itself: this
// prescription, the same status and quantity, and the time this phone sent (the server keeps whole seconds). The tries
// are kept while the app is open: the next tap for this prescription looks for them before it sends anything.
interface Try {
  at: number;
  status: string;
  quantity?: number;
}
const tries = new Map<string, Array<Try>>();
export const resetDispenseTriesForTests = () => tries.clear();
/** A save can land just after its reply was lost: when nothing is found, look once more after this long. */
export const LOOK_AGAIN_MS = 2000;

const sameEvent = (e: { status?: string; when?: string; quantity?: Quantity }, x: Try) =>
  e.status === x.status && Math.abs(Date.parse(e.when ?? '') - x.at) < 1500 && (x.quantity === undefined || e.quantity?.value === x.quantity);

/** The prescription and its own dispense events, as desktop reads them. */
async function readRx(p: Prescription): Promise<Array<Resource>> {
  const by = p.encounterUuid ? `encounter=${p.encounterUuid}` : `_id=${p.uuid}`;
  const bundle = await readFresh<{ entry?: Array<{ resource?: Resource }> }>(`${fhirBaseUrl}/MedicationRequest?${by}&_revinclude=MedicationDispense:prescription&_count=100`);
  const resources = (bundle?.entry ?? []).map((x) => x.resource).filter(Boolean) as Array<Resource>;
  if (!resources.some((r) => r.resourceType === 'MedicationRequest' && r.id === p.uuid)) {
    throw new Error('the prescription is not in the answer'); // it proves nothing about its dispenses
  }
  return resources;
}

/** BUG-0542: this prescription as the server has it now: the row may be from before another phone closed or gave it. */
export async function readPrescription(p: Prescription, days: number): Promise<Prescription> {
  return mapPrescriptions(await within(readRx(p), SECOND_STEP_MS), days).find((x) => x.uuid === p.uuid)!;
}

/** Something was dispensed, paused, closed or stopped between these two readings. */
export const rxChanged = (a: Prescription, b: Prescription) =>
  a.status !== b.status || a.orderStatus !== b.orderStatus || (a.fulfillerStatus ?? null) !== (b.fulfillerStatus ?? null) || a.dispenses.length !== b.dispenses.length || a.dispensed !== b.dispensed;

/** Not sent: it was changed on another phone since it was shown. `now` = how it is. */
export class RxChanged extends Error {
  constructor(public now: Prescription) {
    super('prescription changed meanwhile');
  }
}

/** BUG-0542: asked once more right before a dispense is sent. No answer: it is sent, as before (SEC-1951). */
export async function stillAsShown(p: Prescription, days: number): Promise<void> {
  if (tries.get(p.uuid)?.length) {
    return; // an earlier try is open: `saveDispense` looks for it itself
  }
  const now = await readPrescription(p, days).catch(() => undefined);
  if (now && rxChanged(p, now)) {
    throw new RxChanged(now);
  }
}

async function findTry(p: Prescription, wanted: Array<Try>): Promise<Try | undefined> {
  const read = async () => {
    const resources = await within(readRx(p), SETTLE_MS);
    const events = (resources.filter((r) => r.resourceType === 'MedicationDispense') as Array<FhirMedicationDispense>)
      .filter((d) => d.authorizingPrescription?.some((a) => idOf(a.reference) === p.uuid))
      .map((d) => ({ status: d.status, when: d.whenHandedOver, quantity: d.quantity }));
    return wanted.find((x) => events.some((e) => sameEvent(e, x)));
  };
  try {
    const hit = await read();
    if (hit) {
      return hit;
    }
    await new Promise((r) => setTimeout(r, LOOK_AGAIN_MS));
    return await read();
  } catch {
    throw new ClientUuidError('not-saved', true); // unknown: the caller says "Not confirmed" and locks the row
  }
}

export interface DispenseResult {
  outcome: 'saved' | 'already-saved';
  /** `already-saved` by an earlier tap with another quantity or action: that one is saved, this one was not sent. */
  earlier?: { status: string; quantity?: string };
}

async function postThenStatus(p: Prescription, body: ReturnType<typeof baseDispense> & { status: string; quantity?: Quantity }, code: 'ON_HOLD' | 'DECLINED' | null): Promise<DispenseResult> {
  const mine: Try = { at: Date.parse(body.whenHandedOver), status: body.status, quantity: body.quantity?.value };
  // tries the list already shows are settled: another dispense is a new one
  const open = (tries.get(p.uuid) ?? []).filter((x) => !p.dispenses.some((d) => sameEvent(d, x)));
  tries.set(p.uuid, open);
  let hit = open.length ? await findTry(p, open) : undefined;
  let result: DispenseResult = { outcome: 'saved' };
  if (hit) {
    result = { outcome: 'already-saved' };
    if (hit.status !== mine.status || hit.quantity !== mine.quantity) {
      result.earlier = { status: hit.status, quantity: hit.quantity === undefined ? undefined : `${hit.quantity} ${p.quantity?.unit ?? ''}`.trim() };
    }
  } else {
    try {
      await json('POST', `${fhirBaseUrl}/MedicationDispense`, body);
    } catch (e) {
      if (unknownOutcome(e) !== 'transport') {
        throw e;
      }
      tries.set(p.uuid, [...open, mine]);
      hit = await findTry(p, [mine]);
      if (!hit) {
        throw new ClientUuidError('not-saved'); // the server has no such dispense; the next tap looks again first
      }
      result = { outcome: 'already-saved' };
    }
  }
  if (hit) {
    code = hit.status === 'on-hold' ? 'ON_HOLD' : hit.status === 'declined' ? 'DECLINED' : null;
    tries.set(p.uuid, (tries.get(p.uuid) ?? []).filter((x) => x !== hit));
  }
  await statusStep(p, code);
  return result;
}

async function statusStep(p: Prescription, code: 'ON_HOLD' | 'DECLINED' | null) {
  if ((p.fulfillerStatus ?? null) === code) {
    return;
  }
  try {
    // BUG-0448: the event is saved; its second step never holds the screen (Update status sends it again, safely)
    await within(setFulfillerStatus(p.uuid, code), SECOND_STEP_MS);
  } catch (e) {
    throw new FulfillerStatusNotSaved(e, code);
  }
}

// SEC[P2|AUTHZ|SEC-0494]: dispense / pause / close rely on the server's "Edit Medication Dispense" privilege only (desktop's "Task: dispensing.*" privileges do not exist in this distro); no pharmacist-role check, no second-person check for high-alert drugs, no e-signature; review against the pharmacist persona (L-12) before production
/** ONE "Dispense" tap: the dispense event, then (only for a paused order) clear the hold, as desktop does. */
export function saveDispense(p: Prescription, d: DispenseDraft, who: Who) {
  return postThenStatus(p, buildDispensePayload(p, d, who), null);
}

/** ONE "Pause" / "Close" tap: the on-hold / declined event with its reason, then the order's fulfiller status. */
export function saveStatusChange(p: Prescription, kind: 'pause' | 'close', reasonCode: string, who: Who) {
  return postThenStatus(p, buildStatusDispensePayload(p, kind, reasonCode, who), kind === 'pause' ? 'ON_HOLD' : 'DECLINED');
}
