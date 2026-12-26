/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import { openmrsFetch, useSession } from '../utils/server-text';
import { postMine } from '../resources/session.resource';
import type { AgenticConfig } from '../config-schema';
import { type TrackedResult, useTrackedSWR } from '../resources/use-tracked-swr';
import { type Identity, encodeNsec, identityFromNsec, newIdentity, npubFromPubkey, pubkeyFromNpub } from './nostr';
import { ClientUuidError, unknownOutcome } from '../utils/client-uuid';
import { SETTLE_MS } from '../utils/settle';
import { SECOND_STEP_MS, within } from '../utils/within';
import { httpStatus, serverErrorCodes } from '../utils/errors';
import { fetchMessagingKey, hasMessagingKey } from './messaging-key';

/**
 * Who can be messaged and with which key (TASK-0021). Colleagues = OpenMRS providers; their Nostr public key is the
 * provider attribute "Nostr public key" (npub) and their email the person attribute "email" (make seed-nostr).
 */

// SEC[P2|SECRETS|SEC-0401]: P1 -> P2 by security 2026-12-19 (SEC-REVIEW-2026-12-19): the nsec user property is returned by GET /ws/rest/v1/user?v=default (userProperties) to anyone with Get Users. Since TASK-0064 v6 (verified live 2026-12-19) only the admin logins hold Get Users (System Administrator chain / System Developer); the pharmacist no longer inherits Inventory Dispensing (session has no Get Users, VERIFY26 + security closure check). An admin can still read every colleague's secret key, decrypt their DMs and send as them (episodes 1.8.2 UserPropertyRedactionFilter strips it from /user and /session once deployed: re-check live, TASK-0077 deploy check (b), then narrow), and every DB dump carries the keys in clear (SEC-0219). Production: never store the key server-side (device keystore / NIP-46) (owner: humanizer/setup)
/** User property holding the signed-in user's Nostr secret key (dev custody, see SEC-0213 in docker/seed/seed_nostr.py; SEC-1790 server-side store). Written only by createMyIdentity (own-property POST); read only via /me/messaging-key. */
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

const DIRECTORY_FIELDS =
  'custom:(uuid,identifier,retired,person:(uuid,display,attributes:(value,voided,attributeType:(uuid,display))),attributes:(value,voided,attributeType:(uuid)))';
/** 100 is also the server's largest page. */
const DIRECTORY_URL = `${restBaseUrl}/provider?v=${DIRECTORY_FIELDS}&limit=100`;
/** BUG-0463: GET /provider?q= searches the names and the ID of all active staff; the same fields as the first page. */
export const COLLEAGUE_SEARCH_LIMIT = 50;
export const COLLEAGUE_MIN_CHARS = 2;
export const COLLEAGUE_DEBOUNCE_MS = 250;
export const colleagueSearchUrl = (q: string) => `${restBaseUrl}/provider?q=${encodeURIComponent(q)}&v=${DIRECTORY_FIELDS}&limit=${COLLEAGUE_SEARCH_LIMIT}`;

interface RawDirectory {
  results?: Array<RawProvider>;
  links?: Array<{ rel?: string }>;
}
const hasNext = (raw: RawDirectory | undefined) => Boolean(raw?.links?.some((l) => l?.rel === 'next'));

/** The first page of colleagues. `more`: the server has others, so this list is not complete (BUG-0463). */
export interface ColleagueDirectory extends TrackedResult<Array<Colleague>> {
  more?: boolean;
}

/**
 * Colleagues found by a search and written to, so their conversation has a name and an email although they are not on the
 * first page. In memory only: gone with the page (sign-out loads a new one).
 */
const met = new Map<string, Colleague>();
export function rememberColleague(c: Colleague): void {
  if (c.pubkey) {
    met.set(c.pubkey, c);
  }
}
export const rememberedColleague = (pubkey: string | undefined): Colleague | undefined => (pubkey ? met.get(pubkey) : undefined);
/** Tests. */
export const forgetColleagues = () => {
  met.clear();
  notInDirectory.clear();
  byKeyMissing = false;
};

/**
 * Module >= 1.9.9: staff by messaging address, 1 to 50 at once, the same rows as the directory. A module without it is
 * asked once per page load, then the pages are read as before.
 */
export const staffByKeyUrl = (pubkeys: Array<string>) => `${restBaseUrl}/agenticmrs/messagingstaff?npub=${pubkeys.map(npubFromPubkey).join(',')}`;
const KEYS_PER_READ = 50;
let byKeyMissing = false;

/** The rows of these keys, or undefined when this server cannot look up by key. */
async function staffByKey(keys: Array<string>, attr: string, signal: AbortSignal): Promise<Array<Colleague> | undefined> {
  if (byKeyMissing) {
    return undefined;
  }
  const out: Array<Colleague> = [];
  for (let i = 0; i < keys.length; i += KEYS_PER_READ) {
    try {
      const raw = (await openmrsFetch<RawDirectory>(staffByKeyUrl(keys.slice(i, i + KEYS_PER_READ)), { signal }))?.data;
      if (!Array.isArray(raw?.results)) {
        return undefined;
      }
      out.push(...mapColleagues(raw!, attr));
    } catch (e) {
      const status = httpStatus(e);
      if (signal.aborted || !status || status === 401 || status === 403 || status > 501) {
        throw e; // no answer, or not allowed: the pages would not tell more
      }
      byKeyMissing = status !== 500;
      return undefined;
    }
  }
  return out;
}

/** Keys the whole directory was searched for without a match: a sender from outside. Not asked again until a reload. */
const notInDirectory = new Set<string>();
/** A clinic with more staff than this many pages of 100 needs a lookup by key on the server. */
const MAX_PAGES = 20;
const pageUrl = (n: number) => `${DIRECTORY_URL}&startIndex=${n * 100}`;

/** `loading`: still looking. `failed`: could not look (`retry`). `unknown`: nobody in the directory has this key. */
export type SenderName = 'loading' | 'failed' | 'unknown';

/**
 * The colleagues of these conversations who are not on the first page (after a reload nobody is remembered). A module
 * from 1.9.9 on is asked for exactly these keys; before that the next pages are read one by one, only until everyone is
 * found; no one else is kept.
 */
export function useMissingColleagues(peers: Array<string>, first: ColleagueDirectory): { find: (peer: string) => Colleague | undefined; missing: (peer: string) => SenderName; failed: boolean; retry: () => void } {
  const attr = useKeyAttribute();
  const [, seen] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const here = useMemo(() => new Map((first.data ?? []).filter((c) => c.pubkey).map((c) => [c.pubkey!, c])), [first.data]);
  const gone = first.data ? peers.filter((p) => p && !here.has(p) && !met.has(p) && !notInDirectory.has(p)) : [];
  const wanted = first.more ? gone.sort().join(',') : '';
  useEffect(() => {
    if (!wanted) {
      return;
    }
    const c = new AbortController();
    setFailed(false);
    (async () => {
      const left = new Set(wanted.split(','));
      const byKey = await staffByKey([...left], attr, c.signal);
      if (c.signal.aborted) {
        return;
      }
      if (byKey) {
        byKey.forEach((x) => x.pubkey && left.delete(x.pubkey) && rememberColleague(x));
        left.forEach((p) => notInDirectory.add(p));
        seen((n) => n + 1);
        return;
      }
      let more = true;
      for (let n = 1; more && left.size && n <= MAX_PAGES; n++) {
        const raw = (await openmrsFetch<RawDirectory>(pageUrl(n), { signal: c.signal }))?.data;
        if (c.signal.aborted) {
          return;
        }
        for (const x of mapColleagues(raw ?? {}, attr)) {
          if (x.pubkey && left.delete(x.pubkey)) {
            rememberColleague(x);
          }
        }
        more = hasNext(raw);
      }
      if (!more) {
        left.forEach((p) => notInDirectory.add(p));
      } else if (left.size) {
        setFailed(true); // not everybody was looked at, so nobody is called unknown
      }
      seen((n) => n + 1);
    })().catch(() => {
      if (!c.signal.aborted) {
        setFailed(true);
      }
    });
    return () => c.abort();
  }, [wanted, attr, attempt]);
  const retry = useCallback(() => {
    if (first.error) {
      first.retry();
    }
    setAttempt((n) => n + 1);
  }, [first]);
  const noFirst = !first.data && Boolean(first.error);
  return {
    find: (p) => here.get(p) ?? met.get(p),
    missing: (p) => (noFirst || (failed && wanted) ? 'failed' : !first.data || (first.more && !notInDirectory.has(p)) ? 'loading' : 'unknown'),
    failed: noFirst || (failed && Boolean(wanted)),
    retry,
  };
}

// SEC[P3|PHI-ACCESS|SEC-0218]: whole provider directory (names, emails, keys) is fetched by any signed-in user with Get Providers; scope to the user's facility/team and page it before production
export function useColleagues(): ColleagueDirectory {
  const attr = useKeyAttribute();
  const { data, ...rest } = useTrackedSWR<RawDirectory, { list: Array<Colleague>; more: boolean }>(DIRECTORY_URL, (raw) => ({ list: mapColleagues(raw, attr), more: hasNext(raw) }));
  return { ...rest, data: data?.list, more: data?.more };
}

function useKeyAttribute(): string {
  const config = useConfig<AgenticConfig>();
  return config?.messaging?.nostrAttributeTypeUuid ?? 'a9e1c021-0000-4000-8000-000000000001';
}

export interface ColleagueSearch {
  status: 'idle' | 'loading' | 'ready' | 'error' | 'offline';
  results: Array<Colleague>;
  /** More people match than the server sent. */
  more: boolean;
  retry: () => void;
}

/**
 * BUG-0463: one GET per pause in typing, from 2 letters on. A new text cancels the request before it, and an answer for an
 * older text is never shown. `enabled` false (the first page is everybody): nothing is asked.
 */
export function useColleagueSearch(query: string, { enabled, online }: { enabled: boolean; online: boolean }): ColleagueSearch {
  const attr = useKeyAttribute();
  const q = query.trim();
  const active = enabled && q.length >= COLLEAGUE_MIN_CHARS;
  const [answer, setAnswer] = useState<{ q: string; list?: Array<Colleague>; more: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const attrRef = useRef(attr);
  attrRef.current = attr;
  useEffect(() => {
    setAnswer(null);
    if (!active || !online) {
      return;
    }
    const c = new AbortController();
    const tid = window.setTimeout(() => {
      openmrsFetch<RawDirectory>(colleagueSearchUrl(q), { signal: c.signal })
        .then((r) => {
          if (!c.signal.aborted) {
            setAnswer({ q, list: mapColleagues(r?.data ?? {}, attrRef.current), more: hasNext(r?.data) });
          }
        })
        .catch(() => {
          if (!c.signal.aborted) {
            setAnswer({ q, more: false });
          }
        });
    }, COLLEAGUE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(tid);
      c.abort();
    };
  }, [q, active, online, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const now = answer?.q === q ? answer : null;
  const status = !active ? 'idle' : !online ? 'offline' : !now ? 'loading' : now.list ? 'ready' : 'error';
  return { status, results: (status === 'ready' && now?.list) || [], more: status === 'ready' && Boolean(now?.more), retry };
}

export interface MyIdentity {
  identity: Identity | null;
  /** the key read has finished (with or without a key); false while loading or after a failed read */
  loaded: boolean;
  /** the key could not be read (network / server): do NOT create a new key, offer "Try again" */
  failed: boolean;
  /** read the key again (after a failure) */
  reload: () => void;
  userUuid?: string;
  providerUuid?: string;
}

/**
 * The signed-in user's messaging identity. Episodes >= 1.8.2 strips the key from /session and /user (SEC-1786), so it
 * is read from GET /agenticmrs/me/messaging-key (own user, no-store), once per user and only where messaging runs
 * (Messages screens; the relay connector has its own one read). Kept as bytes only (no text copy, no SWR cache).
 */
export function useMyIdentity(): MyIdentity {
  const session = useSession();
  const userUuid = session?.user?.uuid;
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ user?: string; attempt: number; identity: Identity | null; failed: boolean } | null>(null);
  useEffect(() => {
    if (!userUuid) {
      return;
    }
    const ac = new AbortController();
    fetchMessagingKey(ac.signal)
      .then((reply) => {
        if (!ac.signal.aborted) {
          setRead({ user: userUuid, attempt, identity: hasMessagingKey(reply) ? identityFromNsec(reply.nsec) : null, failed: false });
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) {
          setRead({ user: userUuid, attempt, identity: null, failed: true });
        }
      });
    return () => ac.abort();
  }, [userUuid, attempt]);
  const current = read && read.user === userUuid && read.attempt === attempt ? read : null;
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return {
    identity: current?.identity ?? null,
    loaded: !!current && !current.failed,
    failed: !!current?.failed,
    reload,
    userUuid,
    providerUuid: session?.currentProvider?.uuid,
  };
}

/** `listed` 'unsure': the reply about the public key was lost twice. */
/** `late` (BUG-0558): the server's answer to a call this phone had stopped waiting for; it may never come. */
export type CreateResult = { identity: Identity; listed: boolean | 'unsure'; late?: Promise<boolean> };

/** One key per user while the app is open: two screens, or a second tap, never make two. A key whose reply was lost is sent again as it is. */
const made = new Map<string, { identity: Identity; run?: Promise<CreateResult> }>();
/** Tests. */
export const forgetMadeKeys = () => made.clear();

/**
 * First open of Messages without a key: generate on the phone, keep the secret in the user property, publish the npub
 * on the user's own provider record(s) via the module's own-settings endpoints (TASK-0058). When publishing fails the
 * key still works for reading; the next opening of Messages lists it again (`makeReachable`).
 */
// SEC[P1|SECRETS|SEC-0219]: the phone-generated secret key is sent to and stored by the server as a plaintext user property (same dev custody as SEC-0213; since episodes 1.8.2 it is not in /session but comes back from GET /agenticmrs/me/messaging-key, SEC-1786 / SEC-1790) — device keystore / NIP-46 remote signer before production
export function createMyIdentity(providerUuid: string | undefined, nostrAttrUuid: string, userUuid?: string): Promise<CreateResult> {
  const mine = (userUuid && made.get(userUuid)) || { identity: newIdentity(), run: undefined };
  if (mine.run) {
    return mine.run;
  }
  const run = storeIdentity(mine.identity, providerUuid, nostrAttrUuid);
  if (userUuid) {
    made.set(userUuid, { identity: mine.identity, run });
    run.catch((e) => {
      // no answer: the same key again next time. Refused: a new one
      if (e instanceof ClientUuidError) {
        made.set(userUuid, { identity: mine.identity });
      } else {
        made.delete(userUuid);
      }
    });
  }
  return run;
}

/** POST me/userproperty for the key. Module >= 1.9.9 says what is stored now; an older one only `{key, set}`. */
interface StoreReply {
  state?: 'stored' | 'kept' | 'replaced';
  npub?: string | null;
  listed?: boolean;
}

/** The key the server has now. No key, or one that this phone cannot read, is an error. */
async function storedKey(): Promise<Identity> {
  const reply = await within(fetchMessagingKey(), SETTLE_MS);
  const stored = hasMessagingKey(reply) ? identityFromNsec(reply.nsec) : null;
  if (!stored) {
    throw new Error('no key that this phone can read');
  }
  return stored;
}

/**
 * BUG-0525 / 0526: colleagues write to the address on the staff record, so it must be the address of the key that is
 * stored. Sent at every first use of Messages, also for a key that was there already: the same address again changes
 * nothing on the server. `verify`: the key was just made. A module before 1.9.9 lets a second phone store its own key over
 * it at the same moment and never says so, so the stored key is read once more and, if it is another one, that one is
 * used and listed. The key given back is the one to use.
 */
export async function makeReachable(ours: Identity, nostrAttrUuid: string, verify = false): Promise<CreateResult> {
  let identity = ours;
  for (let i = 0; i < 3; i++) {
    // Own provider(s) only, server-side (TASK-0058): no Manage Providers needed
    const sent: Array<Promise<{ listed?: boolean }>> = [];
    const post = () => {
      const call = postMine<{ listed?: boolean }>('npub', { npub: identity.npub, attributeType: nostrAttrUuid });
      sent.push(call);
      return within(call, SECOND_STEP_MS);
    };
    let otherKey = false;
    try {
      // the same address twice changes nothing on the server, so a lost reply is asked once more
      const reply = await post().catch((e) => (unknownOutcome(e) === 'transport' ? post() : Promise.reject(e)));
      if (reply.listed !== undefined || !verify) {
        return { identity, listed: reply.listed !== false };
      }
    } catch (e) {
      otherKey = serverErrorCodes(e).includes('agenticmrs.messaging.notStoredKey');
      if (!otherKey) {
        if (unknownOutcome(e) !== 'transport') {
          return { identity, listed: false };
        }
        const late = new Promise<boolean>((tell) =>
          sent.forEach((p) => p.then((r) => (r?.listed !== undefined || !verify ? tell(r?.listed !== false) : undefined), () => undefined)),
        );
        return { identity, listed: 'unsure', late };
      }
    }
    let now: Identity;
    try {
      now = await storedKey();
    } catch {
      return { identity, listed: 'unsure' };
    }
    if (now.npub === identity.npub) {
      return { identity, listed: otherKey ? 'unsure' : true };
    }
    identity = now;
  }
  return { identity, listed: 'unsure' };
}

async function storeIdentity(ours: Identity, providerUuid: string | undefined, nostrAttrUuid: string): Promise<CreateResult> {
  let identity = ours;
  let known = false;
  // Own-property endpoint (TASK-0058): one key, no Edit Users. Any error throws (key not kept; Messages shows "try again").
  try {
    const reply = await postMine<StoreReply>('userproperty', { key: NSEC_USER_PROPERTY, value: encodeNsec(identity) });
    if (reply.state) {
      known = true;
      if (reply.npub !== ours.npub) {
        identity = await storedKey(); // BUG-0525: another phone was first; its key is the one
      } else if (reply.listed) {
        return { identity, listed: true };
      }
    }
  } catch (e) {
    if (unknownOutcome(e) !== 'transport') {
      throw e;
    }
    // BUG-0475: the reply was lost: the stored key says it. A key that is there is used, never replaced.
    let stored: Identity | null;
    try {
      const reply = await within(fetchMessagingKey(), SETTLE_MS);
      stored = hasMessagingKey(reply) ? identityFromNsec(reply.nsec) : null;
      if (!stored && reply.set) {
        throw new Error('a key that this phone cannot read');
      }
    } catch {
      throw new ClientUuidError('not-saved', true);
    }
    if (!stored) {
      throw new ClientUuidError('not-saved');
    }
    identity = stored;
  }
  // no session reload: since episodes 1.8.2 the session never carries the key; the next open reads /me/messaging-key
  return providerUuid ? makeReachable(identity, nostrAttrUuid, !known) : { identity, listed: false };
}
