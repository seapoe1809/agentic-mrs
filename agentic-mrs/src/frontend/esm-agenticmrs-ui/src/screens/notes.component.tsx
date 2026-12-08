/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { type VisitDiagnosis, VisitDiagnosesField, visitDiagnosesPayload } from './visit-diagnoses-field.component';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import { alertLevelForFlag, useFlagWord } from '../components/clinical-value.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Section, Segmented, Skeleton, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import {
  type ActiveVisit,
  type AllergyItem,
  useActiveVisit,
  useAllergies,
  useLatestVitals,
} from '../resources/patient-summary.resource';
import { AiSignedLine } from '../components/ai-signed.component';
import { type AiProvenance, type VisitNoteRow, buildVisitNotePayload, saveVisitNote, useVisitNotes } from '../resources/notes.resource';
import {
  type ClinicalNote,
  type NoteSectionKey,
  type ObjectiveFact,
  NOTE_SECTIONS,
  buildClinicalNotePayload,
  buildObjectiveFacts,
  hasNoteContent,
  notePreview,
} from '../resources/clinical-note.resource';
import { usePatientLabResults } from '../resources/chart-lists.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useAssistantDraft } from '../assistant/use-assistant-draft';
import { useRevalidatePatient } from '../resources/revalidate';
import { type AttachmentItem, useAttachments } from '../resources/attachments.resource';
import { addConditions, type ConditionInput, type DiagnosisOption, useDiagnosisSearch } from '../resources/conditions.resource';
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
import { httpStatus } from '../utils/errors';
import { formatClinicalDateTime } from '../utils/format';
import PatientHeader from './patient-header.component';
import { NoActiveVisit, type VisitStartProps, unlessDeceased, useVisitStart } from '../components/visit-sheets.component';
import styles from './screens.scss';
import { useShowButton } from '../shell/buttons';
// TASK-0029: notes grouped by episode of care
import {
  type Episode,
  type EpisodeLink,
  groupByEpisode,
  linkEncounterToEpisode,
  moveEncounterToEpisode,
  useEpisodeLinks,
  useEpisodes,
} from '../resources/episodes.resource';
import { formatDisplayDate } from '../utils/format';
import chartStyles from '../patient-summary/patient-chart.scss';
import { MoveNoteSheet } from './move-note-sheet.component';

function AllergyBadge({ allergies }: { allergies: TrackedResult<Array<AllergyItem>> }) {
  const { t } = useTranslation();
  const list = allergies.data ?? [];
  const severe = list.filter((a) => a.severity === 'severe' || a.highCriticality);
  if (!list.length) {
    return null;
  }
  return (
    <AlertBadge level={severe.length ? 'critical' : 'warning'}>
      {t('allergiesShort', 'Allergies: {{list}}', {
        list: (severe.length ? severe : list).map((a) => a.allergen).join(', '),
      })}
    </AlertBadge>
  );
}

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
}: {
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
        <button type="button" className={chartStyles.episodeHead} aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span>
            <span className={chartStyles.episodeTitle}>{title}</span>
            <span className={chartStyles.lineSub} style={{ display: 'block' }}>
              {sub}
            </span>
          </span>
          <AlertBadge level="neutral">
            {t('countNotesShort', '{{count}} notes', { count: notes.length })} {open ? '▴' : '▾'}
          </AlertBadge>
        </button>
        {open && !notes.length ? (
          <p id={bodyId} className={kitStyles.small}>
            {t('noNotesInEpisode', 'No notes in this episode yet.')}
          </p>
        ) : open ? (
          <ul id={bodyId} className={styles.notes} aria-label={title}>
            {notes.map((n) => (
              <NoteItem key={n.uuid} n={n} onMove={onMove} />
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
}: {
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
    () => groupByEpisode(notes, episodes, links).filter((g) => g.items.length || g.episode?.open || (focus && g.episode?.uuid === focus)),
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
      const el = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-episode]') ?? []).find((x) => x.dataset.episode === focused);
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
          <EpisodeNotes key={k} groupKey={k} title={title} sub={sub} open={open} onToggle={() => setToggled((m) => ({ ...m, [k]: !open }))} notes={g.items} onMove={onMove} />
        );
      })}
    </ul>
  );
}

/** One note: type + date + author, a preview (the assessment for a clinician note), the full text on request. */
function NoteItem({ n, onMove }: { n: VisitNoteRow; onMove?: (n: VisitNoteRow) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { structured, preview } = notePreview(n.text);
  const long = structured || preview !== n.text.replace(/\s+/g, ' ').trim();
  const textId = useId();
  const moveButton = onMove ? (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => onMove(n)}
      aria-label={t('moveNoteFrom', 'Move note from {{when}} to another episode', { when: formatClinicalDateTime(n.datetime, t) })}
    >
      {t('moveShort', 'Move')}
    </Button>
  ) : null;
  return (
    <li>
      <Card className={styles.noteCard}>
        <p className={styles.noteMeta}>
          <AlertBadge level="neutral">
            {structured ? t('clinicianNote', 'Clinician note') : t('visitNote', 'Visit note')}
          </AlertBadge>{' '}
          <b>{formatClinicalDateTime(n.datetime, t)}</b>
          {[n.author, n.visitType].filter(Boolean).length ? (
            <span> · {[n.author, n.visitType].filter(Boolean).join(' · ')}</span>
          ) : null}
        </p>
        {n.aiAssisted ? <AiSignedLine author={n.author} /> : null}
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
export function NotesListView({ patientUuid, patient, patientLoading, visit, allergies, notes, episodes, episodeLinks, onMoveNote, online = true }: NotesListViewProps) {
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
        <AllergyBadge allergies={allergies} />
      </PatientHeader>
      <Section
        title={t('recentNotes', 'Recent notes')}
        meta={notes.data ? t('countNotes', '{{count}} shown', { count: notes.data.length }) : undefined}
      >
        {notes.error ? (
          <SectionError message={t('notesFailed', "Notes didn't load. Try again.")} onRetry={notes.retry} />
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
          <GroupedNotes notes={notes.data} episodes={episodes.data} links={episodeLinks ?? []} onMove={onMoveNote ? setMoving : undefined} focus={focus} expand={expand} />
        ) : (
          <ul className={styles.notes} aria-label={t('recentNotes', 'Recent notes')}>
            {notes.data.map((n) => (
              <NoteItem key={n.uuid} n={n} />
            ))}
          </ul>
        )}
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

export type NoteMode = 'clinician' | 'free';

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
  /** Read-only facts for Objective (latest vitals, flagged labs). */
  facts?: ObjectiveFactsResult;
  /** Start a visit from the phone (W-08). */
  visitStart?: VisitStartProps;
  /** TASK-0023: chart facts for "Draft with AI"; when given, the AI panel and the Dictate buttons are shown. */
  aiFacts?: ChartFacts;
  /** TASK-0023: the patient's scanned records/photos; when given, the "Scanned records" card is shown. */
  attachments?: TrackedResult<Array<AttachmentItem>>;
  onAttached?: () => void | Promise<void>;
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
  facts,
  excluded,
  onToggle,
  disabled,
}: {
  facts?: ObjectiveFactsResult;
  excluded: Set<string>;
  onToggle: (id: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  if (!facts) {
    return null;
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
    return <p className={kitStyles.small}>{t('noFacts', 'No vitals or flagged lab results to copy in.')}</p>;
  }
  return (
    <fieldset className={styles.factList}>
      <legend className={kitStyles.small}>
        {t('factsLegend', 'From the chart (read-only). Untick what you leave out.')}
      </legend>
      {facts.data.map((f) => {
        const lvl = f.level ? alertLevelForFlag(f.level) : null;
        return (
          <label key={f.id} className={styles.factRow}>
            <input type="checkbox" checked={!excluded.has(f.id)} onChange={() => onToggle(f.id)} disabled={disabled} />
            <span>
              {f.text}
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
}: NoteComposeViewProps) {
  const showButton = useShowButton();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sectionCopy = useSectionCopy();
  const [mode, setMode] = useState<NoteMode>(onSaveClinical && !draft ? 'clinician' : 'free');
  const [text, setText] = useState(draft ?? '');
  const [note, setNote] = useState<ClinicalNote>(clinicalDraft ?? {});
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<'failed' | 'forbidden' | null>(null);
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
  const hasVisit = Boolean(visit.data);
  const clinician = mode === 'clinician' && Boolean(onSaveClinical);
  const fromDraft = clinician ? Boolean(clinicalDraft) : Boolean(draft);
  const edited = fromDraft && (clinician ? JSON.stringify(note) !== JSON.stringify(clinicalDraft) : text !== draft);
  const included = useMemo(() => (facts?.data ?? []).filter((f) => !excluded.has(f.id)), [facts?.data, excluded]);
  const typed = clinician ? NOTE_SECTIONS.some((k) => (note[k] ?? '').trim()) : Boolean(text.trim());
  // The chart facts added to Objective are not a note by themselves: something the clinician wrote is required, or an
  // empty form would save an app-generated note under the clinician's name (found in e2e 2026-12-04, BUG-0010).
  const hasContent = clinician ? typed && hasNoteContent(note, included) : Boolean(text.trim());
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
  const dictateInto = (k: NoteSectionKey | 'free', words: string) => {
    const el = areas.current[k];
    if (k === 'free') {
      setText((prev) => insertAt(prev, words, el?.selectionStart, el?.selectionEnd).value);
    } else {
      setNote((prev) => ({ ...prev, [k]: insertAt(prev[k] ?? '', words, el?.selectionStart, el?.selectionEnd).value }));
    }
  };

  let reason: string | undefined;
  if (!online) {
    reason = t('offlineNote', 'Offline. Connect to save the note.');
  } else if (visit.data === null) {
    reason = t('needVisitNotePhone', 'Notes are saved to a visit. Start a visit first.');
  } else if (clinician && !typed) {
    reason = t('noteNeedsText', 'Write at least one part of the note. Chart facts are added for you.');
  }

  const submit = async () => {
    setSaveError(null);
    if (!hasContent || !hasVisit || !online) {
      return;
    }
    setSaving(true);
    try {
      if (clinician) {
        if (visitDx.length) {
          await onSaveClinical!(note, included, dx.length ? toConditionInputs(dx) : undefined, ai, visitDx);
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
      setSaveError(httpStatus(e) === 403 ? 'forbidden' : 'failed');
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
      title={clinician ? t('newClinicianNote', 'New clinician note') : t('newVisitNote', 'New visit note')}
      crumb={name}
      back={{ label: t('backToNotes', 'Back to notes'), to: listPath }}
      actionBar={
        <BottomActionBar note={reason} noteLevel={visit.data === null ? 'warning' : 'info'}>
          <Button variant="ghost" onClick={() => (typed ? setDiscard(true) : navigate(listPath))} disabled={saving}>
            {t('cancel', 'Cancel')}
          </Button>
          {showButton('note.save') ? (
          <Button variant="primary" onClick={submit} disabled={saving || !hasContent || !hasVisit || !online}>
            {saving ? t('saving', 'Saving…') : t('saveNote', 'Save note')}
          </Button>
          ) : null}
        </BottomActionBar>
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit.data}>
        <AllergyBadge allergies={allergies} />
      </PatientHeader>

      {onSaveClinical ? (
        <Segmented<NoteMode>
          label={t('noteKind', 'Kind of note')}
          value={mode}
          onChange={setMode}
          options={[
            { key: 'clinician', label: t('clinicianNote', 'Clinician note') },
            { key: 'free', label: t('quickNote', 'Quick note') },
          ]}
        />
      ) : null}

      {fromDraft ? (
        <Alert level="info" role="status" title={t('draftFromAssistant', 'Draft from Assistant: review before saving')}>
          {t('draftNoteBody', 'Check and correct the text. Nothing is saved until you tap Save note.')}
        </Alert>
      ) : null}

      {saveError ? (
        <Alert
          level="critical"
          role="alert"
          title={
            saveError === 'forbidden'
              ? t('noNoteAccess', "You don't have access to write notes. Ask your clinic admin if you need it.")
              : t('noteNotSaved', 'Note not saved. The server did not respond. Your text is kept. Try again.')
          }
        />
      ) : null}

      {visit.data === null ? (
        <NoActiveVisit purpose="note" patientName={name} online={online} visitStart={visitStart} autoOpen />
      ) : null}

      {clinician ? (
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
          {aiDraft ? (
            <DiagnosisChips suggestions={aiDraft.suggestedDiagnoses} picked={dx} onChange={setDx} disabled={saving} />
          ) : null}
          {useDxSearch ? <VisitDiagnosesField value={visitDx} onChange={setVisitDx} useSearch={useDxSearch} disabled={saving} /> : null}
          {ai ? (
            <p className={kitStyles.small} role="note">
              {t('aiWillBeMarked', 'This note will be saved as "Drafted with AI assistant · reviewed and signed by" you.')}
            </p>
          ) : null}
          <p className={kitStyles.small}>
            {t(
              'clinicianNoteHint',
              'Saved as one visit note in the current visit, under your name, with these headings. Empty sections are left out.',
            )}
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
            placeholder={t('notePh', 'Subjective, findings, assessment, plan…')}
            disabled={saving}
            autoFocus={!fromDraft && !onSaveClinical}
          />
          <p className={kitStyles.small}>
            {t('noteHint', 'Saved as a visit note in the current visit, under your name.')}
          </p>
          {ai ? (
            <p className={kitStyles.small} role="note">
              {t('aiWillBeMarked', 'This note will be saved as "Drafted with AI assistant · reviewed and signed by" you.')}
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
        onClose={() => setDiscard(false)}
        title={t('discardNoteQ', 'Discard this note?')}
        footer={
          <>
            <Button onClick={() => setDiscard(false)}>{t('keepEditing', 'Keep editing')}</Button>
            <Button variant="danger" onClick={() => navigate(listPath)}>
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
  const config = useConfig<AgenticConfig>();
  const showButton = useShowButton();
  const online = useOnline();
  const revalidate = useRevalidatePatient();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const allergies = useAllergies(patientUuid);
  const notes = useVisitNotes(patientUuid, config.visitNote);
  const pc: Partial<AgenticConfig['patientChart']> = config.patientChart ?? {};
  const episodes = useEpisodes(patientUuid, pc);
  const links = useEpisodeLinks(patientUuid, pc);
  // TASK-0034: Move needs the link resource, the episode list and the note.write button (no new button id)
  const canMove = Boolean(pc.episodeEncounterPath) && showButton('note.write') && !links.error;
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
      onMoveNote={
        canMove && links.data
          ? async (n, target) => {
              await moveEncounterToEpisode(pc, n.uuid, target, links.data ?? [], episodes.data ?? []);
              try {
                await revalidate(patientUuid);
              } catch {
                // moved; the list loads again on the next visit
              }
              showToast(t('noteMoved', 'Note moved.'));
            }
          : undefined
      }
    />
  );
}

/** Latest vitals + flagged labs as Objective facts (read-only copies, presentation only). */
function useObjectiveFacts(patientUuid: string): ObjectiveFactsResult {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const flagWord = useFlagWord();
  const vitals = useLatestVitals(patientUuid, config.vitals);
  const labs = usePatientLabResults(patientUuid, config.results?.pageSize ?? 100);
  return useMemo(() => {
    const settled = vitals.data !== undefined || vitals.error;
    const labsSettled = labs.data !== undefined || labs.error;
    if (!settled || !labsSettled) {
      return { isLoading: true };
    }
    if (vitals.error && labs.error) {
      return { error: vitals.error };
    }
    return {
      data: buildObjectiveFacts({
        vitals: vitals.data,
        labs: labs.data,
        criticalCodes: config.criticalInterpretationCodes,
        flagWord,
        when: (iso) => formatClinicalDateTime(iso, t),
        unitLabels: config.unitLabels,
      }),
    };
    // flagWord/t are stable per render language
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vitals.data, vitals.error, labs.data, labs.error, config.criticalInterpretationCodes, config.unitLabels]);
}

export function NoteComposeScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const navigate = useNavigate();
  const online = useOnline();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const allergies = useAllergies(patientUuid);
  const draft = useAssistantDraft('note');
  const clinicalDraft = useAssistantDraft('clinicalNote');
  const visitStart = useVisitStart(patientUuid);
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
  const linkToEpisode = async (res: unknown) => {
    const encounterUuid = (res as { data?: { uuid?: string } } | undefined)?.data?.uuid;
    if (openEpisode && encounterUuid && config.patientChart?.episodeEncounterPath) {
      await linkEncounterToEpisode(config.patientChart, openEpisode.uuid, encounterUuid).catch(() => undefined);
    }
  };
  const done = async () => {
    try {
      await revalidatePatient(patientUuid); // BUG-0001: the list shows the new note on arrival
    } catch {
      // the note IS saved; a failed refresh must not show "Note not saved" (the list loads again on open)
    }
    showToast(t('noteSaved', 'Note saved.'));
    navigate(`/patient/${encodeURIComponent(patientUuid)}/notes`);
  };
  return (
    <NoteComposeView
      visitStart={unlessDeceased(patient, visitStart)}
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
      onSave={async (text, ai) => {
        const saved = await saveVisitNote(
          buildVisitNotePayload({
            patientUuid,
            visitUuid: visit.data!.uuid,
            text,
            ...(ai ? { ai } : {}),
            cfg: config.visitNote,
            locationUuid: session?.sessionLocation?.uuid,
            providerUuid: session?.currentProvider?.uuid,
          }),
        );
        await linkToEpisode(saved);
        await done();
      }}
      aiFacts={aiFacts}
      attachments={attachments}
      onAttached={async () => {
        try {
          await revalidatePatient(patientUuid);
        } catch {
          // uploaded; the list loads again next time
        }
      }}
      useDxSearch={(q) => useDiagnosisSearch(q, config.summaryEditing?.diagnosisConceptClassUuid)}
      onSaveClinical={async (note, included, diagnoses, ai, visitDiagnoses) => {
        const payload = buildClinicalNotePayload({
          patientUuid,
          visitUuid: visit.data!.uuid,
          note,
          ...(ai ? { ai } : {}),
          facts: included,
          cfg: config.visitNote,
          locationUuid: session?.sessionLocation?.uuid,
          providerUuid: session?.currentProvider?.uuid,
        });
        // TASK-0036 #16: visit diagnoses ride in the same encounter (one POST, verified live 2026-12-07)
        const saved = await saveVisitNote(
          visitDiagnoses?.length ? ({ ...payload, diagnoses: visitDiagnosesPayload(patientUuid, visitDiagnoses) } as typeof payload) : payload,
        );
        await linkToEpisode(saved);
        // TASK-0023: diagnoses the clinician ticked are recorded only now, after the note itself was saved.
        if (diagnoses?.length) {
          const res = await addConditions(patientUuid, diagnoses, {
            recorderProviderUuid: session?.currentProvider?.uuid,
          }).catch(() => null);
          if (!res || res.failed.length) {
            showToast(
              t('dxNotAdded', 'Note saved. {{count}} diagnosis(es) not added: add them from the summary.', {
                count: res ? res.failed.length : diagnoses.length,
              }),
              'warning',
              6000,
            );
          }
        }
        await done();
      }}
    />
  );
}
