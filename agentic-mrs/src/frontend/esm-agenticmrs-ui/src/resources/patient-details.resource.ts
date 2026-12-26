/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { readFresh, saveAndSettle } from '../utils/settle';
import { useTrackedSWR } from './use-tracked-swr';

// Patient contact details (TASK-0020, connection C-081): phone (person attribute, type from config) and the
// preferred address, edited through the core REST sub-resources person/{uuid}/attribute and person/{uuid}/address
// (checked against the running server). No new attribute types; the server checks "Edit Patients"/"Edit People".

export const ADDRESS_FIELDS = ['address1', 'address2', 'cityVillage', 'stateProvince', 'postalCode', 'country'] as const;
export type AddressField = (typeof ADDRESS_FIELDS)[number];
export type AddressValues = Partial<Record<AddressField, string>>;

export interface ContactDetails {
  phone?: string;
  phoneAttributeUuid?: string;
  address: AddressValues;
  addressUuid?: string;
}

interface RawPerson {
  attributes?: Array<{ uuid: string; value?: unknown; voided?: boolean; attributeType?: { uuid?: string } }>;
  preferredAddress?: ({ uuid?: string } & Partial<Record<AddressField, string | null>>) | null;
}

export const CONTACT_REP = `custom:(uuid,attributes:(uuid,value,voided,attributeType:(uuid)),preferredAddress:(uuid,${ADDRESS_FIELDS.join(',')}))`;

export function mapContact(raw: RawPerson | undefined, phoneTypeUuid: string): ContactDetails {
  const attr = (raw?.attributes ?? []).find((a) => !a.voided && a.attributeType?.uuid === phoneTypeUuid);
  const address: AddressValues = {};
  for (const f of ADDRESS_FIELDS) {
    const v = raw?.preferredAddress?.[f];
    if (typeof v === 'string' && v.trim()) {
      address[f] = v.trim();
    }
  }
  return {
    phone: typeof attr?.value === 'string' && attr.value.trim() ? attr.value.trim() : undefined,
    phoneAttributeUuid: attr?.uuid,
    address,
    addressUuid: raw?.preferredAddress?.uuid,
  };
}

export const contactUrl = (patientUuid: string) => `${restBaseUrl}/person/${patientUuid}?v=${CONTACT_REP}`;

// SEC[P3|PHI-ACCESS|SEC-0321]: phone and address are shown to every signed-in phone user who can open the summary; restrict contact details per persona (TASK-0017 matrix) before production
export function useContactDetails(patientUuid: string, phoneTypeUuid: string) {
  return useTrackedSWR<RawPerson, ContactDetails>(patientUuid && phoneTypeUuid ? contactUrl(patientUuid) : null, (raw) => mapContact(raw, phoneTypeUuid));
}

/** Loose phone check (digits, spaces, + - ( ) .): format is the clinic's, not ours. */
export const PHONE_RE = /^\+?[\d\s().-]{6,24}$/;

export interface ContactChange {
  phone?: string;
  address?: AddressValues;
}

/** What changed, so Save posts only that (0, 1 or 2 requests). Empty strings clear an address field. */
export function contactDiff(before: ContactDetails, after: { phone: string; address: AddressValues }): ContactChange {
  const out: ContactChange = {};
  if ((after.phone ?? '').trim() !== (before.phone ?? '')) {
    out.phone = after.phone.trim();
  }
  const addr: AddressValues = {};
  for (const f of ADDRESS_FIELDS) {
    const a = (after.address[f] ?? '').trim();
    if (a !== (before.address[f] ?? '')) {
      addr[f] = a;
    }
  }
  if (Object.keys(addr).length) {
    out.address = addr;
  }
  return out;
}

/** Saves the changed parts. Called ONLY from the edit sheet's Save tap. */
export async function saveContact(patientUuid: string, phoneTypeUuid: string, before: ContactDetails, change: ContactChange) {
  const post = (url: string, body: unknown) => openmrsFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  // each part is settled by itself: a lost reply for the phone, found saved, still sends the address
  const settled = (url: string, body: unknown, done: (now: ContactDetails) => boolean) =>
    saveAndSettle({
      key: `contact|${url}`,
      post: () => post(url, body),
      read: () => readFresh<RawPerson>(contactUrl(patientUuid)),
      done: (raw) => Boolean(raw) && done(mapContact(raw, phoneTypeUuid)),
    });
  const phoneSaved = (now: ContactDetails) => (now.phone ?? '') === (change.phone ?? '');
  if (change.phone !== undefined) {
    if (before.phoneAttributeUuid) {
      await settled(`${restBaseUrl}/person/${patientUuid}/attribute/${before.phoneAttributeUuid}`, { value: change.phone }, phoneSaved);
    } else if (change.phone) {
      await settled(`${restBaseUrl}/person/${patientUuid}/attribute`, { attributeType: phoneTypeUuid, value: change.phone }, phoneSaved);
    }
  }
  if (change.address) {
    const wanted = Object.entries(change.address);
    const addressSaved = (now: ContactDetails) => wanted.every(([k, v]) => (now.address[k as AddressField] ?? '') === (v ?? ''));
    const body = Object.fromEntries(Object.entries(change.address).map(([k, v]) => [k, v || null]));
    if (before.addressUuid) {
      await settled(`${restBaseUrl}/person/${patientUuid}/address/${before.addressUuid}`, body, addressSaved);
    } else {
      await settled(`${restBaseUrl}/person/${patientUuid}/address`, { ...body, preferred: true }, addressSaved);
    }
  }
  // BUG-0001: the caller revalidates with useRevalidatePatient (the global swr mutate misses O3's provider cache).
}
