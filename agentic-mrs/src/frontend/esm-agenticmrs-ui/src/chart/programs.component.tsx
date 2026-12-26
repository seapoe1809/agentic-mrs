/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { RowWaitBadge } from '../components/row-wait.component';
import { ending, useEnded } from '../resources/list-currency';
import { useNone } from '../hooks/useNone';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { saveOnceAndRenew } from '../utils/client-uuid';
import { serverErrorCodes } from '../utils/errors';
import { useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyEnrolment } from '../resources/verify.resource';
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { usePatient, useSession } from '../utils/server-text';
import { AlertBadge } from '../components/alert.component';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, Section, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import { useShowButton } from '../shell/buttons';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import {
  type EnrolInput,
  type EnrolmentRow,
  type ProgramOption,
  availablePrograms,
  changeProgramState,
  COMPLETED_BEFORE_ENROLLED,
  completeEnrolment,
  completionDateFor,
  enrolInProgram,
  hiddenProgramUuids,
  nextStates,
  usePatientEnrolments,
  usePrograms,
} from '../resources/programs.resource';
import {
  OfflineNote,
  type SaveError,
  SaveErrorAlert,
  dateProblem,
  datePart,
  todayIso,
  toSaveError,
} from '../patient-summary/edit-common';
import { formatDisplayDate } from '../utils/format';
import { formatCalendarDate } from '../utils/calendar-date';
import editStyles from '../patient-summary/summary-edit.scss';

const day = (iso: string | undefined) => formatCalendarDate(iso);

function useDateWords() {
  const { t } = useTranslation();
  return (p: ReturnType<typeof dateProblem>, min?: string) =>
    p === 'missing'
      ? t('enterDate', 'Enter the date.')
      : p === 'future'
        ? t('dateFuture', "The date can't be in the future.")
        : p === 'early'
          ? t('dateBefore', "The date can't be before {{date}}.", { date: formatDisplayDate(min) })
          : undefined;
}

/** Sheet footer + save handling shared by the three program sheets: one write per confirm tap, entries kept on error. */
function useSave(onClose: () => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const run = async (write: () => Promise<void>) => {
    if (saving) {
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
  return { saving, error, setError, run };
}

// ---------------- enrol ----------------

function EnrolSheetBody({
  open,
  onClose,
  online,
  programs,
  enrolments,
  locationName,
  onEnrol,
  now,
  hidden = [],
  enrolledNow,
}: {
  open: boolean;
  onClose: () => void;
  online: boolean;
  programs: TrackedResult<Array<ProgramOption>>;
  enrolments: Array<EnrolmentRow>;
  locationName?: string;
  onEnrol: (i: EnrolInput) => Promise<void>;
  now?: Date;
  /** TASK-0041 #10: program uuids never offered (episode / care-plan programs + config programs.hidden). */
  hidden?: Array<string>;
  /** BUG-0478: enrolled from here a moment ago, not in `enrolments` yet. */
  enrolledNow?: (programUuid: string) => boolean;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  const today = todayIso(now);
  const [programUuid, setProgramUuid] = useState<string | undefined>();
  const [date, setDate] = useState(today);
  const [states, setStates] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  const { saving, error, setError, run } = useSave(onClose);

  useEffect(() => {
    if (open) {
      setProgramUuid(undefined);
      setDate(today);
      setStates({});
      setTouched(false);
      setError(null);
    }
  }, [open, today, setError]);

  const options = programs.data ? availablePrograms(programs.data, enrolments, hidden).filter((x) => !enrolledNow?.(x.uuid)) : undefined;
  const program = options?.find((p) => p.uuid === programUuid);
  const dp = dateProblem(date, { max: today });
  const submit = () => {
    setTouched(true);
    if (!program || dp || !online) {
      return;
    }
    run(() =>
      onEnrol({
        programUuid: program.uuid,
        dateEnrolled: date,
        states: Object.values(states).map((stateUuid) => ({ stateUuid })),
      }),
    );
  };

  let body: React.ReactNode;
  if (programs.error) {
    body = <SectionError message={t('programsFailed', "The program list didn't load. Try again.")} onRetry={programs.retry} error={programs.error} />;
  } else if (!options) {
    body = <SkeletonList rows={3} label={t('loadingPrograms', 'Loading programs')} />;
  } else if (!options.length) {
    body = <EmptyLine>{t('noProgramsLeft', 'This patient is already in every program offered here.')}</EmptyLine>;
  } else {
    body = (
      <>
        <fieldset className={editStyles.group}>
          <legend>{t('program', 'Program')}</legend>
          <ChoiceList<string>
            label={t('program', 'Program')}
            value={programUuid}
            onChange={(k) => {
              setProgramUuid(k);
              setStates({});
            }}
            options={options.map((p) => ({ key: p.uuid, label: p.name }))}
          />
          {touched && !program ? <span className={editStyles.error}>{t('pickProgram', 'Choose a program.')}</span> : null}
        </fieldset>
        <Field
          label={t('dateEnrolled', 'Date enrolled')}
          type="date"
          max={today}
          value={date}
          onChange={(e) => setDate(e.target.value)}
          error={touched ? words(dp) : undefined}
          hint={locationName ? t('enrolAt', 'Enrolled at {{location}}', { location: locationName }) : undefined}
          disabled={saving}
        />
        {(program?.workflows ?? [])
          .filter((w) => w.states.some((s) => s.initial))
          .map((w) => (
            <fieldset key={w.uuid} className={editStyles.group}>
              <legend>
                {w.name} <span className={editStyles.required}>{t('optional', '(optional)')}</span>
              </legend>
              <ChoiceList<string>
                label={w.name}
                value={states[w.uuid]}
                onChange={(k) => setStates((p) => ({ ...p, [w.uuid]: k }))}
                options={w.states.filter((s) => s.initial).map((s) => ({ key: s.uuid, label: s.name }))}
              />
            </fieldset>
          ))}
      </>
    );
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('enrolInProgram', 'Enrol in a program')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={submit} disabled={saving || !online || !options?.length}>
            {saving ? t('saving', 'Saving…') : t('enrol', 'Enrol')}
          </Button>
        </>
      }
    >
      <div className={editStyles.form}>
        {body}
        {!online ? <OfflineNote text={t('offlineProgram', 'Offline. Connect to change programs.')} /> : null}
        <SaveErrorAlert
          error={error}
          forbidden={t('noProgramAccess', "You don't have access to manage programs. Ask your clinic admin if you need it.")}
          failed={t('programNotSaved', 'Not saved. Your entries are kept. Try again.')}
        />
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const EnrolSheet = perOpening(EnrolSheetBody, (p) => ({ open: p.open }));

// ---------------- complete ----------------

function CompleteSheetBody({
  enrolment,
  onClose,
  online,
  onComplete,
  now,
}: {
  enrolment: EnrolmentRow | null;
  onClose: () => void;
  online: boolean;
  onComplete: (e: EnrolmentRow, date: string) => Promise<void>;
  now?: Date;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  const today = todayIso(now);
  const [date, setDate] = useState(today);
  const [touched, setTouched] = useState(false);
  const { saving, error, setError, run } = useSave(onClose);
  // BUG-0221: the server's "completion before enrolment" refusal in plain words (never "The server said: Invalid Submission")
  const [beforeEnrolment, setBeforeEnrolment] = useState(false);
  useEffect(() => {
    if (enrolment) {
      setDate(today);
      setTouched(false);
      setError(null);
      setBeforeEnrolment(false);
    }
  }, [enrolment, today, setError]);
  const min = datePart(enrolment?.enrolled);
  const dp = dateProblem(date, { min, max: today });
  const submit = () => {
    setTouched(true);
    if (!enrolment || dp || !online) {
      return;
    }
    setBeforeEnrolment(false);
    run(() =>
      onComplete(enrolment, date).catch((e: unknown) => {
        setBeforeEnrolment(serverErrorCodes(e).includes(COMPLETED_BEFORE_ENROLLED));
        throw e;
      }),
    );
  };
  return (
    <Sheet
      open={Boolean(enrolment)}
      onClose={onClose}
      title={t('completeProgramQ', 'Complete {{program}}?', { program: enrolment?.program ?? '', interpolation: { escapeValue: false } })}
      kicker={enrolment ? t('enrolledOn', 'Enrolled {{date}}', { date: day(enrolment.enrolled) }) : undefined}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={submit} disabled={saving || !online}>
            {saving ? t('saving', 'Saving…') : t('completeProgram', 'Complete program')}
          </Button>
        </>
      }
    >
      <div className={editStyles.form}>
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('completeProgramHelp', 'The patient leaves the program on this date. Their current status ends then too.')}
        </p>
        <Field
          label={t('dateCompleted', 'Date completed')}
          type="date"
          min={min || undefined}
          max={today}
          value={date}
          onChange={(e) => setDate(e.target.value)}
          error={touched ? words(dp, min) : undefined}
          disabled={saving}
        />
        {!online ? <OfflineNote text={t('offlineProgram', 'Offline. Connect to change programs.')} /> : null}
        <SaveErrorAlert
          error={beforeEnrolment && error ? { ...error, detail: undefined } : error}
          forbidden={t('noProgramAccess', "You don't have access to manage programs. Ask your clinic admin if you need it.")}
          failed={
            beforeEnrolment
              ? t('programCompletedBeforeEnrolled', "Not saved. The completion date can't be before the enrolment date. Choose the enrolment day or later.")
              : t('programNotSaved', 'Not saved. Your entries are kept. Try again.')
          }
        />
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const CompleteSheet = perOpening(CompleteSheetBody, (p) => ({ open: Boolean(p.enrolment), item: p.enrolment?.uuid }));

// ---------------- change state ----------------

function StateSheetBody({
  enrolment,
  onClose,
  online,
  onChange,
  now,
}: {
  enrolment: EnrolmentRow | null;
  onClose: () => void;
  online: boolean;
  onChange: (e: EnrolmentRow, stateUuid: string, date: string) => Promise<void>;
  now?: Date;
}) {
  const { t } = useTranslation();
  const words = useDateWords();
  const today = todayIso(now);
  const [pick, setPick] = useState<string | undefined>();
  const [date, setDate] = useState(today);
  const [touched, setTouched] = useState(false);
  const { saving, error, setError, run } = useSave(onClose);
  useEffect(() => {
    if (enrolment) {
      setPick(undefined);
      setDate(today);
      setTouched(false);
      setError(null);
    }
  }, [enrolment, today, setError]);
  const options = (enrolment?.workflows ?? []).flatMap((w) =>
    nextStates(enrolment!, w.uuid).map((s) => ({ key: `${w.uuid}|${s.uuid}`, label: s.name, sub: w.name, wf: w.uuid })),
  );
  const chosen = options.find((o) => o.key === pick);
  const since = chosen ? datePart(enrolment?.current.find((c) => c.workflowUuid === chosen.wf)?.since) : '';
  const min = since || datePart(enrolment?.enrolled);
  const dp = dateProblem(date, { min, max: today });
  const submit = () => {
    setTouched(true);
    if (!enrolment || !chosen || dp || !online) {
      return;
    }
    run(() => onChange(enrolment, chosen.key.split('|')[1], date));
  };
  return (
    <Sheet
      open={Boolean(enrolment)}
      onClose={onClose}
      title={t('changeState', 'Change status')}
      kicker={enrolment?.program}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={submit} disabled={saving || !online}>
            {saving ? t('saving', 'Saving…') : t('changeState', 'Change status')}
          </Button>
        </>
      }
    >
      <div className={editStyles.form}>
        {(enrolment?.current ?? []).map((c) => (
          <p key={c.workflowUuid} className={kitStyles.small} style={{ margin: 0 }}>
            {t('nowState', 'Now: {{workflow}}: {{state}}, since {{date}}', {
              workflow: c.workflowName,
              state: c.stateName,
              date: day(c.since),
              interpolation: { escapeValue: false },
            })}
          </p>
        ))}
        <fieldset className={editStyles.group}>
          <legend>{t('newState', 'New status')}</legend>
          <ChoiceList<string>
            label={t('newState', 'New status')}
            value={pick}
            onChange={setPick}
            options={options.map(({ key, label, sub }) => ({ key, label, sub }))}
          />
          {touched && !chosen ? <span className={editStyles.error}>{t('pickState', 'Choose the new status.')}</span> : null}
        </fieldset>
        <Field
          label={t('stateFrom', 'From')}
          type="date"
          min={min || undefined}
          max={today}
          value={date}
          onChange={(e) => setDate(e.target.value)}
          error={touched ? words(dp, min) : undefined}
          disabled={saving}
        />
        {!online ? <OfflineNote text={t('offlineProgram', 'Offline. Connect to change programs.')} /> : null}
        <SaveErrorAlert
          error={error}
          forbidden={t('noProgramAccess', "You don't have access to manage programs. Ask your clinic admin if you need it.")}
          failed={t('programNotSaved', 'Not saved. Your entries are kept. Try again.')}
        />
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const StateSheet = perOpening(StateSheetBody, (p) => ({ open: Boolean(p.enrolment), item: p.enrolment?.uuid }));

// ---------------- screen ----------------

export interface ProgramsViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  enrolments: TrackedResult<Array<EnrolmentRow>>;
  /** Program list; the screen asks for it only while the Enrol sheet is open. */
  usePrograms: (enabled: boolean) => TrackedResult<Array<ProgramOption>>;
  online: boolean;
  locationName?: string;
  can: { enrol: boolean; complete: boolean; changeState: boolean };
  onEnrol: (i: EnrolInput) => Promise<void>;
  onComplete: (e: EnrolmentRow, date: string) => Promise<void>;
  onChangeState: (e: EnrolmentRow, stateUuid: string, date: string) => Promise<void>;
  now?: Date;
  /** TASK-0041 #10: programs hidden from Enrol. */
  hiddenPrograms?: Array<string>;
}

/**
 * Programs (TASK-0026 P3; desktop "Programs"). Active enrolments first with their current status, then past ones.
 * Enrol, complete and change status each open a sheet; one write per confirm tap.
 */
export function ProgramsView({
  patientUuid,
  patient,
  patientLoading,
  activeVisit,
  enrolments,
  usePrograms: useProgramList,
  online,
  locationName,
  can,
  onEnrol,
  onComplete,
  onChangeState,
  now,
  hiddenPrograms,
}: ProgramsViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const [enrolling, setEnrolling] = useState(false);
  const [completing, setCompleting] = useState<EnrolmentRow | null>(null);
  const [changing, setChanging] = useState<EnrolmentRow | null>(null);
  const programs = useProgramList(enrolling);
  const name = patient ? displayName(patient) : '';
  const rows = enrolments.data ?? [];
  const ended = useEnded(enrolments.readAt); // BUG-0478
  const active = rows.filter((e) => !e.completed);
  const past = rows.filter((e) => e.completed);

  const card = (e: EnrolmentRow) => {
    const movable = e.workflows.some((w) => nextStates(e, w.uuid).length > 0);
    return (
      <Card key={e.uuid} style={{ display: 'grid', gap: 8 }} aria-label={e.program}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: 'var(--ink)' }}>{e.program}</h3>
          {e.completed ? (
            <AlertBadge level="neutral">{t('programCompleted', 'Completed')}</AlertBadge>
          ) : (
            <AlertBadge level="info">{t('programActive', 'Active')}</AlertBadge>
          )}
        </div>
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {[
            t('enrolledOn', 'Enrolled {{date}}', { date: day(e.enrolled) }),
            e.completed ? t('completedOn', 'completed {{date}}', { date: day(e.completed) }) : undefined,
            e.location,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {e.outcome ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('programOutcome', 'Outcome: {{outcome}}', { outcome: e.outcome, interpolation: { escapeValue: false } })}
          </p>
        ) : null}
        {e.current.length ? (
          <dl className={kitStyles.small} style={{ display: 'grid', gap: 4, margin: 0 }}>
            {e.current.map((c) => (
              <div key={c.workflowUuid} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <dt>{c.workflowName}</dt>
                <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>
                  {c.stateName}
                  {c.since ? <span className={kitStyles.small}> · {t('sinceDate', 'since {{date}}', { date: day(c.since) })}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {ended(e.uuid) ? (
          <RowWaitBadge wait="saved" />
        ) : !e.completed && ((can.changeState && movable) || can.complete) ? (
          <div className={editStyles.actions}>
            {can.changeState && movable ? (
              <Button size="sm" onClick={() => setChanging(e)} aria-label={t('changeStateOf', 'Change status, {{program}}', { program: e.program, interpolation: { escapeValue: false } })}>
                {t('changeState', 'Change status')}
              </Button>
            ) : null}
            {can.complete ? (
              <Button variant="ghost" size="sm" onClick={() => setCompleting(e)} aria-label={t('completeProgramOf', 'Complete, {{program}}', { program: e.program, interpolation: { escapeValue: false } })}>
                {t('complete', 'Complete')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Card>
    );
  };

  let body: React.ReactNode;
  if (enrolments.error) {
    body = <SectionError blocking message={t('enrolmentsFailed', "Programs didn't load. Try again.")} onRetry={enrolments.retry} error={enrolments.error} />;
  } else if (!enrolments.data) {
    body = <SkeletonList rows={3} label={t('loadingEnrolments', 'Loading programs')} />;
  } else if (!rows.length) {
    body = (
      <EmptyLine
        action={
          can.enrol ? (
            <Button variant="secondary" size="sm" onClick={() => setEnrolling(true)}>
              {t('enrolInProgram', 'Enrol in a program')}
            </Button>
          ) : undefined
        }
      >
        {t('noEnrolments', 'Not enrolled in any program.')}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        <Section title={t('activePrograms', 'Active programs')} meta={none.count(active.length)}>
          {active.length ? (
            <div style={{ display: 'grid', gap: 12 }}>{active.map(card)}</div>
          ) : (
            <EmptyLine>{t('noActivePrograms', 'No active programs.')}</EmptyLine>
          )}
        </Section>
        {past.length ? (
          <Section title={t('pastPrograms', 'Past programs')} meta={String(past.length)}>
            <div style={{ display: 'grid', gap: 12 }}>{past.map(card)}</div>
          </Section>
        ) : null}
      </>
    );
  }

  return (
    <AppShell
      title={t('programs', 'Programs')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        can.enrol && rows.length ? (
          <Button variant="primary" size="lg" onClick={() => setEnrolling(true)}>
            <PlusIcon />
            {t('enrolInProgram', 'Enrol in a program')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {body}
      <EnrolSheet
        open={enrolling}
        onClose={() => setEnrolling(false)}
        online={online}
        programs={programs}
        enrolments={rows}
        enrolledNow={(uuid) => Boolean(ended(`${patientUuid}|${uuid}`))}
        locationName={locationName}
        onEnrol={onEnrol}
        now={now}
        hidden={hiddenPrograms}
      />
      <CompleteSheet enrolment={completing} onClose={() => setCompleting(null)} online={online} onComplete={onComplete} now={now} />
      <StateSheet enrolment={changing} onClose={() => setChanging(null)} online={online} onChange={onChangeState} now={now} />
    </AppShell>
  );
}

export default function ProgramsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const { patient, isLoading } = usePatient(patientUuid);
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const enrolments = usePatientEnrolments(patientUuid);
  // TASK-0052 (ADR 0014): one enrolment uuid per program being enrolled in, the same on every retry
  const enrolIds = useKeyedClientUuids(patientUuid);
  const outcome = useSaveOutcomeCopy();
  const after = (msg: string, say: SaveSpot['toast']) => {
    revalidate(patientUuid, ALLERGIES_STAY);
    say(msg);
  };
  return (
    <ProgramsView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      enrolments={enrolments}
      usePrograms={usePrograms}
      hiddenPrograms={hiddenProgramUuids(config)}
      online={online}
      locationName={session?.sessionLocation?.display}
      can={{ enrol: show('program.enrol'), complete: show('program.complete'), changeState: show('program.changeState') }}
      onEnrol={(i) =>
        atSpot({ item: `enrol:${i.programUuid}`, what: t('enrolInProgram', 'Enrol in a program'), record: `/patient/${encodeURIComponent(patientUuid)}/programs` }, async (spot) => {
        const uuid = enrolIds.get(i.programUuid);
        const res = await ending(`${patientUuid}|${i.programUuid}`, saveOnceAndRenew(() => enrolIds.renew(i.programUuid), {
          uuid,
          post: () => enrolInProgram(patientUuid, { ...i, locationUuid: session?.sessionLocation?.uuid, uuid }),
          verify: verifyEnrolment,
          sameRecord: ownedBy(patientUuid),
        }));
        revalidate(patientUuid, ALLERGIES_STAY);
        outcome.on(spot).announce(res.outcome, false, t('enrolledToast', 'Enrolled.'));
      })}
      onComplete={(e, date) =>
        atSpot({ item: `enrolment:${e.uuid}`, what: t('leftProgramComplete', 'Complete the program'), record: `/patient/${encodeURIComponent(patientUuid)}/programs` }, async (spot) => {
        // BUG-0221: a same-day completion carries a time not earlier than the enrolment's
        await completeEnrolment(e.uuid, completionDateFor(date, e.enrolled, new Date(), todayIso()));
        after(t('programCompletedToast', 'Program completed.'), spot.toast);
      })}
      onChangeState={(e, stateUuid, date) =>
        atSpot({ item: `enrolment:${e.uuid}`, what: t('leftProgramState', 'Program status change'), record: `/patient/${encodeURIComponent(patientUuid)}/programs` }, async (spot) => {
        await changeProgramState(e.uuid, stateUuid, date);
        after(t('stateChangedToast', 'Status changed.'), spot.toast);
      })}
    />
  );
}
