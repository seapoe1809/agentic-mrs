/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { type ScopedMutator, useSWRConfig } from 'swr';
import { showToast } from '../kit/overlays.component';
import { useTranslation } from '../utils/i18n';
import { markNotCurrent, newWrite, screenIsBehind } from './list-currency';

// BUG-0001: lists did not refresh after a write because resources called the GLOBAL `mutate` from 'swr'. O3 renders
// this module inside its own SWR provider (openmrsComponentDecorator), so the global mutate targets a different cache
// and never reaches the hooks. Always revalidate through the provider-bound mutate from these hooks, after the write.
//
// BUG-0415: the server has confirmed the write, so the user is told at once. Refreshing the cached lists runs in the
// background: `useRevalidate` / `useRevalidatePatient` return nothing to await and never throw. One request that hangs
// (allergies on a weak line) can't hold up or fail a result any more.
//
// BUG-0445, the rule: every cached list the write matches counts as NOT current from that moment, until an answer to a
// question asked AFTER the write arrives (list-currency.ts). The caller names nothing for that; it names only what the
// write cannot have changed (`stillValid`). Forgetting that costs a word on screen, never a wrong list. What it does:
//  - the old rows stay (no flicker, no lost scroll position) and carry `updating`; after a moment the app bar says so,
//    and later a notice with Try again, for as long as it is true (components/updating-strip.component.tsx);
//  - an old EMPTY list turns into "loading" (use-tracked-swr.ts): it would claim "none";
//  - `outdated`: lists that must not be shown even with that mark are emptied at once (the next screen loads them);
//  - `useRevalidatePatient` also marks the lists over all patients (queue, ward, dispensing, lab, cosign, today);
//  - `useRevalidateWithin`: for the few places that wait for a list, never longer than REFRESH_WAIT_MS.

/** The longest any screen waits for a list it needs before the next write. */
export const REFRESH_WAIT_MS = 4000;
/** A background refresh still running after this long is said on screen. */
export const REFRESH_SLOW_MS = 6000;
const WARN_MS = 8000;
let warnedAt = -Infinity;

type KeyMatch = (key: unknown) => boolean;
export interface RefreshOptions {
  /** Lists that must not be shown even as "updating": emptied at once, so the next screen loads them. */
  outdated?: KeyMatch;
  /** Lists this write can NOT have changed: not marked. State it only when it is certain. They are still asked again. */
  stillValid?: KeyMatch;
}

/** Does an SWR key (string URL, or one of our array keys such as ['amrs-paged', kind, max, url]) mention `text`? */
export function keyMentions(key: unknown, text: string): boolean {
  const hit = (s: unknown) => typeof s === 'string' && s.includes(text);
  return Array.isArray(key) ? key.some(hit) : hit(key);
}

/** The order and medicine lists (REST /order?…, FHIR MedicationRequest): wrong as soon as an order is placed. */
export const isOrderListKey: KeyMatch = (key) => keyMentions(key, '/order?') || keyMentions(key, '/MedicationRequest');

/** A patient's notes and encounters (REST /encounter?patient=…): wrong as soon as a note is saved. */
export const isNotesListKey: KeyMatch = (key) => keyMentions(key, '/encounter?patient=');

/**
 * A patient's allergies and allergy status. The one safety list many screens decide on, and only an allergy write (or a
 * form) can change it: every other write states `ALLERGIES_STAY`, so that orders are not checked against "loading".
 */
export const isAllergyKey: KeyMatch = (key) =>
  keyMentions(key, '/AllergyIntolerance') || keyMentions(key, '/allergy') || keyMentions(key, 'allergyStatus') || keyMentions(key, 'amrs-allergy-flags');
export const ALLERGIES_STAY: RefreshOptions = { stillValid: isAllergyKey };

/** The FHIR Patient read of the framework (`['patient', uuid]`): it has no `updating`, so a changed name empties it. */
export const isPatientRecordKey: KeyMatch = (key) => Array.isArray(key) && key[0] === 'patient';

const SHARED = ['/order?', '/order/', '/MedicationRequest', 'encountersWithMedicationRequests', '/emrapi/inpatient/', '/admissionLocation', '/queue-entry', 'amrs-queue-vitals', 'amrs-appointments', 'amrs-visit-history', '/visit?', '/orderack', '/mar?', '/pendingorder', '/consult?', '/Observation?'];
/** Lists over many patients (their key names no patient): a write about one patient can change them too. */
export const isSharedListKey: KeyMatch = (key) => SHARED.some((s) => keyMentions(key, s)) && !/patient(Uuid)?=[0-9a-f-]{8,}/i.test(JSON.stringify(key) ?? '');

interface CacheEntry {
  _k?: unknown;
  data?: unknown;
  error?: unknown;
}

/** Starts the refresh. The promise settles when every matching list on screen has answered; it never rejects. */
function useStartRefresh() {
  const { mutate, cache } = useSWRConfig();
  const { t } = useTranslation();
  return useCallback(
    (match: KeyMatch, opts: RefreshOptions | undefined, slowMs: number): Promise<void> => {
      const m = mutate as ScopedMutator;
      // old data still shown although its reload failed
      const behind = () => {
        const keys: Array<string> = [];
        for (const k of Array.from(cache.keys())) {
          const e = cache.get(k) as CacheEntry | undefined;
          if (e && e.error !== undefined && e.data !== undefined && match(e._k)) {
            keys.push(k);
          }
        }
        return keys;
      };
      const warn = () => {
        const now = Date.now();
        if (screenIsBehind()) {
          return; // the screen itself says it, for as long as it is true
        }
        if (now - warnedAt >= WARN_MS) {
          warnedAt = now;
          showToast(t('refreshBehind', 'Saved. Some lists are still loading and may be out of date. Check them before you do the same again.'), 'warning', WARN_MS);
        }
      };
      const before = new Set(behind());
      const timer = setTimeout(warn, slowMs);
      return (async () => {
        try {
          // first, and before the first wait: whatever happens to the reload, nothing old counts as current from here on
          const lists = markNotCurrent(cache as Parameters<typeof markNotCurrent>[0], (key) => match(key) && !opts?.stillValid?.(key), newWrite());
          if (opts?.outdated) {
            // runs up to its first wait right away, so the lists are empty before the caller navigates
            void m((key) => match(key) && opts.outdated!(key), undefined, { revalidate: false });
          }
          // "Show more" lists: SWR's filter skips them and they reuse cached pages, so their pages are dropped (the
          // rows on screen stay) and each list is asked again by its own key
          const pages = new Set(lists.flatMap((k) => ((cache.get(k) as CacheEntry | undefined)?.data as Array<unknown> | undefined) ?? []));
          if (pages.size) {
            const old = new Set(Array.from(cache.keys()).filter((k) => !lists.includes(k) && pages.has((cache.get(k) as CacheEntry | undefined)?.data)));
            old.forEach((k) => void m(k, undefined, { revalidate: false }));
          }
          await Promise.all([m(match), ...lists.map((k) => m(k))]);
          if (behind().some((k) => !before.has(k))) {
            warn();
          }
        } catch {
          warn(); // the write is saved whatever happens here
        } finally {
          clearTimeout(timer);
        }
      })();
    },
    [mutate, cache, t],
  );
}

/** Provider-bound background refresh by key predicate. Nothing to await: the write is already confirmed. */
export function useRevalidate() {
  const start = useStartRefresh();
  return useCallback((match: KeyMatch, opts?: RefreshOptions): void => void start(match, opts, REFRESH_SLOW_MS), [start]);
}

/**
 * Background refresh of every cached request about one patient (any key containing the patient uuid: FHIR `patient=`,
 * REST `patient=` / `patientUuid=`, person/{uuid}/..., paged keys), and of the lists over all patients. Call after a
 * successful write, before navigating.
 */
export function useRevalidatePatient() {
  const revalidate = useRevalidate();
  return useCallback(
    (patientUuid: string, opts?: RefreshOptions): void =>
      revalidate((key) => Boolean(patientUuid) && (keyMentions(key, patientUuid) || isSharedListKey(key)), opts),
    [revalidate],
  );
}

/**
 * Only where the NEXT write depends on the fresh list (a ward request that would be admitted twice, a prescription that
 * would be dispensed twice): say the result first, then wait for this list, at most REFRESH_WAIT_MS. Never rejects.
 * Resolves true when the list answered in time.
 */
export function useRevalidateWithin() {
  const start = useStartRefresh();
  return useCallback(
    (match: KeyMatch, opts?: RefreshOptions): Promise<boolean> =>
      new Promise((resolve) => {
        const limit = setTimeout(() => resolve(false), REFRESH_WAIT_MS);
        void start(match, opts, REFRESH_WAIT_MS).then(() => {
          clearTimeout(limit);
          resolve(true);
        });
      }),
    [start],
  );
}
