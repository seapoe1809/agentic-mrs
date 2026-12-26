/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { CredError } from '../resources/credentialing.resource';
import { isNotConfirmed } from '../utils/settle';
import { issueText, useCredT } from './shared.component';

// BUG-0475 / the BUG-0450 rule for Credentialing: a sheet can always be closed. The result then comes as a message that
// names the staff member; a save that failed, got no answer or is half done stays at the top of the page until closed.

/** Saved, but one step after it was not: `detail` says which, for a user who has left the sheet. */
export class PartlySaved extends Error {
  constructor(public detail: string) {
    super('Partly saved');
    this.name = 'PartlySaved';
  }
}

/** Records whose save is on its way, also after their sheet was closed: not opened or changed again until it is answered. */
let flying: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const set = (key: string, on: boolean) => {
  const next = new Set(flying);
  if (on) {
    next.add(key);
  } else {
    next.delete(key);
  }
  flying = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export function useSavingNow(): (key: string | undefined) => boolean {
  const now = useSyncExternalStore(subscribe, () => flying, () => flying);
  return (key) => key !== undefined && now.has(key);
}

export interface StaffSaveInfo {
  /** The record, or `ordering:<provider>`: one save at a time for each. */
  key: string;
  /** What is being saved, as the user knows it: "State medical licence". */
  what: string;
  /** What was entered, in plain text. */
  typed?: string;
  /** One more line when the answer never came. */
  unsure?: string;
}

/** `name`: the staff member. `record`: the page the result is on. */
export function useStaffSave(name: string, record: string) {
  const atSpot = useSaveSpot();
  const t = useCredT();
  return useCallback(
    async (info: StaffSaveInfo, work: (spot: SaveSpot) => Promise<void>, stillOpen?: () => boolean): Promise<void> => {
      if (flying.has(info.key)) {
        return;
      }
      set(info.key, true);
      try {
        await atSpot(
          {
            what: info.what,
            patientName: name,
            record,
            typed: info.typed,
            tell: (e) =>
              e instanceof PartlySaved
                ? { state: 'partly', detail: e.detail }
                : isNotConfirmed(e)
                  ? { state: 'not-confirmed', detail: info.unsure }
                  : e instanceof CredError && e.kind === 'invalid' && e.issues.length
                    ? { detail: Array.from(new Set(e.issues.map((i) => issueText(i, t)))).join(' ') }
                    : undefined,
          },
          work,
          stillOpen,
        );
      } finally {
        set(info.key, false);
      }
    },
    [atSpot, name, record, t],
  );
}

export const staffPage = (providerUuid: string) => `/settings/credentialing/${encodeURIComponent(providerUuid)}`;
/** What was entered, one item a line. */
export const typedLines = (items: Array<string | null | undefined>) => items.map((x) => x?.trim()).filter(Boolean).join('\n');
