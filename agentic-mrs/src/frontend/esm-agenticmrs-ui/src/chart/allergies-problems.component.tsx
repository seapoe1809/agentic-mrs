/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import { useShowButton } from '../shell/buttons';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, type AllergyItem, useActiveVisit } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useRevalidatePatient } from '../resources/revalidate';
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
  deleteCondition,
  setConditionStatus,
  useConditionRecords,
  useDiagnosisSearch,
} from '../resources/conditions.resource';
import AllergySheet, { useAllergenTypeWord } from '../patient-summary/allergy-sheet.component';
import DiagnosesSheet from '../patient-summary/diagnoses-sheet.component';
import { OfflineNote, type SaveError, SaveErrorAlert, dateProblem, datePart, todayIso, toSaveError } from '../patient-summary/edit-common';
import { formatDisplayDate } from '../utils/format';
import editStyles from '../patient-summary/summary-edit.scss';

const day = (iso: string | undefined) => formatDisplayDate(datePart(iso));

/** One confirm-tap write inside a sheet: busy flag, error kept, sheet closes on success. */
function useWrite(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const run = async (write: () => Promise<void>) => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await write();
      onDone();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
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
}

const asItems = (rs: Array<AllergyRecord>): Array<AllergyItem> =>
  rs.map((r) => ({ id: r.uuid, allergen: r.name, reactions: [], severity: r.severity ?? 'unknown', highCriticality: false }));

/**
 * Allergies (TASK-0026 P5; desktop "Allergies"): every recorded allergy, most severe first. Tap one to edit or delete
 * it; Add allergy opens the same sheet as the summary. One write per confirm tap.
 */
export function AllergiesView({ patientUuid, patient, patientLoading, activeVisit, online, records, can, useOptions, onAdd, onUpdate, onDelete, allergyStatus }: AllergiesViewProps) {
  const { t } = useTranslation();
  const typeWord = useAllergenTypeWord();
  const [open, setOpen] = useState<AllergyRecord | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState<AllergyRecord | null>(null);
  const [adding, setAdding] = useState(false);
  const { busy, error, setError, run } = useWrite(() => setOpen(null));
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
    body = <SectionError blocking message={t('allergiesFailed', "Allergies didn't load. Try again.")} onRetry={records.retry} />;
  } else if (!records.data) {
    body = <SkeletonList rows={3} label={t('loadingAllergies', 'Loading allergies')} />;
  } else if (!rows.length) {
    body = (
      <EmptyLine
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
          {rows.map((r) => (
            <ListRow
              key={r.uuid}
              title={r.name}
              subtitle={[r.reactions.map((x) => x.display).join(', '), r.comment].filter(Boolean).join(' · ') || typeWord(r.type)}
              end={sevWord(r)}
              onClick={() => setOpen(r)}
              ariaLabel={t('openAllergy', 'Open {{name}}, {{severity}}', { name: r.name, severity: sevWord(r) ?? '', interpolation: { escapeValue: false } })}
            />
          ))}
        </List>
      </Section>
    );
  }

  const name = patient ? displayName(patient) : '';
  let footer: React.ReactNode = null;
  if (open && confirming) {
    footer = (
      <>
        <Button onClick={() => setConfirming(false)} disabled={busy}>
          {t('cancel', 'Cancel')}
        </Button>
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
        }}
        online={online}
        existing={asItems(rows.filter((r) => r.uuid !== editing?.uuid))}
        allergens={options.allergens}
        reactions={options.reactions}
        initial={editing ? recordToDraft(editing) : undefined}
        onSave={(d) => (editing ? onUpdate(editing, d) : onAdd(d))}
      />
    </AppShell>
  );
}

export function AllergiesScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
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
  return (
    <AllergiesView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      online={online}
      records={records}
      allergyStatus={allergyStatus.data}
      can={{ add: show('allergy.add'), edit: show('allergy.edit'), delete: show('allergy.delete') }}
      useOptions={useOptions}
      onAdd={async (d) => {
        await saveAllergy(patientUuid, buildAllergyPayload(d, editing));
        await revalidate(patientUuid);
        showToast(t('allergySaved', 'Allergy saved.'));
      }}
      onUpdate={async (r, d) => {
        await updateAllergy(patientUuid, r.uuid, buildAllergyPayload(d, editing));
        await revalidate(patientUuid);
        showToast(t('allergyUpdated', 'Allergy updated.'));
      }}
      onDelete={async (r) => {
        await deleteAllergy(patientUuid, r.uuid);
        await revalidate(patientUuid);
        showToast(t('allergyDeleted', 'Allergy deleted.'));
      }}
    />
  );
}

// ================= Problems (conditions) =================

export interface ProblemsViewProps extends ChartScreenBase {
  records: TrackedResult<Array<ConditionRecord>>;
  can: { add: boolean; edit: boolean; delete: boolean };
  onResolve: (c: ConditionRecord, endDate: string) => Promise<void>;
  onReactivate: (c: ConditionRecord) => Promise<void>;
  onDelete: (c: ConditionRecord) => Promise<void>;
  /** Opens the Add diagnoses sheet (rendered by the screen in `children`). */
  onAddClick: () => void;
  children?: React.ReactNode;
  now?: Date;
}

/**
 * Problems (TASK-0026 P5; desktop "Conditions"): active problems, then resolved ones. Tap one to mark it resolved
 * (with the date), active again, or delete it. One write per confirm tap.
 */
export function ProblemsView({ patientUuid, patient, patientLoading, activeVisit, online, records, can, onResolve, onReactivate, onDelete, onAddClick, children, now }: ProblemsViewProps) {
  const { t } = useTranslation();
  const today = todayIso(now);
  const [open, setOpen] = useState<ConditionRecord | null>(null);
  const [mode, setMode] = useState<'view' | 'resolve' | 'delete'>('view');
  const [date, setDate] = useState(today);
  const [touched, setTouched] = useState(false);
  const { busy, error, setError, run } = useWrite(() => setOpen(null));
  useEffect(() => {
    setMode('view');
    setDate(today);
    setTouched(false);
    setError(null);
  }, [open, today, setError]);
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
            c.active
              ? c.onset
                ? t('since', 'Since {{date}}', { date: day(c.onset) })
                : undefined
              : c.ended
                ? t('resolvedOn', 'Resolved {{date}}', { date: day(c.ended) })
                : t('inactive', 'Inactive')
          }
          onClick={() => setOpen(c)}
          ariaLabel={t('openProblem', 'Open {{name}}', { name: c.name, interpolation: { escapeValue: false } })}
        />
      ))}
    </List>
  );

  let body: React.ReactNode;
  if (records.error) {
    body = <SectionError blocking message={t('conditionsFailed', "Problems didn't load. Try again.")} onRetry={records.retry} />;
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
        <Section title={t('activeProblems', 'Active problems')} meta={String(active.length)}>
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
  if (open && mode === 'delete') {
    footer = (
      <>
        <Button onClick={() => setMode('view')} disabled={busy}>
          {t('cancel', 'Cancel')}
        </Button>
        <Button variant="danger" onClick={() => run(() => onDelete(open))} disabled={busy || !online}>
          {busy ? t('saving', 'Saving…') : t('deleteProblem', 'Delete problem')}
        </Button>
      </>
    );
  } else if (open && mode === 'resolve') {
    footer = (
      <>
        <Button onClick={() => setMode('view')} disabled={busy}>
          {t('cancel', 'Cancel')}
        </Button>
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
  } else if (open && (can.edit || can.delete)) {
    footer = (
      <>
        {can.delete ? (
          <Button variant="ghost" onClick={() => setMode('delete')}>
            {t('delete', 'Delete')}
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
      <Sheet
        open={Boolean(open)}
        onClose={() => setOpen(null)}
        title={open?.name ?? ''}
        kicker={open ? (open.active ? t('activeProblem', 'Active problem') : t('resolvedProblem', 'Resolved problem')) : undefined}
        footer={footer}
      >
        {open ? (
          <div className={editStyles.form}>
            <Detail
              rows={[
                [t('onset', 'Onset'), day(open.onset)],
                [t('resolved', 'Resolved'), day(open.ended)],
                [t('recordedAs', 'Recorded as'), open.nonCoded ? t('freeTextNotCoded', 'free text, not coded') : undefined],
              ]}
            />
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
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const { patient, isLoading } = usePatient(patientUuid);
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const records = useConditionRecords(patientUuid);
  const [adding, setAdding] = useState(false);
  const useSearch = (q: string) => useDiagnosisSearch(q, config.summaryEditing?.diagnosisConceptClassUuid);
  const done = async (msg: string) => {
    await revalidate(patientUuid);
    showToast(msg);
  };
  return (
    <ProblemsView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      online={online}
      records={records}
      can={{ add: show('diagnosis.add'), edit: show('condition.edit'), delete: show('condition.delete') }}
      onResolve={async (c, endDate) => {
        await setConditionStatus(c.uuid, 'INACTIVE', endDate);
        await done(t('problemResolvedToast', 'Marked resolved.'));
      }}
      onReactivate={async (c) => {
        await setConditionStatus(c.uuid, 'ACTIVE');
        await done(t('problemActiveToast', 'Marked active again.'));
      }}
      onDelete={async (c) => {
        await deleteCondition(c.uuid);
        await done(t('problemDeletedToast', 'Problem deleted.'));
      }}
      onAddClick={() => setAdding(true)}
    >
      <DiagnosesSheet
        open={adding}
        onClose={() => setAdding(false)}
        online={online}
        existingNames={(records.data ?? []).filter((c) => c.active).map((c) => c.name)}
        useSearch={useSearch}
        onSave={async (items: Array<ConditionInput>): Promise<AddConditionsResult> => {
          const res = await addConditions(patientUuid, items, { recorderProviderUuid: session?.currentProvider?.uuid });
          if (res.saved.length) {
            await done(
              res.saved.length === 1 ? t('diagnosisSaved', 'Diagnosis saved.') : t('diagnosesSaved', '{{count}} diagnoses saved.', { count: res.saved.length }),
            );
          }
          return res;
        }}
      />
    </ProblemsView>
  );
}
