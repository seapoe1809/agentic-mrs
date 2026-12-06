/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { Alert, type AlertLevel } from './alert.component';
import styles from './bottom-action-bar.scss';

interface Props {
  children: React.ReactNode;
  /** Why the primary is unavailable (offline, price mismatch), shown above the buttons as an alert. */
  note?: React.ReactNode;
  noteLevel?: AlertLevel;
}

/** Glass bottom action bar in the thumb zone (tokens.md 5.1): one primary, at most one secondary, pill buttons. */
export default function BottomActionBar({ children, note, noteLevel = 'info' }: Props) {
  return (
    <div className={styles.bar} data-testid="bottom-action-bar">
      {note ? (
        <div className={styles.note}>
          <Alert level={noteLevel} title={note} />
        </div>
      ) : null}
      <div className={styles.buttons}>{children}</div>
    </div>
  );
}
