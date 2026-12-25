/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';

/**
 * The signed-in user's own messaging key (episodes >= 1.8.2, SEC-1786). The module strips secret-like keys from the
 * userProperties of GET /session and /user, so the key is read only here, only when messaging or the relay starts.
 * No crypto in this file: the app shell may load it. Never log the reply; never keep it (callers decode it to bytes
 * at once, nostr.ts identityFromNsec).
 */
export const MESSAGING_KEY_URL = `${restBaseUrl}/agenticmrs/me/messaging-key`;

export interface MessagingKeyReply {
  nsec: string | null;
  set: boolean;
}

// SEC[P2|SECRETS|SEC-1786]: narrowed 2026-12-24 (phone on episodes 1.8.2): the phone no longer reads the key from /session or /user (the module strips it there); it reads it here, own user only, no-store, only when Messages opens or the relay connector starts, decodes it to bytes at once and never logs it. Left on the phone: this one response still carries the nsec in clear, so devtools / HAR / Playwright traces of that request show it. The server-side store is SEC-1790, device custody (keystore / NIP-46) SEC-0219 (owner: humanizer)
/** GET own key, `cache: 'no-store'` (the server also answers no-store). Errors are thrown unchanged. */
export async function fetchMessagingKey(signal?: AbortSignal): Promise<MessagingKeyReply> {
  const res = await openmrsFetch<Partial<MessagingKeyReply>>(MESSAGING_KEY_URL, { signal, cache: 'no-store' });
  const d = res?.data ?? {};
  return { nsec: typeof d.nsec === 'string' && d.nsec ? d.nsec : null, set: d.set === true };
}

/** True when the reply says the user has a key and carries it (no decoding here). */
export function hasMessagingKey(reply: Partial<MessagingKeyReply> | null | undefined): reply is MessagingKeyReply & { nsec: string } {
  return reply?.set === true && typeof reply.nsec === 'string' && reply.nsec.length > 0;
}
