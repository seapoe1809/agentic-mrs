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
import { useSession } from '../utils/server-text';
import { fetchMessagingKey, hasMessagingKey } from './messaging-key';

/**
 * The key read waits this long after sign-in / screen load, then for idle time: the chart's safety reads go first on
 * a slow line (BUG-0076); the unread badge can wait a few seconds.
 */
export const MESSAGING_KEY_DELAY_MS = 3000;

/**
 * Mounted (lazily) by the app shell for a signed-in user when messaging is on: reads the user's own key once
 * (GET /agenticmrs/me/messaging-key, SEC-1786) and, only when there is one, loads the crypto part and starts the relay
 * connection + unread badge on every screen. Renders nothing. A failed read leaves the relay off (Messages retries).
 */
export default function MessagingConnector() {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const userUuid = session?.user?.uuid;
  const relayUrl = config?.messaging?.relayUrl ?? '/relay';
  useEffect(() => {
    if (!userUuid) {
      return;
    }
    const ac = new AbortController();
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    let idle: number | undefined;
    const run = () => {
      fetchMessagingKey(ac.signal)
        .then(async (reply) => {
          if (ac.signal.aborted || !hasMessagingKey(reply)) {
            return;
          }
          const { startRelayFromKey } = await import('./relay-start');
          if (!ac.signal.aborted) {
            startRelayFromKey(reply.nsec, relayUrl);
          }
        })
        .catch(() => undefined);
    };
    const timer = setTimeout(() => {
      if (typeof w.requestIdleCallback === 'function') {
        idle = w.requestIdleCallback(run, { timeout: 4000 });
      } else {
        run();
      }
    }, MESSAGING_KEY_DELAY_MS);
    return () => {
      ac.abort();
      clearTimeout(timer);
      if (idle !== undefined && typeof w.cancelIdleCallback === 'function') {
        w.cancelIdleCallback(idle);
      }
    };
  }, [userUuid, relayUrl]);
  return null;
}
