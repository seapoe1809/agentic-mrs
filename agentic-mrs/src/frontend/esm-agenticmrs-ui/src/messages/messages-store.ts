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
    handlers: { onevent?: (e: NostrEvent) => void; oneose?: () => void; onclose?: (reason: string) => void },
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
      throw new Error('relay: not connected');
    }
    const wraps = sealMessage(identity, peer, text);
    await relay.publish(wraps[0]);
    add(openWrap(wraps[1], identity));
    relay.publish(wraps[1]).catch(() => undefined); // my own copy (other devices); the message already reached the colleague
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
