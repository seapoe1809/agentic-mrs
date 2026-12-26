/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { isPermissionDenied, serverMessage } from '../utils/errors';
import { isSaveConflict } from '../utils/client-uuid';
import { isNotConfirmed } from '../utils/settle';
import { IntoView, NotConfirmed } from '../components/not-confirmed.component';

// Shared bits of the summary editing sheets (TASK-0022): the same save-error and offline copy everywhere
// (copy guide 3.1: what happened, then what to do; entries are always kept).

export interface SaveError {
  /** `conflict` (TASK-0052): a client-uuid save the server could not confirm; it is not resent. */
  kind: 'forbidden' | 'failed' | 'conflict' | 'unknown';
  /** The server's own message (e.g. a validation refusal), shown under the title. */
  detail?: string;
}

export function toSaveError(e: unknown): SaveError {
  if (isSaveConflict(e)) {
    return { kind: 'conflict' };
  }
  if (isNotConfirmed(e)) {
    return { kind: 'unknown' }; // BUG-0451: the reply was lost: the server may have it, so never "Not saved"
  }
  // TASK-0057: a REST 403 or FHIR "Privileges required" = forbidden; a 401 (sign-in ended) stays "failed, try again"
  return isPermissionDenied(e) ? { kind: 'forbidden' } : { kind: 'failed', detail: serverMessage(e) };
}

/** "X not saved …" alert inside a sheet. `what` is the thing, e.g. "Allergy", "Immunization". */
export function SaveErrorAlert({ error, forbidden, failed, safeAgain }: { error: SaveError | null; forbidden: string; failed: string; /** The save has a client uuid or looks first (ADR 0014). */ safeAgain?: boolean }) {
  const { t } = useTranslation();
  if (!error) {
    return null;
  }
  if (error.kind === 'unknown') {
    return <NotConfirmed safeAgain={safeAgain} />;
  }
  return (
    <IntoView>
    <Alert
      level="critical"
      role="alert"
      word={t('notSavedWord', 'Not saved')}
      title={
        error.kind === 'forbidden'
          ? forbidden
          : error.kind === 'conflict'
            ? t(
                'saveConflict',
                'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.',
              )
            : failed
      }
    >
      {error.kind === 'failed' && error.detail ? (
        <>
          {t('serverSaid', 'The server said:')} {error.detail}
        </>
      ) : null}
    </Alert>
    </IntoView>
  );
}

export function OfflineNote({ text }: { text: string }) {
  return <Alert level="info" role="status" title={text} />;
}

/** Today as YYYY-MM-DD in the phone's time zone (date inputs, "not in the future" checks). */
export function todayIso(now: Date = new Date()): string {
  const d = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 10);
}

/**
 * Entry check for a YYYY-MM-DD date input (not a clinical rule): required, not in the future, not before `min`.
 * Returns which check failed, or null.
 */
export function dateProblem(value: string, opts: { min?: string; max: string }): 'missing' | 'future' | 'early' | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return 'missing';
  }
  if (value > opts.max) {
    return 'future';
  }
  if (opts.min && value < opts.min) {
    return 'early';
  }
  return null;
}

/** Date part of a server datetime, for date inputs and comparisons ("2026-12-05T00:00:00.000+0000" -> "2026-12-05"). */
export const datePart = (iso: string | undefined) => (iso ?? '').slice(0, 10);
