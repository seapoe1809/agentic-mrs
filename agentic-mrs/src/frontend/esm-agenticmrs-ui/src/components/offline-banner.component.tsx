/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { Alert } from './alert.component';
import styles from './offline-banner.scss';

interface OfflineBannerProps {
  /** Time of the newest data on screen. Absent = nothing cached yet. */
  savedAt?: Date;
  /** Extra line, e.g. "Payments need a connection." */
  detail?: string;
}

/** Copy guide 3.4: icon + words, under the top bar, never colour alone. Info level of the one alert design. */
export default function OfflineBanner({ savedAt, detail }: OfflineBannerProps) {
  const { t } = useTranslation();
  return (
    <div className={styles.wrap}>
      <Alert
        level="info"
        role="status"
        title={
          savedAt
            ? t('offlineShowingSaved', 'Offline · showing data saved at {{time}}. It may be out of date.', {
                time: dayjs(savedAt).format('HH:mm'),
              })
            : // TASK-0044 #3: nothing is queued while offline (saves are disabled), so never promise a sync
              t('offlineReadOnly', "Offline. You can read what's already on screen. Saving needs a connection.")
        }
      >
        {detail ? <p>{detail}</p> : null}
      </Alert>
    </div>
  );
}
