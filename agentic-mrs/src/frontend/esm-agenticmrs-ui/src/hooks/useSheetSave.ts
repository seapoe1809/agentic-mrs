/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useState } from 'react';
import { type SaveError, toSaveError } from '../patient-summary/edit-common';
import { useItemRun } from './useItemRun';
import { type SaveSpot, type SpotInfo, useSaveSpot } from './useSaveSpot';

export type Say = SaveSpot['toast'];

/**
 * BUG-0450: the save buttons of a sheet that serves many patients' rows (ward, laboratory). The result, the error and
 * closing the sheet belong to the row that was saved; when another row (or screen) is open by then, a message names the
 * patient instead. `onError` returns true when the sheet handled the error itself.
 */
export function useSheetSave(
  item: { key: string; patientUuid?: string; patientName?: string } | undefined,
  online: boolean,
  record: string,
  onDone: () => void,
  onError?: (e: unknown) => boolean,
) {
  const { run: runItem, saving } = useItemRun(item?.key);
  const atSpot = useSaveSpot();
  const [error, setError] = useState<SaveError | null>(null);
  const run = (what: string, write: (say: Say) => Promise<void>, more?: Pick<SpotInfo, 'typed' | 'tell' | 'record'>) => {
    if (!online || !item) {
      return;
    }
    void runItem(async (stillOpen) => {
      setError(null);
      try {
        await atSpot(
          { what, patientUuid: item.patientUuid, patientName: item.patientName, item: `${item.key}|${what}`, record, ...more },
          async (spot) => {
            await write(spot.toast);
            spot.leave(onDone);
          },
          stillOpen,
        );
      } catch (e) {
        if (stillOpen() && !onError?.(e)) {
          setError(toSaveError(e));
        }
      }
    });
  };
  return { run, saving, error, setError };
}
