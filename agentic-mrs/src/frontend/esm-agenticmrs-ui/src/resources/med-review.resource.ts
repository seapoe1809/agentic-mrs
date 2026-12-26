/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { formatAmount } from '../utils/amount';
import { openmrsFetch } from '../utils/server-text';
import { useTrackedSWR } from './use-tracked-swr';
import { calendarDay } from '../utils/calendar-date';

// TASK-0041 #5: medicine reconciliation ("medicines reviewed") over our module's REST resource
// /agenticmrs/medreview (agenticmrsepisodes 1.2.0, ADR 0009 amendment 2026-12-10b; contract in TASK-0041 Handoffs).
// One review = the stamp (who, when, visit) + one line per active order (Taking / Not taking / Taking differently /
// Unknown) + outside medicines (never orders, never sent to dispensing). No edits: a correction is a new review.
// Joint Commission NPSG.03.06.01 and WHO High 5s "medication accuracy at transitions of care".
// If the server does not have the resource (404) the phone shows nothing and offers no review (read-only degrade).

export type MedReviewStatus = 'TAKING' | 'NOT_TAKING' | 'TAKING_DIFFERENTLY' | 'UNKNOWN';
export type MedReviewSource = 'PATIENT' | 'CARER' | 'PHARMACY_RECORD' | 'OTHER';

export interface MedReviewItem {
  uuid?: string;
  orderUuid?: string;
  name: string;
  doseText?: string;
  prescriber?: string;
  status: MedReviewStatus;
  source?: MedReviewSource;
  note?: string;
  outside: boolean;
}

export interface MedReview {
  uuid: string;
  dateReviewed: string;
  reviewedBy?: string;
  visitUuid?: string;
  note?: string;
  items: Array<MedReviewItem>;
}

interface RawItem {
  uuid?: string;
  order?: { uuid?: string; display?: string; drug?: { display?: string } | null } | null;
  drug?: { display?: string } | null;
  concept?: { display?: string } | null;
  medicineName?: string | null;
  doseText?: string | null;
  prescriber?: string | null;
  status?: string;
  source?: string | null;
  note?: string | null;
  outside?: boolean;
}

interface RawReview {
  uuid: string;
  dateReviewed?: string;
  reviewedBy?: { display?: string; person?: { display?: string } | null } | null;
  visit?: { uuid?: string } | null;
  note?: string | null;
  voided?: boolean;
  items?: Array<RawItem>;
}

const STATUSES: Array<MedReviewStatus> = ['TAKING', 'NOT_TAKING', 'TAKING_DIFFERENTLY', 'UNKNOWN'];

export function mapReview(r: RawReview): MedReview {
  return {
    uuid: r.uuid,
    dateReviewed: r.dateReviewed ?? '',
    ...(r.reviewedBy?.person?.display || r.reviewedBy?.display ? { reviewedBy: (r.reviewedBy?.person?.display || r.reviewedBy?.display) as string } : {}),
    ...(r.visit?.uuid ? { visitUuid: r.visit.uuid } : {}),
    ...(r.note ? { note: r.note } : {}),
    items: (r.items ?? []).map((i) => {
      const status = (STATUSES.find((s) => s === (i.status ?? '').toUpperCase()) ?? 'UNKNOWN') as MedReviewStatus;
      return {
        ...(i.uuid ? { uuid: i.uuid } : {}),
        ...(i.order?.uuid ? { orderUuid: i.order.uuid } : {}),
        name: i.order?.drug?.display || i.medicineName || i.drug?.display || i.concept?.display || i.order?.display || '',
        ...(i.doseText ? { doseText: i.doseText } : {}),
        ...(i.prescriber ? { prescriber: i.prescriber } : {}),
        status,
        ...(i.source ? { source: i.source.toUpperCase() as MedReviewSource } : {}),
        ...(i.note ? { note: i.note } : {}),
        outside: i.outside ?? !i.order,
      };
    }),
  };
}

export function mapLatestReview(raw: { results?: Array<RawReview> } | undefined): MedReview | null {
  const r = (raw?.results ?? []).find((x) => !x.voided);
  return r ? mapReview(r) : null;
}

export const medReviewUrl = (patientUuid: string) => `${restBaseUrl}/agenticmrs/medreview?patient=${patientUuid}&limit=1`;

/** The latest review (null = never reviewed). `error` with status 404 = the server has no review resource. */
export function useLatestMedReview(patientUuid: string) {
  return useTrackedSWR<{ results?: Array<RawReview> }, MedReview | null>(patientUuid ? medReviewUrl(patientUuid) : null, mapLatestReview);
}

export interface MedReviewInput {
  /** TASK-0052: client uuid (ADR 0014). */
  uuid?: string;
  patientUuid: string;
  visitUuid?: string;
  note?: string;
  source?: MedReviewSource;
  items: Array<MedReviewItem>;
}

/** POST body (contract: order lines carry only `order`; outside lines carry medicineName / prescriber). */
export function buildMedReviewPayload(i: MedReviewInput) {
  const trim = (s?: string, n = 255) => (s ?? '').trim().slice(0, n) || undefined;
  return {
    ...(i.uuid ? { uuid: i.uuid } : {}),
    patient: i.patientUuid,
    ...(i.visitUuid ? { visit: i.visitUuid } : {}),
    ...(trim(i.note, 1024) ? { note: trim(i.note, 1024) } : {}),
    items: i.items.map((it) => {
      const common = {
        status: it.status,
        ...(it.source ?? i.source ? { source: it.source ?? i.source } : {}),
        ...(trim(it.doseText) ? { doseText: trim(it.doseText) } : {}),
        ...(trim(it.note, 1024) ? { note: trim(it.note, 1024) } : {}),
      };
      return it.orderUuid
        ? { order: it.orderUuid, ...common }
        : { medicineName: trim(it.name), ...(trim(it.prescriber) ? { prescriber: trim(it.prescriber) } : {}), ...common };
    }),
  };
}

// SEC[P2|PHI-ACCESS|SEC-1043]: the review (what the patient really takes, outside medicines, free-text notes) is written with generic privileges (Get Orders + Add Observations, SEC-1001) and read without an audit entry (SEC-1002); the phone hides nothing by role. Review with the persona matrix before production
/** The ONE write of the review sheet's Save tap. Never touches orders. */
export function saveMedReview(i: MedReviewInput) {
  return openmrsFetch(`${restBaseUrl}/agenticmrs/medreview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildMedReviewPayload(i),
  });
}

// ---------------- supply (quantity ÷ daily use) ----------------

export interface SupplyOrder {
  dateActivated?: string;
  dose?: number | null;
  doseUnits?: { display?: string } | null;
  frequencyPerDay?: number | null;
  quantity?: number | null;
  quantityUnits?: { display?: string } | null;
  strength?: string | null;
  asNeeded?: boolean | null;
}

const UNIT = (u?: string) =>
  (u ?? '')
    .trim()
    .toLowerCase()
    .replace(/^milligrams?$/, 'mg')
    .replace(/^micrograms?$/, 'mcg')
    .replace(/^grams?$/, 'g')
    .replace(/^millilit(?:er|re)s?$/, 'ml')
    .replace(/s$/, '');

/**
 * How many days the supplied quantity lasts and the day it runs out (calendar dates), or null when it can't be known:
 * as-needed, no quantity, no frequency per day, or a dose that can't be put in the quantity's units (same unit, or
 * mg dose ÷ the drug's mg strength when the quantity is in tablets / capsules). Plain arithmetic, no clinical rule.
 */
export function supplyEstimate(o: SupplyOrder): { days: number; from: string; runsOut: string } | null {
  if (o.asNeeded || !o.quantity || o.quantity <= 0 || !o.frequencyPerDay || o.frequencyPerDay <= 0 || !o.dose || o.dose <= 0) {
    return null;
  }
  const from = calendarDay(o.dateActivated);
  if (!from) {
    return null;
  }
  const qu = UNIT(o.quantityUnits?.display);
  const du = UNIT(o.doseUnits?.display);
  let perDose: number | undefined;
  if (qu && qu === du) {
    perDose = o.dose;
  } else if (/^(tablet|capsule)$/.test(qu) && o.strength) {
    const m = o.strength.trim().match(/^(\d+(?:\.\d+)?)\s*([a-zµ]+)/i);
    if (m && UNIT(m[2]) === du && Number(m[1]) > 0) {
      perDose = o.dose / Number(m[1]);
    }
  }
  if (!perDose || perDose <= 0) {
    return null;
  }
  const days = Math.floor(o.quantity / (perDose * o.frequencyPerDay));
  if (days <= 0) {
    return null;
  }
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return { days, from, runsOut: d.toISOString().slice(0, 10) };
}

interface RawActiveOrder {
  uuid: string;
  dateActivated?: string;
  drug?: { display?: string; strength?: string | null } | null;
  concept?: { display?: string } | null;
  dose?: number | null;
  doseUnits?: { display?: string } | null;
  route?: { display?: string } | null;
  frequency?: { display?: string; frequencyPerDay?: number | null } | null;
  quantity?: number | null;
  quantityUnits?: { display?: string } | null;
  asNeeded?: boolean | null;
  dosingInstructions?: string | null;
  action?: string;
  voided?: boolean;
}

export interface ReviewMedicine {
  orderUuid: string;
  name: string;
  /** "1000 mg · Oral · Twice daily" */
  line: string;
  quantity?: string;
  supply: ReturnType<typeof supplyEstimate>;
}

/** BUG-0407: exactly as ordered (0.125 mg must never read 0.13 mg). */
const num = (n: number) => formatAmount(n);

export function mapReviewMedicines(raw: { results?: Array<RawActiveOrder> } | undefined): Array<ReviewMedicine> {
  return (raw?.results ?? [])
    .filter((o) => !o.voided && o.action !== 'DISCONTINUE')
    .sort((a, b) => (a.drug?.display || a.concept?.display || '').localeCompare(b.drug?.display || b.concept?.display || ''))
    .map((o) => ({
      orderUuid: o.uuid,
      name: o.drug?.display || o.concept?.display || '',
      line: [o.dose ? `${num(o.dose)} ${UNIT(o.doseUnits?.display)}`.trim() : '', o.route?.display, o.frequency?.display, o.asNeeded ? 'as needed' : '']
        .filter(Boolean)
        .join(' · '),
      ...(o.quantity
        ? {
            quantity: (() => {
              const u = (o.quantityUnits?.display ?? '').toLowerCase().replace(/s$/, '');
              return `${num(o.quantity)} ${u && o.quantity !== 1 ? `${u}s` : u}`.trim();
            })(),
          }
        : {}),
      supply: supplyEstimate({
        dateActivated: o.dateActivated,
        dose: o.dose,
        doseUnits: o.doseUnits,
        frequencyPerDay: o.frequency?.frequencyPerDay,
        quantity: o.quantity,
        quantityUnits: o.quantityUnits,
        strength: o.drug?.strength,
        asNeeded: o.asNeeded,
      }),
    }));
}

const ACTIVE_REP =
  'custom:(uuid,dateActivated,action,voided,drug:(display,strength),concept:(display),dose,doseUnits:(display),route:(display),frequency:(display,frequencyPerDay),quantity,quantityUnits:(display),asNeeded)';

/** Active drug orders with what the supply line needs (read only, only while the sheet is open). */
export function useReviewMedicines(patientUuid: string, careSettingUuid: string | undefined, drugOrderTypeUuid: string | undefined, enabled: boolean) {
  return useTrackedSWR<{ results?: Array<RawActiveOrder> }, Array<ReviewMedicine>>(
    enabled && patientUuid && careSettingUuid
      ? `${restBaseUrl}/order?patient=${patientUuid}&careSetting=${careSettingUuid}&status=ACTIVE${drugOrderTypeUuid ? `&orderType=${drugOrderTypeUuid}` : ''}&limit=100&v=${ACTIVE_REP}`
      : null,
    mapReviewMedicines,
  );
}
