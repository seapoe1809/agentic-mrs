/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Button } from '../kit/primitives.component';
import { retryNotCurrent, useScreenCurrency } from '../resources/list-currency';
import { REFRESH_SLOW_MS } from '../resources/revalidate';
import { Alert } from './alert.component';

// BUG-0445: something on this screen is older than a write that was just saved. Said for as long as it is true, never as
// a toast that goes away. Two steps, so that a normal save shows nothing at all:
//  - `useUpdatingWord` in the app bar (always in view, takes no room from the content, so nothing moves under a thumb);
//  - after REFRESH_SLOW_MS, or when the reload failed, the notice below with Try again.

/** The word before the app bar's small line, or undefined. */
export function useUpdatingWord(): string | undefined {
  const { t } = useTranslation();
  const state = useScreenCurrency();
  return state === 'none' ? undefined : state === 'failed' ? t('notUpToDateShort', 'Not up to date') : t('updatingShort', 'Updating…');
}

export default function UpdatingStrip() {
  const { t } = useTranslation();
  const state = useScreenCurrency();
  const [slow, setSlow] = useState(false);
  const waiting = state === 'updating';
  useEffect(() => {
    if (state === 'none') {
      setSlow(false);
      return undefined;
    }
    if (!waiting || slow) {
      return undefined;
    }
    const id = setTimeout(() => setSlow(true), REFRESH_SLOW_MS);
    return () => clearTimeout(id);
  }, [state, waiting, slow]);
  if (state === 'none' || (waiting && !slow)) {
    return null;
  }
  return (
    <div style={{ marginBottom: 12 }} data-testid="not-up-to-date">
      <Alert
        level="warning"
        role="status"
        title={t('notUpToDate', 'This page is not up to date.')}
        actions={
          <Button variant="moss" onClick={retryNotCurrent}>
            {t('tryAgain', 'Try again')}
          </Button>
        }
      >
        {t('notUpToDateNext', "The latest list hasn't loaded since your last change. Don't do the same again until it has.")}
      </Alert>
    </div>
  );
}
