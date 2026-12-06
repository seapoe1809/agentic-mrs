/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { ORDER_REP, type OrderItem, mapOrder } from './chart-lists.resource';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';

// Medicines, active and past (TASK-0026 P5; desktop medications "Past medications"). Same REST query as
// @openmrs/esm-patient-medications-app: GET /order?patient&careSetting&status=any&orderType=<drug>. Read only; stopping a
// medicine stays on the summary (one write, with its own confirm). "Past" = stopped, or its end date has passed.

export interface MedicineRow extends OrderItem {
  stopped?: string;
  /** When it ended: the stop date, or the planned end date once it has passed. */
  ended?: string;
  past: boolean;
}

interface RestDrugOrder {
  uuid: string;
  action?: string;
  voided?: boolean;
  dateStopped?: string | null;
  autoExpireDate?: string | null;
  [k: string]: unknown;
}

export function splitMedicines(rows: Array<RestDrugOrder>, now = new Date()): Array<MedicineRow> {
  const t = now.getTime();
  return rows
    .filter((o) => !o.voided && o.action !== 'DISCONTINUE')
    .map((o) => {
      const base = mapOrder(o as Parameters<typeof mapOrder>[0]);
      const expired = o.autoExpireDate && new Date(o.autoExpireDate).getTime() <= t ? o.autoExpireDate : undefined;
      const ended = o.dateStopped ?? expired ?? undefined;
      return { ...base, stopped: o.dateStopped ?? undefined, ended, past: Boolean(ended) };
    })
    .sort((a, b) =>
      a.past !== b.past
        ? Number(a.past) - Number(b.past)
        : a.past
          ? (b.ended ?? '').localeCompare(a.ended ?? '')
          : (b.activated ?? '').localeCompare(a.activated ?? ''),
    );
}

export function useMedicineHistory(
  patientUuid: string,
  careSettingUuid: string,
  drugOrderTypeUuid: string,
  maxPages = 5,
): PagedResult<Array<MedicineRow>> {
  return usePagedSWR<RestDrugOrder, Array<MedicineRow>>(
    patientUuid && careSettingUuid && drugOrderTypeUuid
      ? `${restBaseUrl}/order?patient=${patientUuid}&careSetting=${careSettingUuid}&status=any&orderType=${drugOrderTypeUuid}&limit=${PAGE_SIZE}&totalCount=true&v=${ORDER_REP}`
      : null,
    'rest',
    maxPages,
    (rows) => splitMedicines(rows),
  );
}
