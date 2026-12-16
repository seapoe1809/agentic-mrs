/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import { restBaseUrl, setUserProperties, useConfig } from '@openmrs/esm-framework';
import { openmrsFetch, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { type TrackedResult, useTrackedSWR } from '../resources/use-tracked-swr';
import { type Identity, identityFromNsec, newIdentity, pubkeyFromNpub } from './nostr';

/**
 * Who can be messaged and with which key (TASK-0021). Colleagues = OpenMRS providers; their Nostr public key is the
 * provider attribute "Nostr public key" (npub) and their email the person attribute "email" (make seed-nostr).
 */

// SEC[P1|SECRETS|SEC-0401]: the nsec user property is returned by GET /ws/rest/v1/user?v=default (userProperties) to anyone with Get Users (dev DB: Inventory Provider Access, Stock Management Base Role, Privilege Level High/Full; verified 2026-12-04) — any such user can read every colleague's secret key, decrypt their DMs and send as them; production: never store the key server-side (device keystore / NIP-46)
/** User property holding the signed-in user's Nostr secret key (dev custody, see SEC-0213 in docker/seed/seed_nostr.py). */
export const NSEC_USER_PROPERTY = 'agenticmrs.nostr.nsec';
const STAFF_CATEGORY_ATTR = 'a9e1c005-0000-4000-8000-000000000001';
const EMAIL_TYPE_RE = /^e-?mail( address)?$/i;

export interface Colleague {
  providerUuid: string;
  personUuid: string;
  name: string;
  identifier: string;
  category?: string;
  /** hex; null = no messaging key yet */
  pubkey: string | null;
  email: string | null;
}

interface RawAttr {
  value?: unknown;
  voided?: boolean;
  attributeType?: { uuid?: string; display?: string };
}
interface RawProvider {
  uuid: string;
  identifier?: string;
  retired?: boolean;
  person?: { uuid: string; display?: string; attributes?: Array<RawAttr> } | null;
  attributes?: Array<RawAttr>;
}

const live = (a: Array<RawAttr> | undefined) => (a ?? []).filter((x) => !x.voided);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function mapColleagues(raw: { results?: Array<RawProvider> }, nostrAttrUuid: string): Array<Colleague> {
  return (raw?.results ?? [])
    .filter((p) => !p.retired && p.person && p.identifier !== 'UNKNOWN')
    .map((p) => {
      const attrs = live(p.attributes);
      const email = live(p.person!.attributes).find((a) => EMAIL_TYPE_RE.test(a.attributeType?.display ?? ''));
      const emailValue = str(email?.value);
      return {
        providerUuid: p.uuid,
        personUuid: p.person!.uuid,
        name: p.person!.display ?? p.identifier ?? '',
        identifier: p.identifier ?? '',
        category: str(attrs.find((a) => a.attributeType?.uuid === STAFF_CATEGORY_ATTR)?.value) ?? undefined,
        // SEC[P2|CRYPTO|SEC-0400]: recipient key is trusted from the provider attribute, editable by anyone with Manage Providers (and by make seed-nostr from the user property) — no key pinning / change warning, so a swapped npub silently re-routes a colleague's DMs to someone else; pin known keys (TOFU + change alert) or a signed directory before production
        pubkey: pubkeyFromNpub(attrs.find((a) => a.attributeType?.uuid === nostrAttrUuid)?.value),
        // display value only ("x@y"); anything that is not an address is ignored
        email: emailValue && /^[^\s@<>"]+@[^\s@<>"]+$/.test(emailValue) ? emailValue : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const DIRECTORY_URL =
  `${restBaseUrl}/provider?v=custom:(uuid,identifier,retired,person:(uuid,display,attributes:(value,voided,attributeType:(uuid,display))),` +
  `attributes:(value,voided,attributeType:(uuid)))&limit=100`;

// SEC[P3|PHI-ACCESS|SEC-0218]: whole provider directory (names, emails, keys) is fetched by any signed-in user with Get Providers; scope to the user's facility/team and page it before production
export function useColleagues(): TrackedResult<Array<Colleague>> {
  const config = useConfig<AgenticConfig>();
  const attr = config?.messaging?.nostrAttributeTypeUuid ?? 'a9e1c021-0000-4000-8000-000000000001';
  return useTrackedSWR<{ results?: Array<RawProvider> }, Array<Colleague>>(DIRECTORY_URL, (raw) => mapColleagues(raw, attr));
}

/** The signed-in user's messaging identity, from the session's user properties. */
export function useMyIdentity(): { identity: Identity | null; userUuid?: string; providerUuid?: string } {
  const session = useSession();
  const nsec = (session?.user?.userProperties as Record<string, string> | undefined)?.[NSEC_USER_PROPERTY];
  const identity = useMemo(() => identityFromNsec(nsec), [nsec]);
  return { identity, userUuid: session?.user?.uuid, providerUuid: session?.currentProvider?.uuid };
}

export type CreateResult = { identity: Identity; listed: boolean };

/**
 * First open of Messages without a key: generate on the phone, keep the secret in the user property, publish the npub
 * on the user's provider record. Publishing needs "Manage Providers"; when that fails the key still works for reading,
 * and `make seed-nostr` copies it to the provider record (it trusts the user property).
 */
// SEC[P1|SECRETS|SEC-0219]: the phone-generated secret key is sent to and stored by the server as a plaintext user property (same dev custody as SEC-0213) and comes back in every session response — device keystore / NIP-46 remote signer before production
export async function createMyIdentity(
  user: { uuid: string; userProperties?: Record<string, string> },
  providerUuid: string | undefined,
  nostrAttrUuid: string,
): Promise<CreateResult> {
  const identity = newIdentity();
  // setUserProperties replaces the whole map: keep locale, login stamps, etc.
  await setUserProperties(user.uuid, { ...(user.userProperties ?? {}), [NSEC_USER_PROPERTY]: identity.nsec });
  let listed = false;
  if (providerUuid) {
    try {
      const { data } = await openmrsFetch<{ attributes?: Array<RawAttr & { uuid: string }> }>(
        `${restBaseUrl}/provider/${providerUuid}?v=custom:(attributes:(uuid,voided,attributeType:(uuid)))`,
      );
      const cur = live(data?.attributes).find((a) => a.attributeType?.uuid === nostrAttrUuid) as (RawAttr & { uuid: string }) | undefined;
      // SEC[P1|AUTHZ|SEC-1270]: this provider-attribute write succeeds for any user holding Manage Providers, and every reference-distro application role (e.g. the therapist persona's Uses Patient Summary + Writes Clinical Notes) inherits it through 'Privilege Level: High' (verified read-only 2026-12-16: 201 for persona-therapist) — so any clinical user can set or swap ANY provider's npub, silently re-routing a colleague's DMs (SEC-0400); same role breadth gives Get Users (SEC-0401) and Edit Users / Edit User Passwords / Manage Roles (SEC-1271). Publish the npub server-side (own provider only) or via a narrow privilege, and narrow the roles before production (owner: persona/setup; roles = human approval)
      await openmrsFetch(`${restBaseUrl}/provider/${providerUuid}/attribute${cur ? `/${cur.uuid}` : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: cur ? { value: identity.npub } : { attributeType: nostrAttrUuid, value: identity.npub },
      });
      listed = true;
    } catch {
      listed = false;
    }
  }
  return { identity, listed };
}
