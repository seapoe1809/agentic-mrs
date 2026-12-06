/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { type BillingSetup, sameAmount } from '../utils/money';
import { useTrackedSWR } from './use-tracked-swr';
import { PAGE_SIZE, usePagedSWR } from './paging';

// READ-ONLY. This module only GETs bills, billable services and payment modes from openmrs-module-billing.
// It never creates bills, line items or payments: payment is handed off to @openmrs/esm-billing-app.
// W-04 (TASK-0015): the patient's bills use a custom representation with only the fields checkout shows
// (status, line items, payments, visit); no cashier, cash point or payment attributes (was v=full, SEC-0073).

export interface RestLineItem {
  uuid?: string;
  item?: string;
  billableService?: string;
  quantity: number;
  price: number;
  priceName?: string;
  status?: string;
  lineItemOrder?: number;
  voided?: boolean;
}

export interface RestPayment {
  uuid: string;
  amount: number;
  amountTendered: number;
  voided?: boolean;
  instanceType?: { name?: string };
}

export interface RestBill {
  uuid: string;
  status: string;
  dateCreated?: string;
  receiptNumber?: string;
  voided?: boolean;
  lineItems?: Array<RestLineItem>;
  payments?: Array<RestPayment>;
  visit?: { uuid: string; display?: string };
}

export function pickCurrentBill(bills: Array<RestBill>): RestBill | null {
  const live = bills.filter((b) => !b.voided);
  const byNewest = [...live].sort((a, b) => (b.dateCreated ?? '').localeCompare(a.dateCreated ?? ''));
  return byNewest.find((b) => b.status === 'PENDING' || b.status === 'POSTED') ?? byNewest[0] ?? null;
}

/** Minimum necessary for the checkout view (W-04). */
export const BILL_REP =
  'custom:(uuid,status,dateCreated,receiptNumber,voided,visit:(uuid,display),lineItems:(uuid,item,billableService,quantity,price,priceName,status,lineItemOrder,voided),payments:(uuid,amount,amountTendered,voided,instanceType:(name)))';

/** The patient's bills, all pages (W-02), then the current one (newest pending/posted). */
export function usePatientBill(patientUuid: string, maxPages = 5) {
  return usePagedSWR<RestBill, RestBill | null>(
    patientUuid ? `${restBaseUrl}/billing/bill?patientUuid=${patientUuid}&limit=${PAGE_SIZE}&v=${BILL_REP}` : null,
    'rest',
    maxPages,
    (results) => pickCurrentBill(results),
  );
}

export interface PaymentMode {
  uuid: string;
  name: string;
}

export function usePaymentModes() {
  return useTrackedSWR<{ results: Array<PaymentMode & { retired?: boolean }> }, Array<PaymentMode>>(
    `${restBaseUrl}/billing/paymentMode?v=custom:(uuid,name,retired)`,
    (raw) => (raw?.results ?? []).filter((m) => !m.retired).map(({ uuid, name }) => ({ uuid, name })),
  );
}

export interface BillableService {
  uuid: string;
  name: string;
  shortName?: string;
}

export function useBillableServices() {
  return useTrackedSWR<{ results: Array<BillableService> }, Array<BillableService>>(
    `${restBaseUrl}/billing/billableService?v=custom:(uuid,name,shortName)`,
    (raw) => raw?.results ?? [],
  );
}

export interface CheckoutLine {
  id: string;
  code: string;
  name: string;
  quantity: number;
  units?: number;
  amount: number;
  priceMismatch: boolean;
  isModifier: boolean;
}

export interface CheckoutModel {
  lines: Array<CheckoutLine>;
  totalUnits?: number;
  total: number;
  paid: number;
  balance: number;
  fullyPaid: boolean;
}

/** "uuid:name" (billing module getter) or a plain name/uuid. Resolved to the KB work-unit code (shortName). */
export function resolveService(ref: string | undefined, services: Array<BillableService>): BillableService | undefined {
  if (!ref) {
    return undefined;
  }
  const [maybeUuid] = ref.split(':');
  return (
    services.find((s) => s.uuid === maybeUuid) ??
    services.find((s) => s.name === ref || ref.endsWith(`:${s.name}`)) ??
    services.find((s) => s.shortName && s.shortName === ref)
  );
}

export function buildCheckoutModel(
  bill: RestBill,
  services: Array<BillableService>,
  setup: BillingSetup,
  modifierCodes: Array<string>,
  decimals: number,
): CheckoutModel {
  const items = (bill.lineItems ?? [])
    .filter((li) => !li.voided)
    .sort((a, b) => (a.lineItemOrder ?? 0) - (b.lineItemOrder ?? 0));
  const lines: Array<CheckoutLine> = items.map((li, i) => {
    const service = resolveService(li.billableService, services);
    const code = service?.shortName ?? '';
    const units = code ? setup.units[code] : undefined;
    const quantity = li.quantity || 1;
    // The amount always comes from the price record; units x rate is shown and cross-checked only.
    const amount = li.price * quantity;
    const priceMismatch = units === undefined || !sameAmount(li.price, units * setup.unitRate, decimals);
    return {
      id: li.uuid ?? String(i),
      code,
      name: service?.name ?? li.item ?? li.billableService ?? '',
      quantity,
      units: units === undefined ? undefined : units * quantity,
      amount,
      priceMismatch,
      isModifier: modifierCodes.includes(code),
    };
  });
  // Base codes first, each followed by modifiers (spec: modifier lines indented under the base code).
  lines.sort((a, b) => Number(a.isModifier) - Number(b.isModifier));
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const paid = (bill.payments ?? []).filter((p) => !p.voided).reduce((s, p) => s + (p.amount ?? 0), 0);
  const unitsKnown = lines.every((l) => l.units !== undefined);
  const balance = Math.max(total - paid, 0);
  return {
    lines,
    totalUnits: unitsKnown ? lines.reduce((s, l) => s + (l.units ?? 0), 0) : undefined,
    total,
    paid,
    balance,
    fullyPaid: bill.status === 'PAID' || (lines.length > 0 && sameAmount(balance, 0, decimals)),
  };
}
