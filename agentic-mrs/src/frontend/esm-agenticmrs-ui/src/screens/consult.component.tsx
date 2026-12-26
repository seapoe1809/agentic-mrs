/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useSWRConfig } from 'swr';
import { useNone } from '../hooks/useNone';
import { LeaveButton } from '../components/leave-button.component';
import { IntoView } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { usePatient, usePatientByUuid } from '../utils/server-text';
import { Alert, AlertBadge } from '../components/alert.component';
import { AllergyChip } from '../components/allergy-state.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { List, Section, SkeletonList, TextAreaField } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import PatientHeader from './patient-header.component';
import { useOnline } from '../hooks/useOnline';
import { goUpTo } from '../hooks/useLeaveGuard';
import { formatClinicalDateTime } from '../utils/format';
import { httpStatus } from '../utils/errors';
import { rememberPatient } from '../resources/patients.resource';
import { type AllergyItem, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type ConsultFeature, ConsultRow, useConsultFeature, useConsultStatusWord, useTargetLine, useUrgencyWord } from '../components/consult.component';
import {
  ConsultListBody,
  answerConsultPath,
  consultPath,
  mineOrder,
  requestConsultPath,
} from './consult-lists.component';
import {
  CONSULT_LIST_LIMIT,
  CONSULT_LIST_MAX,
  CONSULT_REASON_MAX,
  type ConsultItem,
  type ConsultList,
  acceptConsult,
  answerConsult,
  assigneeUrl,
  byUrgency,
  closeConsult,
  consultErrorText,
  declineConsult,
  forgetUnlinkedAnswer,
  isOpen,
  patientConsultsUrl,
  requesterUrl,
  unlinkedAnswer,
  useConsult,
  useConsultList,
  useConsultRefresh,
  withdrawConsult,
} from '../resources/consult.resource';

// TASK-0072: Consults for me (/consults), My consult requests (/consults/mine), the chart's Consults
// (/patient/:uuid/consults) and one consult (/consult/:consultUuid: Accept, Decline, Write answer, Close, Withdraw).
// Spec: docs/design/screens/consults.md.

const named = (name: string | undefined) => ({ name: name ?? '', interpolation: { escapeValue: false } });

function ConsultsNotAvailable({ title, back = '/tasks' }: { title: string; back?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <AppShell title={title} back={{ label: t('backToTasks', 'Back to tasks'), to: back }}>
      <Alert
        level="neutral"
        role="status"
        title={t('notForYourRole', 'Not available for your role.')}
        actions={
          <Button variant="primary" size="lg" onClick={() => goUpTo(navigate, back)}>
            {t('backToTasks', 'Back to tasks')}
          </Button>
        }
      >
        {t('consultsNotAvailableNext', 'Consults are not set up for your account or on this server yet. Ask your clinic admin if you need them.')}
      </Alert>
    </AppShell>
  );
}

/** While the probe runs: a skeleton in the screen's frame; then the screen, or "Not available for your role." */
function Gate({ feature, on, title, children }: { feature: ConsultFeature; on: boolean; title: string; children: () => React.ReactElement }) {
  const { t } = useTranslation();
  if (on) {
    return children();
  }
  return feature.availability === 'checking' ? (
    <AppShell title={title} back={{ label: t('backToTasks', 'Back to tasks'), to: -1, fallback: '/tasks' }}>
      <SkeletonList rows={3} label={t('consultsLoading', 'Loading consults')} />
    </AppShell>
  ) : (
    <ConsultsNotAvailable title={title} />
  );
}

// ---------------- Consults for me (/consults) ----------------

export function ConsultInboxView({ list, now, onMore }: { list: TrackedResult<ConsultList>; now?: Date; onMore?: () => void }) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const total = list.data?.total;
  const rows = list.data ? byUrgency(list.data.rows) : undefined;
  return (
    <AppShell title={t('consultsForMe', 'Consults for me')} back={{ label: t('backToTasks', 'Back to tasks'), to: -1, fallback: '/tasks' }}>
      <Section title={t('consultsWaiting', 'Waiting for you')} meta={none.count(total)}>
        <ConsultListBody
          list={list}
          rows={rows}
          loadingLabel={t('consultsLoading', 'Loading consults')}
          failedText={t('consultsForMeFailed', "Consults for you didn't load. Try again.")}
          empty={<EmptyLine>{t('consultsForMeEmpty', 'No consults are waiting for you.')}</EmptyLine>}
          render={(r) => (
            <>
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('consultsInboxHint', 'Emergency first, then urgent, then the oldest. Includes consults for a service you answer for.')}
              </p>
              <List label={t('consultsForMe', 'Consults for me')}>
                {r.map((x) => (
                  <ConsultRow key={x.uuid} row={x} mode="inbox" now={now} onOpen={() => navigate(consultPath(x.uuid))} />
                ))}
              </List>
              {onMore && total !== undefined && r.length < total ? (
                <Button variant="ghost" block onClick={onMore}>
                  {t('ackShowMore', 'Show more ({{shown}} of {{total}})', { shown: r.length, total })}
                </Button>
              ) : null}
            </>
          )}
        />
      </Section>
    </AppShell>
  );
}

export function ConsultInboxScreen() {
  const { t } = useTranslation();
  const feature = useConsultFeature({ lists: false });
  const [limit, setLimit] = useState(CONSULT_LIST_LIMIT);
  const list = useConsultList(feature.canRespond ? assigneeUrl(feature.path, limit) : null);
  return (
    <Gate feature={feature} on={feature.canRespond} title={t('consultsForMe', 'Consults for me')}>
      {() => <ConsultInboxView list={list} onMore={limit < CONSULT_LIST_MAX ? () => setLimit((l) => Math.min(CONSULT_LIST_MAX, l * 2)) : undefined} />}
    </Gate>
  );
}

// ---------------- My consult requests (/consults/mine) ----------------

export function MyConsultsView({ list, now }: { list: TrackedResult<ConsultList>; now?: Date }) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const rows = list.data?.rows;
  const top = rows ? mineOrder(rows, now) : undefined;
  const rest = rows && top ? rows.filter((r) => !top.some((x) => x.uuid === r.uuid)) : [];
  return (
    <AppShell title={t('myConsultRequests', 'My consult requests')} back={{ label: t('backToTasks', 'Back to tasks'), to: -1, fallback: '/tasks' }}>
      <Section title={t('consultsNeedsYou', 'Answered, declined and open')} meta={none.count(top?.length)}>
        <ConsultListBody
          list={list}
          rows={top}
          loadingLabel={t('consultsLoadingMine', 'Loading your consult requests')}
          failedText={t('myConsultsFailed', "Your consult requests didn't load. Try again.")}
          empty={<EmptyLine>{t('myConsultsEmpty', 'Nothing open. Consults you request show here until they are answered.')}</EmptyLine>}
          render={(r) => (
            <List label={t('myConsultRequests', 'My consult requests')}>
              {r.map((x) => (
                <ConsultRow key={x.uuid} row={x} mode="mine" now={now} onOpen={() => navigate(consultPath(x.uuid))} />
              ))}
            </List>
          )}
        />
      </Section>
      {rest.length ? (
        <Section title={t('consultsEarlier', 'Earlier')} meta={String(rest.length)}>
          <List label={t('consultsEarlier', 'Earlier')}>
            {rest.map((x) => (
              <ConsultRow key={x.uuid} row={x} mode="mine" now={now} onOpen={() => navigate(consultPath(x.uuid))} />
            ))}
          </List>
        </Section>
      ) : null}
    </AppShell>
  );
}

export function MyConsultsScreen() {
  const { t } = useTranslation();
  const feature = useConsultFeature({ lists: false });
  const list = useConsultList(feature.canRequest ? requesterUrl(feature.path, CONSULT_LIST_MAX) : null);
  return (
    <Gate feature={feature} on={feature.canRequest} title={t('myConsultRequests', 'My consult requests')}>
      {() => <MyConsultsView list={list} />}
    </Gate>
  );
}

// ---------------- the chart's Consults (/patient/:uuid/consults) ----------------

export function PatientConsultsView({
  patientUuid,
  patient,
  patientLoading,
  list,
  canRequest,
  now,
}: {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  list: TrackedResult<ConsultList>;
  canRequest: boolean;
  now?: Date;
}) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const rows = list.data?.rows;
  const open = rows?.filter(isOpen) ?? [];
  const done = rows?.filter((r) => !isOpen(r)) ?? [];
  const summary = `/patient/${encodeURIComponent(patientUuid)}/summary`;
  return (
    <AppShell
      title={t('consults', 'Consults')}
      crumb={patient ? displayName(patient) : undefined}
      back={{ label: t('backToSummary', 'Back to summary'), to: -1, fallback: summary }}
      actionBar={
        canRequest ? (
          <BottomActionBar>
            <Button variant="primary" onClick={() => navigate(requestConsultPath(patientUuid))}>
              {t('consultRequestAction', 'Request a consult')}
            </Button>
          </BottomActionBar>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} />
      <Section title={t('consultsOpen', 'Open')} meta={rows ? none.count(open.length) : undefined}>
        <ConsultListBody
          list={list}
          rows={open}
          loadingLabel={t('consultsLoadingPatient', "Loading this patient's consults")}
          failedText={t('consultsChartFailed', "This patient's consults didn't load. Try again.")}
          empty={
            <EmptyLine>
              {canRequest
                ? t('consultsOpenEmptyAsk', 'No open consults. Tap Request a consult to ask a service or a colleague.')
                : t('consultsOpenEmpty', 'No open consults for this patient.')}
            </EmptyLine>
          }
          render={(r) => (
            <List label={t('consultsOpen', 'Open')}>
              {r.map((x) => (
                <ConsultRow key={x.uuid} row={x} mode="patient" now={now} onOpen={() => navigate(consultPath(x.uuid))} />
              ))}
            </List>
          )}
        />
      </Section>
      {done.length ? (
        <Section title={t('consultsEarlier', 'Earlier')} meta={String(done.length)}>
          <List label={t('consultsEarlier', 'Earlier')}>
            {done.map((x) => (
              <ConsultRow key={x.uuid} row={x} mode="patient" now={now} onOpen={() => navigate(consultPath(x.uuid))} />
            ))}
          </List>
        </Section>
      ) : null}
    </AppShell>
  );
}

export function PatientConsultsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const feature = useConsultFeature({ lists: false });
  const { patient, isLoading } = usePatient(patientUuid);
  const list = useConsultList(feature.on && patientUuid ? patientConsultsUrl(feature.path, patientUuid, CONSULT_LIST_MAX) : null);
  if (!feature.on) {
    return feature.availability === 'checking' ? (
      <AppShell title={t('consults', 'Consults')} back={{ label: t('backToSummary', 'Back to summary'), to: -1, fallback: `/patient/${encodeURIComponent(patientUuid)}/summary` }}>
        <SkeletonList rows={3} label={t('consultsLoadingPatient', "Loading this patient's consults")} />
      </AppShell>
    ) : (
      <ConsultsNotAvailable title={t('consults', 'Consults')} back={`/patient/${encodeURIComponent(patientUuid)}/summary`} />
    );
  }
  return <PatientConsultsView patientUuid={patientUuid} patient={patient as BannerPatient | undefined} patientLoading={isLoading} list={list} canRequest={feature.canRequest} />;
}

// ---------------- one consult (/consult/:consultUuid) ----------------

type ActionKind = 'accept' | 'decline' | 'answer' | 'close' | 'withdraw';
type ActionError = { kind: 'refused' | 'forbidden' | 'gone' | 'unknown' | 'failed'; detail?: string };

function errorOf(e: unknown): ActionError {
  const s = httpStatus(e);
  if (s === 400) {
    return { kind: 'refused', detail: consultErrorText(e) };
  }
  if (s === 403) {
    return { kind: 'forbidden' };
  }
  if (s === 404) {
    return { kind: 'gone' };
  }
  return { kind: isNotConfirmed(e) ? 'unknown' : 'failed' };
}

export interface ConsultViewProps {
  item: TrackedResult<ConsultItem>;
  online: boolean;
  patient?: BannerPatient;
  patientLoading?: boolean;
  /** BUG-0280: the Patient read failed: say so (Try again) and keep every action off. */
  patientError?: unknown;
  onPatientRetry?: () => void;
  allergies?: TrackedResult<Array<AllergyItem>>;
  now?: Date;
  onAccept: (row: ConsultItem) => Promise<void>;
  onDecline: (row: ConsultItem, reason: string) => Promise<void>;
  /** Open the visit-note composer for this patient, answering this consult. */
  onWriteAnswer: (row: ConsultItem) => void;
  /** A note already saved whose /answer did not land: link it (same encounter; safe to repeat). */
  onLinkSaved?: (row: ConsultItem, encounter: string) => Promise<void>;
  onClose: (row: ConsultItem) => Promise<void>;
  onWithdraw: (row: ConsultItem, reason: string) => Promise<void>;
  /** The answer note: the patient's notes. */
  onOpenNotes: (row: ConsultItem) => void;
  /** After a decline / close / withdraw: leave the screen. */
  onDone: () => void;
  /** The saved note whose /answer did not land (memory only), if any. */
  savedAnswer?: string;
}

export function ConsultView({
  item,
  online,
  patient,
  patientLoading,
  patientError,
  onPatientRetry,
  allergies,
  now,
  onAccept,
  onDecline,
  onWriteAnswer,
  onLinkSaved,
  onClose,
  onWithdraw,
  onOpenNotes,
  onDone,
  savedAnswer,
}: ConsultViewProps) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(item.data?.patientUuid); // BUG-0450
  const statusWord = useConsultStatusWord();
  const urgencyWord = useUrgencyWord();
  const targetLine = useTargetLine();
  const [busy, setBusy] = useState<ActionKind | 'link' | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const [sheet, setSheet] = useState<'decline' | 'withdraw' | null>(null);
  const [reason, setReason] = useState('');
  const [showReasonError, setShowReasonError] = useState(false);
  const inFlight = useRef(false);
  const row = item.data;
  const title = t('consultTitle', 'Consult');
  const back = { label: t('backToList', 'Back to the list'), to: -1 as const, fallback: '/tasks' };

  if (!row) {
    return (
      <AppShell title={title} back={back}>
        {httpStatus(item.error) === 404 ? (
          <EmptyLine>{t('consultGone', 'This consult is no longer there. It may have been withdrawn or removed.')}</EmptyLine>
        ) : httpStatus(item.error) === 403 ? (
          <Alert level="neutral" role="status" title={t('notForYourRole', 'Not available for your role.')} />
        ) : item.error ? (
          <SectionError message={t('consultOneFailed', "This consult didn't load. Try again.")} onRetry={item.retry} error={item.error} />
        ) : (
          <SkeletonList rows={3} label={t('consultLoadingOne', 'Loading the consult')} />
        )}
      </AppShell>
    );
  }

  const can = (a: ActionKind) => row.allowedActions.includes(a);
  const status = statusWord(row);
  const urgency = urgencyWord(row.urgency);
  const target = targetLine(row);
  const asked = formatClinicalDateTime(row.requested, t, now);
  // BUG-0280 (right patient): nothing is accepted, declined or answered until the banner shows who this is
  const identityShown = Boolean(patient && displayName(patient));
  const patientFailed = !identityShown && (Boolean(patientError) || !row.patientUuid);
  const gateNote = !online
    ? t('consultOffline', 'Offline. Connect to accept, decline or answer.')
    : identityShown
      ? undefined
      : patientFailed
        ? t('consultPatientFailedNote', "Actions are off until the patient's name and ID load.")
        : t('consultPatientLoadingNote', "Loading the patient's name and ID…");
  const blocked = Boolean(busy) || !online || !identityShown;
  const responder = can('accept') || can('decline') || can('answer');
  const linkable = savedAnswer && can('answer') ? savedAnswer : undefined;

  const run = async (kind: ActionKind | 'link', fn: (spot: SaveSpot) => Promise<void>) => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    setBusy(kind);
    setError(null);
    try {
      await atSpot(
        {
          item: `consult:${row.uuid}`,
          what: {
            accept: t('consultAccept', 'Accept'),
            decline: t('consultDeclineWhat', 'Decline the consult'),
            answer: t('consultMarkAnswered', 'Mark answered with your note'),
            link: t('consultMarkAnswered', 'Mark answered with your note'),
            close: t('consultCloseAction', 'Close consult'),
            withdraw: t('consultWithdrawWhat', 'Withdraw the consult'),
          }[kind],
          patientUuid: row.patientUuid,
          patientName: row.patientName,
          form: consultPath(row.uuid),
          record: consultPath(row.uuid),
          typed: kind === 'decline' || kind === 'withdraw' ? reason : undefined,
          tell: (e) => (httpStatus(e) === 400 ? { detail: consultErrorText(e) } : undefined),
        },
        fn,
      );
    } catch (e) {
      setError(errorOf(e));
      if (isNotConfirmed(e)) {
        item.retry(); // BUG-0450: the reply was lost: show what the consult is now
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };
  const accept = () =>
    run('accept', async (spot) => {
      await onAccept(row);
      spot.toast(t('consultAcceptedToast', 'Accepted. {{name}} can see that you are on it.', named(row.requesterName || t('consultTheRequester', 'The requester'))));
    });
  const close = () =>
    run('close', async (spot) => {
      await onClose(row);
      spot.toast(t('consultClosedToast', 'Consult closed.'), 'info');
      spot.leave(onDone);
    });
  const link = (enc: string) =>
    run('link', async (spot) => {
      await onLinkSaved!(row, enc);
      spot.toast(t('consultLinkedToast', 'Consult answered and closed. {{name}} can read your note.', named(row.requesterName || t('consultTheRequester', 'The requester'))));
    });
  const submitSheet = () => {
    if (sheet === 'decline' && reason.trim().length < 3) {
      setShowReasonError(true);
      return;
    }
    const r = reason;
    void run(sheet === 'decline' ? 'decline' : 'withdraw', async (spot) => {
      if (sheet === 'decline') {
        await onDecline(row, r);
        spot.toast(t('consultDeclinedToast', 'Declined. {{name}} sees your reason.', named(row.requesterName || t('consultTheRequester', 'The requester'))), 'info');
      } else {
        await onWithdraw(row, r);
        spot.toast(t('consultWithdrawnToast', 'Consult withdrawn.'), 'info');
      }
      setSheet(null);
      spot.leave(onDone);
    });
  };
  const openSheet = (s: 'decline' | 'withdraw') => {
    setReason('');
    setShowReasonError(false);
    setError(null);
    setSheet(s);
  };

  const errorAlert = error ? (
    <IntoView key={error.kind}>
    <Alert
      level={error.kind === 'unknown' ? 'warning' : 'critical'}
      role="alert"
      word={error.kind === 'unknown' ? t('notConfirmedWord', 'Not confirmed') : undefined}
      title={
        error.kind === 'refused'
          ? error.detail
            ? t('consultRefusedDetail', 'Not done. The server said: {{detail}}', { detail: error.detail, interpolation: { escapeValue: false } })
            : t('consultRefused', 'Not done. The server refused it. Reload the consult and check it.')
          : error.kind === 'forbidden'
            ? t('consultForbidden', "You can't do this for this consult. Only the person or service it was sent to can accept, decline or answer it, and only the requester can withdraw it.")
            : error.kind === 'gone'
              ? t('consultGone', 'This consult is no longer there. It may have been withdrawn or removed.')
              : error.kind === 'unknown'
                ? t('consultNotConfirmed', 'The server did not answer, so this may already be done. The consult is loaded again: check what it shows before you do it again.')
              : t('consultFailed', 'Not done. The server did not respond. Try again: a second try does not change it twice.')
      }
    />
    </IntoView>
  ) : null;

  // the thumb zone: the next step for whoever holds this consult (only what the server allows)
  const actionBar = linkable ? (
    <BottomActionBar note={gateNote} noteLevel={!online || patientFailed ? 'warning' : 'info'}>
      <Button variant="primary" onClick={() => void link(linkable)} disabled={blocked}>
        {busy === 'link' ? t('saving', 'Saving…') : t('consultMarkAnswered', 'Mark answered with your note')}
      </Button>
    </BottomActionBar>
  ) : can('accept') || can('answer') ? (
    <BottomActionBar note={gateNote} noteLevel={!online || patientFailed ? 'warning' : 'info'}>
      {can('accept') ? (
        <Button variant={can('answer') ? 'secondary' : 'primary'} onClick={() => void accept()} disabled={blocked}>
          {busy === 'accept' ? t('saving', 'Saving…') : t('consultAccept', 'Accept')}
        </Button>
      ) : null}
      {can('answer') ? (
        <Button
          variant="primary"
          onClick={() => {
            rememberPatient({ uuid: row.patientUuid, name: row.patientName });
            onWriteAnswer(row);
          }}
          disabled={blocked}
        >
          {t('consultWriteAnswer', 'Write answer')}
        </Button>
      ) : null}
    </BottomActionBar>
  ) : can('close') ? (
    <BottomActionBar note={!online ? t('consultOfflineClose', 'Offline. Connect to close the consult.') : undefined} noteLevel="warning">
      <Button variant="primary" onClick={() => void close()} disabled={Boolean(busy) || !online}>
        {busy === 'close' ? t('saving', 'Saving…') : t('consultCloseAction', 'Close consult')}
      </Button>
    </BottomActionBar>
  ) : can('withdraw') ? (
    <BottomActionBar note={!online ? t('consultOfflineWithdraw', 'Offline. Connect to withdraw.') : undefined} noteLevel="warning">
      <Button variant="danger" onClick={() => openSheet('withdraw')} disabled={Boolean(busy) || !online}>
        {t('consultWithdrawAction', 'Withdraw')}
      </Button>
    </BottomActionBar>
  ) : undefined;

  const answeredLine =
    row.answered || row.answeredByName
      ? [t('consultAnsweredBy', 'Answered by {{name}}', named(row.noteWriterName ?? row.answeredByName ?? row.assigneeName)), formatClinicalDateTime(row.answered, t, now)].filter(Boolean).join(' · ')
      : undefined;

  return (
    <AppShell title={title} crumb={row.patientName} back={back} actionBar={actionBar}>
      {patientFailed ? (
        <SectionError
          message={t('consultPatientFailed', "The patient's name and ID didn't load. Try again before you act on this consult.")}
          onRetry={onPatientRetry ?? (() => undefined)}
          error={patientError}
        />
      ) : row.patientUuid ? (
        <PatientHeader patientUuid={row.patientUuid} patient={patient} isLoading={patientLoading}>
          <AllergyChip patientUuid={row.patientUuid} allergies={allergies} />
        </PatientHeader>
      ) : null}
      {linkable ? (
        <Alert level="warning" role="status" title={t('consultSavedNotLinked', 'Your consult note is saved, but the consult is not marked answered yet.')}>
          {t('consultSavedNotLinkedNext', 'Tap Mark answered with your note. It links the note you saved; nothing is written twice.')}
        </Alert>
      ) : null}
      <Card className={kitStyles.stack}>
        <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <AlertBadge level={urgency.level}>{urgency.text}</AlertBadge>
          <AlertBadge level={status.level}>{status.text}</AlertBadge>
        </span>
        <div>
          <span className={kitStyles.label}>{t('consultQuestion', 'Question')}</span>
          <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', fontWeight: 600 }} data-testid="consult-question">
            {row.question || '—'}
          </p>
        </div>
        {row.context ? (
          <div>
            <span className={kitStyles.label}>{t('consultContext', 'Context')}</span>
            <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }} data-testid="consult-context">
              {row.context}
            </p>
          </div>
        ) : null}
        <dl className={kitStyles.small} style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px' }}>
          <dt>{t('consultAskedBy', 'Asked by')}</dt>
          <dd style={{ margin: 0 }}>{[row.requesterName, asked].filter(Boolean).join(' · ') || '—'}</dd>
          <dt>{row.kind === 'service' ? t('consultService', 'Service') : t('consultColleague', 'Colleague')}</dt>
          <dd style={{ margin: 0 }}>{target}</dd>
          {row.kind === 'service' ? (
            <>
              <dt>{t('consultTakenBy', 'Taken by')}</dt>
              <dd style={{ margin: 0 }}>{row.assigneeName ?? t('consultNobodyYet', 'Nobody yet: the first member to accept takes it')}</dd>
            </>
          ) : null}
        </dl>
      </Card>
      {row.status === 'DECLINED' ? (
        <Alert
          level="warning"
          role="status"
          title={[t('consultDeclinedBy', 'Declined by {{name}}', named(row.closedByName ?? row.assigneeName ?? target)), formatClinicalDateTime(row.closed, t, now)].filter(Boolean).join(' · ')}
        >
          {row.declineReason ? t('consultReasonLine', 'Reason: {{reason}}', { reason: row.declineReason, interpolation: { escapeValue: false } }) : null}
        </Alert>
      ) : row.status === 'ANSWERED' || (row.status === 'CLOSED' && answeredLine) ? (
        <Alert
          level="success"
          role="status"
          title={answeredLine ?? t('consultAnswered', 'Answered')}
          actions={
            <Button variant="secondary" size="sm" onClick={() => onOpenNotes(row)}>
              {t('consultReadNote', 'Read the consult note')}
            </Button>
          }
        >
          {row.status === 'ANSWERED' && can('close') ? t('consultCloseHint', 'Read the note, then close the consult.') : null}
        </Alert>
      ) : row.status === 'WITHDRAWN' ? (
        <Alert level="neutral" role="status" title={[t('consultWithdrawnBy', 'Withdrawn by the requester'), formatClinicalDateTime(row.closed, t, now)].filter(Boolean).join(' · ')} />
      ) : row.status === 'CLOSED' ? (
        <Alert level="neutral" role="status" title={[t('consultClosed', 'Closed'), formatClinicalDateTime(row.closed, t, now)].filter(Boolean).join(' · ')} />
      ) : responder ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {can('answer')
            ? t('consultAnswerHint', 'Write answer opens a visit note for this patient. Saving the note answers and closes the consult.')
            : t('consultAcceptHint', 'Accept tells {{name}} you are on it.', named(row.requesterName || t('consultTheRequesterLower', 'the requester')))}
        </p>
      ) : isOpen(row) ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {can('withdraw')
            ? t('consultWaitingMine', 'Waiting for {{name}}. You can withdraw it while it is open.', named(target))
            : t('consultNotYours', 'This consult was sent to {{name}}. Only they can accept, decline or answer it.', named(target))}
        </p>
      ) : null}
      {can('decline') && !linkable ? (
        <span>
          <Button variant="ghost" onClick={() => openSheet('decline')} disabled={blocked}>
            {t('consultDeclineOpen', 'Decline…')}
          </Button>
        </span>
      ) : null}
      {sheet ? null : errorAlert}
      {row.events.length ? (
        <details className={kitStyles.small}>
          <summary style={{ minHeight: 48, display: 'flex', alignItems: 'center', cursor: 'pointer' }}>{t('consultHistory', 'History')}</summary>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {row.events.map((e, i) => (
              <li key={i}>{[eventWord(e.action, t), e.by, formatClinicalDateTime(e.at, t, now), e.text].filter(Boolean).join(' · ')}</li>
            ))}
          </ul>
        </details>
      ) : null}
      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet === 'decline' ? t('consultDeclineTitle', 'Decline this consult?') : t('consultWithdrawTitle', 'Withdraw this consult?')}
        kicker={row.patientName}
        footer={
          <>
            <LeaveButton saving={Boolean(busy)} onLeave={() => setSheet(null)}>
              {sheet === 'decline' ? t('cancel', 'Cancel') : t('consultKeepIt', 'Keep it')}
            </LeaveButton>
            <Button variant={sheet === 'decline' ? 'primary' : 'danger'} onClick={submitSheet} disabled={Boolean(busy) || !online || (sheet === 'decline' && !identityShown)}>
              {busy ? t('saving', 'Saving…') : sheet === 'decline' ? t('consultDeclineAction', 'Decline') : t('consultWithdrawAction', 'Withdraw')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {sheet === 'decline'
            ? t('consultDeclineHint', '{{name}} sees your reason and can ask someone else.', named(row.requesterName || t('consultTheRequester', 'The requester')))
            : t('consultWithdrawHint', 'It leaves {{name}}’s list. Nothing else changes.', named(target))}
        </p>
        <TextAreaField
          label={sheet === 'decline' ? t('consultReasonRequired', 'Reason (required)') : t('stopReason', 'Reason (optional)')}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setShowReasonError(false);
          }}
          maxLength={CONSULT_REASON_MAX}
          disabled={Boolean(busy)}
          error={sheet === 'decline' && showReasonError ? t('consultReasonNeeded', 'Write why you are declining (at least 3 letters).') : undefined}
          hint={sheet === 'decline' ? t('consultDeclineReasonHint', 'For example: Not my area. Please ask cardiology.') : undefined}
        />
        {!online ? <p className={kitStyles.small}>{t('consultOffline', 'Offline. Connect to accept, decline or answer.')}</p> : null}
        {errorAlert}
      </Sheet>
    </AppShell>
  );
}

function eventWord(action: string, t: (k: string, d: string) => string) {
  switch (action) {
    case 'REQUESTED':
      return t('consultEvRequested', 'Requested');
    case 'ACCEPTED':
      return t('consultEvAccepted', 'Accepted');
    case 'DECLINED':
      return t('consultEvDeclined', 'Declined');
    case 'ANSWERED':
      return t('consultEvAnswered', 'Answered');
    case 'CLOSED':
      return t('consultEvClosed', 'Closed');
    case 'WITHDRAWN':
      return t('consultEvWithdrawn', 'Withdrawn');
    default:
      return action;
  }
}

export function ConsultScreen() {
  const { consultUuid } = useParams();
  return <OneConsult key={consultUuid} consultUuid={consultUuid} />; // BUG-0450: each consult is its own screen
}

function OneConsult({ consultUuid }: { consultUuid?: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const online = useOnline();
  const feature = useConsultFeature({ lists: false });
  const item = useConsult(feature.path, feature.on ? consultUuid : undefined);
  // BUG-0321: each write puts the server's answer into this consult's cache entry, then revalidates every consult read
  const refreshWith = useConsultRefresh();
  const refresh = async (uuid: string, rep?: Awaited<ReturnType<typeof acceptConsult>>) => {
    await refreshWith(feature.path, uuid, rep);
  };
  if (!feature.on) {
    return feature.availability === 'checking' ? (
      <AppShell title={t('consultTitle', 'Consult')} back={{ label: t('backToTasks', 'Back to tasks'), to: '/tasks' }}>
        <SkeletonList rows={3} label={t('consultLoadingOne', 'Loading the consult')} />
      </AppShell>
    ) : (
      <ConsultsNotAvailable title={t('consultTitle', 'Consult')} />
    );
  }
  const saved = consultUuid ? unlinkedAnswer(consultUuid) : undefined;
  const props: Omit<ConsultViewProps, 'patient' | 'patientLoading' | 'patientError' | 'onPatientRetry' | 'allergies'> = {
    item,
    online,
    savedAnswer: saved,
    onAccept: async (row) => {
      await refresh(row.uuid, await acceptConsult(feature.path, row.uuid));
    },
    onDecline: async (row, reason) => {
      await refresh(row.uuid, await declineConsult(feature.path, row.uuid, reason));
    },
    onWriteAnswer: (row) => navigate(answerConsultPath(row)),
    onLinkSaved: async (row, encounter) => {
      const rep = await answerConsult(feature.path, row.uuid, encounter, true);
      forgetUnlinkedAnswer(row.uuid);
      await refresh(row.uuid, rep);
    },
    onClose: async (row) => {
      await refresh(row.uuid, await closeConsult(feature.path, row.uuid));
    },
    onWithdraw: async (row, reason) => {
      await refresh(row.uuid, await withdrawConsult(feature.path, row.uuid, reason));
    },
    onOpenNotes: (row) => {
      rememberPatient({ uuid: row.patientUuid, name: row.patientName });
      navigate(`/patient/${encodeURIComponent(row.patientUuid)}/notes`);
    },
    onDone: () => goUpTo(navigate, '/tasks'),
  };
  const patientUuid = item.data?.patientUuid ?? '';
  // BUG-0280: the framework's usePatient keeps the uuid of its first render; mount the patient part only once the
  // consult names the patient, keyed on it, so the Patient read starts with that uuid. BUG-0320: read with
  // usePatientByUuid: the framework hook also reset its uuid from the URL (none on /consult/...) on every routing event
  return patientUuid ? <ConsultWithPatient key={patientUuid} patientUuid={patientUuid} {...props} /> : <ConsultView {...props} />;
}

function ConsultWithPatient({
  patientUuid,
  ...props
}: Omit<ConsultViewProps, 'patient' | 'patientLoading' | 'patientError' | 'onPatientRetry' | 'allergies'> & { patientUuid: string }) {
  const { patient, isLoading, error } = usePatientByUuid(patientUuid);
  const allergies = useAllergies(patientUuid);
  const { mutate } = useSWRConfig();
  return (
    <ConsultView
      {...props}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading || (!patient && !error)}
      patientError={error ?? undefined}
      onPatientRetry={() => void mutate(['patient', patientUuid])}
      allergies={allergies}
    />
  );
}

export default ConsultInboxScreen;
