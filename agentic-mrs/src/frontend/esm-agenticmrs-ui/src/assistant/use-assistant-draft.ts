/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AssistantDraftState } from './executors';

type Draft = NonNullable<AssistantDraftState['assistantDraft']>;

/**
 * Reads the assistant's draft (review tier) from route state once, then clears the state so Back or a
 * reload does not bring the draft back. The form shows it as a draft; only the human Save writes.
 */
export function useAssistantDraft<K extends keyof Draft>(key: K): Draft[K] | undefined {
  const location = useLocation();
  const navigate = useNavigate();
  const [draft] = useState(() => (location.state as AssistantDraftState | null)?.assistantDraft?.[key]);
  useEffect(() => {
    if ((location.state as AssistantDraftState | null)?.assistantDraft) {
      navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    }
    // run once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return draft;
}

export interface AssistantDraftEvent {
  draft: Draft;
  /** Goes up by one for each new draft, so a screen can react to the same draft twice. */
  seq: number;
}

/**
 * TASK-0037 UI: like useAssistantDraft, but for screens the assistant may target while they are already open (the
 * chart assistant sits over the Summary, Allergies, Medicines...): a draft that arrives later, through a new navigation
 * with route state, is picked up too. The state is cleared after reading, so Back or a reload does not bring it back.
 * The screen only OPENS its own sheet or form with the draft; its own Save / Sign / Stop tap is the only write.
 */
export function useAssistantDraftEvent(): AssistantDraftEvent | undefined {
  const location = useLocation();
  const navigate = useNavigate();
  const read = (state: unknown) => (state as AssistantDraftState | null)?.assistantDraft;
  const [ev, setEv] = useState<AssistantDraftEvent | undefined>(() => {
    const d = read(location.state);
    return d ? { draft: d, seq: 1 } : undefined;
  });
  const seen = useRef(location.key);
  useEffect(() => {
    const d = read(location.state);
    if (!d) {
      return;
    }
    if (seen.current !== location.key) {
      setEv((p) => ({ draft: d, seq: (p?.seq ?? 0) + 1 }));
    }
    seen.current = location.key;
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
    // a new location (key) only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  return ev;
}
