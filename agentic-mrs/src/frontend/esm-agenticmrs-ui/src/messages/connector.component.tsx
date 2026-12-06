/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { messagesStore } from './messages-store';
import { useMyIdentity } from './messaging.resource';
import { relayWsUrl } from './nostr';

/**
 * Mounted (lazily) by the app shell when the user has a messaging key: keeps the relay connection and the unread badge
 * live on every screen. Renders nothing.
 */
export default function MessagingConnector() {
  const config = useConfig<AgenticConfig>();
  const { identity } = useMyIdentity();
  const relayUrl = config?.messaging?.relayUrl ?? '/relay';
  useEffect(() => {
    if (identity) {
      messagesStore.start(identity, relayWsUrl(relayUrl));
    }
  }, [identity, relayUrl]);
  return null;
}
