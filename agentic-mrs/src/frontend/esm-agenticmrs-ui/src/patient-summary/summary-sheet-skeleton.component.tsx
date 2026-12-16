/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { SheetSkeleton } from '../kit/overlays.component';
import { SectionError } from '../components/section.component';
import type { SummaryOpen } from './summary-sheets';

/**
 * TASK-0051 (BUG-0094 follow-up): the stand-in for a `summary?open=…` sheet while its code or its first read (the
 * active visit) is on the way. Same frame, title, patient line, loading body and footer buttons (disabled) as the real
 * sheet in its own first state, so the swap moves nothing: visit / discharge summary = full sheet, 3 skeleton rows,
 * Share + Print; admit = content sheet, 3 rows, Request admission (+ Admit now when the user may admit).
 * Shown by the loading shell (summary code still downloading) and by the summary itself (sheet code or visit pending).
 */
export function SummarySheetSkeleton({
  open,
  patientName,
  canAdmitNow,
  onClose,
  onRetry,
}: {
  open: SummaryOpen;
  patientName?: string;
  canAdmitNow?: boolean;
  onClose: () => void;
  /**
   * TASK-0051 part 2: the active-visit read failed (visit / discharge summary). The same frame says so, with Try again,
   * instead of closing without a word.
   */
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  if (open === 'admit') {
    return (
      <SheetSkeleton
        onClose={onClose}
        title={t('admitTitle', 'Admit to ward')}
        kicker={patientName}
        label={t('admitLoadingSheet', 'Loading the admission form')}
        footer={canAdmitNow ? [t('admitRequest', 'Request admission'), t('admitNow', 'Admit now')] : [t('admitRequest', 'Request admission')]}
      />
    );
  }
  const discharge = open === 'discharge-summary';
  return (
    <SheetSkeleton
      onClose={onClose}
      full
      title={discharge ? t('vsDischargeTitle', 'Discharge summary') : t('vsTitle', 'Visit summary')}
      kicker={patientName}
      label={discharge ? t('vsLoadingDischargeSheet', 'Loading discharge summary') : t('vsLoadingSheet', 'Loading visit summary')}
      footer={[t('rxShare', 'Share'), t('rxPrint', 'Print or save PDF')]}
      failed={onRetry ? <SectionError message={t('vsFailed', "The visit didn't load. Try again.")} onRetry={onRetry} /> : undefined}
    />
  );
}
