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
 * BUG-0121: the top-level work location of a save body (`location` / `locationUuid`) comes from the session, not from
 * what the user typed, so it is not an "edit": a retry after a re-sign-in with another session location must not say
 * "your later changes were not saved". BUG-0150: the same for the top-level `encounterProviders` (every builder fills it
 * from the session's provider; a re-sign-in as another user changes it). Everything else in the body still counts.
 */
export function withoutSessionContext(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return body;
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { location, locationUuid, encounterProviders, ...rest } = body as Record<string, unknown>;
  return rest;
}

/** BUG-0150: who is signed in, as far as "whose record is this" goes. */
export interface SignedInAs {
  /** User uuid (else the provider uuid): compared between the first try and the retry. */
  id?: string;
  /** Person name as the notes list shows it ("Super User"). */
  name?: string;
}

/** BUG-0150: the signed-in user of a framework session (user uuid, else provider uuid; person name). */
export function signedInAs(
  session: { user?: { uuid?: string; display?: string; person?: { display?: string } }; currentProvider?: { uuid?: string } } | null | undefined,
): SignedInAs {
  return { id: session?.user?.uuid ?? session?.currentProvider?.uuid, name: session?.user?.person?.display ?? session?.user?.display };
}

/**
 * BUG-0150: remembers who was signed in at a record's FIRST try (per record uuid). After "Sign in again" as another
 * user, a retry that finds the first save must say the record is filed under that earlier user, not the one signed in
 * now. `filedUnder()` = that user's name ('' when unknown) when the user changed, else undefined.
 */
// SEC[P3|AUTHN|SEC-1309]: a different user may finish another user's save after the in-place re-sign-in (SEC-1290); this only says so in the toast and the record stays under the first user. Whether the re-sign-in must be the same user (e-signature / shared-device policy SEC-0320) is still open before production
export function useFirstTryBy(recordUuid: string, now: SignedInAs) {
  const first = useRef<{ record: string; by: SignedInAs } | null>(null);
  return {
    /** Call just before each try. */
    mark: () => {
      if (first.current?.record !== recordUuid) {
        first.current = { record: recordUuid, by: now };
      }
    },
    filedUnder: (): string | undefined => {
      const f = first.current;
      if (!f || f.record !== recordUuid || !f.by.id || !now.id || f.by.id === now.id) {
        return undefined;
      }
      return f.by.name ?? '';
    },
  };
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
        const fp = fingerprint(withoutSessionContext(body));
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
  return useMemo(() => {
    const announceWith =
      (toast: (text: string, level?: 'success' | 'warning' | 'info', ms?: number) => unknown) =>
      (
        outcome: 'saved' | 'already-saved',
        edited: boolean,
        savedText: string,
        /** `firstTryText`: the screen's own words for an unedited retry that found the first try (VERIFY28: Send for cosign). */
        opts?: { filedUnder?: string; firstTryText?: string },
      ) => {
        const under = opts?.filedUnder;
        if (outcome === 'saved') {
          toast(savedText);
        } else if (under !== undefined) {
          // BUG-0150: the first try was made by another user (before "Sign in again"): the record is theirs
          const name = { name: under, interpolation: { escapeValue: false } };
          toast(
            edited
              ? under
                ? t('firstVersionSavedUnder', 'The first version was saved under {{name}}, who was signed in then. Your later changes were not saved. Check it and add the changes if needed.', name)
                : t('firstVersionSavedUnderEarlier', 'The first version was saved under the user who was signed in then. Your later changes were not saved. Check it and add the changes if needed.')
              : under
                ? t('savedFirstTryUnder', 'Saved. It reached the server the first time. It is saved under {{name}}, who was signed in then.', name)
                : t('savedFirstTryUnderEarlier', 'Saved. It reached the server the first time. It is saved under the user who was signed in then.'),
            edited ? 'warning' : 'info',
            8000,
          );
        } else if (!edited) {
          toast(opts?.firstTryText ?? t('savedFirstTry', 'Saved. It reached the server the first time.'));
        } else {
          toast(
            t(
              'firstVersionSaved',
              'The first version was saved. Your later changes were not saved. Check it and add the changes if needed.',
            ),
            'warning',
            8000,
          );
        }
      };
    return {
      /** `conflict`: nothing was resent; the next tap is a new save with a new uuid. */
      conflict: t(
        'saveConflict',
        'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.',
      ),
      /**
       * Toast after a save. `saved`: the screen's usual text. `already-saved`: the first try had reached the server;
       * if the form was edited after that try, only the FIRST version is on the server: say so (the caller opens it).
       */
      announce: announceWith((...a) => showToast(...a)),
      /** BUG-0450: the same, said through a save's own spot (hooks/useSaveSpot): names the patient when the user has left. */
      on: (spot: { toast: Parameters<typeof announceWith>[0] }) => ({ announce: announceWith((...a) => spot.toast(...a)) }),
    };
  }, [t],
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
  /**
   * BUG-0104: the uuid already held for that item, or undefined (never mints). A record on the server with this uuid is
   * this form's own earlier try (a lost reply), not someone else's record.
   */
  peek: (key: string, part?: string) => string | undefined;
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
      peek: (key, part = '') => map.current.get(`${key}\u0000${part}`),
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
