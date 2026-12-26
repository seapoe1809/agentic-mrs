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
  /** What went wrong with the last tap, in plain words (what happened, then what to do). */
  error?: React.ReactNode;
  errorActions?: React.ReactNode;
  /** As on BottomActionBar: why the primary is off. */
  note?: React.ReactNode;
  noteLevel?: AlertLevel;
}

/**
 * BUG-0417: BottomActionBar with the result of a refused tap right above the buttons. The bar is docked, so the reason is
 * in sight wherever the page is scrolled, and role="alert" reads it out. Very long or enlarged text scrolls inside the
 * bar, so the buttons are never pushed off the screen.
 */
export default function ActionBarWithError({ children, error, errorActions, note, noteLevel = 'info' }: Props) {
  return (
    <div className={styles.bar} data-testid="bottom-action-bar">
      {error ? (
        <div className={styles.note} style={{ maxHeight: '40vh', overflowY: 'auto' }} data-testid="action-error">
          <Alert level="critical" role="alert" title={error} actions={errorActions} />
        </div>
      ) : null}
      {note ? (
        <div className={styles.note}>
          <Alert level={noteLevel} title={note} />
        </div>
      ) : null}
      <div className={styles.buttons}>{children}</div>
    </div>
  );
}
