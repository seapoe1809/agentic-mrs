/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { Suspense, lazy, useEffect, useState } from 'react';
import { useNone } from '../hooks/useNone';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from './leave-button.component';
import { NotConfirmed } from './not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from './alert.component';
import { useNavigate, useParams } from 'react-router-dom';
import { SectionError } from './section.component';
import { Button, Label, kitStyles } from '../kit/primitives.component';
import { ChoiceList, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { showToast } from '../kit/overlays.component';
import { type VisitType, useVisitChecklist } from '../resources/visit.resource';
import { within } from '../utils/within';
import { endVisitQueueEntries, useRefreshQueue } from '../resources/queue.resource';
import { usePatientAppointments } from '../resources/appointments.resource';
import { httpStatus } from '../utils/errors';
import { isSaveConflict } from '../utils/client-uuid';
import { formatClinicalDateTime } from '../utils/format';
import { useShowButton } from '../shell/buttons';
import { usePersonaPolicy } from '../shell/persona-policy';
import { useLatestMedReview } from '../resources/med-review.resource';
import type { VisitStartProps } from './visit-start';

// TASK-0041 #7/#8 handoff: "Print visit summary" in Finish visit. Lazy, so the summary chunk does not pull the Visits
// screen and the print frame until the sheet is used.
const VisitSummaryButton = lazy(() => import('../chart/visit-summary.component').then((m) => ({ default: m.VisitSummaryButton })));

/** TASK-0041 #5/#7: medicines reviewed during this visit (the review names the visit, else it was saved after the start). */
export function reviewedThisVisit(r: { visitUuid?: string; dateReviewed?: string } | null | undefined, visit: { uuid?: string; started?: string } | null | undefined): boolean {
  if (!r || !visit) {
    return false;
  }
  if (r.visitUuid && visit.uuid) {
    return r.visitUuid === visit.uuid;
  }
  const at = (s?: string) => (s ? Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : NaN);
  return at(r.dateReviewed) >= at(visit.started);
}

type WriteError = 'forbidden' | 'failed' | 'unknown' | 'conflict' | null;

function useWriteErrorText() {
  const { t } = useTranslation();
  return (e: WriteError, what: 'start' | 'end') =>
    e === 'conflict'
      ? t(
          'visitStartConflict',
          "The visit didn't start. The server could not confirm it, so it was not sent again. Check Visits, then tap Start visit to try once more.",
        )
      : e === 'forbidden'
      ? what === 'start'
        ? t('noStartVisitAccess', "You don't have access to start visits. Ask your clinic admin if you need it.")
        : t('noEndVisitAccess', "You don't have access to end visits. Ask your clinic admin if you need it.")
      : what === 'start'
        ? t('visitNotStarted', "The visit didn't start. Check your connection and try again.")
        : t('visitNotEnded', "The visit didn't end. Check your connection and try again.");
}

/**
 * "Start a visit?" (W-08, J4.6, vitals-capture.md): visit type picker (config default pre-selected), at the
 * session location. One tap on "Start visit" creates it. Nothing happens until that tap.
 */
function StartVisitSheetBody({
  open,
  onClose,
  purpose,
  patientName,
  locationName,
  visitTypes,
  defaultVisitTypeUuid,
  online,
  onStart,
}: {
  open: boolean;
  onClose: () => void;
  /** Why a visit is needed here ("to record vitals"), shown in the title. */
  purpose?: 'vitals' | 'note' | 'order' | 'form' | 'general';
  patientName?: string;
  locationName?: string;
  visitTypes: TrackedResult<Array<VisitType>>;
  defaultVisitTypeUuid?: string;
  online: boolean;
  onStart: (visitTypeUuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const errText = useWriteErrorText();
  const types = visitTypes.data ?? [];
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WriteError>(null);
  const typeKey = types.map((v) => v.uuid).join(',');
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  useEffect(() => {
    if (open) {
      const ids = typeKey ? typeKey.split(',') : [];
      setPicked((p) => p ?? (defaultVisitTypeUuid && ids.includes(defaultVisitTypeUuid) ? defaultVisitTypeUuid : ids.length === 1 ? ids[0] : undefined));
    }
  }, [open, typeKey, defaultVisitTypeUuid]);

  const title =
    purpose === 'vitals'
      ? t('startVisitForVitals', 'Start a visit to record vitals?')
      : purpose === 'note'
        ? t('startVisitForNote', 'Start a visit to write a note?')
        : purpose === 'order'
          ? t('startVisitForOrder', 'Start a visit to place an order?')
          : purpose === 'form'
            ? t('startVisitForForm', 'Start a visit to fill a form?')
            : t('startVisitQ', 'Start a visit?');
  const reason = !online
    ? t('offlineStartVisit', 'Offline. Connect to start a visit.')
    : !locationName
      ? t('noLocationStartVisit', 'Choose your work location on More first. Visits are started at your location.')
      : !picked
        ? t('pickVisitType', 'Pick a visit type.')
        : undefined;

  const start = async () => {
    if (!picked || reason) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onStart(picked);
      onClose();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : isSaveConflict(e) ? 'conflict' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      kicker={patientName}
      title={title}
      // BUG-0191: opened before the visit types: one height until they land
      ready={Boolean(visitTypes.data || visitTypes.error)}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={start} disabled={busy || Boolean(reason)}>
            {busy ? t('starting', 'Starting…') : t('startVisit', 'Start visit')}
          </Button>
        </>
      }
    >
      <p className={kitStyles.small}>
        {locationName
          ? t('visitStartsNowAt', 'The visit starts now at {{location}}. Vitals and notes are saved to it.', { location: locationName })
          : t('visitStartsNow', 'The visit starts now. Vitals and notes are saved to it.')}
      </p>
      {error === 'unknown' ? <NotConfirmed safeAgain /> : error ? <Alert level="critical" role="alert" title={errText(error, 'start')} /> : null}
      {visitTypes.error ? (
        <SectionError message={t('visitTypesFailed', "Visit types didn't load. Try again.")} onRetry={visitTypes.retry} error={visitTypes.error} />
      ) : !visitTypes.data ? (
        <SkeletonList rows={3} label={t('loadingVisitTypes', 'Loading visit types')} />
      ) : types.length === 0 ? (
        <Alert level="warning" title={t('noVisitTypes', 'No visit types are set up. Ask your clinic admin.')} />
      ) : (
        <>
          <Label as="p">{t('visitType', 'Visit type')}</Label>
          <ChoiceList label={t('visitType', 'Visit type')} options={types.map((v) => ({ key: v.uuid, label: v.name }))} value={picked} onChange={setPicked} />
        </>
      )}
      {reason && reason !== t('pickVisitType', 'Pick a visit type.') ? <Alert level="info" role="status" title={reason} /> : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const StartVisitSheet = perOpening(StartVisitSheetBody, (p) => ({ open: p.open }));

/** BUG-0448: how long the queue clean-up after Finish visit is waited for before the screen says it is not confirmed. */
export const QUEUE_TIDY_MS = 10_000;

/**
 * TASK-0041 #7 "Finish visit" (was "End this visit?", W-08). One sheet: a short checklist of what usually closes a
 * visit (note, diagnoses, follow-up, prescription), each missing item a link, none blocking; then one confirm that
 * ends the visit AND takes the patient out of the queue (the queue module leaves entries open when a visit stops).
 * Props unchanged (mounted by the summary); the sheet reads its own checklist data. Destructive-ish: the danger
 * button is never bottom-right of the screen.
 */
function EndVisitSheetBody({
  open,
  onClose,
  visit,
  patientName,
  online,
  onEnd,
}: {
  open: boolean;
  onClose: () => void;
  visit: { type: string; started?: string } | null | undefined;
  patientName?: string;
  online: boolean;
  onEnd: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const errText = useWriteErrorText();
  const config = useConfig<AgenticConfig>();
  const navigate = useNavigate();
  const { patientUuid = '' } = useParams<{ patientUuid: string }>();
  const visitUuid = (visit as { uuid?: string } | null | undefined)?.uuid;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WriteError>(null);
  const checklist = useVisitChecklist(
    open ? visitUuid : undefined,
    [config.visitNote?.encounterTypeUuid].filter(Boolean) as Array<string>,
    config.orders?.drugOrderTypeUuid,
  );
  const appointments = usePatientAppointments(open ? patientUuid : '');
  // same key as the summary's review control: no extra request; 404 = no review API on this server (line hidden)
  const review = useLatestMedReview(open ? patientUuid : '');
  const reviewMissing = Boolean(review.error && httpStatus(review.error) === 404);
  const mutateQueue = useRefreshQueue();
  // TASK-0062: no "Prescribe" link for a persona without order entry (sign = none), no "Add in note" for diagnoses when
  // its notes carry no visit diagnoses; the row still says whether the visit has them
  const show = useShowButton();
  const policy = usePersonaPolicy();
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  // BUG-0450: the queue answers after the sheet has closed, maybe on the next patient's chart: then the name is said
  const page = () => window.location.pathname;
  const say = (from: string, text: string, ms: number) =>
    showToast(page() === from || !patientName ? text : t('leftNamed', '{{name}}: {{text}}', { name: patientName, text, interpolation: { escapeValue: false } }), 'warning', ms);
  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await onEnd();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
      setBusy(false);
      return;
    }
    // the visit has ended and that is said: the sheet closes. BUG-0448: the queue is tidied in the background, with a
    // time limit, and only what was really seen is said (a failure here never undoes the visit end)
    setBusy(false);
    onClose();
    const from = page();
    try {
      const q = patientUuid ? await within(endVisitQueueEntries(patientUuid, visitUuid), QUEUE_TIDY_MS) : { ended: 0, failed: 0 };
      if (q.failed) {
        say(from, t('finishQueueLeft', 'Visit ended. The queue entry is still open: mark it Done on the Queue screen.'), 6000);
      }
      if (q.ended) {
        void mutateQueue();
      }
    } catch {
      void mutateQueue();
      say(from, t('finishQueueUnknown', "Visit ended. The queue didn't answer, so this patient may still be in it. Check the Queue screen."), 8000);
    }
  };
  const now = Date.now();
  const followUp = (appointments.data ?? []).find(
    (a) => Date.parse(a.start) > now && !['Cancelled', 'Missed', 'Completed'].includes(a.status),
  );
  const c = checklist.data;
  const base = `/patient/${encodeURIComponent(patientUuid)}`;
  const go = (path: string) => {
    onClose();
    navigate(path);
  };
  const items: Array<{ id: string; label: string; done?: boolean; doneText?: string; action: string; path?: string }> = [
    {
      id: 'note',
      label: t('finishNote', 'Note'),
      done: c ? c.notes > 0 : undefined,
      doneText: c && c.notes > 1 ? t('finishNotesN', '{{n}} saved', { n: c.notes }) : t('finishSaved', 'Saved'),
      action: t('finishWriteNote', 'Write note'),
      path: `${base}/notes/new`,
    },
    {
      id: 'diagnoses',
      label: t('finishDiagnoses', 'Diagnoses'),
      done: c ? c.diagnoses > 0 : undefined,
      doneText: t('finishRecordedN', '{{n}} recorded', { n: c?.diagnoses ?? 0 }),
      action: t('finishAddDiagnoses', 'Add in note'),
      path: policy.visitDiagnoses ? `${base}/notes/new` : undefined,
    },
    {
      id: 'followup',
      label: t('finishFollowUp', 'Follow-up'),
      done: appointments.data ? Boolean(followUp) : undefined,
      doneText: followUp ? formatClinicalDateTime(followUp.start, t) : '',
      action: t('finishBook', 'Book'),
      path: `${base}/appointments`,
    },
    {
      id: 'prescription',
      label: t('finishPrescription', 'Prescription'),
      done: c ? c.prescriptions > 0 : undefined,
      doneText: t('finishMedsN', '{{count}} medicines', { count: c?.prescriptions ?? 0, defaultValue_one: '{{count}} medicine' }),
      action: t('finishPrescribe', 'Prescribe'),
      path: show('order.new') ? `${base}/orders/new` : undefined,
    },
    ...(reviewMissing || (review.error && httpStatus(review.error) !== 403)
      ? []
      : [
          {
            id: 'medreview',
            label: t('finishMedReview', 'Medicines reviewed'),
            done: review.data !== undefined ? reviewedThisVisit(review.data, visit as { uuid?: string; started?: string }) : undefined,
            doneText: review.data?.reviewedBy ? t('finishReviewedBy', 'By {{name}}', { name: review.data.reviewedBy, interpolation: { escapeValue: false } }) : t('finishDone', 'Done'),
            action: t('finishReview', 'Review'),
            path: `${base}/medicines`,
          },
        ]),
  ];
  const missing = items.filter((i) => i.done === false).length;
  // BUG-0161 (2026-12-18d): every row knows its answer, or a read failed (its row then says so)
  const checklistKnown = items.every((i) => i.done !== undefined) || Boolean(checklist.error || appointments.error || review.error);
  // BUG-0161: the line under the list: the reminder when something is missing, "All done" when every row is done
  const hint = missing ? 'skip' : items.every((i) => i.done === true) ? 'done' : null;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      kicker={patientName}
      title={t('finishVisitTitle', 'Finish visit')}
      // BUG-0161: while the checklist is checking, one height (an answered row that wraps no longer grows the sheet)
      ready={checklistKnown}
      footer={
        <>
          <Button variant="danger" onClick={end} disabled={busy || !online} data-testid="finish-visit">
            {busy ? t('ending', 'Ending…') : t('finishVisitAction', 'Finish visit')}
          </Button>
          <LeaveButton variant="primary" saving={busy} onLeave={onClose}>
            {t('keepVisitOpen', 'Keep visit open')}
          </LeaveButton>
        </>
      }
    >
      {visit ? (
        <p className={kitStyles.small}>
          {t('finishVisitBody', '{{type}}, started {{when}}. Finishing ends the visit and takes the patient out of the queue.', {
            type: visit.type,
            when: formatClinicalDateTime(visit.started, t),
          })}
        </p>
      ) : null}
      <ul className={kitStyles.stack} style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label={t('finishChecklist', 'Before you finish')} data-testid="finish-checklist">
        {items.map((i) => (
          <li key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minHeight: 48 }} data-testid={`finish-${i.id}`}>
            <span style={{ flex: '1 1 8rem', minWidth: 0, fontWeight: 600 }}>{i.label}</span>
            {/* BUG-0161 (2026-12-18e): the answer sits in one cell with a hidden copy of the widest answer ("Not yet" +
                its action), so the row has its final width and line count while "Checking…": a row that wraps at
                360 px / 200 % text wraps from the first frame and does not move the rows under it when it answers. */}
            <span style={{ display: 'inline-grid', maxWidth: '100%' }} data-testid={`finish-${i.id}-status`}>
              <span style={finishCell} aria-hidden="true" data-testid={`finish-${i.id}-reserve`}>
                <AlertBadge level="neutral">{t('finishNotYet', 'Not yet')}</AlertBadge>
                {i.path ? (
                  <Button variant="ghost" size="sm" tabIndex={-1}>
                    {i.action}
                  </Button>
                ) : null}
              </span>
              <span style={{ ...finishCell, visibility: 'visible' }}>
                {i.done === undefined || (i.done === false && none.unsure) ? (
                  <span className={kitStyles.small}>{checklist.error || appointments.error ? t('finishNotChecked', 'Not checked') : t('finishChecking', 'Checking…')}</span>
                ) : i.done ? (
                  <AlertBadge level="success">{i.doneText || t('finishSaved', 'Saved')}</AlertBadge>
                ) : (
                  <>
                    <AlertBadge level="neutral">{t('finishNotYet', 'Not yet')}</AlertBadge>
                    {i.path ? (
                      <Button variant="ghost" size="sm" onClick={() => go(i.path!)} aria-label={`${i.action}: ${i.label}`}>
                        {i.action}
                      </Button>
                    ) : null}
                  </>
                )}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {visitUuid && patientUuid ? (
        // BUG-0161: while its code downloads, the same button (disabled) holds its place, so the sheet does not grow
        <div data-testid="finish-visit-summary">
          <Suspense
            fallback={
              <Button size="sm" variant="secondary" disabled data-testid="finish-visit-summary-wait">
                {t('finishPrintSummary', 'Print visit summary')}
              </Button>
            }
          >
            <VisitSummaryButton patientUuid={patientUuid} visitUuid={visitUuid} label={t('finishPrintSummary', 'Print visit summary')} />
          </Suspense>
        </div>
      ) : null}
      <FinishHint show={hint} />
      {!online ? <Alert level="info" role="status" title={t('offlineEndVisit', 'Offline. Connect to end the visit.')} /> : null}
      {error === 'unknown' ? <NotConfirmed /> : error ? <Alert level="critical" role="alert" title={errText(error, 'end')} /> : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const EndVisitSheet = perOpening(EndVisitSheetBody, (p) => ({ open: p.open, item: (p.visit as { uuid?: string } | null | undefined)?.uuid }));

/** BUG-0161 (2026-12-18e): one answer cell of a Finish visit row (the hidden reserve and the shown answer share it). */
const finishCell: React.CSSProperties = {
  gridArea: '1 / 1',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  visibility: 'hidden',
};

/**
 * BUG-0161: the line under the Finish visit checklist. Its space is there from the first frame: both texts sit in the
 * same grid cell and the taller one sets the height, so the sheet does not grow (or shrink) when the checklist answers.
 * `skip` (something missing): "You can finish without these…"; `done` (every row done): "All done…"; null (still
 * checking, or not checked): the space only.
 */
export function FinishHint({ show }: { show: 'skip' | 'done' | null }) {
  const { t } = useTranslation();
  const cell = (on: boolean): React.CSSProperties => ({ gridArea: '1 / 1', margin: 0, visibility: on ? 'visible' : 'hidden' });
  return (
    <div style={{ display: 'grid' }} data-testid="finish-hint">
      <p className={kitStyles.small} style={cell(show === 'skip')} aria-hidden={show !== 'skip'} data-testid={show === 'skip' ? 'finish-skip' : undefined}>
        {t('finishSkipOk', 'You can finish without these. They are reminders, not rules.')}
      </p>
      <p className={kitStyles.small} style={cell(show === 'done')} aria-hidden={show !== 'done'} data-testid={show === 'done' ? 'finish-all-done' : undefined}>
        {t('finishAllDone', 'All done. You can finish the visit.')}
      </p>
    </div>
  );
}

// TASK-0056 part 2: the visit-start wiring and the deceased checks are in ./visit-start (the summary needs them, not the
// sheets); re-exported for the screens that import them from here.
export { type VisitStartProps, isDeceased, unlessDeceased, useVisitStart } from './visit-start';

/**
 * "No active visit" (W-08): says why, offers "Start visit". With autoOpen the sheet opens once on arrival, so
 * starting costs one tap (J4.6 budget +1). The user can cancel and still read the screen.
 */
export function NoActiveVisit({
  purpose,
  patientName,
  online,
  visitStart,
  autoOpen = false,
}: {
  purpose: 'vitals' | 'note' | 'order' | 'form' | 'medicine';
  patientName?: string;
  online: boolean;
  visitStart?: VisitStartProps;
  autoOpen?: boolean;
}) {
  const { t } = useTranslation();
  const show = useShowButton();
  // visit.start = 0 for this persona: say why, but offer no Start visit (button or auto-opened sheet)
  const canStart = Boolean(visitStart) && show('visit.start');
  const [open, setOpen] = useState(Boolean(autoOpen && canStart && online));
  return (
    <>
      <Alert
        level="warning"
        title={t('noActiveVisit', 'No active visit')}
        actions={
          canStart ? (
            <Button variant="moss" onClick={() => setOpen(true)}>
              {t('startVisit', 'Start visit')}
            </Button>
          ) : undefined
        }
      >
        {purpose === 'vitals'
          ? t('needVisitBodyPhone', 'Vitals are saved to the current visit. Start a visit, then save.')
          : purpose === 'order'
            ? t('needVisitOrderBodyPhone', 'Orders are placed in the current visit. Start a visit, then sign.')
            : purpose === 'form'
              ? t('needVisitFormBodyPhone', 'Forms are saved to the current visit. Start a visit, then fill the form.')
              : purpose === 'medicine'
                ? t('needVisitMedicineBodyPhone', '{{name}} has no active visit. Start a visit to record medicines.', { name: patientName ?? '', interpolation: { escapeValue: false } })
                : t('needVisitNoteBodyPhone', 'Notes are saved to the current visit. Start a visit, then save.')}
      </Alert>
      {visitStart ? (
        <StartVisitSheet
          open={open}
          onClose={() => setOpen(false)}
          purpose={purpose === 'medicine' ? 'general' : purpose}
          patientName={patientName}
          online={online}
          locationName={visitStart.locationName}
          visitTypes={visitStart.visitTypes}
          defaultVisitTypeUuid={visitStart.defaultVisitTypeUuid}
          onStart={visitStart.onStart}
        />
      ) : null}
    </>
  );
}
