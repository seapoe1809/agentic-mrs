/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';

// TASK-0051 part-2 handoff / TASK-0052: a sheet that holds typed text asks before X, scrim tap, drag-down, Escape or
// system Back throws it away (system Back runs the top sheet's onClose, so it inherits this). Same words and buttons
// as "Discard this note?" (copy guide §3.1). Save / a confirmed close calls the real onClose directly.

export interface DiscardGuard {
  /** Give this to the sheet's onClose and to its Cancel button. */
  requestClose: () => void;
  /** Render it BESIDE the sheet, not inside it (a portal still bubbles React keydown: Escape would ask again). */
  prompt: React.ReactNode;
}

export interface DiscardCopy {
  title?: string;
  body?: string;
  /** Button that stays ("Keep editing"), for a sheet where nothing is being edited. */
  keep?: string;
  /** Button that closes ("Discard"). */
  leave?: string;
  /** Its spoken name, when `leave` reads like the X (which stays): "Close without the password". */
  leaveSpoken?: string;
}

export function useDiscardGuard(dirty: boolean, onClose: () => void, copy?: DiscardCopy): DiscardGuard {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const requestClose = useCallback(() => (dirty ? setAsking(true) : onClose()), [dirty, onClose]);
  const keep = () => setAsking(false);
  const prompt = (
    <Sheet
      open={asking}
      onClose={keep}
      title={copy?.title ?? t('discardChangesQ', 'Discard what you entered?')}
      footer={
        <>
          <Button onClick={keep}>{copy?.keep ?? t('keepEditing', 'Keep editing')}</Button>
          <Button
            variant="danger"
            aria-label={copy?.leaveSpoken}
            onClick={() => {
              setAsking(false);
              onClose();
            }}
          >
            {copy?.leave ?? t('discard', 'Discard')}
          </Button>
        </>
      }
    >
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {copy?.body ?? t('discardChangesNote', 'What you entered is not saved.')}
      </p>
    </Sheet>
  );
  return { requestClose, prompt };
}
