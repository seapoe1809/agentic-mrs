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
import { useTranslation } from '../utils/i18n';
import { usePatientByUuid } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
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
import { httpStatus, isSupervisorRefusal } from '../utils/errors';
import { type SupervisorFeature, useSupervisorFeature } from '../components/supervisor.component';
import { SupervisorGate, useSupervisorBlockedText } from '../components/supervisor-picker.component';
import { rememberPatient } from '../resources/patients.resource';
import { keyMentions, useRevalidate, useRevalidatePatient } from '../resources/revalidate';
import { type AllergyItem, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type AllergyClass, allergyHits, normaliseAllergyClasses } from '../utils/allergy-match';
import { type CosignFeature, PendingOrderLines, canDecide, isMySubmission, useCosignFeature, useStatusWord } from '../components/cosign.component';
import { ListBody, PendingRow, cosignPath, editAndCosignPath, editAndResendPath } from './cosign-lists.component';
import {
  PENDING_LIST_LIMIT,
  PENDING_LIST_MAX,
  type PendingList,
  type PendingOrderItem,
  REASON_MAX,
  cosignPendingOrder,
  inboxUrl,
  pendingErrorText,
  returnPendingOrder,
  usePendingList,
  usePendingOrder,
  withdrawPendingOrder,
} from '../resources/pending-order.resource';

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
  const navigate = useNavigate();
  const total = list.data?.total;
  return (
    <AppShell title={t('cosignInbox', 'Awaiting cosign')} back={{ label: t('backToTasks', 'Back to tasks'), to: -1, fallback: '/tasks' }}>
      <Section title={t('cosignAwaitingYours', 'Awaiting your cosign')} meta={total !== undefined ? String(total) : undefined}>
        <ListBody
          list={list}
          loadingLabel={t('cosignLoading', 'Loading orders to cosign')}
          failedText={t('cosignInboxFailed', "Orders to cosign didn't load. Try again.")}
          empty={<EmptyLine>{t('cosignInboxEmpty', 'No orders are waiting for your cosign.')}</EmptyLine>}
          render={(rows) => (
            <>
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('cosignInboxHint', 'Oldest first. None of these is active yet: nothing goes to the lab or pharmacy until you cosign.')}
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
            {t('cosignAdminNote', "As an admin you can also cosign orders sent to another doctor: open the patient's Orders, Awaiting cosign.")}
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

type ActionError = { kind: 'refused' | 'forbidden' | 'gone' | 'failed'; detail?: string };

function errorOf(e: unknown): ActionError {
  const s = httpStatus(e);
  if (s === 400) {
    return { kind: 'refused', detail: pendingErrorText(e) };
  }
  if (s === 403) {
    return { kind: 'forbidden' };
  }
  if (s === 404) {
    return { kind: 'gone' };
  }
  return { kind: 'failed' };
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
  /** The Cosign tap (as sent). Resolves with alreadyCosigned. */
  onCosign: (row: PendingOrderItem) => Promise<{ alreadyCosigned: boolean; count: number }>;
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
}: PendingOrderViewProps) {
  const { t } = useTranslation();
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
  const title = t('cosignOrderTitle', 'Order for cosign');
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
  const status = statusWord(row.status);
  const allergyList = allergies?.data ?? [];
  // safety first: a medicine on the list that matches a recorded allergy is said before the order lines
  const hits = row.lines.filter((l) => l.kind === 'drug').map((l) => ({ line: l, hits: allergyHits([l.name], allergyList, allergyClasses) })).filter((x) => x.hits.length);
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
  const noteLevel = !online || patientFailed || supervisorNote ? 'warning' : 'info';
  const blocked = Boolean(busy) || !online || !identityShown;

  const run = async (kind: 'cosign' | 'return' | 'withdraw', fn: () => Promise<void>) => {
    if (inFlight.current || finished.current) {
      return;
    }
    inFlight.current = true;
    setBusy(kind);
    setError(null);
    try {
      await fn();
      finished.current = true;
    } catch (e) {
      setError(errorOf(e));
      if (isSupervisorRefusal(e)) {
        supervisor?.retry(); // TASK-0071: the saved doctor may no longer be eligible
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };
  const cosign = () =>
    run('cosign', async () => {
      const res = await onCosign(row);
      showToast(
        res.alreadyCosigned
          ? t('cosignAlready', 'Already cosigned. Nothing new was placed.')
          : t('cosignDoneN', '{{count}} orders cosigned. They are active now, under your name.', { defaultValue_one: '{{count}} order cosigned. It is active now, under your name.', count: res.count }),
        res.alreadyCosigned ? 'info' : 'success',
      );
      onDone();
    });
  const submitSheet = () => {
    if (sheet === 'return' && reason.trim().length < 3) {
      setShowReasonError(true);
      return;
    }
    const r = reason;
    void run(sheet === 'return' ? 'return' : 'withdraw', async () => {
      if (sheet === 'return') {
        await onReturn(row, r);
        showToast(t('cosignReturnedToast', 'Returned to {{name}} with your reason.', named(row.submitterName)));
      } else {
        await onWithdraw(row, r);
        showToast(t('cosignWithdrawnToast', 'Withdrawn. The orders were not placed.'), 'info');
      }
      setSheet(null);
      onDone();
    });
  };

  const errorAlert = error ? (
    <Alert
      level="critical"
      role="alert"
      title={
        error.kind === 'refused'
          ? error.detail
            ? t('cosignRefusedDetail', 'Not done. The server said: {{detail}}', { detail: error.detail, interpolation: { escapeValue: false } })
            : t('cosignRefused', 'Not done. The server refused it. Reload the order and check it.')
          : error.kind === 'forbidden'
            ? t('cosignForbidden', "You can't do this for this order. Only the doctor it was sent to (or an admin) can cosign or return it, and only the sender can withdraw it.")
            : error.kind === 'gone'
              ? t('cosignGone', 'This request is no longer there. It may have been withdrawn.')
              : t('cosignFailed', 'Not done. The server did not respond. Try again: a second try does not place the orders twice.')
      }
    />
  ) : null;

  const actionBar =
    row.status === 'PENDING' && decide ? (
      <BottomActionBar note={offline ?? supervisorNote} noteLevel={noteLevel}>
        <Button variant="secondary" onClick={() => onEditAndCosign(row)} disabled={blocked || Boolean(supervisorNote)}>
          {t('cosignEdit', 'Edit and cosign')}
        </Button>
        <Button variant="primary" onClick={() => void cosign()} disabled={blocked || !row.lines.length || Boolean(supervisorNote)}>
          {busy === 'cosign' ? t('cosigning', 'Cosigning…') : t('cosignAction', 'Cosign')}
        </Button>
      </BottomActionBar>
    ) : row.status === 'PENDING' && mine ? (
      <BottomActionBar note={!online ? t('cosignOfflineWithdraw', 'Offline. Connect to withdraw.') : undefined} noteLevel="warning">
        <Button
          variant="danger"
          onClick={() => {
            setReason('');
            setShowReasonError(false);
            setSheet('withdraw');
          }}
          disabled={Boolean(busy) || !online}
        >
          {t('cosignWithdraw', 'Withdraw')}
        </Button>
      </BottomActionBar>
    ) : row.status === 'RETURNED' && mine && feature.canSubmit ? (
      <BottomActionBar>
        <Button variant="primary" onClick={() => onEditAndResend(row)}>
          {t('cosignEditResend', 'Edit and resend')}
        </Button>
      </BottomActionBar>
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
          {allergyList.length ? (
            <AlertBadge level={allergyList.some((a) => a.severity === 'severe' || a.highCriticality) ? 'critical' : 'warning'}>
              {t('allergiesShort', 'Allergies: {{list}}', { list: allergyList.map((a) => a.allergen).join(', '), interpolation: { escapeValue: false } })}
            </AlertBadge>
          ) : null}
        </PatientHeader>
      ) : null}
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
      <Card className={kitStyles.stack}>
        <span>
          <AlertBadge level={status.level}>{status.text}</AlertBadge>
        </span>
        <dl className={kitStyles.small} style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px' }}>
          <dt>{t('cosignSentBy', 'Sent by')}</dt>
          <dd style={{ margin: 0 }}>{[row.submitterName, sent].filter(Boolean).join(' · ') || '—'}</dd>
          <dt>{t('cosignSentTo', 'Cosigner')}</dt>
          <dd style={{ margin: 0 }}>{row.cosignerName ?? '—'}</dd>
          {row.locationName ? (
            <>
              <dt>{t('location', 'Location')}</dt>
              <dd style={{ margin: 0 }}>{row.locationName}</dd>
            </>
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
          {mine ? <p style={{ margin: '6px 0 0' }}>{t('cosignReturnedNext', 'Nothing was ordered. Tap Edit and resend to change it and send it again.')}</p> : null}
        </Alert>
      ) : row.status === 'COSIGNED' ? (
        <Alert
          level="success"
          role="status"
          title={t('cosignCosignedBy', 'Cosigned by {{name}}', named(row.decidedByName ?? row.cosignerName)) + (decided ? ` · ${decided}` : '')}
        >
          {row.edited ? t('cosignEditedNote', 'The cosigner changed the orders before cosigning. The lines below are what was ordered.') : t('cosignActiveNow', 'The orders are active now.')}
        </Alert>
      ) : row.status === 'WITHDRAWN' ? (
        <Alert level="neutral" role="status" title={t('cosignWithdrawnBy', 'Withdrawn by the sender') + (decided ? ` · ${decided}` : '')} />
      ) : (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('cosignNotActive', 'Not active yet. Nothing goes to the lab or pharmacy until it is cosigned.')}
        </p>
      )}
      <PendingOrderLines lines={row.lines} />
      {supervisor && decide && row.status === 'PENDING' ? <SupervisorGate feature={supervisor} online={online} /> : null}
      {decide && row.status === 'PENDING' ? (
        <span>
          <Button
            variant="ghost"
            onClick={() => {
              setReason('');
              setShowReasonError(false);
              setSheet('return');
            }}
            disabled={blocked}
          >
            {t('cosignReturnTo', 'Return to {{name}}…', named(row.submitterName || t('cosignSender', 'the sender')))}
          </Button>
        </span>
      ) : null}
      {row.status === 'PENDING' && !decide && !mine ? (
        <p className={kitStyles.small}>{t('cosignNotYours', 'This order was sent to {{name}}. Only they (or an admin) can cosign or return it.', named(row.cosignerName ?? t('cosignAnotherDoctor', 'another doctor')))}</p>
      ) : null}
      {sheet ? null : errorAlert}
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
        onClose={() => (busy ? undefined : setSheet(null))}
        title={sheet === 'return' ? t('cosignReturnTitle', 'Return this order?') : t('cosignWithdrawTitle', 'Withdraw this order?')}
        kicker={row.patientName}
        footer={
          <>
            <Button onClick={() => setSheet(null)} disabled={Boolean(busy)}>
              {sheet === 'return' ? t('cancel', 'Cancel') : t('cosignKeepWaiting', 'Keep it')}
            </Button>
            <Button variant={sheet === 'return' ? 'primary' : 'danger'} onClick={submitSheet} disabled={Boolean(busy) || !online || (sheet === 'return' && !identityShown)}>
              {busy ? t('saving', 'Saving…') : sheet === 'return' ? t('cosignReturnAction', 'Return') : t('cosignWithdraw', 'Withdraw')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {sheet === 'return'
            ? t('cosignReturnHint', 'Nothing is ordered. {{name}} sees your reason and can change the order and send it again.', named(row.submitterName || t('cosignSender', 'the sender')))
            : t('cosignWithdrawHint', 'Nothing is ordered, and it leaves {{name}}’s list.', named(row.cosignerName ?? t('cosignTheCosigner', 'the cosigner')))}
        </p>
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
          hint={sheet === 'return' ? t('cosignReturnReasonHint', 'For example: Dose too high for the weight.') : undefined}
        />
        {!online ? <p className={kitStyles.small}>{t('cosignOffline', 'Offline. Connect to cosign or return.')}</p> : null}
        {errorAlert}
      </Sheet>
    </AppShell>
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
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const navigate = useNavigate();
  const online = useOnline();
  const feature = useCosignFeature();
  // TASK-0071: a mid-level cosigner's supervising doctor
  const supervisor = useSupervisorFeature();
  const on = feature.canCosign || feature.canSubmit;
  const item = usePendingOrder(feature.path, on ? pendingUuid : undefined);
  const patientUuid = item.data?.patientUuid ?? '';
  const allergyClasses = useMemo(() => normaliseAllergyClasses(config.allergyClasses), [config.allergyClasses]);
  const revalidate = useRevalidate();
  const revalidatePatient = useRevalidatePatient();
  const refresh = async (p: string) => {
    await revalidate((key) => keyMentions(key, '/pendingorder'));
    if (p) {
      await revalidatePatient(p);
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
    onCosign: async (row) => {
      // ONE POST from the Cosign tap; repeating it is safe (the server answers alreadyCosigned)
      const res = await cosignPendingOrder(feature.path, row.uuid);
      await refresh(row.patientUuid);
      return { alreadyCosigned: Boolean(res?.alreadyCosigned), count: res?.orders?.length || row.lines.length };
    },
    onReturn: async (row, reason) => {
      await returnPendingOrder(feature.path, row.uuid, reason);
      await refresh(row.patientUuid);
    },
    onWithdraw: async (row, reason) => {
      await withdrawPendingOrder(feature.path, row.uuid, reason);
      await refresh(row.patientUuid);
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
