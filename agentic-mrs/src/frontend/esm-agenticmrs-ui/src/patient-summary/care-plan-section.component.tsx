/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { NoneText, Section, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, Skeleton, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { AppointmentRow } from '../resources/appointments.resource';
import { useParams } from 'react-router-dom';
import { BookFrame, LazyOpenSheet, bookPart } from './summary-parts';
import type { OrderItem } from '../resources/chart-lists.resource';
import type { ClinicianSeen } from '../resources/care-team.resource';
import { type CarePlan, type CarePlanType, isEnrollmentConflict } from '../resources/episodes.resource';
import { useDebounced } from '../resources/patients.resource';
import { type CareTeam, type NewPersonInput, type PersonPick, newPersonName, newPersonProblems } from '../resources/relationships.resource';
import { NewPersonFields, emptyPerson } from './new-person-fields.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus, isOpenEnrollmentExists } from '../utils/errors';
import { isSaveConflict } from '../utils/client-uuid';
import { useClientUuid } from '../hooks/useClientUuid';
import { useDiscardGuard } from '../components/discard-guard.component';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';
import styles from './patient-chart.scss';

// Care plan card (TASK-0029, docs/design/screens/patient-chart-t29.md). What is planned for this patient and who is
// looking after them, in one card: care plans (Add), upcoming orders, upcoming visits, health care proxy, primary care
// provider, specialists. Each row that is data has its own Add. The AI summary sits on top, display only.

export type CareRole = 'pcp' | 'proxy' | 'specialist';

export interface CarePlanSectionViewProps {
  aiSummary?: React.ReactNode;
  carePlans?: TrackedResult<Array<CarePlan>>;
  orders: TrackedResult<Array<OrderItem>>;
  appointments: TrackedResult<Array<AppointmentRow>>;
  careTeam?: TrackedResult<CareTeam>;
  seen: TrackedResult<Array<ClinicianSeen>>;
  shown: number;
  online: boolean;
  onAddPlan?: () => void;
  onCompletePlan?: (p: CarePlan) => void;
  onSeeOrders: () => void;
  onAddOrder?: () => void;
  onSeeVisits: () => void;
  onBookVisit?: () => void;
  onSetRole?: (role: CareRole) => void;
  /** BUG-0020: which roles this user may set (buttons.json pcp.edit / proxy.edit / careTeam.add). Missing = allowed. */
  roleAllowed?: Partial<Record<CareRole, boolean>>;
  /**
   * TASK-0036 #9: `plan` = Care plan section (AI summary, plans, upcoming orders and visits); `team` = its own "Care
   * team" section (proxy, PCP, specialists and clinicians seen); `all` (default) = both in one card, as before.
   */
  part?: 'all' | 'plan' | 'team';
}

function Group({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  const id = useId();
  return (
    <div className={styles.group} role="group" aria-labelledby={id}>
      <div className={styles.groupHead}>
        <h3 id={id} className={styles.groupTitle}>
          {title}
        </h3>
        {action}
      </div>
      {children}
    </div>
  );
}

function Lines<T>({
  result,
  empty,
  failed,
  render,
  shown,
  more,
}: {
  result: TrackedResult<Array<T>>;
  empty: string;
  failed: string;
  render: (x: T) => React.ReactNode;
  shown?: number;
  more?: React.ReactNode;
}) {
  if (result.error && !result.data) {
    return <SectionError message={failed} onRetry={result.retry} error={result.error} />;
  }
  if (!result.data) {
    return <Skeleton height={14} />;
  }
  if (!result.data.length) {
    return (
      <p className={kitStyles.small}>
        <NoneText>{empty}</NoneText>
      </p>
    );
  }
  const xs = shown ? result.data.slice(0, shown) : result.data;
  return (
    <>
      <ul className={styles.lines}>{xs.map(render)}</ul>
      {shown && result.data.length > shown ? more : null}
    </>
  );
}

/** TASK-0039 #14: "Other" (the free-text order concept) is not a title: use the order's instructions or detail. */
export function orderTitle(o: Pick<OrderItem, 'name' | 'instructions' | 'detail' | 'type'>): string {
  return /^other$/i.test(o.name.trim()) ? o.instructions?.trim() || o.detail?.trim() || o.type : o.name;
}

export function CarePlanSectionView(p: CarePlanSectionViewProps) {
  const { t } = useTranslation();
  // TASK-0039 #7: Book opens the booking sheet here (one tap), on the summary route; elsewhere the caller's handler
  const { patientUuid: routePatient } = useParams<{ patientUuid?: string }>();
  const [bookingHere, setBookingHere] = useState(false);
  const ended = useEnded(p.carePlans?.readAt); // BUG-0478
  const onBook = p.onBookVisit ? (routePatient ? () => setBookingHere(true) : p.onBookVisit) : undefined;
  // TASK-0038 #11: sub-head actions use the same pill as every section head (Section `action`: secondary sm)
  const add = (label: string, onClick?: () => void, aria?: string) =>
    onClick ? (
      <Button size="sm" variant="secondary" onClick={onClick} disabled={!p.online} aria-label={aria}>
        {label}
      </Button>
    ) : undefined;
  const team = p.careTeam?.data;
  const teamState = (pick: (c: CareTeam) => React.ReactNode) =>
    p.careTeam?.error && !team ? (
      <SectionError message={t('careTeamFailed', "Care team didn't load. Try again.")} onRetry={p.careTeam.retry} error={p.careTeam.error} />
    ) : !team ? (
      <Skeleton height={14} />
    ) : (
      pick(team)
    );
  const careTeamUuids = new Set((team?.specialists ?? []).map((s) => s.person.uuid));
  // BUG-0020: a role button is rendered only when the user may set that role (no dead buttons)
  const setRole = (r: CareRole) => (p.onSetRole && p.roleAllowed?.[r] !== false ? () => p.onSetRole!(r) : undefined);

  const part = p.part ?? 'all';
  const planPart = (
    <>
      {p.aiSummary}
      {p.carePlans ? (
        <Group title={t('carePlans', 'Care plans')} action={add(t('add', 'Add'), p.onAddPlan, t('addCarePlan', 'Add care plan'))}>
          <Lines
            result={p.carePlans}
            empty={t('noCarePlan', 'No care plan yet.')}
            failed={t('carePlansFailed', "Care plans didn't load. Try again.")}
            render={(c) => (
              <li key={c.uuid} className={styles.line}>
                <b>{c.title || c.type}</b> {c.title ? <span className={styles.lineSub}>· {c.type}</span> : null}{' '}
                {c.active ? (
                  <AlertBadge level="info">{t('activeSince', 'Active since {{date}}', { date: formatDisplayDate(c.start) })}</AlertBadge>
                ) : (
                  <AlertBadge level="neutral">{t('carePlanCompletedOn', 'Completed {{date}}', { date: formatDisplayDate(c.end) })}</AlertBadge>
                )}
                {c.description ? <div>{c.description}</div> : null}
                {c.goals.length ? (
                  <div className={styles.lineSub}>
                    {t('goals', 'Goals')}: {c.goals.join(' · ')}
                  </div>
                ) : null}
                {ended(c.uuid) ? (
                  <RowWaitBadge wait="saved" />
                ) : c.active && p.onCompletePlan ? (
                  <Button size="sm" variant="ghost" onClick={() => p.onCompletePlan!(c)} disabled={!p.online} aria-label={t('completePlanName', 'Mark {{name}} completed', { name: c.title || c.type })}>
                    {t('markCompleted', 'Mark completed')}
                  </Button>
                ) : null}
              </li>
            )}
          />
        </Group>
      ) : null}

      <Group title={t('upcomingOrders', 'Upcoming orders')} action={add(t('add', 'Add'), p.onAddOrder, t('addOrder', 'Add order'))}>
        <Lines
          result={p.orders}
          shown={p.shown}
          empty={t('noUpcomingOrders', 'No orders waiting to be done.')}
          failed={t('ordersFailed', "Orders didn't load. Try again.")}
          render={(o) => (
            <li key={o.uuid} className={styles.line}>
              {/* TASK-0039 #14: a free-text "Other" order is titled by its own words, never "Other" */}
              {orderTitle(o)}
              {o.urgency === 'STAT' ? (
                <>
                  {' '}
                  <AlertBadge level="warning">{t('urgent', 'Urgent')}</AlertBadge>
                </>
              ) : null}
              <div className={styles.lineSub}>{[o.type, o.activated ? formatDisplayDate(o.activated) : '', o.fulfillerStatus ? o.fulfillerStatus.toLowerCase().replace(/_/g, ' ') : t('notStarted', 'not started')].filter(Boolean).join(' · ')}</div>
            </li>
          )}
          more={
            <Button size="sm" variant="ghost" onClick={p.onSeeOrders}>
              {t('seeAllOrders', 'See all {{count}} orders', { defaultValue_one: 'See {{count}} order', count: p.orders.data?.length ?? 0 })}
            </Button>
          }
        />
      </Group>

      <Group title={t('upcomingVisits', 'Upcoming visits')} action={add(t('book', 'Book'), onBook, t('bookAppointment', 'Book appointment'))}>
        <Lines
          result={p.appointments}
          shown={p.shown}
          empty={t('noUpcomingVisits', 'No appointments booked.')}
          failed={t('appointmentsFailed', "Appointments didn't load. Try again.")}
          render={(a) => (
            <li key={a.uuid} className={styles.line}>
              {formatClinicalDateTime(a.start, t)} · {a.service}
              <div className={styles.lineSub}>{[a.providers.join(', '), a.locationName, a.status === 'CheckedIn' ? t('checkedIn', 'Checked in') : ''].filter(Boolean).join(' · ')}</div>
            </li>
          )}
          more={
            <Button size="sm" variant="ghost" onClick={p.onSeeVisits}>
              {t('seeAllAppointments', 'See all appointments')}
            </Button>
          }
        />
      </Group>
      {bookingHere && routePatient ? (
        // TASK-0056 part 2: the booking sheet's code loads on first use (a frame meanwhile)
        <LazyOpenSheet
          part={bookPart}
          frame={(failed) => <BookFrame onClose={() => setBookingHere(false)} failed={failed} />}
          props={{ patientUuid: routePatient, onClose: () => setBookingHere(false) }}
        />
      ) : null}
    </>
  );
  const teamPart = (
    <>
      {p.careTeam ? (
        <>
          <Group
            title={t('healthCareProxy', 'Health care proxy')}
            action={team ? add(team.proxy ? t('change', 'Change') : t('add', 'Add'), setRole('proxy'), t('setProxy', 'Set health care proxy')) : undefined}
          >
            {teamState((c) => <p className={c.proxy ? styles.line : kitStyles.small}>{c.proxy ? c.proxy.person.name : <NoneText>{t('noProxy', 'No health care proxy recorded.')}</NoneText>}</p>)}
          </Group>
          <Group
            title={t('primaryCareProvider', 'Primary care provider')}
            action={team ? add(team.pcp ? t('change', 'Change') : t('add', 'Add'), setRole('pcp'), t('changePcp', 'Change primary care provider')) : undefined}
          >
            {teamState((c) => <p className={c.pcp ? styles.line : kitStyles.small}>{c.pcp ? c.pcp.person.name : <NoneText>{t('noPcp', 'No primary care provider recorded.')}</NoneText>}</p>)}
          </Group>
        </>
      ) : null}

      <Group
        title={t('specialistsSeen', 'Specialists and clinicians seen')}
        action={p.careTeam && team ? add(t('add', 'Add'), setRole('specialist'), t('addSpecialist', 'Add specialist')) : undefined}
      >
        {team?.specialists.length ? (
          <ul className={styles.lines} aria-label={t('careTeam', 'Care team')}>
            {team.specialists.map((s) => (
              <li key={s.uuid} className={styles.line}>
                {s.person.name} <AlertBadge level="info">{t('specialist', 'Specialist')}</AlertBadge>
              </li>
            ))}
          </ul>
        ) : null}
        <Lines
          result={{ ...p.seen, data: p.seen.data?.filter((c) => !careTeamUuids.has(c.providerUuid)) }}
          shown={p.shown + 2}
          empty={team?.specialists.length ? '' : t('noCliniciansSeen', 'No clinician has seen this patient yet.')}
          failed={t('cliniciansFailed', "Clinicians seen didn't load. Try again.")}
          render={(c) => (
            <li key={c.providerUuid} className={styles.line}>
              {c.name}
              <div className={styles.lineSub}>
                {[t('lastSeenOn', 'Last seen {{date}}', { date: formatDisplayDate(c.lastSeen) }), c.seenFor.slice(0, 2).join(', ')].filter(Boolean).join(' · ')}
              </div>
            </li>
          )}
        />
      </Group>
    </>
  );
  if (part === 'team') {
    return (
      <Section id="amrs-careteam" title={t('careTeam', 'Care team')}>
        {teamPart}
      </Section>
    );
  }
  return (
    <Section id="amrs-careplan" title={t('carePlan', 'Care plan')}>
      {planPart}
      {part === 'all' ? teamPart : null}
    </Section>
  );
}

// ---------------- sheets ----------------

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export { todayIso };

export interface CarePlanDraft {
  programUuid: string;
  date: string;
  description: string;
  goals: Array<string>;
}

/** Add care plan: type (e.g. Oncology care plan), start date (today), description, goals -> Save (one tap). */
function AddCarePlanSheetBody({
  open,
  onClose,
  types,
  activePlans,
  pendingUuid,
  online,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  types: TrackedResult<Array<CarePlanType>>;
  /** BUG-0018: the patient's active plans, so a type that is already active is marked and cannot be saved again. */
  activePlans?: Array<CarePlan>;
  /**
   * BUG-0104 (TASK-0052): the client uuid this sheet holds for a plan type, if a try was made. An active plan with that
   * uuid is this sheet's own save whose reply was lost, not another plan: it does not block Save (the next tap reads it
   * back: "Saved. It reached the server the first time.").
   */
  pendingUuid?: (programUuid: string) => string | undefined;
  online: boolean;
  /** The caller re-checks the server right before the POST and throws EnrollmentConflictError if that type is active. */
  onSave: (d: CarePlanDraft) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [programUuid, setProgram] = useState<string | undefined>();
  const [date, setDate] = useState(todayIso());
  const [description, setDescription] = useState('');
  const [goals, setGoals] = useState<Array<string>>(['']);
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden' | 'exists'>('idle');
  const descId = useId();
  useEffect(() => {
    if (open) {
      setProgram(undefined);
      setDate(todayIso());
      setDescription('');
      setGoals(['']);
      setState('idle');
    }
  }, [open]);
  const future = date > todayIso();
  const activeOf = (uuid?: string) =>
    (activePlans ?? []).find((x) => x.active && x.programUuid === uuid && !(pendingUuid && x.uuid === pendingUuid(x.programUuid)));
  const pickedActive = activeOf(programUuid);
  const busy = useRef(false);
  const save = async () => {
    if (!programUuid || !date || future || pickedActive || busy.current) {
      return;
    }
    busy.current = true;
    setState('saving');
    try {
      await onSave({ programUuid, date, description, goals });
      onClose();
    } catch (e) {
      const s = httpStatus(e);
      setState(isEnrollmentConflict(e) || isOpenEnrollmentExists(e) || s === 400 ? 'exists' : s === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      busy.current = false;
    }
  };
  const saving = state === 'saving';
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('addCarePlan', 'Add care plan')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={saving || !programUuid || !date || future || Boolean(pickedActive) || !online}>
            {saving ? t('saving', 'Saving…') : t('saveCarePlan', 'Save care plan')}
          </Button>
        </>
      }
    >
      <div className={styles.formGrid}>
        {types.error && !types.data ? (
          <SectionError message={t('carePlanTypesFailed', "Care plan types didn't load. Try again.")} onRetry={types.retry} error={types.error} />
        ) : !types.data ? (
          <SkeletonList rows={2} label={t('loadingCarePlanTypes', 'Loading care plan types')} />
        ) : !types.data.length ? (
          <Alert level="info" role="status" title={t('noCarePlanTypes', 'No care plan types are set up on this server. Ask your clinic admin.')} />
        ) : (
          <ChoiceList label={t('carePlanType', 'Type of care plan')} options={types.data.map((x) => {
              const a = activeOf(x.uuid);
              return { key: x.uuid, label: x.name, sub: a ? t('planActiveSince', 'Already active since {{date}}', { date: formatDisplayDate(a.start) }) : undefined };
            })} value={programUuid} onChange={setProgram} />
        )}
        <Field
          label={t('startDate', 'Start date')}
          type="date"
          value={date}
          max={todayIso()}
          onChange={(e) => setDate(e.target.value)}
          error={future ? t('noFutureDate', 'The start date cannot be in the future.') : undefined}
          disabled={saving}
        />
        <div style={{ display: 'grid', gap: 6 }}>
          <label htmlFor={descId} className={styles.detailLabel}>
            {t('carePlanDescription', 'Plan (what and why)')}
          </label>
          <textarea
            id={descId}
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={2000}
            disabled={saving}
            placeholder={t('carePlanDescriptionPh', 'e.g. Adjuvant chemotherapy, 6 cycles, every 3 weeks')}
            style={{ font: 'inherit', padding: 10, borderRadius: 12, border: '1px solid var(--line-strong, #999)', background: 'var(--surface)', color: 'var(--ink)' }}
          />
        </div>
        {goals.map((g, i) => (
          <Field
            key={i}
            label={t('goalN', 'Goal {{n}}', { n: i + 1 })}
            value={g}
            maxLength={255}
            onChange={(e) => setGoals((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))}
            disabled={saving}
          />
        ))}
        {goals.length < 5 ? (
          <div>
            <Button size="sm" variant="ghost" onClick={() => setGoals((xs) => [...xs, ''])} disabled={saving}>
              {t('addGoal', 'Add another goal')}
            </Button>
          </div>
        ) : null}
        {!online ? <p className={kitStyles.small}>{t('offlineSave', 'Offline. Connect to save.')}</p> : null}
        {state === 'exists' || pickedActive ? (
          <Alert level="warning" role="alert" title={t('carePlanExists', 'This patient already has an active plan of this type. Mark it completed first, or choose another type.')} />
        ) : null}
        {state === 'unknown' ? <NotConfirmed safeAgain /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('carePlanNotSaved', 'Care plan not saved. The server did not respond. Your entries are kept. Try again.')} /> : null}
        {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('carePlanForbidden', "You don't have access to add care plans. Ask your clinic admin.")} /> : null}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const AddCarePlanSheet = perOpening(AddCarePlanSheetBody, (p) => ({ open: p.open }));

/**
 * BUG-0019: "Mark completed" ends a care plan (a clinical state change the phone cannot undo), so it asks first, with
 * the date, like End episode. Exactly one write: the button is disabled while saving and a second tap is ignored.
 */
function CompletePlanSheetBody({
  plan,
  onClose,
  online,
  onConfirm,
}: {
  plan: CarePlan | null;
  onClose: () => void;
  online: boolean;
  onConfirm: (p: CarePlan, date: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden'>('idle');
  const busy = useRef(false);
  useEffect(() => {
    if (plan) {
      setState('idle');
    }
  }, [plan]);
  const saving = state === 'saving';
  const name = plan ? plan.title || plan.type : '';
  const today = todayIso();
  const confirm = async () => {
    if (!plan || busy.current) {
      return;
    }
    busy.current = true;
    setState('saving');
    try {
      await onConfirm(plan, today);
      onClose();
    } catch (e) {
      setState(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      busy.current = false;
    }
  };
  return (
    <Sheet
      open={Boolean(plan)}
      onClose={onClose}
      title={t('markCompleted', 'Mark completed')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="danger" onClick={confirm} disabled={saving || !online}>
            {saving ? t('saving', 'Saving…') : t('markCompleted', 'Mark completed')}
          </Button>
        </>
      }
    >
      <div className={styles.formGrid}>
        <p>{t('completePlanQ', 'Mark {{name}} completed today, {{date}}?', { name, date: formatDisplayDate(today) })}</p>
        <p className={kitStyles.small}>{t('completePlanNote', 'The plan and its goals stay in the chart. It cannot be re-opened on the phone.')}</p>
        {!online ? <p className={kitStyles.small}>{t('offlineSave', 'Offline. Connect to save.')}</p> : null}
        {state === 'unknown' ? <NotConfirmed /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('notSavedTryAgain', 'Not saved. The server did not respond. Try again.')} /> : null}
        {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('noAccessSave', "You don't have access to change this. Ask your clinic admin.")} /> : null}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const CompletePlanSheet = perOpening(CompletePlanSheetBody, (p) => ({ open: Boolean(p.plan), item: p.plan?.uuid }));

/** Pick a person for a care team role: search -> tap a name -> Save (one tap). */
function CareRoleSheetBody({
  open,
  onClose,
  role,
  current,
  online,
  useSearch,
  onSave,
  onCreatePerson,
}: {
  open: boolean;
  onClose: () => void;
  role: CareRole;
  current?: string;
  online: boolean;
  useSearch: (q: string) => TrackedResult<Array<PersonPick>>;
  /** `uuid` (TASK-0052): the link's client uuid, the same on every retry from this sheet. */
  onSave: (p: PersonPick, uuid: string) => Promise<void>;
  /** TASK-0034: add someone who is not in the list (outside doctor, relative) as a person first. Absent = search only. */
  onCreatePerson?: (input: NewPersonInput, uuid: string) => Promise<{ uuid: string; name: string }>;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<PersonPick | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden' | 'conflict'>('idle');
  // TASK-0052 (ADR 0014): the new person and the link each keep one uuid across retries; new ones when the sheet opens again
  // (the link's uuid is per chosen person: choosing someone else is a different link)
  const [, renewIds, ids] = useClientUuid();
  const failState = (e: unknown) => {
    if (isSaveConflict(e)) {
      renewIds();
    }
    setState(httpStatus(e) === 403 ? 'forbidden' : isSaveConflict(e) ? 'conflict' : isNotConfirmed(e) ? 'unknown' : 'failed');
  };
  const [creating, setCreating] = useState(false);
  const [person, setPerson] = useState<NewPersonInput>(emptyPerson());
  const [touched, setTouched] = useState(false);
  // a person already created whose link failed: Save again links them, never creates a second record
  const [created, setCreated] = useState<{ uuid: string; name: string } | null>(null);
  const query = useDebounced(q, 300);
  const results = useSearch(open && !creating ? query : '');
  useEffect(() => {
    if (open) {
      setQ('');
      setPicked(null);
      setState('idle');
      setCreating(false);
      setPerson(emptyPerson());
      setTouched(false);
      setCreated(null);
      renewIds();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on open only
  }, [open]);
  const problems = newPersonProblems(person);
  const title = { pcp: t('setPcp', 'Primary care provider'), proxy: t('setProxy', 'Set health care proxy'), specialist: t('addSpecialist', 'Add specialist') }[role];
  const roleWord = { pcp: t('rolePcp', 'primary care provider'), proxy: t('roleProxy', 'health care proxy'), specialist: t('roleSpecialist', 'a specialist on the care team') }[role];
  const hint = {
    pcp: t('pcpHint', 'Search the clinicians of this clinic by name.'),
    proxy: t('proxyHint', 'Search anyone in the record (patients, relatives) by name. The proxy decides for the patient when they cannot.'),
    specialist: t('specialistHint', 'Search the clinicians of this clinic by name.'),
  }[role];
  const saving = state === 'saving';
  const save = async () => {
    if (creating) {
      setTouched(true);
      if (!onCreatePerson || (!created && Object.keys(problems).length)) {
        return;
      }
      setState('saving');
      try {
        let p = created;
        if (!p) {
          try {
            p = await onCreatePerson(person, ids.child('person'));
          } catch (e) {
            if (isSaveConflict(e)) {
              renewIds();
            }
            throw e;
          }
        }
        setCreated(p);
        await onSave({ personUuid: p.uuid, name: p.name }, ids.child(`link:${p.uuid}`));
        onClose();
      } catch (e) {
        failState(e);
      }
      return;
    }
    if (!picked) {
      return;
    }
    setState('saving');
    try {
      await onSave(picked, ids.child(`link:${picked.personUuid}`));
      onClose();
    } catch (e) {
      failState(e);
    }
  };
  // TASK-0051 handoff: a new person's typed details ask before X / Back / Cancel throws them away
  const guard = useDiscardGuard(open && !saving && creating && !created && Boolean(person.givenName.trim() || person.familyName.trim() || person.phone?.trim()), onClose);
  const newName = created?.name ?? newPersonName(person);
  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={title}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose} onClick={creating && !created ? () => setCreating(false) : guard.requestClose}>
            {creating && !created ? t('back', 'Back') : t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={saving || (!creating && !picked) || !online}>
            {saving ? t('saving', 'Saving…') : creating ? t('addAndSave', 'Add and save') : t('save', 'Save')}
          </Button>
        </>
      }
    >
      {creating ? (
        <div className={styles.formGrid}>
          {current ? <p className={kitStyles.small}>{t('currentlyName', 'Now: {{name}}. Saving replaces it.', { name: current })}</p> : null}
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('newPersonIntro', 'Someone who is not a patient here and not in the list. They are added as a person only: no patient record, no ID.')}
          </p>
          <NewPersonFields value={person} onChange={setPerson} problems={problems} showProblems={touched} disabled={saving || Boolean(created)} />
          {newName ? <p>{t('newPersonWillBeSaved', '{{name}} will be added as a person and saved as {{role}}.', { name: newName, role: roleWord })}</p> : null}
          {/* BUG-0220: only once the link step really failed, never while it is still saving */}
          {created && !saving ? <Alert level="warning" role="status" title={t('personAddedNotLinked', '{{name}} was added but not linked yet. Tap Add and save again.', { name: created.name })} /> : null}
          {!online ? <p className={kitStyles.small}>{t('offlineSave', 'Offline. Connect to save.')}</p> : null}
          {state === 'unknown' ? <NotConfirmed safeAgain /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('notSavedTryAgain', 'Not saved. The server did not respond. Try again.')} /> : null}
          {state === 'conflict' ? <Alert level="critical" role="alert" title={t('saveConflict', 'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.')} /> : null}
          {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('noAccessSave', "You don't have access to change this. Ask your clinic admin.")} /> : null}
        </div>
      ) : (
      <div className={styles.formGrid}>
        {current ? <p className={kitStyles.small}>{t('currentlyName', 'Now: {{name}}. Saving replaces it.', { name: current })}</p> : null}
        <Field label={t('searchByName', 'Search by name')} type="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} hint={hint} disabled={saving} />
        {query.trim().length < 2 ? null : results.error ? (
          <SectionError message={t('searchFailed', "Search didn't work. Check your connection and try again.")} onRetry={results.retry} error={results.error} />
        ) : !results.data ? (
          <SkeletonList rows={2} label={t('searching', 'Searching…')} />
        ) : !results.data.length ? (
          <p className={kitStyles.small}>{t('noMatches', 'No matches.')}</p>
        ) : (
          <List label={t('matches', 'Matches')}>
            {results.data.slice(0, 10).map((x) => (
              <ListRow
                key={x.personUuid}
                title={x.name}
                subtitle={x.sub}
                end={picked?.personUuid === x.personUuid ? '✓' : undefined}
                onClick={() => setPicked(x)}
                ariaLabel={t('chooseName', 'Choose {{name}}', { name: x.name }) + (picked?.personUuid === x.personUuid ? ` (${t('selected', 'selected')})` : '')}
              />
            ))}
          </List>
        )}
        {picked ? <p>{t('willBeSaved', '{{name}} will be saved as {{role}}.', { name: picked.name, role: roleWord })}</p> : null}
        {onCreatePerson ? (
          <div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setPicked(null);
                setState('idle');
                setCreating(true);
              }}
              disabled={saving}
            >
              {role === 'pcp' ? t('addOutsideDoctor', 'Not in the list? Add an outside doctor') : t('addNewPerson', 'Not in the list? Add a new person')}
            </Button>
          </div>
        ) : null}
        {!online ? <p className={kitStyles.small}>{t('offlineSave', 'Offline. Connect to save.')}</p> : null}
        {state === 'unknown' ? <NotConfirmed safeAgain /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('notSavedTryAgain', 'Not saved. The server did not respond. Try again.')} /> : null}
        {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('noAccessSave', "You don't have access to change this. Ask your clinic admin.")} /> : null}
        {state === 'conflict' ? <Alert level="critical" role="alert" title={t('saveConflict', 'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.')} /> : null}
      </div>
      )}
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const CareRoleSheet = perOpening(CareRoleSheetBody, (p) => ({ open: p.open }));
