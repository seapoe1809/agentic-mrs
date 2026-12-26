/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useSWRConfig } from 'swr';
import { useConfig } from '@openmrs/esm-framework';
import { useNone } from '../hooks/useNone';
import { useSession } from '../utils/server-text';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { usePatientByUuid } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { AllergyChip, AllergyNotice } from '../components/allergy-state.component';
import ActionBarWithError from '../components/action-bar-error.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { List, ListRow, Section, SkeletonList, TextAreaField } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import chartStyles from '../chart/chart.scss';
import PatientHeader from './patient-header.component';
import { useOnline } from '../hooks/useOnline';
import { goUpTo } from '../hooks/useLeaveGuard';
import { formatClinicalDateTime } from '../utils/format';
import { httpStatus, isAlreadyActiveOrder, isSupervisorRefusal } from '../utils/errors';
import { DoseCheckNotice } from '../components/dose-check.component';
import { doseNotice } from '../resources/order-defaults';
import { type CodedOption, type DrugItem, useDrugFacts, useOrderEntryConfig } from '../resources/orders.resource';
import { type SupervisorFeature, useSupervisorFeature } from '../components/supervisor.component';
import { SupervisorGate, useSupervisorBlockedText } from '../components/supervisor-picker.component';
import { rememberPatient } from '../resources/patients.resource';
import { type AllergyItem, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { DecidedOtherwise, DecisionNotConfirmed, decideOnce, decisionText } from '../resources/decide-once';
import { isAllergyKey, keyMentions, useRevalidate } from '../resources/revalidate';
import { allergiesComplete, checkAllergiesLater } from '../components/late-allergy-check.component';
import { type AllergyClass, allergyHits, normaliseAllergyClasses } from '../utils/allergy-match';
import { type CosignFeature, PendingOrderLines, canDecide, isMySubmission, useCosignFeature, useStatusWord } from '../components/cosign.component';
import { ListBody, PendingRow, cosignPath, editAndCosignPath, editAndResendPath, useStopLineName } from './cosign-lists.component';
import {
  PENDING_LIST_LIMIT,
  PENDING_LIST_MAX,
  type PendingList,
  type PendingOrderItem,
  REASON_MAX,
  STOP_ACTION,
  cosignPendingOrder,
  isDecidedMeanwhile,
  isReturnedNotRemovable,
  isStopNotActive,
  isStopRequest,
  inboxUrl,
  mapPendingOrder,
  pendingDoses,
  pendingErrorText,
  refusalWords,
  requestMix,
  returnPendingOrder,
  usePendingList,
  usePendingOrder,
  usePendingOrderWritten,
  withdrawPendingOrder,
} from '../resources/pending-order.resource';
import { type OrderingFeature, orderingBlockedText, orderingNoticeTail, orderingNoticeText, orderingOffNote, orderingRefusal, orderingRefusalText, useOrderingStatus } from '../resources/ordering-status.resource';

// TASK-0070: Awaiting cosign (the cosigner's inbox, /cosign), one pending order (/cosign/:pendingUuid: Cosign, Edit and
// cosign, Return; the submitter's Withdraw and Edit and resend), the Tasks sections (Awaiting your cosign, Sent for
// cosign), the Today tiles and the chart Orders section (this patient's orders waiting for cosign). Spec:
// docs/design/screens/cosign.md.

const named = (name: string | undefined) => ({ name: name ?? '', interpolation: { escapeValue: false } });

// ---------------- Awaiting cosign (/cosign) ----------------

export function CosignInboxView({
  feature,
  list,
  now,
  onMore,
}: {
  feature: Pick<CosignFeature, 'cosignAny'>;
  list: TrackedResult<PendingList>;
  now?: Date;
  /** Load the next rows (limit up to 200); absent = all shown. */
  onMore?: () => void;
}) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const total = list.data?.total;
  return (
    <AppShell title={t('cosignInbox', 'Awaiting cosign')} back={{ label: t('backToTasks', 'Back to tasks'), to: -1, fallback: '/tasks' }}>
      <Section title={t('cosignAwaitingYours', 'Awaiting your cosign')} meta={none.count(total)}>
        <ListBody
          list={list}
          loadingLabel={t('cosignLoading', 'Loading orders to cosign')}
          failedText={t('cosignInboxFailed', "Orders to cosign didn't load. Try again.")}
          empty={<EmptyLine>{t('cosignInboxEmpty', 'No orders are waiting for your cosign.')}</EmptyLine>}
          render={(rows) => (
            <>
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {requestMix(rows) === 'stops'
                  ? t('cosignInboxHintStops', 'Oldest first. These are stop requests: the orders are still active until you cosign.')
                  : requestMix(rows) === 'mixed'
                    ? t('cosignInboxHintMixed', 'Oldest first. New orders are not active yet. Orders with a stop request are still active. Both wait for you to cosign.')
                    : t('cosignInboxHint', 'Oldest first. None of these is active yet: nothing goes to the lab or pharmacy until you cosign.')}
              </p>
              <List label={t('cosignAwaitingYours', 'Awaiting your cosign')}>
                {rows.map((r) => (
                  <PendingRow key={r.uuid} row={r} mode="inbox" now={now} onOpen={() => navigate(cosignPath(r.uuid))} />
                ))}
              </List>
              {onMore && total !== undefined && rows.length < total ? (
                <Button variant="ghost" block onClick={onMore}>
                  {t('ackShowMore', 'Show more ({{shown}} of {{total}})', { shown: rows.length, total })}
                </Button>
              ) : null}
            </>
          )}
        />
        {feature.cosignAny ? (
          <p className={kitStyles.small}>
            {t('cosignAdminNote', "As a clinic admin you can also cosign orders sent to another doctor: open the patient's Orders, Awaiting cosign.")}
          </p>
        ) : null}
      </Section>
    </AppShell>
  );
}

export function CosignInboxScreen() {
  const { t } = useTranslation();
  const feature = useCosignFeature();
  const [limit, setLimit] = useState(PENDING_LIST_LIMIT);
  const list = usePendingList(feature.inboxOn ? inboxUrl(feature.path, limit) : null);
  if (!feature.inboxOn) {
    return feature.inboxAvailability === 'checking' ? (
      <AppShell title={t('cosignInbox', 'Awaiting cosign')} back={{ label: t('backToTasks', 'Back to tasks'), to: -1, fallback: '/tasks' }}>
        <SkeletonList rows={3} label={t('cosignLoading', 'Loading orders to cosign')} />
      </AppShell>
    ) : (
      <CosignNotAvailable />
    );
  }
  return <CosignInboxView feature={feature} list={list} onMore={limit < PENDING_LIST_MAX ? () => setLimit((l) => Math.min(PENDING_LIST_MAX, l * 2)) : undefined} />;
}

function CosignNotAvailable({ title }: { title?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <AppShell title={title ?? t('cosignInbox', 'Awaiting cosign')} back={{ label: t('backToTasks', 'Back to tasks'), to: '/tasks' }}>
      <Alert
        level="neutral"
        role="status"
        title={t('notForYourRole', 'Not available for your role.')}
        actions={
          <Button variant="primary" size="lg" onClick={() => goUpTo(navigate, '/tasks')}>
            {t('backToTasks', 'Back to tasks')}
          </Button>
        }
      >
        {t('cosignNotAvailableNext', 'Cosign is not set up for your account or on this server yet. Ask your clinic admin if you need it.')}
      </Alert>
    </AppShell>
  );
}

// ---------------- one pending order (/cosign/:pendingUuid) ----------------

type Action = 'cosign' | 'return' | 'withdraw' | 'clear';
/** `text`: the whole message for this refusal. `said`: the server's own words (never a raw code), for the rest. */
type ActionError = { kind: 'refused' | 'forbidden' | 'gone' | 'failed'; action: Action; text?: string; said?: string };

/** BUG-0417: what was not done, then why, then what to do. Never a raw code, never words that sound like it worked. */
function errorOf(e: unknown, action: Action, row: PendingOrderItem, t: (k: string, d: string, o?: Record<string, unknown>) => string): ActionError {
  // BUG-0446: the reply was lost and the request was read again: what is true, or "Not confirmed"
  const decision = decisionText(e, action, t);
  if (decision) {
    return { kind: 'failed', action, text: decision };
  }
  // TASK-0085: an administrator turned ordering off (this cosigner, or a mid-level's supervising doctor): plain words
  const ord = orderingRefusal(e);
  if (ord) {
    return { kind: 'refused', action, text: orderingRefusalText(ord, 'cosign', t) };
  }
  // TASK-0079 (1.9.0): the order to stop ended meanwhile; the request stays PENDING (the cosigner returns it)
  if (isStopNotActive(e)) {
    return { kind: 'refused', action, text: t('cosignStopNotActive', 'Not done. The order is no longer active, so there is nothing to stop. Return the request to close it.') };
  }
  // BUG-0419: a server before 1.9.7 keeps a returned request on the sender's list
  if (action === 'clear' && isReturnedNotRemovable(e)) {
    return { kind: 'refused', action, text: t('cosignClearOldServer', "Not removed. Your server can't do this yet, so the request stays on your list. Ask your clinic admin.") };
  }
  const notDone =
    action === 'cosign'
      ? t('cosignNotCosigned', 'Not cosigned.')
      : action === 'return'
        ? t('cosignNotReturned', 'Not returned.')
        : action === 'withdraw'
          ? t('cosignNotWithdrawn', 'Not withdrawn.')
          : t('cosignNotRemoved', 'Not removed.');
  // the server may answer this one with a 400 or a 500; trying again cannot help
  if (isAlreadyActiveOrder(e)) {
    const why = isStopRequest(row)
      ? t('refusedAlreadyActiveReturn', 'This medicine is already active for the patient. Return the request.')
      : t('refusedAlreadyActive', 'This medicine is already active for the patient. Edit it or return it.');
    return { kind: 'refused', action, text: `${notDone} ${why}` };
  }
  const s = httpStatus(e);
  if (s === 400) {
    const why = refusalWords(e, t);
    return { kind: 'refused', action, text: why ? `${notDone} ${why}` : undefined, said: pendingErrorText(e) };
  }
  return { kind: s === 403 ? 'forbidden' : s === 404 ? 'gone' : 'failed', action };
}

export interface PendingOrderViewProps {
  item: TrackedResult<PendingOrderItem>;
  feature: Pick<CosignFeature, 'canCosign' | 'canSubmit' | 'cosignAny' | 'me'>;
  online: boolean;
  patient?: BannerPatient;
  patientLoading?: boolean;
  /** BUG-0280: the Patient read failed: say so (Try again) and keep Cosign / Edit and cosign / Return off. */
  patientError?: unknown;
  onPatientRetry?: () => void;
  allergies?: TrackedResult<Array<AllergyItem>>;
  allergyClasses?: Array<AllergyClass>;
  now?: Date;
  /** The Cosign tap (as sent). Resolves with alreadyCosigned (and, 1.9.1, non-blocking warnings: shown as a toast). */
  /** `by`: the reply was lost and the request read back is cosigned by someone else (their name). */
  onCosign: (row: PendingOrderItem) => Promise<{ alreadyCosigned: boolean; count: number; by?: string; warnings?: Array<{ code?: string; message?: string }> }>;
  onReturn: (row: PendingOrderItem, reason: string) => Promise<void>;
  onWithdraw: (row: PendingOrderItem, reason: string) => Promise<void>;
  onEditAndCosign: (row: PendingOrderItem) => void;
  onEditAndResend: (row: PendingOrderItem) => void;
  /** After a cosign / return / withdraw: leave the screen. */
  onDone: () => void;
  /**
   * TASK-0071: a mid-level cosigner needs a supervising doctor (the server records them as a third provider): Cosign and
   * Edit and cosign stay off while it blocks, with the picker one tap away. Return is not affected.
   */
  supervisor?: SupervisorFeature;
  /**
   * TASK-0085 (episodes >= 1.9.1): the signed-in cosigner's own ordering status. Blocked by an administrator = Cosign and
   * Edit and cosign off with the reason (not for a stop-only request); Return always works. Absent = as before.
   */
  ordering?: OrderingFeature;
  /**
   * BUG-0397: strength and form of the request's medicines + the server's dose units, for the dose notice. Absent (still
   * loading, or the read failed) = no notice. Never gates an action.
   */
  drugFacts?: Record<string, DrugItem>;
  doseUnits?: Array<CodedOption>;
}

export function PendingOrderView({
  item,
  feature,
  online,
  patient,
  patientLoading,
  patientError,
  onPatientRetry,
  allergies,
  allergyClasses = [],
  now,
  onCosign,
  onReturn,
  onWithdraw,
  onEditAndCosign,
  onEditAndResend,
  onDone,
  supervisor,
  ordering,
  drugFacts,
  doseUnits,
}: PendingOrderViewProps) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(item.data?.patientUuid); // BUG-0450
  const me = useSession()?.user?.uuid;
  const statusWord = useStatusWord();
  const supervisorText = useSupervisorBlockedText();
  const [busy, setBusy] = useState<'cosign' | 'return' | 'withdraw' | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const [sheet, setSheet] = useState<'return' | 'withdraw' | null>(null);
  const [reason, setReason] = useState('');
  const [showReasonError, setShowReasonError] = useState(false);
  const inFlight = useRef(false);
  // a cosign / return / withdraw that succeeded is final for this screen: no second tap before it leaves
  const finished = useRef(false);
  const row = item.data;
  // H18: only stops, only orders, or both in one request (the words below must be true for each)
  const mix = row ? requestMix([row]) : 'orders';
  const title = mix === 'stops' ? t('cosignStopTitle', 'Stop request') : t('cosignOrderTitle', 'Order for cosign');
  const back = { label: t('backToCosign', 'Back to the list'), to: -1 as const, fallback: '/tasks' };

  if (!row) {
    return (
      <AppShell title={title} back={back}>
        {httpStatus(item.error) === 404 ? (
          <EmptyLine>{t('cosignGone', 'This request is no longer there. It may have been withdrawn.')}</EmptyLine>
        ) : httpStatus(item.error) === 403 ? (
          <Alert level="neutral" role="status" title={t('notForYourRole', 'Not available for your role.')} />
        ) : item.error ? (
          <SectionError message={t('cosignOneFailed', "This order didn't load. Try again.")} onRetry={item.retry} error={item.error} />
        ) : (
          <SkeletonList rows={3} label={t('cosignLoadingOne', 'Loading the order')} />
        )}
      </AppShell>
    );
  }

  const decide = canDecide(feature, row);
  const mine = isMySubmission(feature, row);
  const clearable = row.status === 'RETURNED' && mine && feature.canSubmit;
  const status = statusWord(row.status);
  const allergyList = allergies?.data ?? [];
  // TASK-0079: a stop request (any DISCONTINUE line) is cosigned as sent or returned, never edited (the server refuses it)
  const stopRequest = isStopRequest(row);
  const stopLines = row.lines.filter((l) => l.action === STOP_ACTION);
  const orderLines = row.lines.filter((l) => l.action !== STOP_ACTION);
  // safety first: a medicine on the list that matches a recorded allergy is said before the order lines (not a medicine
  // being stopped: stopping it is no allergy risk)
  const hits = orderLines.filter((l) => l.kind === 'drug').map((l) => ({ line: l, hits: allergyHits([l.name], allergyList, allergyClasses) })).filter((x) => x.hits.length);
  // BUG-0397 (draft rule, not clinically approved): display only here; the corrections are in Edit and cosign
  const doseChecks = pendingDoses(row).flatMap((d) => {
    const check = doseNotice(drugFacts?.[d.drugUuid], d.dose, d.unitUuid, doseUnits);
    return check ? [{ ...d, check }] : [];
  });
  const sent = formatClinicalDateTime(row.submitted, t, now);
  const decided = formatClinicalDateTime(row.decided, t, now);
  // BUG-0280 (right patient): the cosigner decides only once the banner shows who this is (name + ID from the Patient read)
  const identityShown = Boolean(patient && displayName(patient));
  const patientFailed = !identityShown && (Boolean(patientError) || !row.patientUuid);
  const offline = !online
    ? t('cosignOffline', 'Offline. Connect to cosign or return.')
    : identityShown
      ? undefined
      : patientFailed
        ? t('cosignPatientFailedNote', "Cosign is off until the patient's name and ID load.")
        : t('cosignPatientLoadingNote', "Loading the patient's name and ID…");
  // TASK-0071: checked before the tap (the server would answer "Choose your supervising doctor first…")
  const supervisorNote = decide && row.status === 'PENDING' && supervisor ? supervisorText(supervisor) : undefined;
  // TASK-0085: blocked by an administrator: no new orders under this name (a stop-only request is still allowed)
  const orderingBlock = decide && row.status === 'PENDING' && orderLines.length ? orderingBlockedText(ordering?.status, 'cosign', t) : undefined;
  const orderingNote = orderingBlock ? orderingOffNote(t) : undefined;
  const orderingNotices = decide && row.status === 'PENDING' ? (ordering?.status?.notices ?? []) : [];
  const noteLevel = !online || patientFailed || supervisorNote || orderingNote ? 'warning' : 'info';
  // H1: the allergy state in full above the lines, for whoever decides on new orders (a stop needs no allergy check).
  // Display only: it never turns Cosign off (owner decision, TASK-0089 O1).
  const showAllergies = decide && orderLines.length > 0 && Boolean(row.patientUuid);
  // H21: this screen has no correction buttons, so the dose notice says where to correct it
  const sender = named(row.submitterName || t('cosignSender', 'the sender'));
  const doseNext = !decide
    ? undefined
    : stopRequest || orderingNote
      ? t('doseCheckCosignReturn', 'To correct it, return it to {{name}}.', sender)
      : t('doseCheckCosignEdit', 'To correct it, tap Edit and cosign. Or return it to {{name}}.', sender);
  const blocked = Boolean(busy) || !online || !identityShown;

  const run = async (action: Action, fn: (spot: SaveSpot) => Promise<void>) => {
    if (inFlight.current || finished.current) {
      return;
    }
    inFlight.current = true;
    setBusy(action === 'clear' ? 'withdraw' : action);
    setError(null);
    try {
      await atSpot(
        {
          item: `pending:${row.uuid}`, // one request, one answer at a time, whichever button
          what: {
            cosign: t('leftCosign', 'Cosign'),
            return: t('leftReturn', 'Return the order'),
            withdraw: t('leftWithdraw', 'Withdraw the request'),
            clear: t('leftClear', 'Remove from your list'),
          }[action],
          patientUuid: row.patientUuid,
          patientName: row.patientName,
          form: `/cosign/${encodeURIComponent(row.uuid)}`,
          record: `/cosign/${encodeURIComponent(row.uuid)}`,
          typed: action === 'return' || action === 'withdraw' ? reason : undefined,
          tell: (e) => {
            const er = errorOf(e, action, row, t);
            return { state: e instanceof DecisionNotConfirmed ? 'not-confirmed' : undefined, detail: er.text ?? er.said };
          },
        },
        fn,
      );
      finished.current = true;
    } catch (e) {
      setError(errorOf(e, action, row, t));
      if (isDecidedMeanwhile(e) || httpStatus(e) === 404 || e instanceof DecidedOtherwise || e instanceof DecisionNotConfirmed) {
        item.retry(); // someone else decided it: show what it is now
      }
      if (orderingRefusal(e)) {
        ordering?.retry(); // TASK-0085: the banner shows from now on
      }
      if (isSupervisorRefusal(e)) {
        supervisor?.retry(); // TASK-0071: the saved doctor may no longer be eligible
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };
  const cosign = () =>
    run('cosign', async (spot) => {
      const res = await onCosign(row);
      if (orderLines.length && !allergiesComplete(allergies)) {
        // BUG-0445: cosigned without a complete allergy check: made when the list answers, and a match is told then
        checkAllergiesLater({
          by: me,
          step: 'cosign',
          patientUuid: row.patientUuid,
          patientName: row.patientName,
          medicines: orderLines
            .filter((l) => l.kind === 'drug')
            .map((l) => ({ name: l.name, names: [l.name], seen: allergyHits([l.name], allergyList, allergyClasses).map((h) => h.allergy.id) })),
        });
      }
      spot.toast(
        res.by
          ? t('cosignAlreadyBy', 'Already cosigned by {{name}}. Nothing new was placed.', { name: res.by, interpolation: { escapeValue: false } })
          : res.alreadyCosigned
          ? t('cosignAlready', 'Already cosigned. Nothing new was placed.')
          : mix === 'mixed'
            ? t('cosignMixedDone', 'Cosigned, under your name. The new orders are active now, and the orders to stop are stopped.')
          : mix === 'stops'
            ? t('cosignStopDoneN', 'Cosigned. The orders are stopped now, under your name.', { defaultValue_one: 'Cosigned. The order is stopped now, under your name.', count: stopLines.length })
            : t('cosignDoneN', '{{count}} orders cosigned. They are active now, under your name.', { defaultValue_one: '{{count}} order cosigned. It is active now, under your name.', count: res.count }),
        res.alreadyCosigned || res.by ? 'info' : 'success',
      );
      // TASK-0085: e.g. the sender can't order now; the cosign was saved (you are the orderer): a note, not an error
      (res.warnings ?? []).forEach((w) => (w.message ? spot.toast(w.message, 'warning', 8000) : undefined));
      spot.leave(onDone);
    });
  const submitSheet = () => {
    if (sheet === 'return' && reason.trim().length < 3) {
      setShowReasonError(true);
      return;
    }
    const r = reason;
    void run(sheet === 'return' ? 'return' : clearable ? 'clear' : 'withdraw', async (spot) => {
      if (sheet === 'return') {
        await onReturn(row, r);
        spot.toast(t('cosignReturnedToast', 'Returned to {{name}} with your reason.', named(row.submitterName)));
      } else {
        await onWithdraw(row, clearable ? '' : r);
        spot.toast(
          clearable
            ? mix === 'stops'
              ? t('cosignClearedToastStop', 'Removed from your list. Nothing was stopped.')
              : mix === 'mixed'
                ? t('cosignClearedToastMixed', 'Removed from your list. Nothing was ordered or stopped.')
                : t('cosignClearedToast', 'Removed from your list. Nothing was ordered.')
            : mix === 'stops'
            ? t('cosignWithdrawnToastStop', 'Withdrawn. Nothing was stopped.')
            : mix === 'mixed'
              ? t('cosignWithdrawnToastMixed', 'Withdrawn. Nothing was ordered or stopped.')
              : t('cosignWithdrawnToast', 'Withdrawn. The orders were not placed.'),
          'info',
        );
      }
      setSheet(null);
      spot.leave(onDone);
    });
  };

  const errorText = !error
    ? undefined
    : (error.text ??
      (error.kind === 'refused'
        ? error.said
          ? t('cosignRefusedDetail', 'Not done. The server said: {{detail}}', { detail: error.said, interpolation: { escapeValue: false } })
          : t('cosignRefused', 'Not done. The server refused it. Reload the order and check it.')
        : error.kind === 'forbidden'
          ? t('cosignForbidden', "You can't do this for this order. Only the doctor it was sent to (or a clinic admin) can cosign or return it, and only the sender can withdraw it.")
          : error.kind === 'gone'
            ? t('cosignGone', 'This request is no longer there. It may have been withdrawn.')
            : error.action === 'cosign'
              ? t('cosignFailed', 'Not done. The server did not respond. Try again: a second try does not place the orders twice.')
              : t('cosignFailedOther', 'Not done. The server did not respond. Try again.')));
  const errorAlert = errorText ? <Alert level="critical" role="alert" title={errorText} /> : null;
  // BUG-0417: a refused Cosign is said right above the button; an open sheet shows its own
  const barError = sheet ? undefined : errorText;
  const openWithdraw = () => {
    setReason('');
    setShowReasonError(false);
    setError(null);
    setSheet('withdraw');
  };

  const actionBar =
    row.status === 'PENDING' && decide ? (
      <ActionBarWithError error={barError} note={offline ?? supervisorNote ?? orderingNote} noteLevel={noteLevel}>
        {stopRequest ? null : (
          <Button variant="secondary" onClick={() => onEditAndCosign(row)} disabled={blocked || Boolean(supervisorNote) || Boolean(orderingNote)}>
            {t('cosignEdit', 'Edit and cosign')}
          </Button>
        )}
        <Button variant="primary" onClick={() => void cosign()} disabled={blocked || !row.lines.length || Boolean(supervisorNote) || Boolean(orderingNote)}>
          {busy === 'cosign' ? t('cosigning', 'Cosigning…') : mix === 'stops' ? t('cosignStopAction', 'Cosign stop') : t('cosignAction', 'Cosign')}
        </Button>
      </ActionBarWithError>
    ) : row.status === 'PENDING' && mine ? (
      <ActionBarWithError error={barError} note={!online ? t('cosignOfflineWithdraw', 'Offline. Connect to withdraw.') : undefined} noteLevel="warning">
        <Button variant="danger" onClick={openWithdraw} disabled={Boolean(busy) || !online}>
          {t('cosignWithdraw', 'Withdraw')}
        </Button>
      </ActionBarWithError>
    ) : clearable ? (
      // BUG-0419: a returned request can leave the sender's list: seen (a stop), or not sent again (an order)
      <ActionBarWithError error={barError} note={!online ? t('cosignOfflineClear', 'Offline. Connect to remove it from your list.') : undefined} noteLevel="warning">
        <Button variant={stopRequest ? 'primary' : 'secondary'} onClick={openWithdraw} disabled={Boolean(busy) || !online}>
          {stopRequest ? t('cosignGotIt', 'Got it, remove from my list') : t('cosignDontResend', "Don't resend")}
        </Button>
        {stopRequest ? null : (
          <Button variant="primary" onClick={() => onEditAndResend(row)} disabled={Boolean(busy)}>
            {t('cosignEditResend', 'Edit and resend')}
          </Button>
        )}
      </ActionBarWithError>
    ) : undefined;

  return (
    <AppShell title={title} crumb={row.patientName} back={back} actionBar={actionBar}>
      {patientFailed ? (
        <SectionError
          message={t('cosignPatientFailed', "The patient's name and ID didn't load. Try again before you cosign or return this order.")}
          onRetry={onPatientRetry ?? (() => undefined)}
          error={patientError}
        />
      ) : row.patientUuid ? (
        <PatientHeader patientUuid={row.patientUuid} patient={patient} isLoading={patientLoading}>
          <AllergyChip patientUuid={row.patientUuid} allergies={allergies} full={!showAllergies} />
        </PatientHeader>
      ) : null}
      {orderingBlock ? (
        <Alert level="critical" role="status" word={t('orderingOff', 'Ordering off')} title={orderingBlock.title} data-testid="ordering-blocked">
          {orderingBlock.lines.map((l, i) => (
            <p key={i} style={{ margin: i ? '4px 0 0' : 0 }}>
              {l}
            </p>
          ))}
        </Alert>
      ) : null}
      {orderingNotices.length ? (
        <Alert level="info" role="status" title={orderingNotices.map((x) => orderingNoticeText(x, t)).join(' ')} data-testid="ordering-notices">
          {orderingNoticeTail(t)}
        </Alert>
      ) : null}
      {showAllergies ? <AllergyNotice patientUuid={row.patientUuid} allergies={allergies} before="cosign" /> : null}
      {hits.map(({ line, hits: h }) => (
        <Alert
          key={line.name}
          level="critical"
          role="alert"
          word={t('allergyAlert', 'Allergy alert')}
          title={t('allergyHitTitle', '{{drug}}: patient is allergic to {{allergen}}', {
            drug: line.name,
            allergen: Array.from(new Set(h.map((x) => x.allergy.allergen))).join(', '),
            interpolation: { escapeValue: false },
          })}
        >
          {t('cosignAllergyCheck', 'Check the reason the sender gave (in the order instructions) before you cosign, or edit or return it.')}
        </Alert>
      ))}
      {doseChecks.map((d, i) => (
        <DoseCheckNotice key={i} check={d.check} dose={d.dose} unitUuid={d.unitUuid} hasQuantity={false} drugName={d.name} next={doseNext} />
      ))}
      <Card className={kitStyles.stack}>
        <span>
          <AlertBadge level={status.level}>{status.text}</AlertBadge>
        </span>
        <dl className={`${kitStyles.small} ${chartStyles.review} ${chartStyles.reviewSmall}`}>
          <div>
            <dt>{t('cosignSentBy', 'Sent by')}</dt>
            <dd>{[row.submitterName, sent].filter(Boolean).join(' · ') || '—'}</dd>
          </div>
          <div>
            <dt>{t('cosignSentTo', 'Cosigner')}</dt>
            <dd>{row.cosignerName ?? '—'}</dd>
          </div>
          {row.locationName ? (
            <div>
              <dt>{t('location', 'Location')}</dt>
              <dd>{row.locationName}</dd>
            </div>
          ) : null}
        </dl>
        {row.note ? (
          <div>
            <span className={kitStyles.label}>{t('cosignNoteFrom', 'Note from {{name}}', named(row.submitterName))}</span>
            <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }} data-testid="cosign-note">
              {row.note}
            </p>
          </div>
        ) : null}
      </Card>
      {row.status === 'RETURNED' ? (
        <Alert
          level="warning"
          role="status"
          title={t('cosignReturnedBy', 'Returned by {{name}}', named(row.decidedByName ?? row.cosignerName)) + (decided ? ` · ${decided}` : '')}
        >
          {row.returnReason ? t('cosignReasonLine', 'Reason: {{reason}}', { reason: row.returnReason, interpolation: { escapeValue: false } }) : null}
          {mine ? (
            <p style={{ margin: '6px 0 0' }}>
              {mix === 'mixed'
                ? t('cosignMixedReturnedNext', 'Nothing was ordered and nothing was stopped. To ask again, place a new order, or tap Request stop on the order to stop.')
                : stopRequest
                ? t('cosignStopReturnedNext', 'Nothing was stopped. To ask again, tap Request stop on the order.')
                : t('cosignReturnedNext', 'Nothing was ordered. Tap Edit and resend to change it and send it again.')}
            </p>
          ) : null}
        </Alert>
      ) : row.status === 'COSIGNED' ? (
        <Alert
          level="success"
          role="status"
          title={t('cosignCosignedBy', 'Cosigned by {{name}}', named(row.decidedByName ?? row.cosignerName)) + (decided ? ` · ${decided}` : '')}
        >
          {row.edited ? t('cosignEditedNote', 'The cosigner changed the orders before cosigning. The lines below are what was ordered.')
            : mix === 'stops'
              ? t('cosignStoppedDone', 'The orders to stop were stopped.')
              : mix === 'mixed'
                ? t('cosignMixedCosigned', 'The new orders were placed, and the orders to stop were stopped.')
                : t('cosignActiveNow', 'The orders are active now.')}
        </Alert>
      ) : row.status === 'WITHDRAWN' ? (
        <Alert level="neutral" role="status" title={t('cosignWithdrawnBy', 'Withdrawn by the sender') + (decided ? ` · ${decided}` : '')} />
      ) : mix === 'mixed' ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {decide
            ? t('cosignMixedPending', 'This request has new orders and orders to stop. The new orders are not active yet. The orders to stop are still active. Cosign places the new ones and stops the others now, under your name.')
            : t('cosignMixedPendingOther', 'This request has new orders and orders to stop. The new orders are not active yet. The orders to stop are still active. Both wait for a doctor to cosign.')}
        </p>
      ) : stopRequest ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {decide
            ? t('cosignStopPendingN', 'Stop request. The orders stay active until you cosign. Cosign stops them now, under your name.', { defaultValue_one: 'Stop request. The order stays active until you cosign. Cosign stops it now, under your name.', count: stopLines.length })
            : t('cosignStopPendingOtherN', 'Stop request. The orders stay active until a doctor cosigns.', { defaultValue_one: 'Stop request. The order stays active until a doctor cosigns.', count: stopLines.length })}
        </p>
      ) : (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('cosignNotActive', 'Not active yet. Nothing goes to the lab or pharmacy until it is cosigned.')}
        </p>
      )}
      {stopLines.length ? <StopRequestLines lines={stopLines} /> : null}
      {orderLines.length || !stopLines.length ? <PendingOrderLines lines={orderLines} /> : null}
      {supervisor && decide && row.status === 'PENDING' ? <SupervisorGate feature={supervisor} online={online} /> : null}
      {decide && row.status === 'PENDING' ? (
        <span>
          <Button
            variant="ghost"
            onClick={() => {
              setReason('');
              setShowReasonError(false);
              setError(null);
              setSheet('return');
            }}
            disabled={blocked}
          >
            {t('cosignReturnTo', 'Return to {{name}}…', named(row.submitterName || t('cosignSender', 'the sender')))}
          </Button>
        </span>
      ) : null}
      {row.status === 'PENDING' && !decide && !mine ? (
        <p className={kitStyles.small}>{t('cosignNotYours', 'This order was sent to {{name}}. Only they (or a clinic admin) can cosign or return it.', named(row.cosignerName ?? t('cosignAnotherDoctor', 'another doctor')))}</p>
      ) : null}
      {sheet || actionBar ? null : errorAlert}
      {row.events.length ? (
        <details className={kitStyles.small}>
          <summary style={{ minHeight: 48, display: 'flex', alignItems: 'center', cursor: 'pointer' }}>{t('cosignHistory', 'History')}</summary>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {row.events.map((e, i) => (
              <li key={i}>
                {[eventWord(e.action, t), e.by, formatClinicalDateTime(e.at, t, now), e.text].filter(Boolean).join(' · ')}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={
          clearable
            ? stopRequest
              ? t('cosignClearTitle', 'Remove from your list?')
              : t('cosignDontResendTitle', "Don't resend this order?")
            : mix === 'mixed'
            ? sheet === 'return'
              ? t('cosignReturnMixedTitle', 'Return this request?')
              : t('cosignWithdrawMixedTitle', 'Withdraw this request?')
            : sheet === 'return'
            ? stopRequest
              ? t('cosignReturnStopTitle', 'Return this stop request?')
              : t('cosignReturnTitle', 'Return this order?')
            : stopRequest
              ? t('cosignWithdrawStopTitle', 'Withdraw this stop request?')
              : t('cosignWithdrawTitle', 'Withdraw this order?')
        }
        kicker={row.patientName}
        footer={
          <>
            <LeaveButton saving={Boolean(busy)} onLeave={() => setSheet(null)}>
              {sheet === 'return' ? t('cancel', 'Cancel') : t('cosignKeepWaiting', 'Keep it')}
            </LeaveButton>
            <Button variant={sheet === 'return' || (clearable && stopRequest) ? 'primary' : 'danger'} onClick={submitSheet} disabled={Boolean(busy) || !online || (sheet === 'return' && !identityShown)}>
              {busy ? t('saving', 'Saving…') : clearable ? (stopRequest ? t('cosignClearAction', 'Remove') : t('cosignDontResend', "Don't resend")) : sheet === 'return' ? t('cosignReturnAction', 'Return') : t('cosignWithdraw', 'Withdraw')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {clearable
            ? mix === 'stops'
              ? t('cosignClearStopHint', 'Nothing was stopped. The request leaves your list. You can still ask again from the order.')
              : mix === 'mixed'
                ? t('cosignClearMixedHint', 'Nothing was ordered or stopped. The request leaves your list.')
                : t('cosignDontResendHint', "Nothing is ordered. The request leaves your list and can't be sent again. You can still place a new order.")
            : mix === 'mixed'
            ? sheet === 'return'
              ? t('cosignReturnMixedHint', 'Nothing is ordered or stopped. {{name}} sees your reason.', sender)
              : t('cosignWithdrawMixedHint', 'Nothing is ordered or stopped, and the request leaves {{name}}’s list.', named(row.cosignerName ?? t('cosignTheCosigner', 'the cosigner')))
            : sheet === 'return' && stopRequest
            ? t('cosignReturnStopHint', 'The order stays active. {{name}} sees your reason.', named(row.submitterName || t('cosignSender', 'the sender')))
            : sheet !== 'return' && stopRequest
              ? t('cosignWithdrawStopHint', 'The order stays active, and the request leaves {{name}}’s list.', named(row.cosignerName ?? t('cosignTheCosigner', 'the cosigner')))
              : sheet === 'return'
                ? t('cosignReturnHint', 'Nothing is ordered. {{name}} sees your reason and can change the order and send it again.', named(row.submitterName || t('cosignSender', 'the sender')))
                : t('cosignWithdrawHint', 'Nothing is ordered, and it leaves {{name}}’s list.', named(row.cosignerName ?? t('cosignTheCosigner', 'the cosigner')))}
        </p>
        {clearable ? null : (
          <TextAreaField
            label={sheet === 'return' ? t('cosignReturnReason', 'Reason (required)') : t('stopReason', 'Reason (optional)')}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setShowReasonError(false);
            }}
            maxLength={REASON_MAX}
            disabled={Boolean(busy)}
            error={sheet === 'return' && showReasonError ? t('cosignReasonNeeded', 'Write why you are returning it (at least 3 letters).') : undefined}
            hint={
              sheet !== 'return'
                ? undefined
                : mix === 'stops'
                  ? t('cosignReturnStopReasonHint', 'For example: Still needed until the review.')
                  : t('cosignReturnReasonHint', 'For example: Dose too high for the weight.')
            }
          />
        )}
        {!online ? <p className={kitStyles.small}>{clearable ? t('cosignOfflineClear', 'Offline. Connect to remove it from your list.') : t('cosignOffline', 'Offline. Connect to cosign or return.')}</p> : null}
        {errorAlert}
      </Sheet>
    </AppShell>
  );
}

/**
 * TASK-0079: the stop lines of a request: "Stop {order}", the reason, and the order it stops as the server describes
 * it ("Stops Paracetamol 500 mg tablet ORD-12 (1 Tablet · Oral …)"). Names from the server, never the client's text.
 */
function StopRequestLines({ lines }: { lines: Array<PendingOrderItem['lines'][number]> }) {
  const { t } = useTranslation();
  const stopName = useStopLineName();
  return (
    <List label={t('cosignStopTheOrders', 'Orders to stop')}>
      {lines.map((l, i) => (
        <ListRow
          key={i}
          title={stopName(l)}
          subtitle={
            <>
              {l.reason ? <span style={{ display: 'block' }}>{t('cosignReasonLine', 'Reason: {{reason}}', { reason: l.reason, interpolation: { escapeValue: false } })}</span> : null}
              {l.stops ? <span style={{ display: 'block' }}>{t('cosignStopsWhat', 'Stops {{what}}', { what: l.stops, interpolation: { escapeValue: false } })}</span> : null}
              {!l.reason && !l.stops && l.detail ? <span style={{ display: 'block' }}>{l.detail}</span> : null}
            </>
          }
          extra={
            <>
              <AlertBadge level="warning">{t('cosignStopBadge', 'Stop')}</AlertBadge>
              <AlertBadge level="neutral">{l.kind === 'drug' ? t('medicine', 'Medicine') : t('cosignTest', 'Test')}</AlertBadge>
            </>
          }
        />
      ))}
    </List>
  );
}

function eventWord(action: string, t: (k: string, d: string) => string) {
  switch (action) {
    case 'SUBMITTED':
      return t('cosignEvSubmitted', 'Sent');
    case 'RESUBMITTED':
      return t('cosignEvResubmitted', 'Sent again');
    case 'EDITED':
      return t('cosignEvEdited', 'Changed by the cosigner');
    case 'COSIGNED':
      return t('cosignEvCosigned', 'Cosigned');
    case 'RETURNED':
      return t('cosignEvReturned', 'Returned');
    case 'WITHDRAWN':
      return t('cosignEvWithdrawn', 'Withdrawn');
    default:
      return action;
  }
}

export function PendingOrderScreen() {
  const { pendingUuid } = useParams();
  return <OnePendingOrder key={pendingUuid} pendingUuid={pendingUuid} />; // BUG-0450: each request is its own screen
}

function OnePendingOrder({ pendingUuid }: { pendingUuid?: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const navigate = useNavigate();
  const online = useOnline();
  const feature = useCosignFeature();
  // TASK-0071: a mid-level cosigner's supervising doctor
  const supervisor = useSupervisorFeature();
  const on = feature.canCosign || feature.canSubmit;
  // TASK-0085: the cosigner's own ordering status (episodes >= 1.9.1); not asked for a sender-only view
  const ordering = useOrderingStatus(feature.canCosign);
  const item = usePendingOrder(feature.path, on ? pendingUuid : undefined);
  const patientUuid = item.data?.patientUuid ?? '';
  // BUG-0397: at most one read per distinct medicine of this one request, and the dose units (both cached by SWR)
  const doses = pendingDoses(item.data);
  const drugFacts = useDrugFacts(doses.map((d) => d.drugUuid));
  const doseUnits = useOrderEntryConfig(doses.length > 0).data?.doseUnits;
  const allergyClasses = useMemo(() => normaliseAllergyClasses(config.allergyClasses), [config.allergyClasses]);
  // BUG-0415: the server's answer goes into the cached lists at once; the reload runs in the background
  const written = usePendingOrderWritten();
  const revalidate = useRevalidate();
  // BUG-0446: ONE POST; after a lost reply the request is read again. Whenever the answer is not plainly "still waiting",
  // the cached request, lists and the patient's orders count as old and load again
  const decide = async <T,>(row: PendingOrderItem, to: 'COSIGNED' | 'RETURNED' | 'WITHDRAWN', post: () => Promise<T>) => {
    try {
      return await decideOnce({ path: feature.path, uuid: row.uuid, from: row.status, to, post });
    } catch (e) {
      if (e instanceof DecisionNotConfirmed || e instanceof DecidedOtherwise) {
        revalidate((key) => keyMentions(key, '/pendingorder') || keyMentions(key, row.patientUuid), { stillValid: isAllergyKey });
      }
      throw e;
    }
  };
  if (!on) {
    return feature.inboxAvailability === 'checking' || feature.sentAvailability === 'checking' ? (
      <AppShell title={t('cosignOrderTitle', 'Order for cosign')} back={{ label: t('backToTasks', 'Back to tasks'), to: '/tasks' }}>
        <SkeletonList rows={3} label={t('cosignLoadingOne', 'Loading the order')} />
      </AppShell>
    ) : (
      <CosignNotAvailable title={t('cosignOrderTitle', 'Order for cosign')} />
    );
  }
  const props: Omit<PendingOrderViewProps, 'patient' | 'patientLoading' | 'patientError' | 'onPatientRetry' | 'allergies'> = {
    item,
    feature,
    online,
    allergyClasses,
    supervisor,
    ordering,
    drugFacts,
    doseUnits,
    onCosign: async (row) => {
      // ONE POST from the Cosign tap; repeating it is safe (the server answers alreadyCosigned)
      const { response: res, record } = await decide(row, 'COSIGNED', () => cosignPendingOrder(feature.path, row.uuid));
      written({ status: 'COSIGNED', ...(record ?? res?.pendingOrder), uuid: row.uuid }, { patientUuid: row.patientUuid, ordersPlaced: true });
      if (record) {
        const other = Boolean(record.decidedBy?.uuid && feature.me.user && record.decidedBy.uuid !== feature.me.user);
        return { alreadyCosigned: false, count: row.lines.length, by: other ? mapPendingOrder(record).decidedByName : undefined, warnings: [] };
      }
      const warnings = (res as { warnings?: Array<{ code?: string; message?: string }> } | undefined)?.warnings;
      return { alreadyCosigned: Boolean(res?.alreadyCosigned), count: res?.orders?.length || row.lines.length, warnings: Array.isArray(warnings) ? warnings : [] };
    },
    onReturn: async (row, reason) => {
      const { response, record } = await decide(row, 'RETURNED', () => returnPendingOrder(feature.path, row.uuid, reason));
      written({ status: 'RETURNED', ...(record ?? response), uuid: row.uuid }, { patientUuid: row.patientUuid });
    },
    onWithdraw: async (row, reason) => {
      const { response, record } = await decide(row, 'WITHDRAWN', () => withdrawPendingOrder(feature.path, row.uuid, reason));
      written({ status: 'WITHDRAWN', ...(record ?? response), uuid: row.uuid }, { patientUuid: row.patientUuid });
    },
    onEditAndCosign: (row) => {
      rememberPatient({ uuid: row.patientUuid, name: row.patientName });
      navigate(editAndCosignPath(row));
    },
    onEditAndResend: (row) => {
      rememberPatient({ uuid: row.patientUuid, name: row.patientName });
      navigate(editAndResendPath(row));
    },
    onDone: () => goUpTo(navigate, feature.inboxOn ? '/cosign' : '/tasks'),
  };
  // BUG-0280: the framework's usePatient keeps the uuid of its first render (here: none, the request was not loaded yet)
  // and falls back to the URL patient, which /cosign/... has not: the banner stayed a skeleton. Mount the patient part
  // only once the request names the patient, keyed on it, so the Patient read starts with that uuid.
  // BUG-0320: and read it with usePatientByUuid (keyed only on that uuid): the framework hook also reset its uuid from
  // the URL on every routing event, so an in-app reopen never loaded the banner.
  return patientUuid ? <PendingOrderWithPatient key={patientUuid} patientUuid={patientUuid} {...props} /> : <PendingOrderView {...props} />;
}

function PendingOrderWithPatient({
  patientUuid,
  ...props
}: Omit<PendingOrderViewProps, 'patient' | 'patientLoading' | 'patientError' | 'onPatientRetry' | 'allergies'> & { patientUuid: string }) {
  const { patient, isLoading, error } = usePatientByUuid(patientUuid);
  const allergies = useAllergies(patientUuid);
  const { mutate } = useSWRConfig();
  return (
    <PendingOrderView
      {...props}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading || (!patient && !error)}
      patientError={error ?? undefined}
      // the same SWR key as the framework hook
      onPatientRetry={() => void mutate(['patient', patientUuid])}
      allergies={allergies}
    />
  );
}

export default CosignInboxScreen;
