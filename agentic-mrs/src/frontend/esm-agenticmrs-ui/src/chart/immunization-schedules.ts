/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect, useState } from 'react';
import { type ImmunizationSchedules, loadImmunizationSchedules } from '../resources/immunizations.resource';

// TASK-0056 part 2: its own module, so the summary's Immunizations section does not pull in the Immunizations screen.

/** Hook: the knowledgebase schedules (lazy chunk). */
export function useSchedules(enabled: boolean) {
  const [state, setState] = useState<{ data?: ImmunizationSchedules; error?: unknown }>({});
  useEffect(() => {
    if (!enabled || state.data) {
      return;
    }
    let live = true;
    loadImmunizationSchedules().then(
      (data) => live && setState({ data }),
      (error) => live && setState({ error }),
    );
    return () => {
      live = false;
    };
  }, [enabled, state.data]);
  return state;
}
