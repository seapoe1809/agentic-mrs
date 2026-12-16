/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { preload } from 'swr';
import { fhirBaseUrl, getSessionStore, openmrsFetch } from '@openmrs/esm-framework';

/**
 * VERIFY12 (TASK-0051 follow-up): on a cold deep link onto a chart screen (`…/agenticmrs/patient/<uuid>/summary?open=…`)
 * the loading shell drew the sheet skeleton with an empty patient line for ~5.6 s: the Patient read was only sent when
 * the shell mounted, i.e. after the root chunk had downloaded, and then queued behind the chart's chunks. This sends
 * that same read as soon as the phone app's code starts loading (the `root` lifecycle), once the session is known to
 * be signed in, so the name is usually there when the first frame is drawn.
 *
 * Same request and same SWR key as the framework's `usePatient` (`['patient', uuid]`, FHIR `Patient/<uuid>`), handed
 * over through SWR's `preload`: the hook takes this in-flight request instead of sending its own (one call, not two).
 * `swr` is a shared module (one instance with the app shell). Nothing is stored beyond the SWR memory cache the hook
 * fills anyway. Offline: nothing is sent.
 */
export function chartPatientOf(pathname: string): string | null {
  const m = pathname.match(/\/agenticmrs\/patient\/([^/?#]+)\//);
  if (!m) {
    return null;
  }
  try {
    return decodeURIComponent(m[1]) || null;
  } catch {
    return null;
  }
}

type SessionState = { loaded: boolean; session?: { authenticated?: boolean } | null };

/**
 * Starts the read (now, or when the session turns out to be signed in). Returns `cancel` (stop waiting for the session:
 * call it when the shell is about to mount, so a late preload can never sit unclaimed next to the hook's own read), or
 * null when the URL is not a chart screen or the phone is offline.
 */
export function preloadChartPatient(pathname: string = window.location.pathname): (() => void) | null {
  const uuid = chartPatientOf(pathname);
  if (!uuid || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return null;
  }
  const send = () => {
    preload(['patient', uuid], () => {
      const req = openmrsFetch<unknown>(`${fhirBaseUrl}/Patient/${encodeURIComponent(uuid)}`, {
        priority: 'high' as RequestPriority,
      }).then((r) => r.data);
      // the hook handles a failure; this only keeps an unclaimed one from being an unhandled rejection
      req.catch(() => undefined);
      return req;
    });
  };
  // Signed out (the login screen comes next): a 401 handed to the hook later would show an error, so wait for the
  // session and send only when signed in.
  const store = getSessionStore() as unknown as {
    getState: () => SessionState;
    subscribe: (cb: (s: SessionState) => void) => () => void;
  };
  const settled = (s: SessionState) => {
    if (!s?.loaded) {
      return false;
    }
    if (s.session?.authenticated) {
      send();
    }
    return true;
  };
  if (settled(store.getState())) {
    return () => undefined;
  }
  let done = false;
  let stop: (() => void) | null = null;
  const cancel = () => {
    done = true;
    stop?.();
    stop = null;
  };
  stop = store.subscribe((s) => {
    if (!done && settled(s)) {
      cancel();
    }
  });
  return cancel;
}
