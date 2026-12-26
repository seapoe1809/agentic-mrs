/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { Button } from '../kit/primitives.component';
import type { RowWait } from '../resources/list-currency';
import { IntoView } from './not-confirmed.component';
import { Alert, AlertBadge } from './alert.component';

// BUG-0447: a row whose action is saved, while the list it stands in is still the old one. The row stays in its place and
// says so; its actions come back when a list asked for after the save has answered (list-currency.ts `rowWait`).

export function RowWaitBadge({ wait }: { wait: RowWait }) {
  const { t } = useTranslation();
  return (
    <span data-testid="row-wait">
      <AlertBadge level={wait === 'saved' ? 'info' : 'warning'}>
        {wait === 'saved' ? t('rowSavedUpdating', 'Saved, updating…') : t('rowNotConfirmed', 'Not confirmed, checking…')}
      </AlertBadge>
    </span>
  );
}

/** In the row's sheet, instead of its actions. */
export function RowWaitNotice({ wait, onRetry }: { wait: RowWait; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <IntoView key={wait}>
    <div data-testid="row-wait-notice">
      <Alert
        level={wait === 'saved' ? 'info' : 'warning'}
        role="status"
        title={
          wait === 'saved'
            ? t('rowSavedUpdating', 'Saved, updating…')
            : t('rowNotConfirmedTitle', 'Not confirmed. The server did not answer, so this may already be saved.')
        }
        actions={
          <Button variant="moss" onClick={onRetry}>
            {t('tryAgain', 'Try again')}
          </Button>
        }
      >
        {wait === 'saved'
          ? t('rowSavedNext', 'The buttons come back when the new list has loaded.')
          : t('rowNotConfirmedNext', 'The list is being loaded again. The buttons come back then: check what it shows before you do this again.')}
      </Alert>
    </div>
    </IntoView>
  );
}
