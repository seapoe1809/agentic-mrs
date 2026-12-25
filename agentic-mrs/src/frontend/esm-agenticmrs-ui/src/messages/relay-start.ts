/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { messagesStore } from './messages-store';
import { identityFromNsec, relayWsUrl } from './nostr';

/** Loaded only when the user has a key (connector.component.tsx): decode to bytes and start the relay. */
export function startRelayFromKey(nsec: string, relayUrl: string): boolean {
  const identity = identityFromNsec(nsec);
  if (identity) {
    messagesStore.start(identity, relayWsUrl(relayUrl));
  }
  return identity !== null;
}
