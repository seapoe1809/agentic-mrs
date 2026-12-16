/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { showToast } from '../kit/overlays.component';
import { UUID_V4, fingerprint, isNotSaved, newClientUuid, saveWithLookup } from '../utils/client-uuid';

export interface ClientUuidTools {
  /** A uuid for a nested item (obs, order line), stable per key until renew(). */
  child: (key: string) => string;
  /**
   * Call with the body (built without client uuids) just before each try. Returns true when it differs from the first
   * try's body: then an "already-saved" means the FIRST version was saved, not what the form shows now.
   */
  editedSinceFirstTry: (body: unknown) => boolean;
}

/**
 * TASK-0052 / ADR 0014: one record uuid per user intent. Minted when the form or sheet mounts (lazy useState), the
 * same across re-renders and every retry. Call renew() only after `saved` / `already-saved`, after a `conflict`
 * (before the next tap), or when the user starts a different item: pass `resetKey` (e.g. the patient uuid) and a
 * change of it renews. Unsent uuids live in memory only (SEC-0070).
 */
export function useClientUuid(resetKey?: string, seed?: string): [string, () => void, ClientUuidTools] {
  // `seed` (TASK-0052): a uuid minted earlier for this same intent (the assistant card that opened this form); used once
  const [uuid, setUuid] = useState(() => (seed && UUID_V4.test(seed) ? seed : newClientUuid()));
  const children = useRef(new Map<string, string>());
  const first = useRef<string | undefined>(undefined);
  const renew = useCallback(() => {
    children.current = new Map();
    first.current = undefined;
    setUuid(newClientUuid());
  }, []);
  const lastSeed = useRef(seed);
  useEffect(() => {
    if (seed && seed !== lastSeed.current && UUID_V4.test(seed)) {
      // another card opened this mounted form: its uuid from now on
      children.current = new Map();
      first.current = undefined;
      setUuid(seed);
    }
    lastSeed.current = seed;
  }, [seed]);
  // a different item in the same mounted screen (another patient, the form restarted for another order): new uuids
  const lastKey = useRef(resetKey);
  useEffect(() => {
    if (lastKey.current !== resetKey) {
      lastKey.current = resetKey;
      renew();
    }
  }, [resetKey, renew]);
  const tools = useMemo<ClientUuidTools>(
    () => ({
      child: (key) => {
        let u = children.current.get(key);
        if (!u) {
          u = newClientUuid();
          children.current.set(key, u);
        }
        return u;
      },
      editedSinceFirstTry: (body) => {
        const fp = fingerprint(body);
        if (first.current === undefined) {
          first.current = fp;
          return false;
        }
        return fp !== first.current;
      },
    }),
    [],
  );
  return [uuid, renew, tools];
}

/**
 * TASK-0052 copy (handoff item 7, docs/design/copy-guide.md §3.1): what the user sees after a save with a client uuid.
 * Never shows server error text (SEC-1242).
 */
export function useSaveOutcomeCopy() {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      /** `conflict`: nothing was resent; the next tap is a new save with a new uuid. */
      conflict: t(
        'saveConflict',
        'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.',
      ),
      /**
       * Toast after a save. `saved`: the screen's usual text. `already-saved`: the first try had reached the server;
       * if the form was edited after that try, only the FIRST version is on the server: say so (the caller opens it).
       */
      announce: (outcome: 'saved' | 'already-saved', edited: boolean, savedText: string) => {
        if (outcome === 'saved') {
          showToast(savedText);
        } else if (!edited) {
          showToast(t('savedFirstTry', 'Saved. It reached the server the first time.'));
        } else {
          showToast(
            t(
              'firstVersionSaved',
              'The first version was saved. Your later changes were not saved. Check it and add the changes if needed.',
            ),
            'warning',
            8000,
          );
        }
      },
    }),
    [t],
  );
}

/**
 * TASK-0052 / ADR 0014 rule 5: saveWithLookup with the "a previous try ended unknown" memory, so a Try again looks
 * before it posts. One per form or sheet; `key` separates independent items in one form (one dose per vaccine). The
 * memory clears after a confirmed save. `since` (when the first unknown try was made) is what lookups compare to.
 */
export function useLookBeforeResend() {
  const pending = useRef(new Map<string, number>());
  const run = useCallback(
    async <T, R>(args: { post: () => Promise<T>; lookup: (since: number) => Promise<R | undefined>; signal?: AbortSignal }, key = '') => {
      const since = pending.current.get(key) ?? Date.now();
      try {
        const res = await saveWithLookup({ post: args.post, lookup: () => args.lookup(since), signal: args.signal, lookFirst: pending.current.has(key) });
        pending.current.delete(key);
        return res;
      } catch (e) {
        if (isNotSaved(e)) {
          pending.current.set(key, since);
        }
        throw e;
      }
    },
    [],
  );
  const reset = useCallback(() => {
    pending.current = new Map();
  }, []);
  return { run, reset };
}

export interface KeyedClientUuids {
  /** The uuid for one item (`key`, e.g. an order or obs uuid) and its nested parts (`part`), minted on first ask. */
  get: (key: string, part?: string) => string;
  /** New uuids for that item only (after its confirmed save, or a conflict). */
  renew: (key: string) => void;
}

/**
 * TASK-0052: client uuids for screens with many independent items, each saved by its own tap (Stop on a list row,
 * Notify on a worklist row, Admit on a ward bed). One intent per item key; a confirmed save of one row does not
 * touch another row's pending uuids. A new `resetKey` (patient) drops them all.
 */
export function useKeyedClientUuids(resetKey?: string): KeyedClientUuids {
  const map = useRef(new Map<string, string>());
  const last = useRef(resetKey);
  if (last.current !== resetKey) {
    last.current = resetKey;
    map.current = new Map();
  }
  return useMemo<KeyedClientUuids>(
    () => ({
      get: (key, part = '') => {
        const k = `${key}\u0000${part}`;
        let u = map.current.get(k);
        if (!u) {
          u = newClientUuid();
          map.current.set(k, u);
        }
        return u;
      },
      renew: (key) => {
        for (const k of Array.from(map.current.keys())) {
          if (k.startsWith(`${key}\u0000`)) {
            map.current.delete(k);
          }
        }
      },
    }),
    [],
  );
}
