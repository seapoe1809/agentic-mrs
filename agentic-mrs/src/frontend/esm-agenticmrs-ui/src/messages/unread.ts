/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useSyncExternalStore } from 'react';

/**
 * Unread message count for the menu badge (TASK-0021). Kept apart from the messages store so the app shell can show
 * the badge without loading the Nostr crypto bundle; messages-store.ts writes it.
 */
let unread = 0;
const listeners = new Set<() => void>();

export function setUnreadCount(n: number) {
  if (n !== unread) {
    unread = n;
    listeners.forEach((l) => l());
  }
}

export function useUnreadCount(): number {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => unread,
  );
}

/** True when the session user has a messaging key (user property), without decoding it. */
export function hasMessagingKey(session: { user?: { userProperties?: Record<string, string> } } | null | undefined): boolean {
  return typeof session?.user?.userProperties?.['agenticmrs.nostr.nsec'] === 'string';
}
