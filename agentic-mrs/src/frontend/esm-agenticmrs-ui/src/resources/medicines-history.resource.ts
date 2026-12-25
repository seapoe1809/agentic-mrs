/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { type OrderItem, mapOrder } from './chart-lists.resource';
import { DRUG_ORDER_REP, type DrugDosing, type RawDosing, mapDosing } from './orders.resource';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';

// Medicines, active and past (TASK-0026 P5; desktop medications "Past medications"). Same REST query as
// @openmrs/esm-patient-medications-app: GET /order?patient&careSetting&status=any&orderType=<drug>. Read only; stopping a
// medicine stays on the summary (one write, with its own confirm). "Past" = stopped, or its end date has passed.

export interface MedicineRow extends OrderItem {
  stopped?: string;
  /** When it ended: the stop date, or the planned end date once it has passed. */
  ended?: string;
  past: boolean;
  /** TASK-0036 #10: the order's own dosing (readable line, renew / change dose prefill). */
  dosing?: DrugDosing;
  drugUuid?: string;
  /** Replaced by a later order (changed dose / renewed): previousOrder of another row. */
  replaced?: boolean;
  /** BUG-0353: ordered in the inpatient care setting. Listed only: this phone writes outpatient orders. */
  inpatient?: boolean;
}

interface RestDrugOrder extends RawDosing {
  uuid: string;
  drug?: { uuid?: string; display?: string } | null;
  previousOrder?: { uuid?: string } | null;
  action?: string;
  voided?: boolean;
  dateStopped?: string | null;
  autoExpireDate?: string | null;
  [k: string]: unknown;
}

export function splitMedicines(rows: Array<RestDrugOrder>, now = new Date()): Array<MedicineRow> {
  const t = now.getTime();
  const replacedIds = new Set(rows.filter((o) => !o.voided && o.previousOrder?.uuid && o.action !== 'DISCONTINUE').map((o) => o.previousOrder!.uuid!));
  return rows
    .filter((o) => !o.voided && o.action !== 'DISCONTINUE')
    .map((o) => {
      const base = mapOrder(o as Parameters<typeof mapOrder>[0]);
      const expired = o.autoExpireDate && new Date(o.autoExpireDate).getTime() <= t ? o.autoExpireDate : undefined;
      const ended = o.dateStopped ?? expired ?? undefined;
      return {
        ...base,
        stopped: o.dateStopped ?? undefined,
        ended,
        past: Boolean(ended),
        ...(o.drug?.display ? { name: o.drug.display } : {}),
        dosing: mapDosing(o),
        ...(o.drug?.uuid ? { drugUuid: o.drug.uuid } : {}),
        ...(replacedIds.has(o.uuid) ? { replaced: true } : {}),
      };
    })
    .sort(byActiveThenNewest);
}

/** Active first (newest start), then past (newest end). */
function byActiveThenNewest(a: MedicineRow, b: MedicineRow): number {
  return a.past !== b.past
    ? Number(a.past) - Number(b.past)
    : a.past
      ? (b.ended ?? '').localeCompare(a.ended ?? '')
      : (b.activated ?? '').localeCompare(a.activated ?? '');
}

/** BUG-0353: the phone's own (outpatient) orders and the inpatient ones in one list; the latter marked. */
export function withInpatient(rows: Array<MedicineRow>, inpatient: Array<MedicineRow> | undefined): Array<MedicineRow> {
  return inpatient?.length ? [...rows, ...inpatient.map((m) => ({ ...m, inpatient: true }))].sort(byActiveThenNewest) : rows;
}

export function useMedicineHistory(
  patientUuid: string,
  careSettingUuid: string,
  drugOrderTypeUuid: string,
  maxPages = 5,
): PagedResult<Array<MedicineRow>> {
  return usePagedSWR<RestDrugOrder, Array<MedicineRow>>(
    patientUuid && careSettingUuid && drugOrderTypeUuid
      ? `${restBaseUrl}/order?patient=${patientUuid}&careSetting=${careSettingUuid}&status=any&orderType=${drugOrderTypeUuid}&limit=${PAGE_SIZE}&totalCount=true&v=${DRUG_ORDER_REP}`
      : null,
    'rest',
    maxPages,
    (rows) => splitMedicines(rows),
  );
}

/** Past list: identical repeats (same medicine, dosing and instructions) collapse into the newest one with a count. */
export function collapseRepeats(rows: Array<MedicineRow>, line: (m: MedicineRow) => string): Array<MedicineRow & { times: number }> {
  const out: Array<MedicineRow & { times: number }> = [];
  const at = new Map<string, number>();
  for (const m of rows) {
    const key = [m.inpatient ? 'in' : 'out', m.drugUuid ?? m.name, line(m), m.dosing?.instructions ?? m.instructions ?? ''].join('|');
    const i = at.get(key);
    if (i === undefined) {
      at.set(key, out.length);
      out.push({ ...m, times: 1 });
    } else {
      out[i] = { ...out[i], times: out[i].times + 1 };
    }
  }
  return out;
}
