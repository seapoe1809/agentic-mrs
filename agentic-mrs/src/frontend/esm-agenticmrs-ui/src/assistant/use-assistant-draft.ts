/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect, useState } from 'react';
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
