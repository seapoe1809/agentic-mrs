/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from './alert.component';

/**
 * BUG-0451: a message about the tap just made, inside a sheet that scrolls: it is brought into view (above the sheet's
 * buttons) when it appears, else a failed save looks as if nothing happened.
 */
export function IntoView({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return (
    <div ref={box} style={{ scrollMargin: 16 }}>
      {children}
    </div>
  );
}

/**
 * The reply was lost and the record could not be read back: the server may have it, so this never says "Not saved".
 * `safeAgain`: the save carries a client uuid or looks first (ADR 0014), so the same button can be tapped again.
 */
export function NotConfirmed({ safeAgain = false }: { safeAgain?: boolean }) {
  const { t } = useTranslation();
  return (
    <IntoView>
      <Alert
        level="warning"
        role="alert"
        word={t('notConfirmedWord', 'Not confirmed')}
        title={
          safeAgain
            ? t('saveNotConfirmedAgain', 'The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.')
            : t('saveNotConfirmed', 'The server did not answer, so this may already be saved. Check the chart before you do it again.')
        }
      />
    </IntoView>
  );
}
