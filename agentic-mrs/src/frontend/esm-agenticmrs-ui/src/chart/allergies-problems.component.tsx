/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { RowWaitBadge, RowWaitNotice } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { useNone } from '../hooks/useNone';
import { useItemRun } from '../hooks/useItemRun';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { useCardUuid } from '../assistant/card-uuid';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { fhirBaseUrl, useConfig } from '@openmrs/esm-framework';
import { type Bundle, entries } from '../resources/fhir-types';
import { useTrackedSWR } from '../resources/use-tracked-swr';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, List, ListRow, Section, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import { useShowButton } from '../shell/buttons';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, type AllergyItem, useActiveVisit } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { allergyWasSaved } from '../resources/allergy-changes';
import {
  type AllergenOption,
  type AllergyDraft,
  type AllergyRecord,
  type ReactionOption,
  buildAllergyPayload,
  deleteAllergy,
  recordToDraft,
  saveAllergy,
  updateAllergy,
  useAllergenOptions,
  type AllergyStatus,
  useAllergyRecords,
  useAllergyStatus,
  useReactionOptions,
} from '../resources/allergies.resource';
import {
  type AddConditionsResult,
  type ConditionInput,
  type ConditionRecord,
  addConditions,
  conditionsOutcome,
  deleteCondition,
  problemCode,
  setConditionStatus,
  updateCondition,
  useConditionRecords,
  useDiagnosisSearch,
} from '../resources/conditions.resource';
import AllergySheet, { type AllergyPrefill, useAllergenTypeWord } from '../patient-summary/allergy-sheet.component';
import { isSaveConflict, saveOnce, unknownOutcome } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyAllergy } from '../resources/verify.resource';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';
import { Alert, AlertBadge } from '../components/alert.component';
import DiagnosesSheet, { OnsetField } from '../patient-summary/diagnoses-sheet.component';
import { OfflineNote, type SaveError, SaveErrorAlert, dateProblem, datePart, todayIso, toSaveError } from '../patient-summary/edit-common';
import { formatDisplayDate } from '../utils/format';
import { formatCalendarDate, formatOnset } from '../utils/calendar-date';
import editStyles from '../patient-summary/summary-edit.scss';
import allergyStyles from './chart.scss';

const day = (iso: string | undefined) => formatCalendarDate(iso);
const SEV_ORDER: Record<string, number> = { severe: 0, moderate: 1, mild: 2 };

/** One confirm-tap write inside a sheet: busy flag, error kept, sheet closes on success. */
function useWrite(item: string | undefined, onDone: () => void) {
  // BUG-0475: busy, the error and closing belong to the record that was saved: another one may be open by then
  const { saving, run: runItem } = useItemRun(item);
  const [error, setError] = useState<SaveError | null>(null);
  const run = (write: () => Promise<void>) =>
    runItem(async (stillOpen) => {
      setError(null);
      try {
        await write();
        if (stillOpen()) {
          onDone();
        }
      } catch (e) {
        if (stillOpen()) {
          setError(toSaveError(e));
        }
      }
    });
  return { busy: saving, error, setError, run };
}

/** TASK-0041 #3: one detail row per code: the configured sources first, then SNOMED CT (clinicians search it). */
function codeRows(c: ConditionRecord, sources: Array<string>): Array<[string, React.ReactNode | undefined]> {
  const wanted = [...sources, 'SNOMED CT'].filter((s, i, a) => a.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === i);
  return wanted
    .map((src) => [src, problemCode(c, [src])] as [string, string | undefined])
    .filter(([, code]) => code);
}

const Detail = ({ rows }: { rows: Array<[string, React.ReactNode | undefined]> }) => (
  <dl className={kitStyles.small} style={{ display: 'grid', gap: 6, margin: 0 }}>
    {rows
      .filter(([, v]) => v)
      .map(([k, v]) => (
        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
          <dt>{k}</dt>
          <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>{v}</dd>
        </div>
      ))}
  </dl>
);

type Options<T> = { data?: Array<T>; error?: Error; isLoading: boolean; retry: () => void };

interface ChartScreenBase {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  online: boolean;
}

// ================= Allergies =================

export interface AllergiesViewProps extends ChartScreenBase {
  records: TrackedResult<Array<AllergyRecord>>;
  can: { add: boolean; edit: boolean; delete: boolean };
  /** Option lists for the Add / Edit sheet (loaded only while it is open). */
  useOptions: (enabled: boolean) => { allergens: Options<AllergenOption>; reactions: Options<ReactionOption> };
  onAdd: (d: AllergyDraft) => Promise<void>;
  onUpdate: (r: AllergyRecord, d: AllergyDraft) => Promise<void>;
  onDelete: (r: AllergyRecord) => Promise<void>;
  /** Recorded allergy status (TASK-0027): "No known allergies" and "Allergies not recorded" are different facts. */
  allergyStatus?: AllergyStatus;
  /** BUG-0351: the status read, when it has not answered: an empty list is then neither "none known" nor "not recorded". */
  allergyStatusRead?: { error?: unknown; retry: () => void };
  /** TASK-0037: the chart assistant's add_allergy draft: Add allergy opens prefilled; only its Save tap writes. */
  assistantDraft?: AllergyPrefill & { seq: number };
  /** BUG-0120: the uuid the Add sheet's Save sends (a record with it is that sheet's own lost-reply try, not a duplicate). */
  pendingAllergyUuid?: string;
}

const asItems = (rs: Array<AllergyRecord>): Array<AllergyItem> =>
  rs.map((r) => ({ id: r.uuid, allergen: r.name, reactions: [], severity: r.severity ?? 'unknown', highCriticality: false }));

/**
 * Allergies (TASK-0026 P5; desktop "Allergies"): every recorded allergy, most severe first. Tap one to edit or delete
 * it; Add allergy opens the same sheet as the summary. One write per confirm tap.
 */
export function AllergiesView({
  patientUuid,
  patient,
  patientLoading,
  activeVisit,
  online,
  records,
  can,
  useOptions,
  onAdd,
  onUpdate,
  onDelete,
  allergyStatus,
  allergyStatusRead,
  assistantDraft,
  pendingAllergyUuid,
}: AllergiesViewProps) {
  const { t } = useTranslation();
  const typeWord = useAllergenTypeWord();
  const [open, setOpen] = useState<AllergyRecord | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState<AllergyRecord | null>(null);
  const [adding, setAdding] = useState(false);
  const [prefill, setPrefill] = useState<AllergyPrefill | undefined>();
  const [noAddAccess, setNoAddAccess] = useState(false);
  const handled = useRef(0);
  useEffect(() => {
    if (!assistantDraft || handled.current === assistantDraft.seq) {
      return;
    }
    handled.current = assistantDraft.seq;
    if (!can.add) {
      setNoAddAccess(true);
      return;
    }
    const { seq: _s, ...words } = assistantDraft;
    setOpen(null);
    setEditing(null);
    setPrefill(words);
    setAdding(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per assistant draft
  }, [assistantDraft?.seq]);
  const { busy, error, setError, run } = useWrite(open?.uuid, () => setOpen(null));
  const options = useOptions(adding || Boolean(editing));
  const rows = records.data ?? [];
  const sevWord = (r: AllergyRecord) =>
    r.severity ? { mild: t('mild', 'Mild'), moderate: t('moderate', 'Moderate'), severe: t('severeReaction', 'Severe reaction') }[r.severity] : r.severityText;
  useEffect(() => {
    setConfirming(false);
    setError(null);
  }, [open, setError]);

  let body: React.ReactNode;
  if (records.error) {
    body = <SectionError blocking message={t('allergiesFailed', "Allergies didn't load. Try again.")} onRetry={records.retry} error={records.error} />;
  } else if (!records.data) {
    body = <SkeletonList rows={3} label={t('loadingAllergies', 'Loading allergies')} />;
  } else if (!rows.length && allergyStatusRead && allergyStatus === undefined) {
    body = allergyStatusRead.error ? (
      <SectionError
        blocking
        message={t('allergyStatusFailed', "Couldn't check if allergies were asked about. Try again.")}
        onRetry={allergyStatusRead.retry}
        error={allergyStatusRead.error}
      />
    ) : (
      <SkeletonList rows={3} label={t('loadingAllergies', 'Loading allergies')} />
    );
  } else if (!rows.length) {
    body = (
      // BUG-0512: as in the header chip. Only an allergy write can change this, and it empties the list first, so it stays
      // said while other lists are being updated
      <EmptyLine
        always
        action={
          can.add ? (
            <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
              {t('addAllergy', 'Add allergy')}
            </Button>
          ) : undefined
        }
      >
        {allergyStatus === 'none' ? t('noKnownAllergies', 'No known allergies') : t('allergiesNotRecorded', 'Allergies not recorded')}
      </EmptyLine>
    );
  } else {
    body = (
      <Section title={t('allergies', 'Allergies')} meta={String(rows.length)}>
        <List label={t('allergies', 'Allergies')}>
          {[...rows]
            // TASK-0036 #15: severe first (then moderate, mild, not recorded); the server order inside each
            .map((r, i) => ({ r, i }))
            .sort((a, b) => (SEV_ORDER[a.r.severity ?? ''] ?? 3) - (SEV_ORDER[b.r.severity ?? ''] ?? 3) || a.i - b.i)
            .map(({ r }) => {
              const reactions = r.reactions.map((x) => x.nonCoded?.trim() || x.display).filter(Boolean).join(', ');
              const sev = sevWord(r);
              return (
                <ListRow
                  key={r.uuid}
                  title={r.name}
                  subtitle={
                    <span className={allergyStyles.allergyText}>
                      <span className={allergyStyles.allergyReactions}>{reactions ? t('reactionsList', 'Reactions: {{list}}', { list: reactions }) : t('noReactionsRecorded', 'Reactions not recorded')}</span>
                      {r.comment ? <span>{r.comment}</span> : null}
                      <span>{typeWord(r.type)}</span>
                    </span>
                  }
                  extra={
                    <AlertBadge level={r.severity === 'severe' ? 'critical' : r.severity === 'moderate' ? 'warning' : r.severity === 'mild' ? 'info' : 'neutral'}>
                      {sev ?? t('severityNotRecorded', 'Severity not recorded')}
                    </AlertBadge>
                  }
                  onClick={() => setOpen(r)}
                  ariaLabel={[
                    t('openAllergy', 'Open {{name}}, {{severity}}', { name: r.name, severity: sev ?? t('severityNotRecorded', 'Severity not recorded'), interpolation: { escapeValue: false } }),
                    reactions,
                    r.comment,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                />
              );
            })}
        </List>
      </Section>
    );
  }

  const name = patient ? displayName(patient) : '';
  let footer: React.ReactNode = null;
  if (open && confirming) {
    footer = (
      <>
        <LeaveButton saving={busy} onLeave={() => setOpen(null)} onClick={() => setConfirming(false)}>
          {t('cancel', 'Cancel')}
        </LeaveButton>
        <Button variant="danger" onClick={() => run(() => onDelete(open))} disabled={busy || !online}>
          {busy ? t('saving', 'Saving…') : t('deleteAllergy', 'Delete allergy')}
        </Button>
      </>
    );
  } else if (open && (can.edit || can.delete)) {
    footer = (
      <>
        {can.delete ? (
          <Button variant="ghost" onClick={() => setConfirming(true)}>
            {t('delete', 'Delete')}
          </Button>
        ) : null}
        {can.edit ? (
          <Button
            variant="primary"
            onClick={() => {
              setEditing(open);
              setOpen(null);
            }}
          >
            {t('edit', 'Edit')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <AppShell
      title={t('allergies', 'Allergies')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        can.add && rows.length ? (
          <Button variant="primary" size="lg" onClick={() => setAdding(true)}>
            <PlusIcon />
            {t('addAllergy', 'Add allergy')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {noAddAccess ? (
        <Alert level="info" role="status" onDismiss={() => setNoAddAccess(false)} title={t('noAllergyAccess', "You don't have access to record allergies. Ask your clinic admin if you need it.")} />
      ) : null}
      {body}
      <Sheet open={Boolean(open)} onClose={() => setOpen(null)} title={open?.name ?? ''} kicker={open ? typeWord(open.type) : undefined} footer={footer}>
        {open ? (
          <div className={editStyles.form}>
            <Detail
              rows={[
                [t('severity', 'Severity'), sevWord(open)],
                [t('reactions', 'Reactions'), open.reactions.map((x) => x.display).join(', ')],
                [t('comment', 'Comment'), open.comment],
              ]}
            />
            {confirming ? (
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('deleteAllergyQ', 'Delete {{name}} from the allergy list? Do this only if it was recorded in error.', {
                  name: open.name,
                  interpolation: { escapeValue: false },
                })}
              </p>
            ) : null}
            {!online ? <OfflineNote text={t('offlineAllergy', 'Offline. Connect to save the allergy.')} /> : null}
            <SaveErrorAlert
              error={error}
              forbidden={t('noAllergyAccess', "You don't have access to record allergies. Ask your clinic admin if you need it.")}
              failed={t('allergyNotDeleted', 'Not deleted. Try again.')}
            />
          </div>
        ) : null}
      </Sheet>
      <AllergySheet
        open={adding || Boolean(editing)}
        onClose={() => {
          setAdding(false);
          setEditing(null);
          setPrefill(undefined);
        }}
        online={online}
        existing={asItems(rows.filter((r) => r.uuid !== editing?.uuid))}
        allergens={options.allergens}
        reactions={options.reactions}
        initial={editing ? recordToDraft(editing) : undefined}
        prefill={editing ? undefined : prefill}
        pendingUuid={editing ? undefined : pendingAllergyUuid}
        onSave={(d) => (editing ? onUpdate(editing, d) : onAdd(d))}
      />
    </AppShell>
  );
}

export function AllergiesScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const { patient, isLoading } = usePatient(patientUuid);
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const editing = config.summaryEditing;
  const records = useAllergyRecords(patientUuid, editing);
  const allergyStatus = useAllergyStatus(patientUuid);
  const useOptions = (enabled: boolean) => ({
    allergens: useAllergenOptions(editing, enabled),
    reactions: useReactionOptions(editing, enabled),
  });
  const ev = useAssistantDraftEvent();
  const a = ev?.draft.allergy;
  const cardUuid = useCardUuid();
  // TASK-0052 (ADR 0014): one allergy uuid per new allergy, the same on every retry; renewed after a confirmed save
  const [allergyUuid, renewUuid, uuids] = useClientUuid(patientUuid, cardUuid); // a card's uuid when a card opened it
  const outcome = useSaveOutcomeCopy();
  // BUG-0445: an edit or delete whose reply was lost may be on the server: the list counts as old until it is read again
  const reloadIfUnknown = async (write: () => Promise<unknown>) => {
    try {
      await write();
    } catch (e) {
      if (unknownOutcome(e)) {
        revalidate(patientUuid);
      }
      throw e;
    }
  };
  return (
    <AllergiesView
      assistantDraft={a && typeof a.allergen === 'string' && a.allergen.trim() ? { ...a, seq: ev.seq } : undefined}
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      online={online}
      records={records}
      pendingAllergyUuid={allergyUuid}
      allergyStatus={allergyStatus.data}
      allergyStatusRead={allergyStatus}
      can={{ add: show('allergy.add'), edit: show('allergy.edit'), delete: show('allergy.delete') }}
      useOptions={useOptions}
      onAdd={(d) =>
        atSpot({ what: t('leftAllergy', 'Allergy'), record: `/patient/${encodeURIComponent(patientUuid)}/allergies`, typed: [d.allergen?.display ?? d.freeText, ...d.reactions.map((x) => x.display), d.otherReaction, d.severity, d.comment].filter(Boolean).join(', ') }, async (spot) => {
        const edited = uuids.editedSinceFirstTry(buildAllergyPayload(d, editing));
        let result: Awaited<ReturnType<typeof saveOnce>>;
        try {
          result = await saveOnce({
            uuid: allergyUuid,
            post: () => saveAllergy(patientUuid, buildAllergyPayload(d, editing, allergyUuid)),
            verify: verifyAllergy(patientUuid),
            sameRecord: ownedBy(patientUuid),
          });
        } catch (e) {
          if (isSaveConflict(e)) {
            renewUuid();
          }
          throw e;
        }
        renewUuid();
        if (result.outcome === 'already-saved') {
          allergyWasSaved(patientUuid, allergyUuid, edited ? undefined : d); // BUG-0445: known at once; after an edit only "still loading"
        }
        revalidate(patientUuid);
        // the list on this screen is the saved record: after "the first version was saved" it shows what is on the server
        outcome.on(spot).announce(result.outcome, edited, t('allergySaved', 'Allergy saved.'));
      })}
      onUpdate={(r, d) =>
        atSpot({ what: t('leftAllergyEdit', 'Allergy change: {{name}}', { name: r.name, interpolation: { escapeValue: false } }), record: `/patient/${encodeURIComponent(patientUuid)}/allergies`, typed: [d.allergen?.display ?? d.freeText, ...d.reactions.map((x) => x.display), d.otherReaction, d.severity, d.comment].filter(Boolean).join(', ') }, async (spot) => {
        await reloadIfUnknown(() => updateAllergy(patientUuid, r.uuid, buildAllergyPayload(d, editing)));
        revalidate(patientUuid);
        spot.toast(t('allergyUpdated', 'Allergy updated.'));
      })}
      onDelete={(r) =>
        atSpot({ what: t('leftAllergyDelete', 'Delete allergy: {{name}}', { name: r.name, interpolation: { escapeValue: false } }), record: `/patient/${encodeURIComponent(patientUuid)}/allergies` }, async (spot) => {
        await reloadIfUnknown(() => deleteAllergy(patientUuid, r.uuid));
        revalidate(patientUuid);
        spot.toast(t('allergyDeleted', 'Allergy deleted.'));
      })}
    />
  );
}

// ================= Procedures (surgical history), read only — TASK-0036 #20 =================

export interface ProcedureItem {
  id: string;
  name: string;
  /** performedDateTime, or the start of performedPeriod. */
  date?: string;
  status?: string;
}

interface FhirProcedure {
  id: string;
  status?: string;
  code?: { text?: string; coding?: Array<{ display?: string }> };
  performedDateTime?: string;
  performedPeriod?: { start?: string };
}

export function mapProcedures(bundle: Bundle<FhirProcedure> | undefined): Array<ProcedureItem> {
  return entries(bundle)
    .filter((p) => p.status !== 'entered-in-error')
    .map((p) => ({
      id: p.id,
      name: p.code?.text || p.code?.coding?.find((c) => c.display)?.display || '',
      date: p.performedDateTime ?? p.performedPeriod?.start,
      status: p.status,
    }))
    .filter((p) => p.name)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

/** The server lists FHIR Procedure in its capability statement (fhir2 here does not: then nothing is asked, no 404). */
export function hasProcedureResource(meta: { rest?: Array<{ resource?: Array<{ type?: string }> }> } | undefined): boolean {
  return Boolean(meta?.rest?.some((r) => r.resource?.some((x) => x.type === 'Procedure')));
}

/** Procedures for the patient, or [] when the server has no Procedure resource; errors hide the group (never block). */
export function useProcedures(patientUuid: string): TrackedResult<Array<ProcedureItem>> {
  const meta = useTrackedSWR<{ rest?: Array<{ resource?: Array<{ type?: string }> }> }, boolean>(`${fhirBaseUrl}/metadata?_summary=true` /* the O3 fetch adds _summary=data, and HAPI refuses _summary with _elements */, hasProcedureResource);
  const list = useTrackedSWR<Bundle<FhirProcedure>, Array<ProcedureItem>>(
    meta.data && patientUuid ? `${fhirBaseUrl}/Procedure?patient=${patientUuid}&_count=100&_summary=data` : null,
    mapProcedures,
  );
  return meta.data === false ? { ...list, data: [] } : list;
}

/** Read-only Procedures group under the problems; hidden when there are none or they did not load. */
export function ProceduresGroup({ procedures }: { procedures?: TrackedResult<Array<ProcedureItem>> }) {
  const { t } = useTranslation();
  const rows = procedures?.data ?? [];
  if (!rows.length) {
    return null;
  }
  return (
    <Section title={t('procedures', 'Procedures')} meta={String(rows.length)}>
      <List label={t('procedures', 'Procedures')}>
        {rows.map((p) => (
          <ListRow
            key={p.id}
            title={p.name}
            subtitle={p.date ? day(p.date) : t('procedureDateUnknown', 'Date not recorded')}
            ariaLabel={[p.name, p.date ? day(p.date) : t('procedureDateUnknown', 'Date not recorded')].join(', ')}
          />
        ))}
      </List>
    </Section>
  );
}

// ================= Problems (conditions) =================

export interface ProblemsViewProps extends ChartScreenBase {
  records: TrackedResult<Array<ConditionRecord>>;
  can: { add: boolean; edit: boolean; delete: boolean };
  onResolve: (c: ConditionRecord, endDate: string) => Promise<void>;
  onReactivate: (c: ConditionRecord) => Promise<void>;
  onDelete: (c: ConditionRecord) => Promise<void>;
  /** TASK-0041 #3: Edit = onset + status in ONE POST. Absent = no Edit button. */
  onEdit?: (c: ConditionRecord, patch: { onsetDate: string | null; status: 'ACTIVE' | 'INACTIVE' }) => Promise<void>;
  /** TASK-0041 #3: code sources for the row code (config problems.codeSources). */
  codeSources?: Array<string>;
  /** Opens the Add diagnoses sheet (rendered by the screen in `children`). */
  onAddClick: () => void;
  children?: React.ReactNode;
  now?: Date;
  /** TASK-0036 #20: read-only surgical history (FHIR Procedure); absent / empty = no group. */
  procedures?: TrackedResult<Array<ProcedureItem>>;
}

/**
 * Problems (TASK-0026 P5; desktop "Conditions"): active problems, then resolved ones. Tap one to mark it resolved
 * (with the date), active again, or delete it. One write per confirm tap.
 */
export function ProblemsView({ patientUuid, patient, patientLoading, activeVisit, online, records, can, onResolve, onReactivate, onDelete, onEdit, codeSources = ['ICD-10-WHO'], onAddClick, children, now, procedures }: ProblemsViewProps) {
  const { t } = useTranslation();
  const ended = useEnded(records.readAt); // BUG-0478
  const none = useNone(); // BUG-0496
  const today = todayIso(now);
  const [open, setOpen] = useState<ConditionRecord | null>(null);
  const [mode, setMode] = useState<'view' | 'resolve' | 'delete' | 'edit'>('view');
  const [date, setDate] = useState(today);
  const [touched, setTouched] = useState(false);
  const [editOnset, setEditOnset] = useState<string | undefined>(undefined);
  const [editStatus, setEditStatus] = useState<'ACTIVE' | 'INACTIVE'>('ACTIVE');
  const { busy, error, setError, run } = useWrite(open?.uuid, () => setOpen(null));
  useEffect(() => {
    setMode('view');
    setDate(today);
    setTouched(false);
    setError(null);
    setEditOnset(datePart(open?.onset) || undefined);
    setEditStatus(open?.active === false ? 'INACTIVE' : 'ACTIVE');
  }, [open, today, setError]);
  const editFuture = Boolean(editOnset && editOnset > today);
  const editChanged =
    Boolean(open) && ((editOnset ?? '') !== datePart(open?.onset) || (editStatus === 'ACTIVE') !== open?.active);
  const rows = records.data ?? [];
  const active = rows.filter((c) => c.active);
  const resolved = rows.filter((c) => !c.active);
  const min = datePart(open?.onset);
  const dp = dateProblem(date, { min, max: today });

  const list = (cs: Array<ConditionRecord>, label: string) => (
    <List label={label}>
      {cs.map((c) => (
        <ListRow
          key={c.uuid}
          title={c.name}
          subtitle={
            [
              problemCode(c, codeSources),
              c.active
                ? c.onset
                  ? t('since', 'Since {{date}}', { date: formatOnset(c.onset) })
                  : undefined
                : c.ended
                  ? t('resolvedOn', 'Resolved {{date}}', { date: day(c.ended) })
                  : t('inactive', 'Inactive'),
            ]
              .filter(Boolean)
              .join(' · ') || undefined
          }
          onClick={() => setOpen(c)}
          extra={ended(c.uuid) ? <RowWaitBadge wait="saved" /> : undefined}
          ariaLabel={t('openProblem', 'Open {{name}}', { name: c.name, interpolation: { escapeValue: false } })}
        />
      ))}
    </List>
  );

  let body: React.ReactNode;
  if (records.error) {
    body = <SectionError blocking message={t('conditionsFailed', "Problems didn't load. Try again.")} onRetry={records.retry} error={records.error} />;
  } else if (!records.data) {
    body = <SkeletonList rows={3} label={t('loadingConditions', 'Loading problems')} />;
  } else if (!rows.length) {
    body = (
      <EmptyLine
        action={
          can.add ? (
            <Button variant="secondary" size="sm" onClick={onAddClick}>
              {t('addDiagnoses', 'Add diagnoses')}
            </Button>
          ) : undefined
        }
      >
        {t('conditionsNotRecorded', 'Problems not recorded.')}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        <Section title={t('activeProblems', 'Active problems')} meta={none.count(active.length)}>
          {active.length ? list(active, t('activeProblems', 'Active problems')) : <EmptyLine>{t('noActiveConditions', 'No active problems.')}</EmptyLine>}
        </Section>
        {resolved.length ? (
          <Section title={t('resolvedProblems', 'Resolved problems')} meta={String(resolved.length)}>
            {list(resolved, t('resolvedProblems', 'Resolved problems'))}
          </Section>
        ) : null}
      </>
    );
  }

  let footer: React.ReactNode = null;
  if (open && mode === 'edit' && onEdit) {
    footer = (
      <>
        <LeaveButton saving={busy} onLeave={() => setOpen(null)} onClick={() => setMode('view')}>
          {t('cancel', 'Cancel')}
        </LeaveButton>
        <Button
          variant="primary"
          disabled={busy || !online || !editChanged}
          onClick={() => {
            setTouched(true);
            if (!editFuture) {
              run(() => onEdit(open, { onsetDate: editOnset ?? null, status: editStatus }));
            }
          }}
        >
          {busy ? t('saving', 'Saving…') : t('saveChanges', 'Save changes')}
        </Button>
      </>
    );
  } else if (open && mode === 'delete') {
    footer = (
      <>
        <LeaveButton saving={busy} onLeave={() => setOpen(null)} onClick={() => setMode('view')}>
          {t('cancel', 'Cancel')}
        </LeaveButton>
        <Button variant="danger" onClick={() => run(() => onDelete(open))} disabled={busy || !online}>
          {busy ? t('saving', 'Saving…') : t('deleteProblem', 'Delete problem')}
        </Button>
      </>
    );
  } else if (open && mode === 'resolve') {
    footer = (
      <>
        <LeaveButton saving={busy} onLeave={() => setOpen(null)} onClick={() => setMode('view')}>
          {t('cancel', 'Cancel')}
        </LeaveButton>
        <Button
          variant="primary"
          disabled={busy || !online}
          onClick={() => {
            setTouched(true);
            if (!dp) {
              run(() => onResolve(open, date));
            }
          }}
        >
          {busy ? t('saving', 'Saving…') : t('markResolved', 'Mark resolved')}
        </Button>
      </>
    );
  } else if (open && (can.edit || can.delete) && !ended(open.uuid)) {
    footer = (
      <>
        {can.delete && !(can.edit && onEdit) ? (
          <Button variant="ghost" onClick={() => setMode('delete')}>
            {t('delete', 'Delete')}
          </Button>
        ) : null}
        {can.edit && onEdit ? (
          <Button onClick={() => setMode('edit')} aria-label={t('editProblemAria', 'Edit {{name}}', { name: open.name, interpolation: { escapeValue: false } })}>
            {t('edit', 'Edit')}
          </Button>
        ) : null}
        {can.edit ? (
          open.active ? (
            <Button variant="primary" onClick={() => setMode('resolve')}>
              {t('markResolvedDots', 'Mark resolved…')}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => run(() => onReactivate(open))} disabled={busy || !online}>
              {busy ? t('saving', 'Saving…') : t('markActive', 'Mark active again')}
            </Button>
          )
        ) : null}
      </>
    );
  }

  const name = patient ? displayName(patient) : '';
  return (
    <AppShell
      title={t('problems', 'Problems')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        can.add && rows.length ? (
          <Button variant="primary" size="lg" onClick={onAddClick}>
            <PlusIcon />
            {t('addDiagnoses', 'Add diagnoses')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {body}
      <ProceduresGroup procedures={procedures} />
      <Sheet
        open={Boolean(open)}
        onClose={() => setOpen(null)}
        title={open?.name ?? ''}
        kicker={open ? (open.active ? t('activeProblem', 'Active problem') : t('resolvedProblem', 'Resolved problem')) : undefined}
        footer={footer}
      >
        {open ? (
          <div className={editStyles.form}>
            {ended(open.uuid) ? <RowWaitNotice wait="saved" onRetry={records.retry} /> : null}
            <Detail
              rows={[
                [t('onset', 'Onset'), formatOnset(open.onset)],
                [t('resolved', 'Resolved'), day(open.ended)],
                [t('recordedAs', 'Recorded as'), open.nonCoded ? t('freeTextNotCoded', 'free text, not coded') : undefined],
                ...codeRows(open, codeSources),
                [
                  t('recordedByOn', 'Recorded'),
                  open.recordedBy || open.recordedOn
                    ? [open.recordedBy, open.recordedOn ? formatDisplayDate(open.recordedOn) : ''].filter(Boolean).join(', ')
                    : undefined,
                ] as [string, React.ReactNode | undefined],
              ]}
            />
            {/* TASK-0041 #3: with Edit in the footer, the rare destructive Delete moves into the sheet (2 footer buttons) */}
            {mode === 'view' && can.delete && can.edit && onEdit ? (
              <Button variant="ghost" size="sm" onClick={() => setMode('delete')} style={{ justifySelf: 'start' }}>
                {t('deleteDots', 'Delete…')}
              </Button>
            ) : null}
            {mode === 'edit' && onEdit ? (
              <>
                <OnsetField
                  label={t('onset', 'Onset')}
                  value={editOnset}
                  onChange={setEditOnset}
                  error={touched && editFuture ? t('dateFuture', "The date can't be in the future.") : undefined}
                  disabled={busy}
                />
                <Segmented<'ACTIVE' | 'INACTIVE'>
                  label={t('problemStatus', 'Status')}
                  value={editStatus}
                  onChange={setEditStatus}
                  options={[
                    { key: 'ACTIVE', label: t('active', 'Active') },
                    { key: 'INACTIVE', label: t('inactive', 'Inactive') },
                  ]}
                />
              </>
            ) : null}
            {mode === 'resolve' ? (
              <Field
                label={t('resolvedOnLabel', 'Resolved on')}
                type="date"
                min={min || undefined}
                max={today}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                error={
                  touched && dp
                    ? dp === 'missing'
                      ? t('enterDate', 'Enter the date.')
                      : dp === 'future'
                        ? t('dateFuture', "The date can't be in the future.")
                        : t('dateBefore', "The date can't be before {{date}}.", { date: formatDisplayDate(min) })
                    : undefined
                }
                disabled={busy}
              />
            ) : null}
            {mode === 'delete' ? (
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('deleteProblemQ', 'Delete {{name}} from the problem list? Do this only if it was recorded in error. If it has got better, mark it resolved instead.', {
                  name: open.name,
                  interpolation: { escapeValue: false },
                })}
              </p>
            ) : null}
            {!online ? <OfflineNote text={t('offlineProblem', 'Offline. Connect to change the problem list.')} /> : null}
            <SaveErrorAlert
              error={error}
              forbidden={t('noProblemAccess', "You don't have access to change the problem list. Ask your clinic admin if you need it.")}
              failed={t('problemNotSaved', 'Not saved. Try again.')}
            />
          </div>
        ) : null}
      </Sheet>
      {children}
    </AppShell>
  );
}

export function ProblemsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const { patient, isLoading } = usePatient(patientUuid);
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const records = useConditionRecords(patientUuid);
  const procedures = useProcedures(patientUuid);
  const [adding, setAdding] = useState(false);
  const useSearch = (q: string) => useDiagnosisSearch(q, config.summaryEditing?.diagnosisConceptClassUuid);
  const saveOutcome = useSaveOutcomeCopy();
  const done = (msg: string, say: SaveSpot['toast']) => {
    revalidate(patientUuid, ALLERGIES_STAY);
    say(msg);
  };
  return (
    <ProblemsView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      online={online}
      records={records}
      procedures={procedures}
      can={{ add: show('diagnosis.add'), edit: show('condition.edit'), delete: show('condition.delete') }}
      onResolve={(c, endDate) =>
        atSpot({ what: `${t('leftProblemResolve', 'Mark resolved')}: ${c.name}`, record: `/patient/${encodeURIComponent(patientUuid)}/problems` }, async (spot) => {
        await setConditionStatus(c.uuid, 'INACTIVE', endDate);
        done(t('problemResolvedToast', 'Marked resolved.'), spot.toast);
      })}
      onReactivate={(c) =>
        atSpot({ what: `${t('leftProblemReactivate', 'Mark active again')}: ${c.name}`, record: `/patient/${encodeURIComponent(patientUuid)}/problems` }, async (spot) => {
        await setConditionStatus(c.uuid, 'ACTIVE');
        done(t('problemActiveToast', 'Marked active again.'), spot.toast);
      })}
      onDelete={(c) =>
        atSpot({ what: `${t('leftProblemDelete', 'Delete problem')}: ${c.name}`, record: `/patient/${encodeURIComponent(patientUuid)}/problems` }, async (spot) => {
        await deleteCondition(c.uuid);
        done(t('problemDeletedToast', 'Problem deleted.'), spot.toast);
      })}
      onEdit={(c, patch) =>
        atSpot({ what: `${t('leftProblemEdit', 'Problem change')}: ${c.name}`, record: `/patient/${encodeURIComponent(patientUuid)}/problems` }, async (spot) => {
        await updateCondition(c.uuid, patch);
        done(t('problemEditedToast', 'Problem updated.'), spot.toast);
      })}
      codeSources={config.problems?.codeSources?.length ? config.problems.codeSources : ['ICD-10-WHO']}
      onAddClick={() => setAdding(true)}
    >
      <DiagnosesSheet
        open={adding}
        onClose={() => setAdding(false)}
        online={online}
        existingNames={(records.data ?? []).filter((c) => c.active).map((c) => c.name)}
        useSearch={useSearch}
        onSave={(items: Array<ConditionInput>) =>
        atSpot({ what: t('leftDiagnosis', 'Diagnosis'), record: `/patient/${encodeURIComponent(patientUuid)}/problems`, typed: items.map((x) => x.concept?.display ?? x.freeText ?? '').join('\n') }, async (spot) => {
          const res = await addConditions(patientUuid, items, { recorderProviderUuid: session?.currentProvider?.uuid });
          if (res.saved.length) {
            revalidate(patientUuid, ALLERGIES_STAY);
            // S4 copy (VERIFY14): a retry whose first try had reached the server says so (copy guide §3.1)
            saveOutcome.on(spot).announce(
              conditionsOutcome(res),
              false,
              res.saved.length === 1 ? t('diagnosisSaved', 'Diagnosis saved.') : t('diagnosesSaved', '{{count}} diagnoses saved.', { defaultValue_one: '{{count}} diagnosis saved.', count: res.saved.length }),
            );
          }
          if (!spot.here() && res.failed.length) {
            throw res.failed[0].error; // BUG-0450: the list that would name them is gone
          }
          return res;
        })}
      />
    </ProblemsView>
  );
}
