/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import type { AllergyDraft, AllergyRecord } from './allergies.resource';
import { newWrite } from './list-currency';
import type { AllergyItem } from './patient-summary.resource';

// BUG-0445: what this phone itself changed in a patient's allergies. The server has confirmed it, so it is known at once,
// whatever the reload of the list does: a new or edited allergy is on every list and in every order check, a deleted one
// is gone. Kept until a list that was asked for after the change has answered; then that list is the truth.

interface Change {
  /** The write (list-currency.ts). */
  seq: number;
  uuid: string;
  deleted?: boolean;
  /** Absent = saved without its words here: the old row stays, and the list is known to be old. */
  item?: AllergyItem;
  record?: AllergyRecord;
}

const changes = new Map<string, Array<Change>>();

const itemOf = (uuid: string, d: AllergyDraft): AllergyItem => ({
  id: uuid,
  allergen: d.allergen?.display ?? d.freeText?.trim() ?? '',
  reactions: [...d.reactions.map((r) => r.display), ...(d.otherReaction?.trim() ? [d.otherReaction.trim()] : [])],
  severity: d.severity ?? 'unknown',
  highCriticality: false,
});

const recordOf = (uuid: string, d: AllergyDraft): AllergyRecord => ({
  uuid,
  name: d.freeText?.trim() || d.allergen?.display || '',
  type: d.allergen?.type ?? d.freeTextType ?? 'DRUG',
  codedUuid: d.allergen?.uuid,
  ...(d.allergen ? {} : { freeText: d.freeText?.trim() }),
  severity: d.severity,
  reactions: [
    ...d.reactions.map((r) => ({ uuid: r.uuid, display: r.display })),
    ...(d.otherReaction?.trim() ? [{ uuid: '', display: d.otherReaction.trim(), nonCoded: d.otherReaction.trim() }] : []),
  ],
  comment: d.comment?.trim() || undefined,
});

function add(patientUuid: string, change: Omit<Change, 'seq'>) {
  const others = (changes.get(patientUuid) ?? []).filter((c) => c.uuid !== change.uuid);
  changes.set(patientUuid, [...others, { ...change, seq: newWrite() }]);
}

/** The server confirmed this allergy (added or edited). */
export function allergyWasSaved(patientUuid: string, uuid: string, draft: AllergyDraft | undefined) {
  add(patientUuid, { uuid, ...(draft ? { item: itemOf(uuid, draft), record: recordOf(uuid, draft) } : {}) });
}
export function allergyWasDeleted(patientUuid: string, uuid: string) {
  add(patientUuid, { uuid, deleted: true });
}

/**
 * The list as far as it is known now. `pending` = this phone changed the allergies after the list was asked for: the
 * list plus those changes, never complete. With nothing left to show, `data` is undefined (loading), not "none".
 */
export function withAllergyChanges<T>(
  patientUuid: string,
  list: Array<T> | undefined,
  listReadAt: number | undefined,
  id: (x: T) => string,
  of: (c: { item?: AllergyItem; record?: AllergyRecord }) => T | undefined,
): { data: Array<T> | undefined; pending: boolean } {
  const mine = (changes.get(patientUuid) ?? []).filter((c) => c.seq > (listReadAt ?? 0));
  // a list that has not loaded at all is loading anyway; only a known allergy adds something to that
  if (!mine.length) {
    return { data: list, pending: false };
  }
  const replaced = new Set(mine.filter((c) => c.deleted || c.item).map((c) => c.uuid));
  const known = mine.map(of).filter((x): x is T => x !== undefined);
  const data = [...known, ...(list ?? []).filter((x) => !replaced.has(id(x)))];
  return { data: data.length ? data : undefined, pending: true };
}

/** Tests only. */
export const resetAllergyChangesForTests = () => changes.clear();
