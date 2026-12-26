/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect, useReducer, useRef } from 'react';

/**
 * BUG-0450: saves of one sheet that serves many rows (prescriptions, ward patients, lab requests). "Saving…" and the
 * result belong to the row that was saved: the sheet may show another patient's row by the time the answer comes.
 * `work` gets `stillOpen()`: the sheet is still open on the row it was started for.
 */
export function useItemRun(item: string | undefined) {
  const current = useRef(item);
  current.current = item;
  const alive = useRef(false);
  const flying = useRef(new Set<string>());
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return {
    saving: item !== undefined && flying.current.has(item),
    /** One at a time per row: a second tap can land before React renders the disabled button. */
    run: async (work: (stillOpen: () => boolean) => Promise<void>) => {
      const id = current.current;
      if (id === undefined || flying.current.has(id)) {
        return;
      }
      flying.current.add(id);
      tick();
      try {
        await work(() => alive.current && current.current === id);
      } finally {
        flying.current.delete(id);
        if (alive.current) {
          tick();
        }
      }
    },
  };
}
