/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { Checkmark } from '@carbon/react/icons';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { usePatient } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { SheetSkeleton } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { useShowButton } from '../shell/buttons';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { useActiveVisit } from '../resources/patient-summary.resource';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { saveOnceAndRenew } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyMedReview } from '../resources/verify.resource';
import { useSummaryLoadPhase } from '../patient-summary/summary-load-phase';
import { type MedReview, saveMedReview, useLatestMedReview, useReviewMedicines } from '../resources/med-review.resource';
import { httpStatus } from '../utils/errors';
import { formatDisplayDate } from '../utils/format';
import { lazyPart } from '../shell/lazy-part';
import styles from './chart.scss';

// TASK-0056 part 2: the review stamp and button (the summary's Medicines head, the Medicines screen) without the review
// sheet: the sheet's code is fetched the first time Review is tapped (or in idle time after the summary has loaded).
type MedReviewSheetProps = React.ComponentProps<(typeof import('./med-review-sheet.component'))['MedReviewSheet']>;
export const medReviewSheetPart = lazyPart<MedReviewSheetProps>(() =>
  import('./med-review-sheet.component').then((m) => ({ default: m.MedReviewSheet })),
);

/** "Medicines reviewed by Test Nurse today" / "… on 3 Dec 2026". */
/** The review was saved today (local day). */
export function reviewedToday(r: MedReview, now = new Date()): boolean {
  const day = (r.dateReviewed ?? '').slice(0, 10);
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const local = r.dateReviewed ? new Date(r.dateReviewed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : undefined;
  const localDay = local && !Number.isNaN(local.getTime()) ? new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : day;
  return localDay === today;
}

export function reviewStampText(r: MedReview, t: (k: string, d: string, o?: Record<string, unknown>) => string, now = new Date()): string {
  const who = r.reviewedBy ?? t('someone', 'someone');
  return reviewedToday(r, now)
    ? t('medsReviewedToday', 'Medicines reviewed by {{name}} today', { name: who, interpolation: { escapeValue: false } })
    : t('medsReviewedOn', 'Medicines reviewed by {{name}} on {{date}}', { name: who, date: formatDisplayDate(r.dateReviewed), interpolation: { escapeValue: false } });
}

/** The review sheet's frame while its code downloads (or failed to): same head and footer as the sheet. */
function MedReviewFrame({ patientName, onClose, failed }: { patientName?: string; onClose: () => void; failed?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <SheetSkeleton
      onClose={onClose}
      full
      title={t('reviewMedicines', 'Review medicines')}
      kicker={patientName}
      label={t('medReviewLoading', 'Loading the medicine review')}
      footer={[t('cancel', 'Cancel'), t('saveReview', 'Save review')]}
      failed={failed}
    />
  );
}

/**
 * The stamp ("Medicines reviewed by … today") + "Review medicines" (visit open) + the sheet, self-contained so the
 * summary's Medicines section and the Medicines screen mount it with one line. Renders nothing when the server has no
 * review resource (404).
 */
/**
 * `variant="head"` (BUG-0057, summary): one small button in the Medicines section head instead of a block under the
 * list, so allergies, medicines and the Latest vitals heading stay above the tab bar at 360x800. Words, not colour:
 * "Reviewed" (check icon) when reviewed today, else "Review"; the full stamp ("Medicines reviewed by X on 10 Sep" /
 * "Medicines not reviewed yet") is in its spoken name and in the sheet. The Medicines screen keeps the full strip.
 */
export function MedReviewStrip({
  patientUuid,
  onChangeDose,
  variant = 'strip',
}: {
  patientUuid: string;
  onChangeDose?: (orderUuid: string) => void;
  variant?: 'strip' | 'head';
}) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const { patient } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  // TASK-0049: step 2 on the summary (after the safety reads); at once on other screens
  const latest = useLatestMedReview(useSummaryLoadPhase().secondary ? patientUuid : '');
  const [open, setOpen] = useState(false);
  // TASK-0052 (ADR 0014): one review uuid per review, the same on every retry; new after a confirmed save
  const [reviewUuid, renewReview, reviewIds] = useClientUuid(patientUuid);
  const outcome = useSaveOutcomeCopy();
  const medicines = useReviewMedicines(patientUuid, config.orders?.careSettingUuid, config.orders?.drugOrderTypeUuid, open);
  const status = latest.error ? httpStatus(latest.error) : undefined;
  if (status === 404 || (latest.error && status !== 403)) {
    return null; // no review resource on this server (or it failed): the medicines list works as before
  }
  const b = patient as BannerPatient | undefined;
  const deceased = Boolean(b?.deceasedBoolean || b?.deceasedDateTime);
  const canReview = status !== 403 && Boolean(visit.data) && !deceased && show('medicine.add');
  if (!latest.data && !canReview) {
    return null;
  }
  const stamp = latest.data ? reviewStampText(latest.data, t) : latest.data === null ? t('medsNotReviewed', 'Medicines not reviewed yet') : '';
  const doneToday = Boolean(latest.data && reviewedToday(latest.data));
  const Wrap = variant === 'head' ? 'span' : 'div';
  return (
    <Wrap className={variant === 'head' ? styles.t42ReviewHead : styles.t41aReviewStrip} data-testid="med-review-strip">
      {variant === 'head' ? (
        canReview ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            aria-label={stamp ? `${stamp}. ${t('reviewMedicines', 'Review medicines')}` : t('reviewMedicines', 'Review medicines')}
            data-testid="med-review-head"
          >
            {doneToday ? <Checkmark size={16} aria-hidden="true" /> : null}
            {doneToday ? t('reviewedShort', 'Reviewed') : t('reviewShort', 'Review')}
          </Button>
        ) : doneToday ? (
          <span className={kitStyles.small} aria-label={stamp}>
            <Checkmark size={16} aria-hidden="true" /> {t('reviewedShort', 'Reviewed')}
          </span>
        ) : null
      ) : (
        <span className={kitStyles.small}>{stamp}</span>
      )}
      {canReview && variant === 'strip' ? (
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)} aria-haspopup="dialog">
          {t('reviewMedicines', 'Review medicines')}
        </Button>
      ) : null}
      {canReview && (open || medReviewSheetPart.isLoaded()) ? (
        <medReviewSheetPart.Part
          props={{
            open,
            onClose: () => setOpen(false),
            patientName: b ? displayName(b) : undefined,
            medicines,
            latest: latest.data,
            online,
            onChangeDose: onChangeDose
              ? (id) => {
                  setOpen(false);
                  onChangeDose(id);
                }
              : undefined,
            onSave: (items, source, note) =>
        atSpot({ what: t('medReview', 'Medicine review'), record: `/patient/${encodeURIComponent(patientUuid)}/medicines`, typed: note }, async (spot) => {
              const input = { patientUuid, visitUuid: visit.data?.uuid, items, source, note };
              const edited = reviewIds.editedSinceFirstTry(input);
              const res = await saveOnceAndRenew(renewReview, {
                uuid: reviewUuid,
                post: () => saveMedReview({ ...input, uuid: reviewUuid }),
                verify: verifyMedReview,
                sameRecord: ownedBy(patientUuid),
              });
              revalidate(patientUuid, ALLERGIES_STAY);
              latest.retry();
              // the stamp shows the saved review (after "the first version was saved": what is on the server)
              outcome.on(spot).announce(res.outcome, edited, t('medReviewSaved', 'Medicine review saved.'));
            }),
          }}
          loading={<MedReviewFrame patientName={b ? displayName(b) : undefined} onClose={() => setOpen(false)} />}
          failed={(retry) => (
            <MedReviewFrame
              patientName={b ? displayName(b) : undefined}
              onClose={() => setOpen(false)}
              failed={<SectionError message={t('sheetLoadFailed', "This didn't open. Check your connection and try again.")} onRetry={retry} />}
            />
          )}
        />
      ) : null}
    </Wrap>
  );
}
