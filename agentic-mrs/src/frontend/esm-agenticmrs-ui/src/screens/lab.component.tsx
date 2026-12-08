/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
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
import { keyMentions, useRevalidate } from '../resources/revalidate';
import {
  type LabField,
  type LabFieldProblem,
  type LabRequest,
  type LabStatus,
  type LabTestDefinition,
  type LabValues,
  LabStatusNotSaved,
  labEntryProblems,
  saveLabResults,
  setLabStatus,
  useLabTestDefinition,
  useLabWorklist,
} from '../resources/lab-worklist.resource';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import { formatClinicalDateTime } from '../utils/format';
import { entryFlagLevel, interpretLabValue } from '../resources/lab-flags';
import { LabTrendPanel, TrendFlagButton } from '../components/lab-trend.component';
import editStyles from '../patient-summary/summary-edit.scss';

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
}: {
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
  onMarkDone: (req: LabRequest) => Promise<void>;
}) {
  const { t } = useTranslation();
  const def = useDefinition(request?.conceptUuid, request?.patientUuid);
  const [values, setValues] = useState<LabValues>({});
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const [statusPending, setStatusPending] = useState(false);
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

  const run = async (write: () => Promise<void>) => {
    setSaving(true);
    setError(null);
    try {
      await write();
      onClose();
    } catch (e) {
      if (e instanceof LabStatusNotSaved) {
        setStatusPending(true);
      } else {
        setError(toSaveError(e));
      }
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    setTouched(true);
    if (!request || !def.data || saving || !online || blocked || check.empty || Object.keys(check.problems).length) {
      return;
    }
    run(() => onSave(request, def.data!, values));
  };
  const markDone = () => request && !saving && online && run(() => onMarkDone(request));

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
    body = <SectionError message={t('labTestFailed', "The test's fields didn't load. Try again.")} onRetry={def.retry} />;
  } else if (!def.data) {
    body = <SkeletonList rows={3} label={t('loadingLabTest', 'Loading test fields')} />;
  } else if (!def.data.fields.length) {
    body = (
      <Alert level="warning" role="status" title={t('labNoFields', "This test has no result fields set up, so it can't be entered on the phone.")}>
        {t('labNoFieldsNext', 'Enter it in the full laboratory app, or ask your system admin to set up the test.')}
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
          <Button onClick={onClose} disabled={saving}>
            {t('cancel', 'Cancel')}
          </Button>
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
  onClose,
  online,
  can,
  onStart,
  onDecline,
  onEnterResults,
}: {
  request: LabRequest | null;
  onClose: () => void;
  online: boolean;
  can: { start: boolean; decline: boolean; enterResults: boolean };
  onStart: (r: LabRequest) => Promise<void>;
  onDecline: (r: LabRequest, reason: string) => Promise<void>;
  onEnterResults: (r: LabRequest) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const statusWord = useLabStatusWord();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  useEffect(() => {
    setDeclining(false);
    setReason('');
    setTouched(false);
    setError(null);
  }, [request]);

  const run = async (write: () => Promise<void>) => {
    if (saving || !online) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await write();
      onClose();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  const r = request;
  let footer: React.ReactNode = null;
  if (r && declining) {
    footer = (
      <>
        <Button onClick={() => setDeclining(false)} disabled={saving}>
          {t('back', 'Back')}
        </Button>
        <Button
          variant="danger"
          disabled={saving || !online}
          onClick={() => {
            setTouched(true);
            if (reason.trim()) {
              run(() => onDecline(r, reason));
            }
          }}
        >
          {saving ? t('saving', 'Saving…') : t('labDeclineConfirm', 'Decline request')}
        </Button>
      </>
    );
  } else if (r?.status === 'todo' && (can.start || can.decline)) {
    footer = (
      <>
        {can.decline ? (
          <Button variant="ghost" onClick={() => setDeclining(true)} disabled={saving}>
            {t('labDecline', 'Decline')}
          </Button>
        ) : null}
        {can.start ? (
          <Button variant="primary" onClick={() => run(() => onStart(r))} disabled={saving || !online}>
            {saving ? t('saving', 'Saving…') : t('labStart', 'Start test')}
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
          <dl className={kitStyles.small} style={{ display: 'grid', gap: 6, margin: 0 }}>
            {row(t('labStatus', 'Status'), statusWord(r.status))}
            {row(t('labOrdered', 'Ordered'), formatClinicalDateTime(r.ordered, t))}
            {row(t('labOrderedBy', 'Ordered by'), r.orderer)}
            {row(t('labUrgency', 'Urgency'), r.urgency === 'STAT' ? t('stat', 'STAT') : r.urgency ? t('routine', 'Routine') : undefined)}
            {row(t('labOrderNumber', 'Order number'), r.number)}
            {row(t('labInstructions', 'Instructions'), r.instructions)}
            {row(t('labDeclineReason', 'Reason declined'), r.status === 'declined' ? r.fulfillerComment : undefined)}
          </dl>
          <Button variant="ghost" size="sm" onClick={() => navigate(`/patient/${encodeURIComponent(r.patientUuid)}/summary`)}>
            {t('labOpenPatient', 'Open patient')}
          </Button>
          {declining ? (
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
  onStart: (r: LabRequest) => Promise<void>;
  onDecline: (r: LabRequest, reason: string) => Promise<void>;
  onSaveResults: (r: LabRequest, def: LabTestDefinition, values: LabValues) => Promise<void>;
  onMarkDone: (r: LabRequest) => Promise<void>;
  now?: Date;
}

/**
 * Laboratory worklist (TASK-0026 P4; desktop "Laboratory"). Test requests from the last N days by status: To do →
 * Start test (or Decline with a reason) → In progress → Enter results → Done. STAT first, then oldest first.
 * One write per confirm tap; saving results is the desktop's two calls (results, then status) on one tap.
 */
export function LabView({ worklist, days, online, can, useDefinition, onStart, onDecline, onSaveResults, onMarkDone, now }: LabViewProps) {
  const { t } = useTranslation();
  const statusWord = useLabStatusWord();
  const [tab, setTab] = useState<LabStatus>('todo');
  const [open, setOpen] = useState<LabRequest | null>(null);
  const [entering, setEntering] = useState<LabRequest | null>(null);
  const rows = worklist.data ?? [];
  const count = (s: LabStatus) => rows.filter((r) => r.status === s).length;
  const shown = rows.filter((r) => r.status === tab);

  let body: React.ReactNode;
  if (worklist.error) {
    body = <SectionError blocking message={t('labFailed', "Lab requests didn't load. Try again.")} onRetry={worklist.retry} />;
  } else if (!worklist.data) {
    body = <SkeletonList rows={5} label={t('loadingLab', 'Loading lab requests')} />;
  } else if (!shown.length) {
    body = (
      <EmptyLine>
        {tab === 'todo'
          ? t('labEmptyTodo', 'No test requests waiting from the last {{count}} days.', { count: days })
          : tab === 'inProgress'
            ? t('labEmptyInProgress', 'No tests in progress.')
            : tab === 'done'
              ? t('labEmptyDone', 'No completed tests in the last {{count}} days.', { count: days })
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
              subtitle={[r.patientName, r.patientId].filter(Boolean).join(' · ')}
              end={formatClinicalDateTime(r.ordered, t, now)}
              extra={r.urgency === 'STAT' ? <AlertBadge level="warning">{t('stat', 'STAT')}</AlertBadge> : undefined}
              onClick={() => setOpen(r)}
              ariaLabel={t('openLabRequest', 'Open {{test}} for {{patient}}', { test: r.test, patient: r.patientName, interpolation: { escapeValue: false } })}
            />
          ))}
        </List>
        <ListCapNotice page={worklist.page} onRetry={worklist.retry} what={t('labRequestsWord', 'lab requests')} />
      </>
    );
  }

  return (
    <AppShell title={t('laboratory', 'Laboratory')} crumb={t('labCrumb', 'Last {{count}} days', { count: days })}>
      <ChipFilter<LabStatus>
        label={t('labFilter', 'Lab request status')}
        value={tab}
        onChange={setTab}
        options={(['todo', 'inProgress', 'done', 'declined'] as const).map((k) => ({
          key: k,
          label: statusWord(k),
          count: worklist.data ? count(k) : undefined,
        }))}
      />
      {body}
      <RequestSheet
        request={open}
        onClose={() => setOpen(null)}
        online={online}
        can={can}
        onStart={onStart}
        onDecline={onDecline}
        onEnterResults={(r) => {
          setOpen(null);
          setEntering(r);
        }}
      />
      <ResultsSheet
        request={entering}
        onClose={() => setEntering(null)}
        online={online}
        useDefinition={useDefinition}
        onSave={onSaveResults}
        onMarkDone={onMarkDone}
      />
    </AppShell>
  );
}

export default function LabScreen() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidate();
  const days = config.lab?.worklistDays ?? 7;
  const worklist = useLabWorklist(config.orders?.testOrderTypeUuid ?? '', days, config.paging?.listMaxPages);
  const refresh = async (patientUuid: string, msg: string) => {
    await revalidate((key) => keyMentions(key, '/order?') || keyMentions(key, patientUuid));
    showToast(msg);
  };
  return (
    <LabView
      worklist={worklist}
      days={days}
      online={online}
      can={{ start: show('lab.start'), decline: show('lab.decline'), enterResults: show('lab.enterResults') }}
      useDefinition={useLabTestDefinition}
      onStart={async (r) => {
        await setLabStatus(r.uuid, 'IN_PROGRESS');
        await refresh(r.patientUuid, t('labStartedToast', 'Test started. It is under In progress.'));
      }}
      onDecline={async (r, reason) => {
        await setLabStatus(r.uuid, 'DECLINED', reason);
        await refresh(r.patientUuid, t('labDeclinedToast', 'Request declined.'));
      }}
      onSaveResults={async (r, def, values) => {
        try {
          await saveLabResults(r, def, values);
        } finally {
          // results may be saved even when the status call failed: refresh either way
          await revalidate((key) => keyMentions(key, '/order?') || keyMentions(key, r.patientUuid));
        }
        showToast(t('labResultsSaved', 'Results saved.'));
      }}
      onMarkDone={async (r) => {
        await setLabStatus(r.uuid, 'COMPLETED');
        await refresh(r.patientUuid, t('labMarkedDone', 'Marked done.'));
      }}
    />
  );
}
