/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { markRowSaved, rowKey } from '../resources/list-currency';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { SECOND_STEP_MS, TookTooLong, within } from '../utils/within';
import { useCardUuid } from '../assistant/card-uuid';
import { type VisitDiagnosis, VisitDiagnosesField, problemListAdditions, visitDiagnosesPayload } from './visit-diagnoses-field.component';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { AllergyChip } from '../components/allergy-state.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import { alertLevelForFlag, useFlagWord } from '../components/clinical-value.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { NoneText, EmptyLine, SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Section, Segmented, Skeleton, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { exitForm, useLeaveGuard } from '../hooks/useLeaveGuard';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import {
  type ActiveVisit,
  type AllergyItem,
  useActiveVisit,
  useAllergies,
  useConditions,
  useLatestVitals,
} from '../resources/patient-summary.resource';
import { AiSignedLine } from '../components/ai-signed.component';
import { useNotePeople } from '../components/note-people.component';
import {
  type AiProvenance,
  type VisitNoteRow,
  buildVisitNotePayload,
  type VisitNotePayload,
  withNoteUuids,
  saveHandoverNote,
  saveVisitNote,
  useVisitNotes,
} from '../resources/notes.resource';
import {
  type ClinicalNote,
  type NoteSectionKey,
  type ObjectiveFact,
  NOTE_SECTIONS,
  SBAR_KEYS,
  type SbarKey,
  type SbarNote,
  sbarHasContent,
  sbarNoteText,
  buildClinicalNotePayload,
  buildObjectiveFacts,
  buildVisitFacts,
  startOfTomorrow,
  type VisitOrderFact,
  hasNoteContent,
  notePreview,
  recordDateTime,
} from '../resources/clinical-note.resource';
import { ageInWords } from '../patient-summary/stale';
import { usePatientVisits } from '../resources/visits-history.resource';
import { newResultsSince } from '../chart/chart-lists.component';
import { usePatientLabResults, useActiveOrders } from '../resources/chart-lists.resource';
import { useMedicineHistory } from '../resources/medicines-history.resource';
import { usePatientAppointments } from '../resources/appointments.resource';
import { dosingLine } from '../resources/orders.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useAssistantDraft } from '../assistant/use-assistant-draft';
import { ALLERGIES_STAY, isNotesListKey, useRevalidatePatient } from '../resources/revalidate';
import { type AttachmentItem, useAttachments } from '../resources/attachments.resource';
import {
  addConditions,
  type ConditionInput,
  type DiagnosisOption,
  useDiagnosisSearch,
} from '../resources/conditions.resource';
import type { ChartDraft, ChartFacts } from '../notes-ai/charting-client';
import { useChartFacts } from '../notes-ai/chart-facts';
import {
  AiDraftNotice,
  DiagnosisChips,
  type DiagnosisPick,
  DraftWithAi,
  toConditionInputs,
} from '../notes-ai/chart-assist.component';
import { DictateButton, insertAt } from '../notes-ai/dictation.component';
import { AttachmentList, AttachSheet } from '../notes-ai/attachments.component';
import { httpStatus, isSupervisorRefusal, serverMessage } from '../utils/errors';
import { type SupervisorFeature, useSupervisorFeature } from '../components/supervisor.component';
import { SupervisorGate, useSupervisorBlockedText } from '../components/supervisor-picker.component';
import { isSaveConflict, saveOnce, saveOnceAndRenew, unknownOutcome } from '../utils/client-uuid';
import { signedInAs, useClientUuid, useFirstTryBy, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyEncounter, verifyVisit } from '../resources/verify.resource';
import { formatClinicalDateTime } from '../utils/format';
import PatientHeader from './patient-header.component';
import {
  NoActiveVisit,
  type VisitStartProps,
  unlessDeceased,
  useVisitStart,
} from '../components/visit-sheets.component';
import styles from './screens.scss';
import { useShowButton } from '../shell/buttons';
import { useConsultFeature, useUrgencyWord } from '../components/consult.component';
import { consultPath } from './consult-lists.component';
import {
  type ConsultItem,
  answerConsult,
  consultErrorText,
  forgetUnlinkedAnswer,
  rememberUnlinkedAnswer,
  useConsult,
  useConsultRefresh,
} from '../resources/consult.resource';
import { type NoteFraming, noteFraming, noteKindsFor, usePersonaPolicy } from '../shell/persona-policy';
// TASK-0029: notes grouped by episode of care
import {
  type Episode,
  type EpisodeLink,
  groupByEpisode,
  linkEncounterToEpisode,
  mapLinks,
  moveEncounterToEpisode,
  useEpisodes,
} from '../resources/episodes.resource';
import { formatDisplayDate } from '../utils/format';
import { startVisit, useRefreshVisits } from '../resources/visit.resource';
import chartStyles from '../patient-summary/patient-chart.scss';
import {
  MoveNoteSheet,
  type NoteMove,
  NoteMoveLine,
  type RawLinkHistory,
  noteMoves,
} from './move-note-sheet.component';
import { restBaseUrl } from '@openmrs/esm-framework';
import { useTrackedSWR } from '../resources/use-tracked-swr';

// ======================= list =======================

export interface NotesListViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  visit: TrackedResult<ActiveVisit | null>;
  allergies: TrackedResult<Array<AllergyItem>>;
  notes: TrackedResult<Array<VisitNoteRow>>;
  /** TASK-0029: episodes of care; with at least one, notes are grouped by episode (most recent first, expanded). */
  episodes?: TrackedResult<Array<Episode>>;
  episodeLinks?: Array<EpisodeLink>;
  /** TASK-0034: move a note to another episode (or out of one). Absent = no Move buttons. */
  onMoveNote?: (note: VisitNoteRow, target: string | null) => Promise<void>;
  online?: boolean;
  /** TASK-0038 #16: past moves per note (encounter uuid), newest first; empty until the API returns voided links. */
  moves?: Record<string, Array<NoteMove>>;
  /**
   * TASK-0044 #10: older notes. 'more' = the list is full (there may be older ones): "Show older notes"; 'loading' =
   * asked for more; 'end' = asked and none left ("No older notes."); absent = nothing shown.
   */
  older?: { state: 'more' | 'loading' | 'end'; onShowOlder: () => void };
}

/** One collapsible episode group of notes. */
function EpisodeNotes({
  title,
  sub,
  open,
  onToggle,
  notes,
  onMove,
  groupKey,
  moves,
}: {
  moves?: Record<string, Array<NoteMove>>;
  title: string;
  sub: string;
  open: boolean;
  onToggle: () => void;
  notes: Array<VisitNoteRow>;
  onMove?: (n: VisitNoteRow) => void;
  /** TASK-0036 follow-up: `data-episode` on the group, so `?episode=` can scroll to it. */
  groupKey: string;
}) {
  const { t } = useTranslation();
  const bodyId = useId();
  return (
    <li className={styles.episodeGroup} data-episode={groupKey}>
      <Card>
        <button
          type="button"
          className={chartStyles.episodeHead}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
        >
          <span>
            <span className={chartStyles.episodeTitle}>{title}</span>
            <span className={chartStyles.lineSub} style={{ display: 'block' }}>
              {sub}
            </span>
          </span>
          <AlertBadge level="neutral">
            {notes.length === 1
              ? t('oneNote', '1 note')
              : t('countNotesShort', '{{count}} notes', { defaultValue_one: '{{count}} note', count: notes.length })}{' '}
            {open ? '▴' : '▾'}
          </AlertBadge>
        </button>
        {open && !notes.length ? (
          <p id={bodyId} className={kitStyles.small}>
            <NoneText>{t('noNotesInEpisode', 'No notes in this episode yet.')}</NoneText>
          </p>
        ) : open ? (
          <ul id={bodyId} className={styles.notes} aria-label={title}>
            {notes.map((n) => (
              <NoteItem key={n.uuid} n={n} onMove={onMove} moves={moves?.[n.uuid]} />
            ))}
          </ul>
        ) : null}
      </Card>
    </li>
  );
}

function GroupedNotes({
  notes,
  episodes,
  links,
  onMove,
  focus,
  expand,
  moves,
}: {
  moves?: Record<string, Array<NoteMove>>;
  notes: Array<VisitNoteRow>;
  episodes: Array<Episode>;
  links: Array<EpisodeLink>;
  onMove?: (n: VisitNoteRow) => void;
  /** TASK-0036 follow-up: `?episode=<uuid>` (summary Episodes section): open that group only and scroll to it. */
  focus?: string;
  /** TASK-0036 follow-up (DEFERRED TASK-0034): after "Move note", open the destination group ('none' = not in an episode). */
  expand?: { key: string };
}) {
  const { t } = useTranslation();
  const groups = useMemo(
    () =>
      groupByEpisode(notes, episodes, links).filter(
        (g) => g.items.length || g.episode?.open || (focus && g.episode?.uuid === focus),
      ),
    [notes, episodes, links, focus],
  );
  const key = (g: (typeof groups)[number]) => g.episode?.uuid ?? 'none';
  const focused = focus && groups.some((g) => key(g) === focus) ? focus : undefined;
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const list = useRef<HTMLUListElement>(null);
  const scrolled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focused || scrolled.current === focused) {
      return;
    }
    scrolled.current = focused;
    // after the shell's scroll-to-top on a new route (a parent effect, so it runs after this one)
    const id = window.setTimeout(() => {
      const el = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-episode]') ?? []).find(
        (x) => x.dataset.episode === focused,
      );
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'start' });
      }
      el?.querySelector<HTMLElement>('button[aria-expanded]')?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(id);
  }, [focused]);
  useEffect(() => {
    if (expand) {
      setToggled((m) => ({ ...m, [expand.key]: true }));
    }
  }, [expand]);
  return (
    <ul ref={list} className={styles.notes} aria-label={t('notesByEpisode', 'Notes by episode of care')}>
      {groups.map((g, i) => {
        const k = key(g);
        const open = toggled[k] ?? (focused ? k === focused : i === 0);
        const e = g.episode;
        const title = e ? e.title || t('episodeOfCare', 'Episode of care') : t('notInEpisode', 'Not in an episode');
        const sub = e
          ? e.open
            ? t('openSince', 'Open since {{date}}', { date: formatDisplayDate(e.start) })
            : `${formatDisplayDate(e.start)} – ${formatDisplayDate(e.end)}`
          : t('notInEpisodeSub', 'Notes outside any episode');
        return (
          <EpisodeNotes
            key={k}
            groupKey={k}
            title={title}
            sub={sub}
            open={open}
            onToggle={() => setToggled((m) => ({ ...m, [k]: !open }))}
            notes={g.items}
            onMove={onMove}
            moves={moves}
          />
        );
      })}
    </ul>
  );
}

/** One note: type + date + author, a preview (the assessment for a clinician note), the full text on request. */
function NoteItem({
  n,
  onMove,
  moves,
}: {
  n: VisitNoteRow;
  onMove?: (n: VisitNoteRow) => void;
  moves?: Array<NoteMove>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const people = useNotePeople()(n);
  const { structured, preview } = notePreview(n.text);
  const long = structured || preview !== n.text.replace(/\s+/g, ' ').trim();
  const textId = useId();
  const moveButton = onMove ? (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => onMove(n)}
      aria-label={t('moveNoteFrom', 'Move note from {{when}} to another episode', {
        when: formatClinicalDateTime(n.datetime, t),
      })}
    >
      {t('moveShort', 'Move')}
    </Button>
  ) : null;
  return (
    <li>
      <Card className={styles.noteCard}>
        <p className={styles.noteMeta}>
          {/* TASK-0038 #13: the note type is plain meta text (every note had the same badge: noise, no signal) */}
          <b>{formatClinicalDateTime(n.datetime, t)}</b>
          <span>
            {' · '}
            {[structured ? t('clinicianNote', 'Clinician note') : t('visitNote', 'Visit note'), people.by, n.visitType]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </p>
        {people.supervisor ? <p className={styles.noteMeta}>{people.supervisor}</p> : null}
        {n.aiAssisted ? <AiSignedLine author={n.author} /> : null}
        <NoteMoveLine moves={moves} />
        <p className={styles.noteText} id={textId}>
          {open ? n.text : preview}
        </p>
        {long || moveButton ? (
          <div className={styles.noteActions}>
            {long ? (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={open}
                aria-controls={textId}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? t('showLess', 'Show less') : t('readFullNote', 'Read full note')}
              </Button>
            ) : null}
            {moveButton}
          </div>
        ) : null}
      </Card>
    </li>
  );
}

/** Notes (TASK-0013/0020, docs/design/screens/notes.md): recent visit notes, newest first; "Write note" in the thumb zone. */
export function NotesListView({
  patientUuid,
  patient,
  patientLoading,
  visit,
  allergies,
  notes,
  episodes,
  episodeLinks,
  onMoveNote,
  online = true,
  moves,
  older,
}: NotesListViewProps) {
  const showButton = useShowButton();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [moving, setMoving] = useState<VisitNoteRow | null>(null);
  const [expand, setExpand] = useState<{ key: string } | undefined>(undefined);
  const [params] = useSearchParams();
  const focus = params.get('episode') ?? undefined;
  const name = patient ? displayName(patient) : '';
  const compose = () => navigate(`/patient/${encodeURIComponent(patientUuid)}/notes/new`);
  return (
    <AppShell
      title={t('visitNotes', 'Visit notes')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        showButton('note.write') ? (
          <Button variant="primary" size="lg" onClick={compose}>
            <PlusIcon />
            {t('writeNote', 'Write note')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit.data}>
        <AllergyChip patientUuid={patientUuid} allergies={allergies} />
      </PatientHeader>
      <Section
        title={t('recentNotes', 'Recent notes')}
        meta={notes.data ? t('countNotes', '{{count}} shown', { count: notes.data.length }) : undefined}
      >
        {notes.error ? (
          <SectionError message={t('notesFailed', "Notes didn't load. Try again.")} onRetry={notes.retry} error={notes.error} />
        ) : !notes.data ? (
          <SkeletonList rows={3} label={t('loadingNotes', 'Loading notes')} />
        ) : notes.data.length === 0 ? (
          <EmptyLine
            action={
              showButton('note.write') ? (
                <Button variant="moss" onClick={compose}>
                  {t('writeFirstNote', 'Write the first note')}
                </Button>
              ) : undefined
            }
          >
            {t('noNotes', 'No visit notes yet for this patient.')}
          </EmptyLine>
        ) : episodes?.data?.length ? (
          <GroupedNotes
            notes={notes.data}
            episodes={episodes.data}
            links={episodeLinks ?? []}
            onMove={onMoveNote ? setMoving : undefined}
            focus={focus}
            expand={expand}
            moves={moves}
          />
        ) : (
          <ul className={styles.notes} aria-label={t('recentNotes', 'Recent notes')}>
            {notes.data.map((n) => (
              <NoteItem key={n.uuid} n={n} moves={moves?.[n.uuid]} />
            ))}
          </ul>
        )}
        {notes.data?.length && older ? (
          older.state === 'end' ? (
            <p className={kitStyles.small} role="status" data-testid="notes-no-older">
              <NoneText>{t('noOlderNotes', 'No older notes.')}</NoneText>
            </p>
          ) : (
            <Button variant="secondary" block onClick={older.onShowOlder} disabled={older.state === 'loading'} data-testid="notes-show-older">
              {older.state === 'loading' ? t('loading', 'Loading…') : t('showOlderNotes', 'Show older notes')}
            </Button>
          )
        ) : null}
      </Section>
      {onMoveNote && episodes?.data?.length ? (
        <MoveNoteSheet
          note={moving}
          episodes={episodes.data}
          links={episodeLinks ?? []}
          online={online}
          onClose={() => setMoving(null)}
          onMove={async (n, target) => {
            await onMoveNote(n, target);
            setExpand({ key: target ?? 'none' });
          }}
        />
      ) : null}
    </AppShell>
  );
}

// ======================= compose =======================

export type NoteMode = 'clinician' | 'free' | 'handover';

export interface ObjectiveFactsResult {
  data?: Array<ObjectiveFact>;
  error?: Error;
  isLoading?: boolean;
}

export interface NoteComposeViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  visit: TrackedResult<ActiveVisit | null>;
  allergies: TrackedResult<Array<AllergyItem>>;
  /** Text proposed by the assistant (review tier). Shown as a marked draft; never saved without the Save tap. */
  draft?: string;
  /** Sections proposed by the assistant (draft_clinical_note). Marked as a draft; never saved without the Save tap. */
  clinicalDraft?: ClinicalNote;
  chartBasePath: string;
  online: boolean;
  /** `ai` is set when the text came from an AI draft (TASK-0027: stored with the note as the AIAST marker). */
  onSave: (text: string, ai?: AiProvenance) => Promise<void>;
  /** Structured clinician note (TASK-0020). When given, the screen offers "Clinician note" and opens on it. */
  onSaveClinical?: (
    note: ClinicalNote,
    facts: Array<ObjectiveFact>,
    diagnoses?: Array<ConditionInput>,
    ai?: AiProvenance,
    /** TASK-0036 #16: diagnoses for this visit, saved in the note's own encounter (one POST). */
    visitDiagnoses?: Array<VisitDiagnosis>,
  ) => Promise<void>;
  /** TASK-0036 #16: diagnosis search for "Diagnoses for this visit"; absent = no field. */
  useDxSearch?: (q: string) => TrackedResult<Array<DiagnosisOption>>;
  /** TASK-0041 #13: active coded problems offered as one-tap chips in "Diagnoses for this visit". */
  activeProblems?: Array<DiagnosisOption>;
  /** Read-only facts for Objective (latest vitals, flagged labs). */
  facts?: ObjectiveFactsResult;
  /** Start a visit from the phone (W-08). */
  visitStart?: VisitStartProps;
  /**
   * TASK-0038 #18: with no visit the composer is usable at once; Save starts this visit first (named on the button's
   * note), then saves the note in it. Absent = the old gate (start a visit before saving).
   */
  startOnSave?: { visitTypeName: string; locationName?: string };
  /** TASK-0023: chart facts for "Draft with AI"; when given, the AI panel and the Dictate buttons are shown. */
  aiFacts?: ChartFacts;
  /** TASK-0023: the patient's scanned records/photos; when given, the "Scanned records" card is shown. */
  attachments?: TrackedResult<Array<AttachmentItem>>;
  onAttached?: () => void | Promise<void>;
  /** TASK-0042 #11: open on this kind (`notes/new?kind=handover`); ignored when the screen offers no kinds. */
  initialMode?: NoteMode;
  /** TASK-0042 #11: hand-over save (its own encounter type); absent = onSave (visit note, as before). */
  onSaveHandover?: (text: string) => Promise<void>;
  /** TASK-0071: a mid-level's supervising doctor: Save note is off while it blocks ("Choose your supervising doctor first"). */
  supervisor?: SupervisorFeature;
  /**
   * TASK-0072: this note answers a consult (`notes/new?consult=`): the question is shown above the note, the hand-over
   * kind is not offered (the answer must be a visit note, ADR 0017 §5), and Save note then answers and closes it.
   */
  consult?: { item: TrackedResult<ConsultItem>; patientMismatch: boolean };
}

/** `?kind=` values for notes/new (contract for the ward sheet and the assistant, TASK-0042 #4/#16). */
export function noteModeFromParam(kind: string | null | undefined): NoteMode | undefined {
  return kind === 'handover' || kind === 'clinician' || kind === 'free' ? kind : undefined;
}

/**
 * BUG-0171: copy per note framing (shell/persona-policy.ts noteFraming). 'visit' keeps the words used before (doctor,
 * mid-level, admin, users matching no persona). Nursing notes are narrative (what you saw, what you did, how the
 * patient responded: the DAR / focus layout), the admin note is plain and non-clinical.
 */
export function useNoteFramingCopy(f: NoteFraming) {
  const { t } = useTranslation();
  const structuredHint = (type: string) =>
    t('structuredNoteHintTyped', 'Saved as one {{type}} in the current visit, under your name, with these headings. Empty sections are left out.', {
      type,
      interpolation: { escapeValue: false },
    });
  const structured = {
    visit: {
      title: t('newClinicianNote', 'New clinician note'),
      tab: t('clinicianNote', 'Clinician note'),
      hint: t('clinicianNoteHint', 'Saved as one visit note in the current visit, under your name, with these headings. Empty sections are left out.'),
    },
    progress: {
      title: t('newProgressNote', 'New progress note'),
      tab: t('progressNote', 'Progress note'),
      hint: structuredHint(t('progressNoteLower', 'progress note')),
    },
    consult: {
      title: t('newConsultNote', 'New consult note'),
      tab: t('consultNote', 'Consult note'),
      hint: structuredHint(t('consultNoteLower', 'consult note')),
    },
    discharge: {
      title: t('newDischargeNote', 'New discharge note'),
      tab: t('dischargeNote', 'Discharge note'),
      hint: structuredHint(t('dischargeNoteLower', 'discharge note')),
    },
    referral: {
      title: t('newReferralNote', 'New referral note'),
      tab: t('referralNote', 'Referral note'),
      hint: structuredHint(t('referralNoteLower', 'referral note')),
    },
  }[f.structured];
  const quick = {
    visit: {
      title: t('newVisitNote', 'New visit note'),
      tab: t('quickNote', 'Quick note'),
      ph: t('notePh', 'Subjective, findings, assessment, plan…'),
      hint: t('noteHint', 'Saved as a visit note in the current visit, under your name.'),
    },
    nursing: {
      title: t('newNursingNote', 'New nursing note'),
      tab: t('nursingNote', 'Nursing note'),
      ph: t('nursingNotePh', 'What you saw, what you did and how the patient responded…'),
      hint: t('nursingNoteHint', 'Saved as a nursing note in the current visit, under your name.'),
    },
    pharmacy: {
      title: t('newPharmacyNote', 'New pharmacy note'),
      tab: t('pharmacyNote', 'Pharmacy note'),
      ph: t('pharmacyNotePh', 'Medicines reviewed, advice given, follow-up…'),
      hint: t('pharmacyNoteHint', 'Saved as a pharmacy note in the current visit, under your name.'),
    },
    admin: {
      title: t('newAdminNote', 'New admin note'),
      tab: t('adminNote', 'Admin note'),
      ph: t('adminNotePh', 'What happened at the desk, e.g. called to rebook…'),
      hint: t('adminNoteHint', 'Saved as an admin note in the current visit, under your name.'),
    },
  }[f.quick];
  return { structured, quick };
}

function useSectionCopy() {
  const { t } = useTranslation();
  return (k: NoteSectionKey) => {
    switch (k) {
      case 'subjective':
        return {
          label: t('noteSubjective', 'Subjective'),
          ph: t('noteSubjectivePh', 'Complaint and history, in the patient’s words…'),
        };
      case 'objective':
        return { label: t('noteObjective', 'Objective'), ph: t('noteObjectivePh', 'Examination findings…') };
      case 'assessment':
        return {
          label: t('noteAssessment', 'Assessment'),
          ph: t('noteAssessmentPh', 'Working diagnosis or impression…'),
        };
      case 'reasoning':
        return {
          label: t('noteReasoning', 'Clinical reasoning'),
          ph: t('noteReasoningPh', 'Differential: what supports or argues against each, what you ruled out and why…'),
        };
      case 'plan':
        return { label: t('notePlan', 'Plan'), ph: t('notePlanPh', 'Tests, treatment, follow-up, when to come back…') };
    }
  };
}

function ObjectiveFacts({
  facts: all,
  excluded,
  onToggle,
  disabled,
  section,
}: {
  facts?: ObjectiveFactsResult;
  excluded: Set<string>;
  onToggle: (id: string) => void;
  disabled: boolean;
  /** TASK-0039 #9: "plan" = the "This visit" lines under Plan; default = the Objective facts. */
  section?: 'plan';
}) {
  const { t } = useTranslation();
  if (!all) {
    return null;
  }
  const facts: ObjectiveFactsResult = all.data
    ? { ...all, data: all.data.filter((f) => (section === 'plan' ? f.section === 'plan' : f.section !== 'plan')) }
    : all;
  if (section === 'plan') {
    // nothing done in this visit yet (or still loading): no empty line under Plan
    if (!facts.data?.length) {
      return null;
    }
    return (
      <fieldset className={styles.factList} data-testid="this-visit-facts">
        <legend className={kitStyles.small}>
          {t('thisVisitLegend', 'This visit, from the chart. Untick what you leave out.')}
        </legend>
        {facts.data.map((f) => (
          <label key={f.id} className={styles.factRow}>
            <input type="checkbox" checked={!excluded.has(f.id)} onChange={() => onToggle(f.id)} disabled={disabled} />
            <span>{f.text}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  if (facts.error && !facts.data) {
    return (
      <Alert
        level="info"
        role="status"
        title={t('factsFailed', "Vitals and lab results didn't load. You can still write the note.")}
      />
    );
  }
  if (!facts.data) {
    return (
      <div aria-busy="true" role="status" aria-label={t('loadingFacts', 'Loading vitals and lab results')}>
        <Skeleton height={14} />
      </div>
    );
  }
  if (facts.data.length === 0) {
    return <p className={kitStyles.small}><NoneText>{t('noFacts', 'No vitals or flagged lab results to copy in.')}</NoneText></p>;
  }
  return (
    <fieldset className={styles.factList}>
      <legend className={kitStyles.small}>
        {facts.data.some((f) => f.old)
          ? t(
              'factsLegendOld',
              'From the chart (read-only). Old facts start unticked: tick them only if they still apply.',
            )
          : t('factsLegend', 'From the chart (read-only). Untick what you leave out.')}
      </legend>
      {facts.data.map((f) => {
        const lvl = f.level ? alertLevelForFlag(f.level) : null;
        return (
          <label key={f.id} className={styles.factRow}>
            <input type="checkbox" checked={!excluded.has(f.id)} onChange={() => onToggle(f.id)} disabled={disabled} />
            <span>
              {f.text}
              {f.old ? (
                <>
                  {' '}
                  <AlertBadge level="warning">{t('oldWord', 'Old')}</AlertBadge>{' '}
                  <span className={kitStyles.small}>{ageInWords(f.at, t)}</span>
                </>
              ) : null}
              {lvl === 'critical' ? (
                <>
                  {' '}
                  <AlertBadge level="critical">{t('critical', 'Critical')}</AlertBadge>
                </>
              ) : null}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

/**
 * New visit note, attached to the active visit. Two kinds: the structured clinician note (Subjective, Objective with
 * read-only chart facts, Assessment, Clinical reasoning, Plan) and a quick free-text note. Save (a human tap) creates
 * one Visit Note encounter. A draft from the assistant arrives prefilled and clearly marked.
 */
export function NoteComposeView({
  patientUuid,
  patient,
  patientLoading,
  visit,
  allergies,
  draft,
  clinicalDraft,
  online,
  onSave,
  onSaveClinical,
  facts,
  visitStart,
  aiFacts,
  attachments,
  onAttached,
  useDxSearch,
  activeProblems,
  startOnSave,
  initialMode,
  onSaveHandover,
  supervisor,
  consult,
}: NoteComposeViewProps) {
  const showButton = useShowButton();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sectionCopy = useSectionCopy();
  // TASK-0062: the persona's note_policy: which kinds of note are offered, and whether visit diagnoses are (display only)
  const policy = usePersonaPolicy();
  // TASK-0072: a consult answer is a visit note (the server takes only the note types in its GP), so no hand-over
  const allKinds = noteKindsFor(policy);
  const kinds = consult ? allKinds.filter((k) => k !== 'handover') : allKinds;
  const visitDiagnoses = policy.visitDiagnoses;
  const urgencyWord = useUrgencyWord();
  // BUG-0171: the title, tab, placeholder and save hint name the persona's note type (clerk = admin note, nurse =
  // nursing / progress note, pharmacist = pharmacy / consult note); what is saved does not change
  const framing = useNoteFramingCopy(noteFraming(policy));
  // an assistant draft keeps its own kind; the kinds are offered only with the clinician note
  const [mode, setMode] = useState<NoteMode>(() => {
    const want: NoteMode =
      initialMode && onSaveClinical && !draft && !clinicalDraft ? initialMode : onSaveClinical && !draft ? 'clinician' : 'free';
    // a kind this persona does not write (e.g. ?kind=handover for a clerk) opens on the first kind it does write
    return kinds.includes(want) || draft || clinicalDraft ? want : kinds.find((k) => k !== 'clinician' || onSaveClinical) ?? 'free';
  });
  const [text, setText] = useState(draft ?? '');
  const [note, setNote] = useState<ClinicalNote>(clinicalDraft ?? {});
  // TASK-0041 #16: hand-over (SBAR)
  const [sbar, setSbar] = useState<SbarNote>({});
  const handover = mode === 'handover';
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  // TASK-0038 #1: facts older than the window start unticked (once, when they arrive; the clinician may tick them)
  const factsSeeded = useRef(false);
  useEffect(() => {
    if (!factsSeeded.current && facts?.data) {
      factsSeeded.current = true;
      const old = facts.data.filter((f) => f.old).map((f) => f.id);
      if (old.length) {
        setExcluded(new Set(old));
      }
    }
  }, [facts?.data]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<'failed' | 'unknown' | 'forbidden' | 'conflict' | null>(null);
  // TASK-0071: the server refused for the supervising doctor: its own words (globalErrors[0].message)
  const [supervisorRefusal, setSupervisorRefusal] = useState<string | null>(null);
  const supervisorText = useSupervisorBlockedText();
  const supervisorNote = supervisor ? supervisorText(supervisor) : undefined;
  const [discard, setDiscard] = useState(false);
  // TASK-0023: AI draft (fills empty boxes only), suggested diagnoses the clinician ticks, dictation targets.
  const [aiDraft, setAiDraft] = useState<ChartDraft | null>(null);
  const [aiNote, setAiNote] = useState<ClinicalNote>({});
  const [dx, setDx] = useState<Array<DiagnosisPick>>([]);
  const [visitDx, setVisitDx] = useState<Array<VisitDiagnosis>>([]);
  const [attaching, setAttaching] = useState(false);
  const areas = useRef<Partial<Record<NoteSectionKey | 'free', HTMLTextAreaElement | null>>>({});
  const fieldId = useId();
  const name = patient ? displayName(patient) : '';
  const listPath = `/patient/${encodeURIComponent(patientUuid)}/notes`;
  // TASK-0038 #18: no visit + Save may start one = the note can be saved (the Save tap starts the visit first)
  const startsVisit = visit.data === null && Boolean(startOnSave) && Boolean(visitStart);
  const hasVisit = Boolean(visit.data) || startsVisit;
  const clinician = mode === 'clinician' && Boolean(onSaveClinical);
  const fromDraft = clinician ? Boolean(clinicalDraft) : Boolean(draft);
  const edited = fromDraft && (clinician ? JSON.stringify(note) !== JSON.stringify(clinicalDraft) : text !== draft);
  const included = useMemo(() => (facts?.data ?? []).filter((f) => !excluded.has(f.id)), [facts?.data, excluded]);
  const typed = clinician ? NOTE_SECTIONS.some((k) => (note[k] ?? '').trim()) : Boolean(text.trim());
  // BUG-0068: the phone's back gesture / browser Back asks too
  const leaveGuard = useLeaveGuard(typed && !saving, { onBack: () => setDiscard(true) });
  // The chart facts added to Objective are not a note by themselves: something the clinician wrote is required, or an
  // empty form would save an app-generated note under the clinician's name (found in e2e 2026-12-04, BUG-0010).
  const hasContent = handover ? sbarHasContent(sbar) : clinician ? typed && hasNoteContent(note, included) : Boolean(text.trim());
  const aiEdited = Boolean(aiDraft) && NOTE_SECTIONS.some((k) => aiNote[k] !== undefined && aiNote[k] !== note[k]);
  // TASK-0027 item 8: text from the chart-assist draft or the assistant is marked as AI-drafted when saved, even if
  // edited (the clinician reviewed and signed it); an AI draft that filled no section does not count
  const ai: AiProvenance | undefined = clinician
    ? aiDraft && NOTE_SECTIONS.some((k) => aiNote[k] !== undefined)
      ? { engine: [aiDraft.provider, aiDraft.model].filter(Boolean).join('/') || undefined }
      : clinicalDraft
        ? { engine: 'assistant' }
        : undefined
    : draft
      ? { engine: 'assistant' }
      : undefined;
  const applyAiDraft = (d: ChartDraft) => {
    const filled: ClinicalNote = {};
    for (const k of NOTE_SECTIONS) {
      if (!(note[k] ?? '').trim() && d.sections?.[k]) {
        filled[k] = d.sections[k];
      }
    }
    setNote((prev) => ({ ...prev, ...filled }));
    setAiNote(filled);
    setAiDraft(d);
    setDx([]);
  };
  // TASK-0038 #18: arriving from "Write" puts the caret in the first field (Subjective, or the Quick note box); not over
  // an assistant draft (the clinician reads it first)
  useEffect(() => {
    if (fromDraft) {
      return;
    }
    const put = () => {
      // never take the caret from a field the clinician already tapped
      const active = document.activeElement;
      if (active && /^(?:INPUT|TEXTAREA|SELECT|BUTTON)$/.test(active.tagName)) {
        return;
      }
      areas.current[clinician ? 'subjective' : 'free']?.focus({ preventScroll: false });
    };
    // again once the chart around it has loaded (a cold start re-renders the page after the first paint)
    const ids = [80, 700].map((ms) => window.setTimeout(put, ms));
    return () => ids.forEach((id) => window.clearTimeout(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on arrival and when the kind of note changes
  }, [mode]);
  const dictateInto = (k: NoteSectionKey | 'free', words: string) => {
    const el = areas.current[k];
    if (k === 'free') {
      setText((prev) => insertAt(prev, words, el?.selectionStart, el?.selectionEnd).value);
    } else {
      setNote((prev) => ({ ...prev, [k]: insertAt(prev[k] ?? '', words, el?.selectionStart, el?.selectionEnd).value }));
    }
  };

  const sbarCopy: Record<SbarKey, { label: string; ph: string }> = {
    situation: { label: t('sbarSituation', 'Situation'), ph: t('sbarSituationPh', 'What is happening now, and why you are handing over') },
    background: { label: t('sbarBackground', 'Background'), ph: t('sbarBackgroundPh', 'Why they are here, key history, what was done') },
    assessment: { label: t('sbarAssessment', 'Assessment'), ph: t('sbarAssessmentPh', 'What you think is going on; how stable') },
    recommendation: { label: t('sbarRecommendation', 'Recommendation'), ph: t('sbarRecommendationPh', 'What needs doing next, by whom, by when') },
  };
  let reason: string | undefined;
  if (!online) {
    reason = t('offlineNote', 'Offline. Connect to save the note.');
  } else if (supervisorNote) {
    reason = supervisorNote;
  } else if (startsVisit) {
    reason = startOnSave!.locationName
      ? t('noteStartsVisitAt', 'Save starts a new {{type}} at {{location}} and saves the note in it.', {
          type: startOnSave!.visitTypeName,
          location: startOnSave!.locationName,
          interpolation: { escapeValue: false },
        })
      : t('noteStartsVisit', 'Save starts a new {{type}} and saves the note in it.', {
          type: startOnSave!.visitTypeName,
          interpolation: { escapeValue: false },
        });
  } else if (visit.data === null) {
    reason = t('needVisitNotePhone', 'Notes are saved to a visit. Start a visit first.');
  } else if (clinician && !typed) {
    reason = t('noteNeedsText', 'Write at least one part of the note. Chart facts are added for you.');
  }

  const submit = async () => {
    setSaveError(null);
    setSupervisorRefusal(null);
    if (!hasContent || !hasVisit || !online || supervisorNote) {
      return;
    }
    setSaving(true);
    try {
      if (handover) {
        await (onSaveHandover ?? onSave)(sbarNoteText(sbar, included));
      } else if (clinician) {
        if (!visitDiagnoses) {
          // TASK-0062: no visit diagnoses for this persona (the fields are not shown; nothing diagnosis-like is sent)
          await (ai ? onSaveClinical!(note, included, undefined, ai) : onSaveClinical!(note, included));
        } else if (visitDx.length) {
          // TASK-0041 #13: ticked "Also add to problem list" rows join the condition writes (after the note saves)
          const adds = [...(dx.length ? toConditionInputs(dx) : []), ...problemListAdditions(visitDx)].filter(
            (c, i, all) => !c.concept || all.findIndex((x) => x.concept?.uuid === c.concept!.uuid) === i,
          );
          await onSaveClinical!(note, included, adds.length ? adds : undefined, ai, visitDx);
        } else if (dx.length || ai) {
          await onSaveClinical!(note, included, dx.length ? toConditionInputs(dx) : undefined, ai);
        } else {
          await onSaveClinical!(note, included);
        }
      } else if (ai) {
        await onSave(text.trim(), ai);
      } else {
        await onSave(text.trim());
      }
    } catch (e) {
      if (isSupervisorRefusal(e)) {
        // TASK-0071: nothing was saved; say the server's words and ask the gate again (the doctor may no longer be eligible)
        setSupervisorRefusal(serverMessage(e) ?? t('supervisorFirstNote', 'Choose your supervising doctor first.'));
        supervisor?.retry();
        setSaving(false);
        return;
      }
      // TASK-0052: a conflict is never resent; the next Save tap is a new save (new uuid)
      setSaveError(httpStatus(e) === 403 ? 'forbidden' : isSaveConflict(e) ? 'conflict' : isNotConfirmed(e) ? 'unknown' : 'failed');
      setSaving(false);
    }
  };

  const toggleFact = (id: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });

  return (
    <AppShell
      title={handover ? t('newHandoverNote', 'New hand-over note') : clinician ? framing.structured.title : framing.quick.title}
      crumb={name}
      // TASK-0044 #2: the back chevron asks like Cancel does (typed text was lost silently before)
      back={{ label: t('backToNotes', 'Back to notes'), to: -1 as const, fallback: listPath, ...(typed && !saving ? { onBack: () => setDiscard(true) } : {}) }}
      actionBar={
        <BottomActionBar note={reason} noteLevel={visit.data === null && !startsVisit ? 'warning' : 'info'}>
          <LeaveButton variant="ghost" saving={saving} onLeave={() => exitForm(navigate, listPath)} onClick={typed ? () => setDiscard(true) : undefined}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          {showButton('note.save') ? (
            <Button variant="primary" onClick={submit} disabled={saving || !hasContent || !hasVisit || !online || Boolean(supervisorNote) || Boolean(consult?.patientMismatch)}>
              {saving
                ? t('saving', 'Saving…')
                : startsVisit
                  ? t('startVisitAndSave', 'Start visit and save')
                  : consult?.item.data?.allowedActions.includes('answer') && !consult.patientMismatch
                    ? t('consultSaveAndAnswer', 'Save and answer')
                    : t('saveNote', 'Save note')}
            </Button>
          ) : null}
        </BottomActionBar>
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit.data}>
        <AllergyChip patientUuid={patientUuid} allergies={allergies} />
      </PatientHeader>

      {onSaveClinical && kinds.length > 1 ? (
        <Segmented<NoteMode>
          label={t('noteKind', 'Kind of note')}
          value={mode}
          onChange={setMode}
          options={[
            { key: 'clinician' as const, label: framing.structured.tab },
            { key: 'free' as const, label: framing.quick.tab },
            { key: 'handover' as const, label: t('handoverNote', 'Hand-over') },
          ].filter((o) => kinds.includes(o.key))}
        />
      ) : null}

      {fromDraft ? (
        <Alert level="info" role="status" title={t('draftFromAssistant', 'Draft from Assistant: review before saving')}>
          {t('draftNoteBody', 'Check and correct the text. Nothing is saved until you tap Save note.')}
        </Alert>
      ) : null}

      {consult ? (
        consult.patientMismatch ? (
          <Alert level="critical" role="alert" title={t('consultOtherPatient', 'This consult is for another patient. Open it from the consult screen.')} />
        ) : consult.item.data && !consult.item.data.allowedActions.includes('answer') ? (
          <Alert level="neutral" role="status" title={t('consultCannotAnswer', 'This consult cannot be answered by you now. Saving keeps this as an ordinary note.')} />
        ) : consult.item.data ? (
          <Card className={kitStyles.stack} data-testid="consult-answering">
            <span className={kitStyles.label}>
              {t('consultAnswering', 'Answering a consult from {{name}}', { name: consult.item.data.requesterName, interpolation: { escapeValue: false } })}
            </span>
            {consult.item.data.urgency !== 'ROUTINE' ? (
              <span>
                <AlertBadge level={urgencyWord(consult.item.data.urgency).level}>{urgencyWord(consult.item.data.urgency).text}</AlertBadge>
              </span>
            ) : null}
            <p style={{ margin: 0, whiteSpace: 'pre-wrap', fontWeight: 600 }}>{consult.item.data.question}</p>
            {consult.item.data.context ? (
              <p className={kitStyles.small} style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                {consult.item.data.context}
              </p>
            ) : null}
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {t('consultAnswerSaveHint', 'Save and answer saves this note, then answers and closes the consult. {{name}} can read it.', {
                name: consult.item.data.requesterName || t('consultTheRequester', 'The requester'),
                interpolation: { escapeValue: false },
              })}
            </p>
          </Card>
        ) : consult.item.error ? (
          <SectionError message={t('consultOneFailed', "This consult didn't load. Try again.")} onRetry={consult.item.retry} error={consult.item.error} />
        ) : (
          <SkeletonList rows={1} label={t('consultLoadingOne', 'Loading the consult')} />
        )
      ) : null}
      {supervisor ? <SupervisorGate feature={supervisor} online={online} /> : null}
      {supervisorRefusal ? (
        <Alert level="critical" role="alert" title={t('noteRefusedDetail', 'Note not saved. The server said: {{detail}}', { detail: supervisorRefusal, interpolation: { escapeValue: false } })}>
          {t('noteKeptText', 'Your text is kept.')}
        </Alert>
      ) : null}
      {saveError === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : saveError ? (
        <Alert
          level="critical"
          role="alert"
          title={
            saveError === 'forbidden'
              ? t('noNoteAccess', "You don't have access to write notes. Ask your clinic admin if you need it.")
              : saveError === 'conflict'
                ? t(
                    'saveConflict',
                    'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.',
                  )
                : t('noteNotSaved', 'Note not saved. The server did not respond. Your text is kept. Try again.')
          }
        />
      ) : null}

      {startsVisit ? (
        // TASK-0038 #18: no sheet over the composer when Save can start the visit; typing starts at once
        <Alert level="info" role="status" title={t('noVisitYet', 'No active visit yet')}>
          {t('noVisitYetBody', 'Write the note now. Saving it starts the visit (see the note above Save).')}
        </Alert>
      ) : visit.data === null ? (
        <NoActiveVisit purpose="note" patientName={name} online={online} visitStart={visitStart} autoOpen />
      ) : null}

      {handover ? (
        <>
          {SBAR_KEYS.map((k) => {
            const id = `${fieldId}-sbar-${k}`;
            const copy = sbarCopy[k];
            return (
              <Card key={k} style={{ display: 'grid', gap: 8 }}>
                <div className={styles.noteLabel}>
                  <label htmlFor={id}>{copy.label}</label>
                </div>
                {k === 'assessment' ? <ObjectiveFacts facts={facts} excluded={excluded} onToggle={toggleFact} disabled={saving} /> : null}
                {k === 'recommendation' ? (
                  <ObjectiveFacts facts={facts} excluded={excluded} onToggle={toggleFact} disabled={saving} section="plan" />
                ) : null}
                <textarea
                  id={id}
                  className={styles.noteArea}
                  style={{ minHeight: 96 }}
                  value={sbar[k] ?? ''}
                  onChange={(e) => setSbar((prev) => ({ ...prev, [k]: e.target.value }))}
                  rows={3}
                  placeholder={copy.ph}
                  disabled={saving}
                />
              </Card>
            );
          })}
          <p className={kitStyles.small}>
            {t('handoverHint', 'Saved as a hand-over note in the current visit, under your name, with these four headings. Ticked facts are added.')}
          </p>
        </>
      ) : clinician ? (
        <>
          {aiFacts ? <DraftWithAi facts={aiFacts} online={online} disabled={saving} onDraft={applyAiDraft} /> : null}
          {aiDraft ? <AiDraftNotice draft={aiDraft} edited={aiEdited} /> : null}
          {NOTE_SECTIONS.map((k) => {
            const c = sectionCopy(k);
            const id = `${fieldId}-${k}`;
            return (
              <Card key={k} style={{ display: 'grid', gap: 8 }}>
                <div className={styles.noteLabel}>
                  <label htmlFor={id}>{c.label}</label>
                  {fromDraft && k === 'subjective' ? (
                    <AlertBadge level="info">
                      {edited ? t('draftEdited', 'Draft · edited') : t('draft', 'Draft')}
                    </AlertBadge>
                  ) : null}
                  {aiNote[k] !== undefined ? (
                    <AlertBadge level="info">
                      {aiNote[k] !== note[k] ? t('aiDraftEdited', 'AI draft · edited') : t('aiDraftBadge', 'AI draft')}
                    </AlertBadge>
                  ) : null}
                  {aiFacts ? (
                    <DictateButton label={c.label} onText={(w) => dictateInto(k, w)} disabled={saving} />
                  ) : null}
                </div>
                {k === 'objective' ? (
                  <ObjectiveFacts facts={facts} excluded={excluded} onToggle={toggleFact} disabled={saving} />
                ) : k === 'plan' ? (
                  <ObjectiveFacts
                    facts={facts}
                    excluded={excluded}
                    onToggle={toggleFact}
                    disabled={saving}
                    section="plan"
                  />
                ) : null}
                <textarea
                  id={id}
                  ref={(el) => {
                    areas.current[k] = el;
                  }}
                  className={styles.noteArea}
                  style={{ minHeight: k === 'reasoning' ? 140 : 96 }}
                  value={note[k] ?? ''}
                  onChange={(e) => setNote((prev) => ({ ...prev, [k]: e.target.value }))}
                  rows={k === 'reasoning' ? 5 : 3}
                  placeholder={c.ph}
                  disabled={saving}
                />
              </Card>
            );
          })}
          {aiDraft && visitDiagnoses ? (
            <DiagnosisChips suggestions={aiDraft.suggestedDiagnoses} picked={dx} onChange={setDx} disabled={saving} />
          ) : null}
          {useDxSearch && visitDiagnoses ? (
            <VisitDiagnosesField value={visitDx} onChange={setVisitDx} useSearch={useDxSearch} disabled={saving} activeProblems={activeProblems} />
          ) : null}
          {ai ? (
            <p className={kitStyles.small} role="note">
              {t(
                'aiWillBeMarked',
                'This note will be saved as "Drafted with AI assistant · reviewed and signed by" you.',
              )}
            </p>
          ) : null}
          <p className={kitStyles.small}>
            {framing.structured.hint}
          </p>
        </>
      ) : (
        <Card style={{ display: 'grid', gap: 8 }}>
          <div className={styles.noteLabel}>
            <label htmlFor={fieldId}>{t('note', 'Note')}</label>
            {fromDraft ? (
              <AlertBadge level="info">{edited ? t('draftEdited', 'Draft · edited') : t('draft', 'Draft')}</AlertBadge>
            ) : null}
            {aiFacts ? (
              <DictateButton label={t('note', 'Note')} onText={(w) => dictateInto('free', w)} disabled={saving} />
            ) : null}
          </div>
          <textarea
            id={fieldId}
            ref={(el) => {
              areas.current.free = el;
            }}
            className={styles.noteArea}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={10}
            placeholder={framing.quick.ph}
            disabled={saving}
            autoFocus={!fromDraft && !onSaveClinical}
          />
          <p className={kitStyles.small}>
            {framing.quick.hint}
          </p>
          {ai ? (
            <p className={kitStyles.small} role="note">
              {t(
                'aiWillBeMarked',
                'This note will be saved as "Drafted with AI assistant · reviewed and signed by" you.',
              )}
            </p>
          ) : null}
        </Card>
      )}

      {attachments ? (
        <Card style={{ display: 'grid', gap: 8 }}>
          <div className={styles.noteLabel}>
            <span>{t('scannedRecords', 'Scanned records and photos')}</span>
            {showButton('record.add') ? (
              <Button variant="ghost" size="sm" onClick={() => setAttaching(true)} disabled={saving || !online}>
                {t('addRecordShort', 'Add record')}
              </Button>
            ) : null}
          </div>
          <AttachmentList result={attachments} limit={4} />
          <AttachSheet
            open={attaching}
            onClose={() => setAttaching(false)}
            patientUuid={patientUuid}
            visitUuid={visit.data?.uuid}
            online={online}
            onUploaded={async () => {
              await onAttached?.();
            }}
          />
        </Card>
      ) : null}

      <Sheet
        open={discard}
        onClose={() => {
          leaveGuard.stay();
          setDiscard(false);
        }}
        title={t('discardNoteQ', 'Discard this note?')}
        footer={
          <>
            <Button
              onClick={() => {
                leaveGuard.stay();
                setDiscard(false);
              }}
            >
              {t('keepEditing', 'Keep editing')}
            </Button>
            <Button variant="danger" onClick={() => leaveGuard.leave(() => exitForm(navigate, listPath))}>
              {t('discard', 'Discard')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>{t('discardNoteNote', 'The text you typed is not saved.')}</p>
      </Sheet>
    </AppShell>
  );
}

// ======================= containers =======================

export default function NotesScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const showButton = useShowButton();
  const online = useOnline();
  const revalidate = useRevalidatePatient();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const allergies = useAllergies(patientUuid);
  // TASK-0044 #10: long histories: the newest `listLimit` notes, then 20 more per "Show older notes" tap. While the
  // bigger list loads, the rows already on screen stay (no skeleton flash).
  const first = config.visitNote?.listLimit || 20;
  const [limit, setLimit] = useState(first);
  const fetched = useVisitNotes(patientUuid, config.visitNote, limit);
  const shown = useRef<Array<VisitNoteRow> | undefined>(undefined);
  if (fetched.data) {
    shown.current = fetched.data;
  }
  const loadingMore = !fetched.data && !fetched.error && limit > first && Boolean(shown.current);
  const notes = loadingMore ? { ...fetched, data: shown.current } : fetched;
  const older =
    loadingMore
      ? { state: 'loading' as const, onShowOlder: () => undefined }
      : fetched.data && fetched.data.length >= limit
        ? { state: 'more' as const, onShowOlder: () => setLimit((l) => l + 20) }
        : fetched.data && limit > first
          ? { state: 'end' as const, onShowOlder: () => undefined }
          : undefined;
  const pc: Partial<AgenticConfig['patientChart']> = config.patientChart ?? {};
  const episodes = useEpisodes(patientUuid, pc);
  // TASK-0038 #16: link history incl. voided links (where a note was). The API ignores includeAll today (schema
  // handoff), so no voided rows come back and no move line is shown; an error shows nothing either.
  const history = useTrackedSWR<{ results?: Array<RawLinkHistory> }, Array<RawLinkHistory>>(
    patientUuid && pc.episodeProgramUuid && pc.episodeEncounterPath
      ? `${restBaseUrl}${pc.episodeEncounterPath}?patient=${patientUuid}&includeAll=true&v=custom:(uuid,voided,dateVoided,voidReason,voidedBy:(person:(display)),dateCreated,episode:(uuid),encounter:(uuid))`
      : null,
    (raw) => raw?.results ?? [],
  );
  // TASK-0042 #11 (DEFERRED 2026-12-10): the active links are the history's non-voided rows, so Notes reads
  // episodeencounter once instead of twice (with and without includeAll)
  const linkData = useMemo(() => (history.data ? mapLinks({ results: history.data }) : undefined), [history.data]);
  const links = { error: history.error, data: linkData };
  // TASK-0034: Move needs the link resource, the episode list and the note.write button (no new button id)
  const canMove = Boolean(pc.episodeEncounterPath) && showButton('note.write') && !links.error;
  const moves = useMemo(
    () => (history.error ? {} : noteMoves(history.data, episodes.data ?? [])),
    [history.data, history.error, episodes.data],
  );
  return (
    <NotesListView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit}
      allergies={allergies}
      notes={notes}
      episodes={episodes}
      episodeLinks={links.data}
      online={online}
      moves={moves}
      older={older}
      onMoveNote={
        canMove && links.data
          ? (n, target) =>
        atSpot({ item: `move:${n.uuid}`, what: t('leftMoveNote', 'Move the note'), record: `/patient/${encodeURIComponent(patientUuid)}/notes` }, async (spot) => {
              await moveEncounterToEpisode(pc, n.uuid, target, links.data ?? [], episodes.data ?? []);
              revalidate(patientUuid, ALLERGIES_STAY);
              spot.toast(t('noteMoved', 'Note moved.'));
            })
          : undefined
      }
    />
  );
}

/** TASK-0038 #1: a flagged lab older than this many days starts unticked in a new note (display default, not a clinical rule). */
const LAB_FACT_DAYS = 30;

/** Latest vitals + flagged labs as Objective facts (read-only copies, presentation only). */
function useObjectiveFacts(patientUuid: string): ObjectiveFactsResult {
  const config = useConfig<AgenticConfig>();
  const flagWord = useFlagWord();
  const vitals = useLatestVitals(patientUuid, config.vitals);
  const labs = usePatientLabResults(patientUuid, config.results?.pageSize ?? 100);
  const visits = usePatientVisits(patientUuid, 5);
  // TASK-0039 #9: what was done in this visit (orders, dose changes, the next booking) for Plan
  const active = useActiveVisit(patientUuid);
  const cs = config.orders?.careSettingUuid ?? '';
  const drugType = config.orders?.drugOrderTypeUuid ?? '';
  const meds = useMedicineHistory(patientUuid, cs, drugType, config.paging?.listMaxPages);
  const orders = useActiveOrders(patientUuid, cs, config.paging?.listMaxPages);
  const appts = usePatientAppointments(patientUuid);
  const visitFacts = useMemo(() => {
    const started = active.data?.started;
    if (!started) {
      return [];
    }
    const since = new Date(started).getTime();
    const rows: Array<VisitOrderFact> = [];
    for (const m of meds.data ?? []) {
      if (!m.activated || new Date(m.activated).getTime() < since) {
        continue;
      }
      // a dose change = a medicine of the same concept replaced at the same time (REVISE)
      const prev = (meds.data ?? []).find(
        (x) =>
          x.uuid !== m.uuid &&
          x.replaced &&
          x.conceptUuid === m.conceptUuid &&
          Boolean(x.ended) &&
          new Date(x.ended!).getTime() >= since - 60_000,
      );
      rows.push({
        uuid: m.uuid,
        name: m.name,
        kind: 'drug',
        activated: m.activated,
        line: dosingLine(m.dosing),
        ...(prev ? { was: dosingLine(prev.dosing) } : {}),
      });
    }
    const otherConcept = config.orders?.otherConceptUuid;
    for (const o of orders.data ?? []) {
      if (o.orderTypeUuid === drugType || !o.activated) {
        continue;
      }
      const isOther = Boolean(otherConcept && o.conceptUuid === otherConcept);
      rows.push({
        uuid: o.uuid,
        name: isOther && o.instructions ? o.instructions : o.name,
        kind: isOther ? 'other' : 'lab',
        activated: o.activated,
      });
    }
    const next = (appts.data ?? [])
      .filter((a) => new Date(a.start).getTime() >= startOfTomorrow() && !/cancel/i.test(a.status))
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    return buildVisitFacts({
      visitStart: started,
      orders: rows,
      followUp: next ? { start: next.start, service: next.service } : undefined,
      when: recordDateTime,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.data?.started, meds.data, orders.data, appts.data, drugType, config.orders?.otherConceptUuid]);
  return useMemo(() => {
    const settled = vitals.data !== undefined || vitals.error;
    const labsSettled = labs.data !== undefined || labs.error;
    const visitsSettled = visits.data !== undefined || visits.error;
    if (!settled || !labsSettled || !visitsSettled) {
      return { isLoading: true };
    }
    // TASK-0038 #1: same windows as the rest of the chart (stale vitals; Results "New" = since the previous visit)
    const staleHours = config.staleVitalsHours ?? 24;
    if (vitals.error && labs.error) {
      return { error: vitals.error };
    }
    return {
      data: [
        ...buildObjectiveFacts({
          vitals: vitals.data,
          labs: labs.data,
          criticalCodes: config.criticalInterpretationCodes,
          flagWord,
          // the saved text is read later: always the full date with the year, never "Today"
          when: recordDateTime,
          unitLabels: config.unitLabels,
          labNames: config.labDisplayNames,
          vitalsOldBefore: new Date(Date.now() - staleHours * 3_600_000).toISOString(),
          // labs: before the "New" window, or more than LAB_FACT_DAYS old (a patient seen rarely: a year-old result is
          // still "since the last visit"); DEFERRED 2026-12-09 TASK-0038 #1
          labsOldBefore: [
            newResultsSince(visits.data).since,
            new Date(Date.now() - LAB_FACT_DAYS * 86_400_000).toISOString(),
          ]
            .sort()
            .pop(),
        }),
        ...visitFacts,
      ],
    };
    // flagWord is stable per render language
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    vitals.data,
    vitals.error,
    labs.data,
    labs.error,
    visits.data,
    visits.error,
    config.criticalInterpretationCodes,
    config.unitLabels,
    config.labDisplayNames,
    config.staleVitalsHours,
    visitFacts,
  ]);
}

export function NoteComposeScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const navigate = useNavigate();
  const online = useOnline();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const allergies = useAllergies(patientUuid);
  const conditions = useConditions(patientUuid);
  const draft = useAssistantDraft('note');
  const clinicalDraft = useAssistantDraft('clinicalNote');
  const cardUuid = useCardUuid();
  const visitStart = useVisitStart(patientUuid);
  const showButton = useShowButton();
  const refreshVisits = useRefreshVisits();
  // TASK-0071: a mid-level's supervising doctor (nothing for anyone else, or on a server without module 1.5.0)
  const supervisor = useSupervisorFeature();
  const [params] = useSearchParams();
  // TASK-0072: notes/new?consult=<uuid> answers that consult (only for a consultant, and only once the module answers)
  const consultFeature = useConsultFeature({ lists: false });
  const consultUuid = consultFeature.canRespond ? params.get('consult') || undefined : undefined;
  const consultItem = useConsult(consultFeature.path, consultUuid);
  const refreshConsult = useConsultRefresh();
  const consultMismatch = Boolean(consultItem.data && consultItem.data.patientUuid && consultItem.data.patientUuid !== patientUuid);
  const answering = consultUuid && consultItem.data && !consultMismatch && consultItem.data.allowedActions.includes('answer') ? consultItem.data : undefined;
  // TASK-0038 #18: Save may start the visit (default type, else the only type; at the session location)
  const types = visitStart.visitTypes.data ?? [];
  const newVisitType =
    types.find((v) => v.uuid === config.visit?.defaultVisitTypeUuid) ?? (types.length === 1 ? types[0] : undefined);
  const location = session?.sessionLocation;
  const canStartOnSave = Boolean(
    newVisitType && location?.uuid && showButton('visit.start') && unlessDeceased(patient, visitStart),
  );
  // TASK-0052 (ADR 0014): the note encounter (and each note obs, each diagnosis) gets its uuid when the form opens and
  // keeps it on every retry; the visit that Save may start has its own, kept until the note itself is saved, so a
  // retry after a lost "visit started" reply finds that visit instead of starting a second one
  const [noteUuid, renewNote, noteIds] = useClientUuid(patientUuid, cardUuid); // a card's uuid when a card opened it
  const [newVisitUuid, renewVisit] = useClientUuid(patientUuid);
  const outcome = useSaveOutcomeCopy();
  // BUG-0150: who made the first try (a retry after "Sign in again" as another user finds the note under them)
  const firstBy = useFirstTryBy(noteUuid, signedInAs(session));
  const visitUuidForSave = async (): Promise<string> => {
    if (visit.data) {
      return visit.data.uuid;
    }
    if (!canStartOnSave) {
      throw new Error('no visit');
    }
    // one human tap (Save) = start the named visit, then the note; a failed note leaves the visit started (said in the error)
    await saveOnce({
      uuid: newVisitUuid,
      post: () => startVisit({ patientUuid, visitTypeUuid: newVisitType!.uuid, locationUuid: location!.uuid, uuid: newVisitUuid }),
      verify: verifyVisit,
      sameRecord: ownedBy(patientUuid),
    }).catch((e) => {
      if (isSaveConflict(e)) {
        renewVisit();
      }
      throw e;
    });
    markRowSaved(rowKey.visitOf(patientUuid)); // BUG-0478
    refreshVisits(patientUuid);
    return newVisitUuid;
  };
  /** One note POST with the form's uuids; a lost reply is read back by uuid (never resent by itself). */
  const saveNoteOnce = async (payload: VisitNotePayload, post: (p: VisitNotePayload) => Promise<unknown> = (p) => saveVisitNote(p)) => {
    const edited = noteIds.editedSinceFirstTry({ ...payload, visit: undefined });
    // TASK-0072: the note encounter's own (client) uuid: the consult answer links exactly this encounter
    const encounterUuid = noteUuid;
    firstBy.mark();
    const res = await saveOnceAndRenew(renewNote, {
      uuid: noteUuid,
      post: () => post(withNoteUuids(payload, noteUuid, noteIds.child)),
      verify: verifyEncounter,
      sameRecord: ownedBy(patientUuid),
    });
    renewVisit();
    return { ...res, edited, encounterUuid, filedUnder: res.outcome === 'already-saved' ? firstBy.filedUnder() : undefined };
  };
  /**
   * TASK-0072: after the note is saved, answer and close the consult with it (ONE POST; the same encounter again is
   * unchanged on the server). A failure never un-saves the note: the consult screen then offers "Mark answered".
   */
  const answerWith = async (res: { response?: unknown; record?: { uuid?: string }; encounterUuid?: string }, spot: SaveSpot): Promise<'answered' | 'unlinked' | undefined> => {
    if (!answering) {
      return undefined;
    }
    const enc = (res.response as { data?: { uuid?: string } } | undefined)?.data?.uuid ?? res.record?.uuid ?? res.encounterUuid;
    if (!enc) {
      return 'unlinked';
    }
    let rep: Awaited<ReturnType<typeof answerConsult>>;
    try {
      // BUG-0448: a second write after the saved note: waited for, but not longer than the limit
      const sent = answerConsult(consultFeature.path, answering.uuid, enc, true);
      rep = await within(sent, SECOND_STEP_MS).catch((e) => {
        if (e instanceof TookTooLong) {
          // it may still arrive: the consult screen (opened next) then shows it
          void sent.then(
            (late) => {
              forgetUnlinkedAnswer(answering.uuid);
              void refreshConsult(consultFeature.path, answering.uuid, late);
            },
            () => undefined,
          );
        }
        throw e;
      });
    } catch (e) {
      rememberUnlinkedAnswer(answering.uuid, enc);
      const said = httpStatus(e) === 400 ? consultErrorText(e) : undefined;
      spot.toast(
        said
          ? t('consultNotLinkedSaid', 'Note saved. The consult was not marked answered: {{detail}}', { detail: said, interpolation: { escapeValue: false } })
          : e instanceof TookTooLong || unknownOutcome(e)
            ? t('consultLinkNotConfirmed', 'Note saved. The consult is not confirmed as answered yet: open it, and tap Mark answered if it is still offered.')
            : t('consultNotLinked', 'Note saved. The consult was not marked answered yet: open it and tap Mark answered.'),
        'warning',
        8000,
      );
      return 'unlinked';
    }
    forgetUnlinkedAnswer(answering.uuid);
    // BUG-0321: the consult screen (opened next) shows the server's answer, not the pre-answer cache
    await refreshConsult(consultFeature.path, answering.uuid, rep);
    return 'answered';
  };
  const facts = useObjectiveFacts(patientUuid);
  const revalidatePatient = useRevalidatePatient();
  const bannerPatient = patient as BannerPatient | undefined;
  const aiFacts = useChartFacts(patientUuid, {
    allergies: allergies.data,
    facts: facts.data,
    birthDate: bannerPatient?.birthDate,
    gender: bannerPatient?.gender,
  });
  const attachments = useAttachments(patientUuid);
  // TASK-0029 (TASK-0031 H2 default): a note saved while an episode is open is linked to it. The note is already saved;
  // a failed link (module not loaded) only means it is grouped by date.
  const episodes = useEpisodes(patientUuid, config.patientChart ?? {});
  const openEpisode = episodes.data?.find((e) => e.open);
  const linkToEpisode = (res: { response?: unknown; record?: { uuid?: string } }) => {
    const encounterUuid = (res.response as { data?: { uuid?: string } } | undefined)?.data?.uuid ?? res.record?.uuid;
    if (openEpisode && encounterUuid && config.patientChart?.episodeEncounterPath) {
      // BUG-0448: the note is saved: the link never holds the screen. The lists that group by it load again once it is there
      void linkEncounterToEpisode(config.patientChart, openEpisode.uuid, encounterUuid).then(
        () => revalidatePatient(patientUuid, ALLERGIES_STAY),
        () => undefined,
      );
    }
  };
  const done = async (res: { outcome: 'saved' | 'already-saved'; edited: boolean; filedUnder?: string; encounterUuid?: string; response?: unknown; record?: { uuid?: string } }, spot: SaveSpot) => {
    // TASK-0072: answering a consult: link the note to it now (the note is saved whatever happens here)
    const answered = await answerWith(res, spot);
    // BUG-0001 / BUG-0415: the note IS saved: nothing waits for the lists. The old notes lists are emptied, so the list
    // opened next loads (or says it didn't) and never shows the notes without this one as if that were all
    revalidatePatient(patientUuid, { outdated: isNotesListKey, ...ALLERGIES_STAY });
    if (answering) {
      if (answered === 'answered') {
        // after "the first version was saved" the usual words; otherwise one toast that says both things
        outcome.on(spot).announce(
          res.outcome,
          res.edited,
          t('consultAnsweredToast', 'Note saved. Consult answered and closed. {{name}} can read it.', {
            name: answering.requesterName || t('consultTheRequester', 'The requester'),
            interpolation: { escapeValue: false },
          }),
          { filedUnder: res.filedUnder },
        );
      }
      spot.leave(() => exitForm(navigate, consultPath(answering.uuid)));
      return;
    }
    // after "the first version was saved" the notes list (opened next) shows what is on the server
    outcome.on(spot).announce(res.outcome, res.edited, t('noteSaved', 'Note saved.'), { filedUnder: res.filedUnder });
    // BUG-0068: back to where the clinician came from; the form entry is not left behind for the next Back
    spot.leave(() => exitForm(navigate, `/patient/${encodeURIComponent(patientUuid)}/notes`));
  };
  // BUG-0450: what a note needs to be told, or written again, after the user has gone on
  const noteSpot = (typed: string) => ({
    what: t('leftNote', 'Note'),
    form: answering ? consultPath(answering.uuid) : `/patient/${encodeURIComponent(patientUuid)}/notes/new`,
    record: `/patient/${encodeURIComponent(patientUuid)}/notes`,
    typed,
  });
  return (
    <NoteComposeView
      visitStart={unlessDeceased(patient, visitStart)}
      startOnSave={canStartOnSave ? { visitTypeName: newVisitType!.name, locationName: location?.display } : undefined}
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit}
      allergies={allergies}
      draft={typeof draft === 'string' ? draft : undefined}
      clinicalDraft={clinicalDraft && typeof clinicalDraft === 'object' ? clinicalDraft : undefined}
      chartBasePath={config.chartBasePath}
      online={online}
      facts={facts}
      onSave={(text, ai) =>
        atSpot(noteSpot(text), async (spot) => {
        const saved = await saveNoteOnce(
          buildVisitNotePayload({
            patientUuid,
            visitUuid: await visitUuidForSave(),
            text,
            ...(ai ? { ai } : {}),
            cfg: config.visitNote,
            locationUuid: session?.sessionLocation?.uuid,
            providerUuid: session?.currentProvider?.uuid,
          }),
        );
        linkToEpisode(saved);
        await done(saved, spot);
      })}
      initialMode={consultUuid ? 'clinician' : noteModeFromParam(params.get('kind'))}
      supervisor={supervisor}
      consult={consultUuid ? { item: consultItem, patientMismatch: consultMismatch } : undefined}
      onSaveHandover={(text) =>
        atSpot(noteSpot(text), async (spot) => {
        // TASK-0042 #11: the hand-over encounter type (TASK-0043); empty config or a server without the type = a visit
        // note, as before
        const args = {
          patientUuid,
          visitUuid: await visitUuidForSave(),
          text,
          cfg: config.visitNote,
          encounterTypeUuid: config.handover?.encounterTypeUuid || undefined,
          locationUuid: session?.sessionLocation?.uuid,
          providerUuid: session?.currentProvider?.uuid,
        };
        // the hand-over's own type falls back to a visit note on a 400 (nothing saved), with the same uuids
        const saved = await saveNoteOnce(buildVisitNotePayload(args), (p) =>
          saveHandoverNote({ ...args, uuid: p.uuid, obsUuid: p.obs[0]?.uuid }),
        );
        linkToEpisode(saved);
        await done(saved, spot);
      })}
      aiFacts={aiFacts}
      attachments={attachments}
      onAttached={async () => {
        revalidatePatient(patientUuid, ALLERGIES_STAY);
      }}
      useDxSearch={(q) => useDiagnosisSearch(q, config.summaryEditing?.diagnosisConceptClassUuid)}
      activeProblems={(conditions.data?.active ?? [])
        .filter((c) => c.conceptUuid)
        .map((c) => ({ uuid: c.conceptUuid!, display: c.name }))}
      onSaveClinical={(note, included, diagnoses, ai, visitDiagnoses) =>
        atSpot(noteSpot(Object.values(note as unknown as Record<string, unknown>).filter((v): v is string => typeof v === 'string' && Boolean(v.trim())).join('\n\n')), async (spot) => {
        const payload = buildClinicalNotePayload({
          patientUuid,
          visitUuid: await visitUuidForSave(),
          note,
          ...(ai ? { ai } : {}),
          facts: included,
          cfg: config.visitNote,
          locationUuid: session?.sessionLocation?.uuid,
          providerUuid: session?.currentProvider?.uuid,
        });
        // TASK-0036 #16: visit diagnoses ride in the same encounter (one POST, verified live 2026-12-07)
        const saved = await saveNoteOnce(
          visitDiagnoses?.length
            ? ({ ...payload, diagnoses: visitDiagnosesPayload(patientUuid, visitDiagnoses) } as typeof payload)
            : payload,
        );
        linkToEpisode(saved);
        // TASK-0023: diagnoses the clinician ticked are recorded only now, after the note itself was saved.
        if (diagnoses?.length) {
          // TASK-0052: one uuid per diagnosis (kept with the note's uuids), so a lost reply is found, not re-added
          // BUG-0448: the note is saved: this second write is waited for, but not longer than the limit
          let late = false;
          const res = await within(addConditions(patientUuid, diagnoses.map((d) => ({ ...d, uuid: noteIds.child(`dx:${d.concept?.uuid ?? `text:${d.freeText ?? ''}`}`) })), {
            recorderProviderUuid: session?.currentProvider?.uuid,
          }), SECOND_STEP_MS).catch((e) => {
            late = e instanceof TookTooLong;
            return null;
          });
          if (!res || res.failed.length) {
            spot.toast(
              late || res?.failed.some((x) => isNotConfirmed(x.error)) ? t('dxNotConfirmed', 'Note saved. The diagnoses are not confirmed yet: check the problem list before you add them.') : t('dxNotAdded', 'Note saved. {{count}} diagnoses not added: add them from the summary.', { defaultValue_one: 'Note saved. {{count}} diagnosis not added: add it from the summary.',
                count: res ? res.failed.length : diagnoses.length,
              }),
              'warning',
              6000,
            );
          }
        }
        await done(saved, spot);
      })}
    />
  );
}
