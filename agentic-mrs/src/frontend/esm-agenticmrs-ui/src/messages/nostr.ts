/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import * as nip59 from 'nostr-tools/nip59';
import * as nip19 from 'nostr-tools/nip19';
import type { NostrEvent } from 'nostr-tools/core';

/**
 * Clinician messaging protocol helpers (TASK-0021). Pure functions, no network.
 *
 * Choice: NIP-17 private direct messages (kind 14 rumor, sealed (kind 13) and gift-wrapped (kind 1059) with NIP-44
 * encryption). Verified against the dev relay (nostr-rs-relay 0.9.0). Over NIP-04 (kind 4) it hides the sender, the
 * real timestamp and the content from the relay; NIP-04 is not used anywhere. Every send also wraps the same rumor to the
 * sender, so a second phone of the same provider sees the sent side of each thread.
 */

export const DM_KIND = 14;
export const GIFT_WRAP_KIND = 1059;
/** NIP-59 randomises wrap timestamps up to two days into the past: subscriptions look back this much further. */
export const WRAP_JITTER_S = 2 * 24 * 3600;
export const MAX_TEXT = 2000;

/** The secret is held once, as bytes, for signing and unwrapping (NIP-17/59); never as text, never logged. */
export interface Identity {
  secretKey: Uint8Array;
  pubkey: string;
  npub: string;
}

export interface DirectMessage {
  id: string;
  /** hex pubkey of the author */
  from: string;
  /** the other person in the conversation (hex) */
  peer: string;
  text: string;
  /** unix seconds (the rumor's real time) */
  at: number;
  mine: boolean;
}

export interface Thread {
  peer: string;
  last: DirectMessage;
  unread: number;
  messages: Array<DirectMessage>;
}

const HEX64 = /^[0-9a-f]{64}$/;

export function identityFromSecret(secretKey: Uint8Array): Identity {
  const pubkey = getPublicKey(secretKey);
  return { secretKey, pubkey, npub: nip19.npubEncode(pubkey) };
}

/** nsec1… text of the secret: only for the one save of a new key (createMyIdentity); do not keep the result. */
export function encodeNsec(id: Identity): string {
  return nip19.nsecEncode(id.secretKey);
}

export function newIdentity(): Identity {
  return identityFromSecret(generateSecretKey());
}

/** nsec1… -> identity; null when it is not a valid secret key. */
export function identityFromNsec(nsec: unknown): Identity | null {
  if (typeof nsec !== 'string' || !nsec.startsWith('nsec1')) {
    return null;
  }
  try {
    const d = nip19.decode(nsec.trim());
    return d.type === 'nsec' ? identityFromSecret(d.data) : null;
  } catch {
    return null;
  }
}

/** npub1… or 64-char hex -> hex pubkey; null otherwise. */
export function pubkeyFromNpub(v: unknown): string | null {
  if (typeof v !== 'string') {
    return null;
  }
  const s = v.trim().toLowerCase();
  if (HEX64.test(s)) {
    return s;
  }
  try {
    const d = nip19.decode(s);
    return d.type === 'npub' ? d.data : null;
  } catch {
    return null;
  }
}

export function npubFromPubkey(hex: string): string {
  return nip19.npubEncode(hex);
}

/** Encrypt one text to a colleague: gift wraps for the recipient and for the sender (NIP-17). */
// SEC[P1|PHI-IN-TRANSIT|SEC-0216]: free-text clinician messages can carry PHI; they are end-to-end encrypted (NIP-44) but go to a relay with no auth/retention policy (SEC-0210/0211), no PHI warning is enforced, and nothing is audited — content policy, audit of message metadata and BAA-grade relay hosting before production
export function sealMessage(me: Identity, recipientPubkey: string, text: string, relayUrl?: string): Array<NostrEvent> {
  const body = text.trim();
  if (!body || body.length > MAX_TEXT) {
    throw new Error('message: empty or too long');
  }
  if (!HEX64.test(recipientPubkey)) {
    throw new Error('message: bad recipient');
  }
  // One kind-14 rumor (p = recipient), sealed + wrapped twice: to the recipient and to me. nostr-tools'
  // nip17.wrapManyEvents builds a separate rumor per copy whose p tag is the copy's owner, which loses the
  // recipient on the sender's copy, so the NIP-59 steps are done here.
  const rumor = nip59.createRumor({ kind: DM_KIND, content: body, tags: [relayUrl ? ['p', recipientPubkey, relayUrl] : ['p', recipientPubkey]] }, me.secretKey);
  return [recipientPubkey, me.pubkey].map((pk) => nip59.createWrap(nip59.createSeal(rumor, me.secretKey, pk), pk));
}

/** Decrypt one gift wrap addressed to me. null for anything that is not a well-formed kind-14 DM between two people. */
export function openWrap(wrap: NostrEvent, me: Identity): DirectMessage | null {
  if (!wrap || wrap.kind !== GIFT_WRAP_KIND) {
    return null;
  }
  try {
    const rumor = nip59.unwrapEvent(wrap, me.secretKey);
    if (rumor.kind !== DM_KIND || typeof rumor.content !== 'string') {
      return null;
    }
    const to = (rumor.tags ?? []).filter((t) => t[0] === 'p' && HEX64.test(t[1] ?? '')).map((t) => t[1]);
    const mine = rumor.pubkey === me.pubkey;
    const peer = mine ? to.find((p) => p !== me.pubkey) ?? to[0] : rumor.pubkey;
    if (!peer || (!mine && !to.includes(me.pubkey))) {
      return null;
    }
    return { id: rumor.id, from: rumor.pubkey, peer, text: rumor.content.slice(0, MAX_TEXT), at: rumor.created_at, mine };
  } catch {
    return null;
  }
}

/** Conversations, newest first. Unread = colleague's messages after lastRead[peer] (unix seconds). */
export function groupThreads(messages: Iterable<DirectMessage>, lastRead: Record<string, number> = {}): Array<Thread> {
  const by = new Map<string, Array<DirectMessage>>();
  for (const m of messages) {
    const list = by.get(m.peer) ?? [];
    if (!list.some((x) => x.id === m.id)) {
      list.push(m);
    }
    by.set(m.peer, list);
  }
  const threads: Array<Thread> = [];
  by.forEach((list, peer) => {
    list.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const seen = lastRead[peer] ?? 0;
    threads.push({ peer, messages: list, last: list[list.length - 1], unread: list.filter((m) => !m.mine && m.at > seen).length });
  });
  return threads.sort((a, b) => b.last.at - a.last.at);
}

/** '/relay' -> ws(s)://<host>/relay (follows the page scheme); full ws(s):// URLs are kept. */
export function relayWsUrl(relayUrl: string, loc: Pick<Location, 'protocol' | 'host'> = window.location): string {
  if (/^wss?:\/\//i.test(relayUrl)) {
    return relayUrl;
  }
  const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${loc.host}${relayUrl.startsWith('/') ? '' : '/'}${relayUrl}`;
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const CHART_LINK_RE = new RegExp(`https?://[^\\s/]+/[^\\s]*?agenticmrs/patient/(${UUID})/summary`, 'g');

/** "Message about this patient": a link to the phone chart. Patient UUID only — never a name or clinical text. */
export function chartLink(patientUuid: string, origin = window.location.origin, spaBase = window.getOpenmrsSpaBase()): string {
  return `${origin}${spaBase}agenticmrs/patient/${encodeURIComponent(patientUuid)}/summary`;
}

export type TextPart = { kind: 'text'; text: string } | { kind: 'chart'; patientUuid: string; href: string };

/** Split a message into text and chart links, so links render as an in-app "Open chart" button (no raw HTML). */
export function splitChartLinks(text: string): Array<TextPart> {
  const parts: Array<TextPart> = [];
  let last = 0;
  for (const m of text.matchAll(CHART_LINK_RE)) {
    if (m.index! > last) {
      parts.push({ kind: 'text', text: text.slice(last, m.index) });
    }
    parts.push({ kind: 'chart', patientUuid: m[1], href: m[0] });
    last = m.index! + m[0].length;
  }
  if (last < text.length) {
    parts.push({ kind: 'text', text: text.slice(last) });
  }
  return parts;
}

/** mailto: with a subject only. Never a body: nothing from the chart is put in an email automatically. */
export function mailtoHref(email: string, subject: string): string {
  return `mailto:${encodeURIComponent(email.trim()).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}`;
}
