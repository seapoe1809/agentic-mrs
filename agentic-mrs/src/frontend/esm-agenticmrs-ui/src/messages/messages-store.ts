/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useSyncExternalStore } from 'react';
import type { NostrEvent } from 'nostr-tools/core';
import { type DirectMessage, type Identity, GIFT_WRAP_KIND, WRAP_JITTER_S, groupThreads, openWrap, sealMessage } from './nostr';
import { ClientUuidError } from '../utils/client-uuid';
import { setUnreadCount } from './unread';

/**
 * One relay connection for the whole app (TASK-0021): subscribes to gift wraps addressed to me, decrypts them,
 * keeps the conversation in memory, tracks unread per colleague, reconnects with backoff.
 * Screens and the menu badge read it through useMessagesState(); nothing here renders.
 */

export type RelayStatus = 'idle' | 'connecting' | 'connected' | 'offline';

export interface RelayLike {
  subscribe(
    filters: Array<Record<string, unknown>>,
    /** `eoseTimeout`: nostr-tools calls `oneose` by itself after this long (4.4 s), also when the relay said nothing. */
    handlers: { onevent?: (e: NostrEvent) => void; oneose?: () => void; onclose?: (reason: string) => void; eoseTimeout?: number },
  ): { close: () => void };
  publish(event: NostrEvent): Promise<string>;
  close(): void;
  onclose?: (() => void) | null;
}
export type RelayConnector = (url: string) => Promise<RelayLike>;

export interface MessagesState {
  status: RelayStatus;
  /** First history load from the relay finished (EOSE). */
  loaded: boolean;
  me?: string;
  messages: Array<DirectMessage>;
  lastRead: Record<string, number>;
}

const defaultConnector: RelayConnector = async (url) => {
  const { Relay } = await import('nostr-tools/relay');
  return (await Relay.connect(url)) as unknown as RelayLike;
};

/** A changed text after an unanswered one: the first did arrive (it is in the conversation now); nothing was sent. */
export class FirstMessageArrived extends ClientUuidError {
  constructor() {
    super('not-saved');
  }
}
/** Surely not sent (the reason is for the console, not the screen). */
class NotSentError extends ClientUuidError {
  constructor(reason: string) {
    super('not-saved');
    this.message = reason;
  }
}

/** The relay said no, or there was no connection to send on: surely not sent. Any other failure = no answer. */
const surelyNotSent = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e ?? '');
  return /^(blocked|invalid|pow|rate-limited|restricted|auth-required|mute|error):/i.test(m) || /on a closed connection/i.test(m);
};
/** How long the relay may take to say whether it has a message. */
export const RELAY_LOOK_MS = 5000;

/** Sealed messages whose answer was lost, one per colleague: sent again as they are (same id), so never a second message. */
const unanswered = new Map<string, { text: string; wraps: Array<NostrEvent> }>();

/** The library must not answer for the relay (the longest a timer can wait). */
const ONLY_THE_RELAY = 2 ** 31 - 1;

/** Does the relay have this event? undefined = no answer. */
function relayHas(r: RelayLike, id: string): Promise<boolean | undefined> {
  return new Promise((resolve) => {
    let look: { close: () => void } | undefined;
    let over = false;
    const end = (v: boolean | undefined) => {
      if (over) {
        return;
      }
      over = true;
      clearTimeout(timer);
      resolve(v);
      try {
        look?.close();
      } catch {
        // already closed
      }
    };
    const timer = setTimeout(() => end(undefined), RELAY_LOOK_MS);
    try {
      look = r.subscribe([{ ids: [id] }], { onevent: (e) => e.id === id && end(true), oneose: () => end(false), onclose: () => end(undefined), eoseTimeout: ONLY_THE_RELAY });
      if (over) {
        look.close();
      }
    } catch {
      end(undefined);
    }
  });
}

// SEC[P3|PHI-AT-REST|SEC-0217]: decrypted messages live in JS memory only (cleared on reload/sign-out); only per-colleague "last read" timestamps go to localStorage — any offline message cache needs encrypted per-user storage + wipe on sign-out
let state: MessagesState = { status: 'idle', loaded: false, messages: [], lastRead: {} };
let identity: Identity | null = null;
let url = '';
let relay: RelayLike | null = null;
let sub: { close: () => void } | null = null;
let connector: RelayConnector = defaultConnector;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;
let generation = 0;
const listeners = new Set<() => void>();

const notify = () => {
  setUnreadCount(groupThreads(state.messages, state.lastRead).reduce((n, t) => n + t.unread, 0));
  listeners.forEach((l) => l());
};
const set = (patch: Partial<MessagesState>) => {
  state = { ...state, ...patch };
  notify();
};

const readKey = (pk: string) => `agenticmrs.messages.lastRead.${pk.slice(0, 16)}`;

function loadLastRead(pk: string): Record<string, number> {
  try {
    const v = JSON.parse(window.localStorage.getItem(readKey(pk)) ?? '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function add(m: DirectMessage | null) {
  if (m && !state.messages.some((x) => x.id === m.id)) {
    set({ messages: [...state.messages, m] });
  }
}

function scheduleRetry() {
  if (!identity || retryTimer) {
    return;
  }
  const delay = Math.min(60000, 2000 * 2 ** Math.min(retries, 5));
  retries += 1;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    connect();
  }, delay);
}

async function connect() {
  if (!identity || !url) {
    return;
  }
  const gen = ++generation;
  set({ status: 'connecting' });
  try {
    const r = await connector(url);
    if (gen !== generation) {
      r.close();
      return;
    }
    relay = r;
    retries = 0;
    r.onclose = () => {
      if (gen === generation) {
        relay = null;
        set({ status: 'offline' });
        scheduleRetry();
      }
    };
    const me = identity;
    const since = state.messages.length ? Math.max(...state.messages.map((m) => m.at)) - WRAP_JITTER_S : undefined;
    sub = r.subscribe([{ kinds: [GIFT_WRAP_KIND], '#p': [me.pubkey], ...(since ? { since } : {}) }], {
      onevent: (e) => add(openWrap(e, me)),
      oneose: () => set({ loaded: true }),
      eoseTimeout: ONLY_THE_RELAY, // no answer is not "no messages"
    });
    set({ status: 'connected' });
  } catch {
    if (gen === generation) {
      set({ status: 'offline' });
      scheduleRetry();
    }
  }
}

function teardown() {
  generation++;
  clearTimeout(retryTimer);
  retryTimer = undefined;
  try {
    sub?.close();
    relay?.close();
  } catch {
    // already closed
  }
  sub = null;
  relay = null;
}

export const messagesStore = {
  get: () => state,
  /** Idempotent: same key + relay = no-op. */
  start(id: Identity, relayUrl: string) {
    if (identity?.pubkey === id.pubkey && url === relayUrl && state.status !== 'idle') {
      return;
    }
    teardown();
    if (state.me !== id.pubkey) {
      unanswered.clear();
    }
    identity = id;
    url = relayUrl;
    retries = 0;
    state = { status: 'idle', loaded: false, messages: state.me === id.pubkey ? state.messages : [], me: id.pubkey, lastRead: loadLastRead(id.pubkey) };
    connect();
  },
  /** Reconnect now (Retry button, browser back online). */
  retry() {
    if (identity && state.status !== 'connected' && state.status !== 'connecting') {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      connect();
    }
  },
  /** Encrypt + publish. Resolves once the relay accepted the recipient's copy; the sent message shows at once. */
  async send(peer: string, text: string) {
    if (!identity || !relay || state.status !== 'connected') {
      throw new NotSentError('relay: not connected');
    }
    const me = identity;
    const line = relay;
    const arrived = (wraps: Array<NostrEvent>) => {
      if (identity !== me) {
        return; // signed out meanwhile
      }
      unanswered.delete(peer);
      add(openWrap(wraps[1], me));
      line.publish(wraps[1]).catch(() => undefined); // my own copy (other devices); the message already reached the colleague
    };
    // the last message to this colleague got no answer: look before anything is sent
    const before = unanswered.get(peer);
    if (before) {
      const there = await relayHas(line, before.wraps[0].id);
      if (there === undefined) {
        throw new ClientUuidError('not-saved', true);
      }
      if (there) {
        arrived(before.wraps);
        if (before.text === text) {
          return;
        }
        throw new FirstMessageArrived();
      }
    }
    let wraps: Array<NostrEvent>;
    try {
      wraps = before?.text === text ? before.wraps : sealMessage(me, peer, text);
    } catch {
      throw new NotSentError('could not be encrypted');
    }
    try {
      await line.publish(wraps[0]);
    } catch (e) {
      if (surelyNotSent(e)) {
        throw new NotSentError(String((e as Error)?.message ?? e));
      }
      if (identity === me) {
        unanswered.set(peer, { text, wraps });
      }
      const there = await relayHas(line, wraps[0].id);
      if (!there) {
        throw new ClientUuidError('not-saved', there === undefined);
      }
    }
    arrived(wraps);
  },
  markRead(peer: string) {
    if (!state.me) {
      return;
    }
    const latest = Math.max(0, ...state.messages.filter((m) => m.peer === peer).map((m) => m.at));
    if ((state.lastRead[peer] ?? 0) >= latest) {
      return;
    }
    const lastRead = { ...state.lastRead, [peer]: latest };
    try {
      window.localStorage.setItem(readKey(state.me), JSON.stringify(lastRead));
    } catch {
      // private mode: unread survives only in memory
    }
    set({ lastRead });
  },
  /** Tests / design gallery. */
  setConnector(c: RelayConnector | null) {
    connector = c ?? defaultConnector;
  },
  stop() {
    teardown();
    unanswered.clear();
    identity = null;
    url = '';
    state = { status: 'idle', loaded: false, messages: [], lastRead: {} };
    notify();
  },
};

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => messagesStore.retry());
}

export function useMessagesState(): MessagesState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
