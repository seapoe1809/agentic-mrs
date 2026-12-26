/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { ending } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { readFresh, saveAndSettle } from '../utils/settle';
import { useTrackedSWR } from './use-tracked-swr';

// Programs (TASK-0026 P3; desktop @openmrs/esm-patient-programs-app). Existing REST resources only:
//   GET  /program                         programs, their workflows and states
//   GET  /programenrollment?patient=      the patient's enrolments
//   POST /programenrollment               enrol (program, date, location, optional first state per workflow)
//   POST /programenrollment/{uuid}        complete (dateCompleted) or change state (states: [{state, startDate}])
// Payloads verified live 2026-12-05 (completing ends the open states; the server refuses a change to the same state).
// Nothing is written except from a sheet's confirm tap. Which program fits a patient is the clinician's choice:
// the phone only offers programs the patient is not already active in (as desktop does).

export interface ProgramStateOption {
  uuid: string;
  name: string;
  initial: boolean;
  terminal: boolean;
}

export interface ProgramWorkflow {
  uuid: string;
  name: string;
  states: Array<ProgramStateOption>;
}

export interface ProgramOption {
  uuid: string;
  name: string;
  workflows: Array<ProgramWorkflow>;
}

export interface CurrentState {
  workflowUuid: string;
  workflowName: string;
  stateUuid: string;
  stateName: string;
  since: string;
}

export interface EnrolmentRow {
  uuid: string;
  programUuid: string;
  program: string;
  enrolled: string;
  completed?: string;
  location?: string;
  outcome?: string;
  /** The open state of each workflow (none = no state recorded). */
  current: Array<CurrentState>;
  workflows: Array<ProgramWorkflow>;
}

interface RestState {
  uuid: string;
  concept?: { display?: string };
  initial?: boolean;
  terminal?: boolean;
  retired?: boolean;
}

interface RestWorkflow {
  uuid: string;
  concept?: { display?: string };
  retired?: boolean;
  states?: Array<RestState>;
}

interface RestProgram {
  uuid: string;
  display?: string;
  retired?: boolean;
  allWorkflows?: Array<RestWorkflow>;
}

interface RestEnrolment {
  uuid: string;
  display?: string;
  voided?: boolean;
  dateEnrolled: string;
  dateCompleted?: string | null;
  location?: { display?: string } | null;
  outcome?: { display?: string } | null;
  program?: RestProgram;
  states?: Array<{
    uuid: string;
    startDate?: string | null;
    endDate?: string | null;
    voided?: boolean;
    state?: { uuid: string; concept?: { display?: string }; programWorkflow?: { uuid?: string } };
  }>;
}

const WORKFLOWS_REP =
  'allWorkflows:(uuid,concept:(display),retired,states:(uuid,concept:(display),initial,terminal,retired))';
export const PROGRAM_REP = `custom:(uuid,display,retired,${WORKFLOWS_REP})`;
/**
 * TASK-0042 (perf, duplicate reads): ONE patient-enrolment read for the whole chart. Programs (this file), Episodes
 * of care and Care plans (episodes.resource.ts) all read this key, so SWR fetches it once per chart open. It is the
 * union of what each one maps: workflows + states + outcome (Programs), program name + attributes (episodes, care
 * plans). Change it only here.
 */
export const ENROLMENT_REP = `custom:(uuid,display,voided,dateEnrolled,dateCompleted,location:(uuid,display),outcome:(display),program:(uuid,name,display,${WORKFLOWS_REP}),states:(uuid,startDate,endDate,voided,state:(uuid,concept:(display),programWorkflow:(uuid))),attributes:(uuid,voided,attributeType:(uuid),value))`;

/** The shared SWR key (also used by episodes.resource.ts). */
export const patientEnrolmentsUrl = (patientUuid: string) => `${restBaseUrl}/programenrollment?patient=${patientUuid}&v=${ENROLMENT_REP}`;

export function mapWorkflows(raw: Array<RestWorkflow> | undefined): Array<ProgramWorkflow> {
  return (raw ?? [])
    .filter((w) => !w.retired)
    .map((w) => ({
      uuid: w.uuid,
      name: w.concept?.display ?? '',
      states: (w.states ?? [])
        .filter((s) => !s.retired)
        .map((s) => ({
          uuid: s.uuid,
          name: s.concept?.display ?? '',
          initial: Boolean(s.initial),
          terminal: Boolean(s.terminal),
        })),
    }));
}

export function mapPrograms(raw: { results?: Array<RestProgram> } | undefined): Array<ProgramOption> {
  return (raw?.results ?? [])
    .filter((p) => !p.retired)
    .map((p) => ({ uuid: p.uuid, name: p.display ?? '', workflows: mapWorkflows(p.allWorkflows) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function mapEnrolment(e: RestEnrolment): EnrolmentRow {
  const workflows = mapWorkflows(e.program?.allWorkflows);
  const open = (e.states ?? []).filter((s) => !s.voided && !s.endDate && s.state);
  const current: Array<CurrentState> = open
    .map((s) => {
      const wf = workflows.find((w) => w.uuid === s.state!.programWorkflow?.uuid);
      return {
        workflowUuid: s.state!.programWorkflow?.uuid ?? '',
        workflowName: wf?.name ?? '',
        stateUuid: s.state!.uuid,
        stateName: s.state!.concept?.display ?? '',
        since: s.startDate ?? '',
      };
    })
    .sort((a, b) => a.workflowName.localeCompare(b.workflowName));
  return {
    uuid: e.uuid,
    programUuid: e.program?.uuid ?? '',
    program: e.program?.display ?? e.display ?? '',
    enrolled: e.dateEnrolled,
    completed: e.dateCompleted ?? undefined,
    location: e.location?.display,
    outcome: e.outcome?.display,
    current,
    workflows,
  };
}

/** Active first (newest enrolment first), then completed (newest completion first). */
export function mapEnrolments(raw: { results?: Array<RestEnrolment> } | undefined): Array<EnrolmentRow> {
  return (raw?.results ?? [])
    .filter((e) => !e.voided)
    .map(mapEnrolment)
    .sort(
      (a, b) =>
        Number(Boolean(a.completed)) - Number(Boolean(b.completed)) ||
        (b.completed ?? '').localeCompare(a.completed ?? '') ||
        b.enrolled.localeCompare(a.enrolled),
    );
}

export function usePrograms(enabled = true) {
  return useTrackedSWR<{ results?: Array<RestProgram> }, Array<ProgramOption>>(
    enabled ? `${restBaseUrl}/program?v=${PROGRAM_REP}` : null,
    mapPrograms,
  );
}

export function usePatientEnrolments(patientUuid: string) {
  return useTrackedSWR<{ results?: Array<RestEnrolment> }, Array<EnrolmentRow>>(
    patientUuid ? patientEnrolmentsUrl(patientUuid) : null,
    mapEnrolments,
  );
}

/**
 * Programs the patient can be enrolled in now: not retired, and not already active (desktop rule). TASK-0041 #10:
 * never the internal programs (`hidden`: the episode-of-care and care-plan programs, which have their own screens;
 * enrolling here would make a duplicate episode) nor any listed in config `programs.hidden`.
 */
export function availablePrograms(
  programs: Array<ProgramOption>,
  enrolments: Array<EnrolmentRow>,
  hidden: Array<string> = [],
): Array<ProgramOption> {
  const active = new Set(enrolments.filter((e) => !e.completed).map((e) => e.programUuid));
  const skip = new Set(hidden.filter(Boolean));
  return programs.filter((p) => !active.has(p.uuid) && !skip.has(p.uuid));
}

/** TASK-0041 #10: the internal + configured program uuids hidden from Enrol and from the summary's Programs line. */
export function hiddenProgramUuids(cfg: {
  patientChart?: { episodeProgramUuid?: string; carePlanProgramUuids?: Array<string> };
  programs?: { hidden?: Array<string> };
}): Array<string> {
  return [cfg.patientChart?.episodeProgramUuid, ...(cfg.patientChart?.carePlanProgramUuids ?? []), ...(cfg.programs?.hidden ?? [])].filter(
    Boolean,
  ) as Array<string>;
}

/**
 * States a workflow can move to (the server's legal transitions): with no current state only an initial state;
 * otherwise any other non-retired state.
 */
export function nextStates(e: EnrolmentRow, workflowUuid: string): Array<ProgramStateOption> {
  const wf = e.workflows.find((w) => w.uuid === workflowUuid);
  const cur = e.current.find((c) => c.workflowUuid === workflowUuid)?.stateUuid;
  return (wf?.states ?? []).filter((s) => (cur ? s.uuid !== cur : s.initial));
}

export interface EnrolInput {
  /** TASK-0052: client uuid (ADR 0014). */
  uuid?: string;
  programUuid: string;
  dateEnrolled: string;
  locationUuid?: string;
  /** First state per workflow, chosen by the user (optional). */
  states: Array<{ stateUuid: string }>;
}

export function buildEnrolPayload(patientUuid: string, i: EnrolInput) {
  return {
    ...(i.uuid ? { uuid: i.uuid } : {}),
    patient: patientUuid,
    program: i.programUuid,
    dateEnrolled: i.dateEnrolled,
    ...(i.locationUuid ? { location: i.locationUuid } : {}),
    ...(i.states.length ? { states: i.states.map((s) => ({ state: s.stateUuid, startDate: i.dateEnrolled })) } : {}),
  };
}

const post = (url: string, body: unknown) =>
  openmrsFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

// SEC[P2|AUTHZ|SEC-0486]: program enrol / complete / state change from the phone rely on the server's "Manage Patient Programs" privilege only; the per-persona buttons are display only, and no audit beyond core created/changed-by — review against the persona matrix before production
/** The ONE write of the Enrol sheet. */
export function enrolInProgram(patientUuid: string, i: EnrolInput) {
  return post(`${restBaseUrl}/programenrollment`, buildEnrolPayload(patientUuid, i));
}

/** The validation code core sends when the completion is earlier than the enrolment (PatientProgramValidator). */
export const COMPLETED_BEFORE_ENROLLED = 'error.patientProgram.enrolledDateShouldBeBeforecompletionDate';

const restTime = (ms: number) => new Date(ms).toISOString().replace('Z', '+0000');
/** "2026-12-19T02:53:06.000+0000" -> ms (the REST offset has no colon; normalised so every engine parses it). */
const parseRest = (iso: string | undefined) => {
  if (!iso || !/T\d{2}:\d{2}/.test(iso)) {
    return Number.NaN;
  }
  return Date.parse(iso.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
};

/**
 * BUG-0221: what the Complete sheet sends as `dateCompleted` for the chosen calendar day. The server refuses a
 * completion earlier than the enrolment (400 "Invalid Submission", COMPLETED_BEFORE_ENROLLED), and an enrolment made
 * today usually has a time ("now", or 00:00 + the time of a REST enrolment), while the day alone means 00:00. So:
 * - a later day than the enrolment day: the day alone, as before (00:00 of that day is after the enrolment);
 * - the enrolment day, and it is today: now (one minute back, so a phone clock slightly ahead of the server is not "in
 *   the future"), never earlier than the enrolment time;
 * - the enrolment day, in the past: the enrolment time itself (the same instant is accepted).
 * `today` = the sheet's local today (YYYY-MM-DD). Not a clinical rule: it only keeps the chosen day valid.
 */
export function completionDateFor(day: string, enrolled: string | undefined, now: Date, today: string): string {
  const enrolledMs = parseRest(enrolled);
  if (!enrolled || day !== enrolled.slice(0, 10) || Number.isNaN(enrolledMs)) {
    return day;
  }
  if (day === today) {
    return restTime(Math.max(now.getTime() - 60_000, enrolledMs));
  }
  return restTime(enrolledMs);
}

/** After a lost reply: an enrolment with a completion date is completed (also used for care plans and episodes). */
export const endedOnce = (enrolmentUuid: string, write: () => Promise<unknown>) =>
  ending(enrolmentUuid, saveAndSettle({
    key: `enrolment-end|${enrolmentUuid}`,
    post: write,
    read: () => readFresh<{ dateCompleted?: string | null }>(`${restBaseUrl}/programenrollment/${enrolmentUuid}?v=custom:(uuid,dateCompleted)`),
    done: (e) => Boolean(e?.dateCompleted),
  }));

/** The ONE write of the Complete sheet (the server ends the open states on that date). */
export function completeEnrolment(enrolmentUuid: string, dateCompleted: string) {
  return endedOnce(enrolmentUuid, () => post(`${restBaseUrl}/programenrollment/${enrolmentUuid}`, { dateCompleted }));
}

/** The ONE write of the Change state sheet (the server closes the workflow's previous state). */
export function changeProgramState(enrolmentUuid: string, stateUuid: string, startDate: string) {
  return ending(enrolmentUuid, saveAndSettle({
    key: `enrolment-state|${enrolmentUuid}`,
    post: () => post(`${restBaseUrl}/programenrollment/${enrolmentUuid}`, { states: [{ state: stateUuid, startDate }] }),
    read: () =>
      readFresh<{ dateCompleted?: string | null; states?: Array<{ voided?: boolean; startDate?: string | null; endDate?: string | null; state?: { uuid?: string } }> }>(
        `${restBaseUrl}/programenrollment/${enrolmentUuid}?v=custom:(uuid,dateCompleted,states:(uuid,voided,startDate,endDate,state:(uuid)))`,
      ),
    // BUG-0477: a last state ("transferred out") completes the program, and the server ends it at once: its end date does
    // not mean that it was not saved. In a completed program the same status from the same day is this change; in an open
    // one an ended status is an earlier change (A, B, then A again on one day).
    done: (e) =>
      (e?.states ?? []).some(
        (x) => !x.voided && x.state?.uuid === stateUuid && (!x.endDate || (Boolean(e?.dateCompleted) && (x.startDate ?? '').slice(0, 10) === startDate.slice(0, 10))),
      ),
  }));
}
