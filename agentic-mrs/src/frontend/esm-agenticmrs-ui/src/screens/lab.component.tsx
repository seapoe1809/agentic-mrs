/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { RowWaitBadge, RowWaitNotice } from '../components/row-wait.component';
import { type RowWait, useEnded } from '../resources/list-currency';
import { useNone } from '../hooks/useNone';
import { rowInList, useRowFromUrl } from '../hooks/useRowFromUrl';
import { LeaveButton } from '../components/leave-button.component';
import { type Say, useSheetSave } from '../hooks/useSheetSave';
import { renewAfter } from '../utils/client-uuid';
import { useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ListCapNotice } from '../components/paging-notes.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChipFilter, ChoiceList, Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { useShowButton } from '../shell/buttons';
import type { PagedResult } from '../resources/paging';
import { ALLERGIES_STAY, keyMentions, useRevalidate } from '../resources/revalidate';
import {
  type CriticalEntry,
  type CriticalNotificationConfig,
  type CriticalNotificationInput,
  type LabField,
  type LabFieldProblem,
  type LabRequest,
  type LabStatus,
  type LabTestDefinition,
  type LabValues,
  type NoticesResult,
  LabStatusNotSaved,
  criticalEntries,
  labEntryProblems,
  labRequestMatches,
  sexAge,
  isLegacyCriticalNote,
  noticesForOrder,
  normaliseCriticalNotification,
  recordCriticalNotification,
  saveLabResults,
  setLabStatus,
  useCriticalNotifications,
  useLabTestDefinition,
  useLabWorklist,
} from '../resources/lab-worklist.resource';
import { LabCriticalStep, NoticeLines } from './lab-critical-step.component';
import { useAppAccess } from '../shell/app-access';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import { formatClinicalDateTime } from '../utils/format';
import { entryFlagLevel, interpretLabValue } from '../resources/lab-flags';
import { LabTrendPanel, TrendFlagButton } from '../components/lab-trend.component';
import editStyles from '../patient-summary/summary-edit.scss';
import { type OrderAckFeature, OrderAckControl, useOrderAckFeature } from '../components/order-ack.component';
import { usePendingSet } from '../resources/order-ack.resource';

/**
 * TASK-0066: Acknowledge on lab requests (lab scope = "request / specimen received"; separate from Start test). Rows get
 * the button from the lab pending list (one request); the request sheet reads who acknowledged it.
 */
export interface LabAck {
  feature: OrderAckFeature;
  /** Order uuids nobody has acknowledged in the lab scope yet (undefined = not known yet). */
  pending?: Set<string>;
}
const ackable = (status: LabStatus) => status === 'todo' || status === 'inProgress';

type Def = { data?: LabTestDefinition; error?: Error; isLoading: boolean; retry: () => void };

const range = (low?: number, high?: number) =>
  low !== undefined && high !== undefined ? `${low}–${high}` : low !== undefined ? `≥ ${low}` : high !== undefined ? `≤ ${high}` : '';

// ---------------- results entry ----------------

/** The value after typing pauses (flags while typing must not flicker on every key). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function ResultsSheet({
  request,
  onClose,
  online,
  useDefinition,
  onSave,
  onMarkDone,
  saveNote,
  before,
  blocked,
  onSaved,
}: {
  /** TASK-0042 #2 (additive): called after the results are saved and the request is done (before the sheet closes). */
  onSaved?: (req: LabRequest, def: LabTestDefinition, values: LabValues) => void;
  /** TASK-0030: other words under the fields (a typed result without an order is not "marked done"). */
  saveNote?: string;
  /** TASK-0034: extra fields above the results (the report date of an outside result). */
  before?: React.ReactNode;
  /** TASK-0034: Save is refused while the extra fields are wrong (their own message is shown with them). */
  blocked?: boolean;
  request: LabRequest | null;
  onClose: () => void;
  online: boolean;
  useDefinition: (conceptUuid: string | undefined, patientUuid: string | undefined) => Def;
  onSave: (req: LabRequest, def: LabTestDefinition, values: LabValues) => Promise<void>;
  onMarkDone: (req: LabRequest, say?: Say) => Promise<void>;
}) {
  const { t } = useTranslation();
  const def = useDefinition(request?.conceptUuid, request?.patientUuid);
  const [values, setValues] = useState<LabValues>({});
  const [touched, setTouched] = useState(false);
  const [statusPending, setStatusPending] = useState(false);
  const requestNow = useRef(request);
  requestNow.current = request;
  const { run: runSave, saving, error, setError } = useSheetSave(
    request ? { key: request.uuid, patientUuid: request.patientUuid, patientName: request.patientName } : undefined,
    online,
    request ? rowInList('/lab', request.uuid) : '/lab',
    onClose,
    (e) => {
      if (e instanceof LabStatusNotSaved) {
        setStatusPending(true);
        return true;
      }
      return false;
    },
  );
  const [trendOf, setTrendOf] = useState<string | null>(null);
  const settled = useDebounced(values);

  useEffect(() => {
    if (request) {
      setTrendOf(null);
      setValues({});
      setTouched(false);
      setError(null);
      setStatusPending(false);
    }
  }, [request]);

  const check = def.data ? labEntryProblems(def.data, values) : { problems: {}, empty: true };
  // TASK-0027: entry problems (incl. "can't be right" = outside absolute) show once typing pauses, not only on Save
  const settledCheck = def.data ? labEntryProblems(def.data, settled) : { problems: {}, empty: true };
  const words = (f: LabField, p: LabFieldProblem | undefined) =>
    p === 'notNumber'
      ? t('labNotNumber', 'Enter a number, like 7.2.')
      : p === 'notWhole'
        ? t('labNotWhole', 'Enter a whole number.')
        : p
          ? t('labOutsideAbsolute', 'Check the value. The system accepts {{range}} {{units}}.', {
              range: range(f.absolute.low, f.absolute.high),
              units: f.units ?? '',
              interpolation: { escapeValue: false },
            }).trim()
          : undefined;

  const run = (what: string, write: (say: Say) => Promise<void>) => {
    if (!request) {
      return;
    }
    const mine = request;
    const test = def.data;
    const criticals = test ? criticalEntries(test, values).length : 0;
    const tellNow = t('labCriticalSavedToast', 'Results saved. Critical value: tell {{who}} now.', {
      who: mine.orderer || t('theOrderingClinician', 'the ordering clinician'),
      interpolation: { escapeValue: false },
    });
    class CriticalToTell extends Error {}
    runSave(
      `${what}: ${mine.test}`,
      async (say) => {
        await write(say);
        if (test && requestNow.current?.uuid === mine.uuid) {
          onSaved?.(mine, test, values);
        } else if (criticals) {
          throw new CriticalToTell(); // BUG-0450: the user has gone on: this must stay on screen, not in a toast
        }
      },
      {
        typed: test ? test.fields.map((x) => (values[x.uuid]?.trim() ? `${x.name}: ${values[x.uuid]}` : '')).filter(Boolean).join('\n') : undefined,
        tell: (e) =>
          e instanceof CriticalToTell
            ? { state: 'partly', detail: tellNow }
            : e instanceof LabStatusNotSaved
              ? { state: 'partly', detail: criticals ? tellNow : t('leftLabStatus', 'The results are saved. The request is not marked done yet: open it in Laboratory and tap Mark done.') }
              : undefined,
      },
    );
  };
  const save = () => {
    setTouched(true);
    if (!request || !def.data || saving || !online || blocked || check.empty || Object.keys(check.problems).length) {
      return;
    }
    run(t('labSaveResultsWhat', 'Results'), () => onSave(request, def.data!, values));
  };
  const markDone = () => request && !saving && online && run(t('labMarkDoneWhat', 'Mark done'), (say) => onMarkDone(request, say));

  /**
   * TASK-0027 item 1: the flag for the typed value from the server's ranges (impossible → critical → abnormal →
   * normal). Tap it for the test's trend. Nothing is shown for an empty, unfinished or impossible value.
   */
  const entryFlag = (f: LabField, problem: LabFieldProblem | undefined) => {
    const raw = (settled[f.uuid] ?? '').trim();
    if (!raw || problem || (values[f.uuid] ?? '').trim() !== raw || !/^-?\d+(\.\d+)?$/.test(raw)) {
      return null;
    }
    const flag = interpretLabValue(Number(raw), f);
    if (flag === 'impossible-low' || flag === 'impossible-high') {
      return null;
    }
    const open = trendOf === f.uuid;
    return (
      <div style={{ display: 'grid', gap: 8 }}>
        <div aria-live="polite" data-testid={`flag-${f.uuid}`}>
          <TrendFlagButton
            level={entryFlagLevel(flag)}
            noRange={flag === 'no-range'}
            name={f.name}
            expanded={open}
            onClick={() => setTrendOf(open ? null : f.uuid)}
          />
        </div>
        {open && request ? <LabTrendPanel patientUuid={request.patientUuid} conceptUuid={f.uuid} name={f.name} /> : null}
      </div>
    );
  };

  let body: React.ReactNode;
  if (def.error) {
    body = <SectionError message={t('labTestFailed', "The test's fields didn't load. Try again.")} onRetry={def.retry} error={def.error} />;
  } else if (!def.data) {
    body = <SkeletonList rows={3} label={t('loadingLabTest', 'Loading test fields')} />;
  } else if (!def.data.fields.length) {
    body = (
      <Alert level="warning" role="status" title={t('labNoFields', "This test has no result fields set up, so it can't be entered on the phone.")}>
        {t('labNoFieldsNext', 'Enter it in the full laboratory app, or ask your clinic admin to set up the test.')}
      </Alert>
    );
  } else {
    body = def.data.fields.map((f) => {
      const p = touched ? check.problems[f.uuid] : (settledCheck.problems as Record<string, LabFieldProblem>)[f.uuid];
      const normal = range(f.normal.low, f.normal.high);
      if (f.kind === 'coded') {
        return (
          <fieldset key={f.uuid} className={editStyles.group}>
            <legend>{f.name}</legend>
            <ChoiceList<string>
              label={f.name}
              value={values[f.uuid] || undefined}
              onChange={(k) => setValues((v) => ({ ...v, [f.uuid]: v[f.uuid] === k ? '' : k }))}
              options={f.answers.map((a) => ({ key: a.uuid, label: a.display }))}
            />
          </fieldset>
        );
      }
      // TASK-0036 (ui-tester TASK-0034 S4): "No reference range" is said once: as the hint before a value is typed,
      // then only as the badge next to Trend (the pattern used elsewhere)
      const flagEl = f.kind === 'numeric' && request ? entryFlag(f, p) : null;
      return (
        <Field
          key={f.uuid}
          label={f.name}
          inputMode={f.kind === 'numeric' ? 'decimal' : undefined}
          autoComplete="off"
          unit={f.kind === 'numeric' ? f.units : undefined}
          value={values[f.uuid] ?? ''}
          onChange={(e) => setValues((v) => ({ ...v, [f.uuid]: e.target.value }))}
          hint={
            normal
              ? t('labNormalRange', 'Normal {{range}} {{units}}', { range: normal, units: f.units ?? '', interpolation: { escapeValue: false } }).trim()
              : f.kind === 'numeric' && !flagEl
                ? t('noReferenceRange', 'No reference range')
                : undefined
          }
          error={words(f, p)}
          disabled={saving || statusPending}
          below={flagEl ?? undefined}
        />
      );
    });
  }

  return (
    <Sheet
      open={Boolean(request)}
      onClose={onClose}
      title={t('labResultsFor', 'Results: {{test}}', { test: request?.test ?? '', interpolation: { escapeValue: false } })}
      kicker={request ? [request.patientName, request.patientId].filter(Boolean).join(' · ') : undefined}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          {statusPending ? (
            <Button variant="primary" onClick={markDone} disabled={saving || !online}>
              {saving ? t('saving', 'Saving…') : t('labMarkDone', 'Mark done')}
            </Button>
          ) : (
            <Button variant="primary" onClick={save} disabled={saving || !online || !def.data?.fields.length}>
              {saving ? t('saving', 'Saving…') : t('labSaveResults', 'Save results')}
            </Button>
          )}
        </>
      }
    >
      <div className={editStyles.form}>
        {before}
        {body}
        {def.data?.fields.length ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {saveNote ?? t('labSaveNote', 'Results are saved as final and the request is marked done. Leave a field empty if it was not done.')}
          </p>
        ) : null}
        {touched && check.empty && def.data?.fields.length ? (
          <span className={editStyles.error}>{t('labEnterOne', 'Enter at least one result.')}</span>
        ) : null}
        {statusPending ? (
          <Alert level="warning" role="alert" title={t('labStatusPending', 'Results saved. The request is not marked done yet. Tap Mark done.')} />
        ) : null}
        {!online ? <OfflineNote text={t('offlineLab', 'Offline. Connect to update lab requests.')} /> : null}
        <SaveErrorAlert
          error={error}
          forbidden={t('noLabAccess', "You don't have access to update lab requests. Ask your clinic admin if you need it.")}
          failed={t('labNotSaved', 'Results not saved. Your entries are kept. Try again.')}
        />
      </div>
    </Sheet>
  );
}

// ---------------- request sheet ----------------

function RequestSheet({
  request,
  wait,
  onRetry,
  onClose,
  online,
  can,
  onStart,
  onDecline,
  onEnterResults,
  onRecordAgain,
  canOpenPatient = true,
  notification = null,
  useNotices = noNotices,
  now,
  ack,
}: {
  ack?: LabAck;
  /** TASK-0046: who was told about a critical value (obs groups on this order). */
  notification?: CriticalNotificationConfig | null;
  useNotices?: (patientUuid: string | undefined) => NoticesResult;
  now?: Date;
  request: LabRequest | null;
  /** BUG-0478: a save on this request is confirmed and the list is still the old one: no buttons. */
  wait?: RowWait;
  onRetry: () => void;
  onClose: () => void;
  online: boolean;
  can: { start: boolean; decline: boolean; enterResults: boolean };
  /** TASK-0042 #14: false in the lab-only phone mode (the summary is not one of its screens). */
  canOpenPatient?: boolean;
  onStart: (r: LabRequest, say?: Say) => Promise<void>;
  onDecline: (r: LabRequest, reason: string, say?: Say) => Promise<void>;
  onEnterResults: (r: LabRequest) => void;
  /** BUG-0064: record one more person told about a critical value (opens the critical step). Absent = no button. */
  onRecordAgain?: (r: LabRequest) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const statusWord = useLabStatusWord();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const { run: runSave, saving, error, setError } = useSheetSave(request ? { key: request.uuid, patientUuid: request.patientUuid, patientName: request.patientName } : undefined, online, request ? rowInList('/lab', request.uuid) : '/lab', onClose);
  // TASK-0046: only a done request can carry a critical-value notification
  const notices = useNotices(request?.status === 'done' ? request.patientUuid : undefined);
  const told = noticesForOrder(notices.data, request?.uuid);
  useEffect(() => {
    setDeclining(false);
    setReason('');
    setTouched(false);
    setError(null);
  }, [request]);

  const run = (what: string, write: (say: Say) => Promise<void>, typed?: string) => runSave(`${what}: ${request?.test ?? ''}`, write, { typed });

  const r = request;
  // BUG-0064: a Done request with a critical value told (stored or an old note) can record another person told
  const canTellAgain = Boolean(
    r && onRecordAgain && notification && can.enterResults && r.status === 'done' && (told.length || isLegacyCriticalNote(r.fulfillerComment)),
  );
  let footer: React.ReactNode = null;
  if (r && wait) {
    footer = null;
  } else if (r && declining) {
    footer = (
      <>
        <LeaveButton saving={saving} onLeave={onClose} onClick={() => setDeclining(false)}>
          {t('back', 'Back')}
        </LeaveButton>
        <Button
          variant="danger"
          disabled={saving || !online}
          onClick={() => {
            setTouched(true);
            if (reason.trim()) {
              run(t('labDeclineConfirm', 'Decline request'), (say) => onDecline(r, reason, say), reason);
            }
          }}
        >
          {saving ? t('saving', 'Saving…') : t('labDeclineConfirm', 'Decline request')}
        </Button>
      </>
    );
  } else if (r?.status === 'todo' && (can.start || can.enterResults)) {
    // TASK-0042 #6: Enter results straight from To do (row → Enter results → Save = 3 taps). Start stays for "sample
    // taken, result later". Decline moved to the sheet body (less frequent; two footer buttons fit 360 px at 200 %).
    footer = (
      <>
        {can.start ? (
          <Button variant={can.enterResults ? undefined : 'primary'} onClick={() => run(t('labStart', 'Start test'), (say) => onStart(r, say))} disabled={saving || !online}>
            {saving ? t('saving', 'Saving…') : t('labStart', 'Start test')}
          </Button>
        ) : null}
        {can.enterResults ? (
          <Button variant="primary" onClick={() => onEnterResults(r)} disabled={saving || !online}>
            {t('labEnterResults', 'Enter results')}
          </Button>
        ) : null}
      </>
    );
  } else if (r?.status === 'inProgress' && can.enterResults) {
    footer = (
      <Button variant="primary" onClick={() => onEnterResults(r)} disabled={!online}>
        {t('labEnterResults', 'Enter results')}
      </Button>
    );
  } else if (r?.status === 'done') {
    footer = (
      <Button variant="moss" onClick={() => navigate(`/patient/${encodeURIComponent(r.patientUuid)}/results`)}>
        {t('labOpenResults', "Open patient's results")}
      </Button>
    );
  }

  const row = (label: string, value?: React.ReactNode) =>
    value ? (
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        <dt>{label}</dt>
        <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>{value}</dd>
      </div>
    ) : null;

  return (
    <Sheet
      open={Boolean(r)}
      onClose={onClose}
      title={r?.test ?? ''}
      kicker={r ? [r.patientName, r.patientId].filter(Boolean).join(' · ') : undefined}
      footer={footer}
    >
      {r ? (
        <div className={editStyles.form}>
          {wait ? <RowWaitNotice wait={wait} onRetry={onRetry} /> : null}
          <dl className={kitStyles.small} style={{ display: 'grid', gap: 6, margin: 0 }}>
            {row(t('labStatus', 'Status'), statusWord(r.status))}
            {row(t('labOrdered', 'Ordered'), formatClinicalDateTime(r.ordered, t))}
            {row(t('labOrderedBy', 'Ordered by'), r.orderer)}
            {row(t('labUrgency', 'Urgency'), r.urgency === 'STAT' ? t('stat', 'STAT') : r.urgency ? t('routine', 'Routine') : undefined)}
            {row(t('labOrderNumber', 'Order number'), r.number)}
            {row(t('labInstructions', 'Instructions'), r.instructions)}
            {row(t('labDeclineReason', 'Reason declined'), r.status === 'declined' ? r.fulfillerComment : undefined)}
            {/* TASK-0046: who was told / when / how / read back (obs groups); an old record in the order's comment stays readable */}
            {row(t('labCriticalToldRow', 'Critical value told'), told.length ? <NoticeLines notices={told} cfg={notification} now={now} /> : undefined)}
            {row(
              t('labCriticalToldOldRow', 'Critical value told (earlier note)'),
              r.status === 'done' && isLegacyCriticalNote(r.fulfillerComment) ? r.fulfillerComment : undefined,
            )}
            {row(t('labNoteRow', 'Lab note'), r.status === 'done' && !isLegacyCriticalNote(r.fulfillerComment) ? r.fulfillerComment : undefined)}
          </dl>
          {ack && ackable(r.status) ? (
            <OrderAckControl feature={ack.feature} orderUuid={r.uuid} name={r.test} scope="lab" online={online} mode="lines" now={now} patient={{ uuid: r.patientUuid, name: r.patientName }} />
          ) : null}
          {notices.error ? (
            <SectionError message={t('labToldFailed', "Couldn't check who was told about a critical value. Try again.")} onRetry={notices.retry} error={notices.error} />
          ) : null}
          {canOpenPatient || canTellAgain || (r.status === 'todo' && can.decline && !declining) ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {canTellAgain ? (
                <Button onClick={() => onRecordAgain?.(r)}>{t('labCriticalToldAgain', 'I told someone else')}</Button>
              ) : null}
              {/* BUG-0058: default (md) size = 48 px; ghost keeps Decline secondary to the footer actions */}
              {canOpenPatient ? (
                <Button variant="ghost" onClick={() => navigate(`/patient/${encodeURIComponent(r.patientUuid)}/summary`)}>
                  {t('labOpenPatient', 'Open patient')}
                </Button>
              ) : null}
              {!wait && r.status === 'todo' && can.decline && !declining ? (
                <Button variant="ghost" onClick={() => setDeclining(true)} disabled={saving}>
                  {t('labDecline', 'Decline')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {declining && !wait ? (
            <Field
              label={t('labDeclineWhy', 'Why is it declined?')}
              autoComplete="off"
              maxLength={1024}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              error={touched && !reason.trim() ? t('labDeclineNeedReason', 'Enter the reason, for example "Sample haemolysed".') : undefined}
              disabled={saving}
            />
          ) : null}
          {!online ? <OfflineNote text={t('offlineLab', 'Offline. Connect to update lab requests.')} /> : null}
          <SaveErrorAlert
            error={error}
            forbidden={t('noLabAccess', "You don't have access to update lab requests. Ask your clinic admin if you need it.")}
            failed={t('labStatusNotSaved', 'Not saved. Try again.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

const noNotices = (): NoticesResult => ({ data: [], isLoading: false, retry: () => undefined });

export function useLabStatusWord() {
  const { t } = useTranslation();
  return (s: LabStatus) =>
    ({
      todo: t('labTodo', 'To do'),
      inProgress: t('labInProgress', 'In progress'),
      done: t('labDone', 'Done'),
      declined: t('labDeclined', 'Declined'),
    })[s];
}

// ---------------- screen ----------------

export interface LabViewProps {
  worklist: PagedResult<Array<LabRequest>>;
  days: number;
  online: boolean;
  can: { start: boolean; decline: boolean; enterResults: boolean };
  useDefinition: (conceptUuid: string | undefined, patientUuid: string | undefined) => Def;
  onStart: (r: LabRequest, say?: Say) => Promise<void>;
  onDecline: (r: LabRequest, reason: string, say?: Say) => Promise<void>;
  onSaveResults: (r: LabRequest, def: LabTestDefinition, values: LabValues) => Promise<void>;
  onMarkDone: (r: LabRequest, say?: Say) => Promise<void>;
  now?: Date;
  /** TASK-0042 #2 / TASK-0046: record who was told about a critical value (one obs-group write). */
  onRecordCritical?: (r: LabRequest, input: CriticalNotificationInput, say?: Say) => Promise<void>;
  /** TASK-0042 #2: open Messages about this patient. */
  onMessage?: (r: LabRequest) => void;
  /** TASK-0046: served config `criticalNotification` (normalised); null = recording is not set up. */
  notification?: CriticalNotificationConfig | null;
  /** TASK-0046: this patient's stored notifications (request sheet + critical step). */
  useNotices?: (patientUuid: string | undefined) => NoticesResult;
  canOpenPatient?: boolean;
  /** TASK-0042 #13: "Show older (N days)"; absent = no button (already the longer window). */
  onShowOlder?: () => void;
  olderDays?: number;
  /** TASK-0066: Acknowledge (lab scope); absent = feature off. */
  ack?: LabAck;
}

/** TASK-0042 #13: the search box appears when the list is longer than this. */
export const LAB_SEARCH_FROM = 10;
/** TASK-0042 #13: "Show older" window (days). */
export const LAB_OLDER_DAYS = 30;

/**
 * Laboratory worklist (TASK-0026 P4; desktop "Laboratory"). Test requests from the last N days by status: To do →
 * Start test (or Decline with a reason) → In progress → Enter results → Done. STAT first, then oldest first.
 * One write per confirm tap; saving results is the desktop's two calls (results, then status) on one tap.
 */
export function LabView({
  worklist,
  days,
  online,
  can,
  useDefinition,
  onStart,
  onDecline,
  onSaveResults,
  onMarkDone,
  now,
  onRecordCritical,
  onMessage,
  notification = null,
  useNotices = noNotices,
  canOpenPatient = true,
  onShowOlder,
  olderDays,
  ack,
}: LabViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const statusWord = useLabStatusWord();
  const [tab, setTab] = useState<LabStatus>('todo');
  const [open, setOpen] = useState<LabRequest | null>(null);
  const [entering, setEntering] = useState<LabRequest | null>(null);
  const [critical, setCritical] = useState<{ request: LabRequest; criticals: Array<CriticalEntry>; again?: boolean } | null>(null);
  const [query, setQuery] = useState('');
  const linked = useRowFromUrl(worklist.data, (r) => r.uuid, (r) => r.status, (r) => {
    setTab(r.status);
    setOpen(r);
  });
  const all = worklist.data ?? [];
  const ended = useEnded(worklist.readAt); // BUG-0478
  // TASK-0042 #13: search by patient name, ID or order number once the list is long; the chip counts follow the search
  const searchable = all.length > LAB_SEARCH_FROM;
  const q = searchable ? query.trim() : '';
  const rows = q ? all.filter((r) => labRequestMatches(r, q)) : all;
  const count = (s: LabStatus) => rows.filter((r) => r.status === s).length;
  const shown = rows.filter((r) => r.status === tab);

  let body: React.ReactNode;
  if (worklist.error) {
    body = <SectionError blocking message={t('labFailed', "Lab requests didn't load. Try again.")} onRetry={worklist.retry} error={worklist.error} />;
  } else if (!worklist.data) {
    body = <SkeletonList rows={5} label={t('loadingLab', 'Loading lab requests')} />;
  } else if (!shown.length && q) {
    body = (
      <EmptyLine
        action={
          <Button variant="moss" onClick={() => setQuery('')}>
            {t('clearSearch', 'Clear search')}
          </Button>
        }
      >
        {t('labNoMatch', 'No {{status}} requests match “{{query}}”.', {
          status: statusWord(tab).toLowerCase(),
          query: q,
          interpolation: { escapeValue: false },
        })}
      </EmptyLine>
    );
  } else if (!shown.length) {
    body = (
      <EmptyLine>
        {tab === 'todo'
          ? t('labEmptyTodo', 'No test requests waiting from the last {{count}} days.', { defaultValue_one: 'No test requests waiting from the last {{count}} day.', count: days })
          : tab === 'inProgress'
            ? t('labEmptyInProgress', 'No tests in progress.')
            : tab === 'done'
              ? t('labEmptyDone', 'No completed tests in the last {{count}} days.', { defaultValue_one: 'No completed tests in the last {{count}} day.', count: days })
              : t('labEmptyDeclined', 'No declined requests.')}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        <List label={statusWord(tab)}>
          {shown.map((r) => (
            <ListRow
              key={r.uuid}
              title={r.test}
              subtitle={[r.patientName, r.patientId, sexAge(r)].filter(Boolean).join(' · ')}
              end={formatClinicalDateTime(r.ordered, t, now)}
              extra={
                <>
                  {r.urgency === 'STAT' ? <AlertBadge level="warning">{t('stat', 'STAT')}</AlertBadge> : null}
                  {ended(r.uuid) ? <RowWaitBadge wait="saved" /> : null}
                </>
              }
              onClick={() => setOpen(r)}
              trailing={
                ack && ackable(r.status) && ack.pending?.has(r.uuid) ? (
                  <OrderAckControl feature={ack.feature} orderUuid={r.uuid} name={r.test} scope="lab" online={online} mode="pending" pending patient={{ uuid: r.patientUuid, name: r.patientName }} />
                ) : undefined
              }
              ariaLabel={t('openLabRequest', 'Open {{test}} for {{patient}}', { test: r.test, patient: r.patientName, interpolation: { escapeValue: false } })}
            />
          ))}
        </List>
        <ListCapNotice page={worklist.page} onRetry={worklist.retry} what={t('labRequestsWord', 'lab requests')} />
      </>
    );
  }

  return (
    <AppShell title={t('laboratory', 'Laboratory')} crumb={t('labCrumb', 'Last {{count}} days', { defaultValue_one: 'Last {{count}} day', count: days })}>
      {searchable ? (
        <Field
          label={t('labSearch', 'Search lab requests')}
          hideLabel
          type="search"
          inputMode="search"
          autoComplete="off"
          placeholder={t('labSearchPh', 'Patient name, ID or order number')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      ) : null}
      <ChipFilter<LabStatus>
        label={t('labFilter', 'Lab request status')}
        value={tab}
        onChange={(k) => {
          linked.clear();
          setTab(k);
        }}
        options={(['todo', 'inProgress', 'done', 'declined'] as const).map((k) => ({
          key: k,
          label: statusWord(k),
          count: worklist.data ? none.count(count(k)) : undefined,
        }))}
      />
      {linked.missing ? <Alert level="info" role="status" title={t('rowNotInList', 'It is not in this list. This list has the last {{count}} days.', { count: days })} onDismiss={linked.clear} /> : null}
      {body}
      {onShowOlder && worklist.data && olderDays ? (
        <Button variant="ghost" block onClick={onShowOlder}>
          {t('labShowOlder', 'Show older ({{count}} days)', { count: olderDays })}
        </Button>
      ) : null}
      <RequestSheet
        request={open}
        wait={ended(open?.uuid)}
        onRetry={worklist.retry}
        onClose={() => {
          linked.clear();
          setOpen(null);
        }}
        online={online}
        can={can}
        canOpenPatient={canOpenPatient}
        notification={notification}
        useNotices={useNotices}
        now={now}
        ack={ack}
        onStart={onStart}
        onDecline={onDecline}
        onEnterResults={(r) => {
          setOpen(null);
          setEntering(r);
        }}
        onRecordAgain={
          onRecordCritical
            ? (r) => {
                setOpen(null);
                setCritical({ request: r, criticals: [], again: true });
              }
            : undefined
        }
      />
      <ResultsSheet
        request={entering}
        onClose={() => setEntering(null)}
        online={online}
        useDefinition={useDefinition}
        onSave={onSaveResults}
        onMarkDone={onMarkDone}
        onSaved={(r, def, values) => {
          // TASK-0042 #2: a critical value keeps the tech on a "tell the clinician" step
          const criticals = criticalEntries(def, values);
          if (criticals.length && onRecordCritical) {
            // BUG-0066: no toast over the step; the step itself says "Results are saved" and who to tell
            setCritical({ request: r, criticals });
          } else {
            showToast(
              criticals.length
                ? t('labCriticalSavedToast', 'Results saved. Critical value: tell {{who}} now.', {
                    who: r.orderer || t('theOrderingClinician', 'the ordering clinician'),
                    interpolation: { escapeValue: false },
                  })
                : t('labResultsSaved', 'Results saved.'),
            );
          }
        }}
      />
      {onRecordCritical ? (
        <LabCriticalStep
          request={critical?.request ?? null}
          criticals={critical?.criticals ?? []}
          online={online}
          onClose={() => setCritical(null)}
          onRecord={onRecordCritical}
          onMessage={onMessage}
          notification={notification}
          useNotices={useNotices}
          again={critical?.again}
        />
      ) : null}
    </AppShell>
  );
}

/** TASK-0046: the served config read inside the hook (a stable function for LabView's `useNotices` prop). */
function useLabNotices(patientUuid: string | undefined): NoticesResult {
  const config = useConfig<AgenticConfig>();
  return useCriticalNotifications(patientUuid, normaliseCriticalNotification(config.criticalNotification));
}

export default function LabScreen() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidate();
  const navigate = useNavigate();
  const notification = normaliseCriticalNotification(config.criticalNotification);
  const baseDays = config.lab?.worklistDays ?? 7;
  // TASK-0042 #13: one tap widens the window to 30 days (same call, paged, capped by paging.listMaxPages)
  const [older, setOlder] = useState(false);
  const days = older ? Math.max(baseDays, LAB_OLDER_DAYS) : baseDays;
  const worklist = useLabWorklist(config.orders?.testOrderTypeUuid ?? '', days, config.paging?.listMaxPages);
  const access = useAppAccess();
  // TASK-0052 (ADR 0014): client uuids per order: its result obs, and its critical-value notice
  const resultIds = useKeyedClientUuids();
  const noticeIds = useKeyedClientUuids();
  const outcome = useSaveOutcomeCopy();
  const ackFeature = useOrderAckFeature();
  const labAck = ackFeature.on && ackFeature.keys.includes('lab');
  const pendingLab = usePendingSet(ackFeature.path, 'lab', labAck);
  const refresh = (patientUuid: string, msg: string, say: Say = showToast) => {
    revalidate((key) => keyMentions(key, '/order?') || keyMentions(key, patientUuid), ALLERGIES_STAY); // BUG-0415: in the background
    say(msg);
  };
  return (
    <LabView
      worklist={worklist}
      days={days}
      online={online}
      can={{ start: show('lab.start'), decline: show('lab.decline'), enterResults: show('lab.enterResults') }}
      useDefinition={useLabTestDefinition}
      onStart={async (r, say) => {
        await setLabStatus(r.uuid, 'IN_PROGRESS');
        refresh(r.patientUuid, t('labStartedToast', 'Test started. It is under In progress.'), say);
      }}
      onDecline={async (r, reason, say) => {
        await setLabStatus(r.uuid, 'DECLINED', reason);
        refresh(r.patientUuid, t('labDeclinedToast', 'Request declined.'), say);
      }}
      onSaveResults={async (r, def, values) => {
        try {
          await saveLabResults(r, def, values, (k) => resultIds.get(r.uuid, k));
          resultIds.renew(r.uuid);
        } catch (e) {
          if (e instanceof LabStatusNotSaved) {
            resultIds.renew(r.uuid); // the results are saved; only the status is retried
          }
          throw e;
        } finally {
          // results may be saved even when the status call failed: refresh either way
          revalidate((key) => keyMentions(key, '/order?') || keyMentions(key, r.patientUuid), ALLERGIES_STAY);
        }
        // the saved toast is shown by LabView (BUG-0066: none while the critical step is open)
      }}
      onMarkDone={async (r, say) => {
        await setLabStatus(r.uuid, 'COMPLETED');
        refresh(r.patientUuid, t('labMarkedDone', 'Marked done.'), say);
      }}
      onShowOlder={!older && baseDays < LAB_OLDER_DAYS ? () => setOlder(true) : undefined}
      olderDays={LAB_OLDER_DAYS}
      ack={labAck ? { feature: ackFeature, pending: pendingLab.data?.ids } : undefined}
      canOpenPatient={access.allowed('/patient/x/summary')}
      notification={notification}
      useNotices={useLabNotices}
      onRecordCritical={async (r, input, say = showToast) => {
        // TASK-0046: one obs group on the lab order. Not an acknowledgement: no /criticalresultack call (ADR 0009/0010)
        if (!notification) {
          throw new Error('criticalNotification is not configured');
        }
        const res: unknown = await renewAfter<unknown>(
          () => noticeIds.renew(r.uuid),
          recordCriticalNotification(r, notification, input, (k) => noticeIds.get(r.uuid, k)),
        );
        revalidate((key) => keyMentions(key, '/order?') || keyMentions(key, r.patientUuid), ALLERGIES_STAY);
        const done = res as { outcome?: 'saved' | 'already-saved' } | undefined;
        outcome.on({ toast: say }).announce(done?.outcome === 'already-saved' ? 'already-saved' : 'saved', false, t('labCriticalRecorded', 'Recorded: critical value told.'));
      }}
      onMessage={
        config.messaging?.enabled === false
          ? undefined
          : (r) => navigate(`/messages?about=${encodeURIComponent(r.patientUuid)}`)
      }
    />
  );
}
