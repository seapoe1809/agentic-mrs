/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useNone } from '../hooks/useNone';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { useDiscardGuard } from '../components/discard-guard.component';
import React, { useEffect, useMemo, useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient } from '../utils/server-text';
import { AlertBadge } from '../components/alert.component';
import { useSchedules } from '../chart/immunization-schedules';
import { scheduleApplies, scheduleStatus } from '../resources/immunizations.resource';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { EmptyNote, Section, SectionError, SectionNoAccess, SectionSkeleton } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import {
  type ImmunizationDraft,
  type ImmunizationItem,
  type VaccineOption,
  immunizationDraftErrors,
} from '../resources/immunizations.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatDisplayDate } from '../utils/format';
import { isPermissionDenied } from '../utils/errors';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError, todayIso } from './edit-common';
import styles from './summary-edit.scss';

const SHOWN = 5;

/** Calendar date of an ISO date-time without a time-zone shift ("2026-12-03T00:00:00+00:00" stays 3 Dec). */
const dateOnly = (iso?: string) => (iso ? formatDisplayDate(iso.slice(0, 10)) : '');

// ---------------- sheet ----------------

export interface ImmunizationSheetProps {
  open: boolean;
  onClose: () => void;
  online: boolean;
  /** Active visit: fhir2 files a new dose in it. null = no active visit (Save blocked, says why). */
  hasVisit: boolean | undefined;
  /**
   * BUG-0047: the signed-in user has a provider record. fhir2 needs a Clinician performer on every Immunization; without
   * one the server answers 422 but still writes the obs and breaks the patient's immunization list. false = Save blocked.
   */
  hasProvider: boolean;
  vaccines: TrackedResult<Array<VaccineOption>>;
  /** Earlier doses (to suggest the next dose number; the clinician can change it). */
  history: Array<ImmunizationItem>;
  onSave: (draft: ImmunizationDraft) => Promise<void>;
}

function ImmunizationSheetBody({ open, onClose, online, hasVisit, hasProvider, vaccines, history, onSave }: ImmunizationSheetProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const today = todayIso();
  const [d, setD] = useState<ImmunizationDraft>({ date: today });
  const [dose, setDose] = useState('');
  const [query, setQuery] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);

  useEffect(() => {
    if (open) {
      setD({ date: todayIso() });
      setDose('');
      setQuery('');
      setShowErrors(false);
      setError(null);
    }
  }, [open]);

  const doseNumber = dose.trim() ? Number(dose) : undefined;
  const draft: ImmunizationDraft = { ...d, doseNumber };
  const errors = immunizationDraftErrors(draft, today);
  const invalid = Object.keys(errors).length > 0;
  const q = query.trim().toLowerCase();
  const list = useMemo(() => (vaccines.data ?? []).filter((v) => !v.hidden && (!q || v.display.toLowerCase().includes(q))), [vaccines.data, q]);
  const blocked = !online || hasVisit === false || !hasProvider;

  const pick = (v: VaccineOption | undefined) => setD((p) => ({ ...p, vaccine: v }));
  // A plain fact to help the clinician enter the dose number; nothing is suggested or computed (no schedule logic).
  const earlier = d.vaccine ? history.filter((h) => h.vaccineUuid === d.vaccine!.uuid) : [];

  const save = async () => {
    if (saving || blocked) {
      return;
    }
    if (invalid) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  let vaccineBlock: React.ReactNode;
  if (d.vaccine) {
    vaccineBlock = (
      <div className={styles.picked}>
        <span>{d.vaccine.display}</span>
        <Button variant="ghost" size="sm" onClick={() => pick(undefined)} disabled={saving}>
          {t('change', 'Change')}
        </Button>
      </div>
    );
  } else if (vaccines.error) {
    vaccineBlock = <SectionError message={t('vaccinesFailed', "The vaccine list didn't load. Try again.")} onRetry={vaccines.retry} error={vaccines.error} />;
  } else if (!vaccines.data) {
    vaccineBlock = <SkeletonList rows={3} label={t('loadingVaccines', 'Loading vaccines')} />;
  } else if (vaccines.data.length === 0) {
    vaccineBlock = <Alert level="warning" title={t('noVaccinesConfigured', 'No vaccines are set up on the server. Ask your clinic admin.')} />;
  } else {
    vaccineBlock = (
      <>
        {vaccines.data.length > 8 ? (
          <Field label={t('filterVaccines', 'Filter vaccines')} hideLabel placeholder={t('filterVaccines', 'Filter vaccines')} type="search" autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} />
        ) : null}
        <div className={styles.results}>
          <ChoiceList<string> label={t('vaccine', 'Vaccine')} value={undefined} onChange={(uuid) => pick(list.find((v) => v.uuid === uuid))} options={list.map((v) => ({ key: v.uuid, label: v.display }))} />
        </div>
        {list.length === 0 ? <p className={kitStyles.small}>{t('noVaccineMatch', 'No vaccine matches "{{q}}".', { q: query.trim() })}</p> : null}
        {showErrors && errors.vaccine ? <span className={styles.error}>{t('pickVaccine', 'Choose the vaccine given.')}</span> : null}
      </>
    );
  }

  // TASK-0051 handoff: a vaccine, dose or lot entered asks before X / Back / Cancel throws it away
  const guard = useDiscardGuard(open && !saving && Boolean(d.vaccine || d.lot?.trim() || dose.trim() || query.trim()), onClose);
  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={t('addImmunization', 'Add immunization')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={saving || blocked}>
            {saving ? t('saving', 'Saving…') : t('save', 'Save')}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {hasVisit === false ? (
          <Alert level="warning" role="status" title={t('noActiveVisit', 'No active visit')}>
            {t('immunizationNeedsVisit', 'Immunizations are saved to the current visit. Close this, tap Start visit, then add it.')}
          </Alert>
        ) : null}
        {!hasProvider ? (
          <Alert
            level="warning"
            role="status"
            title={t('immNeedsProvider', 'Your account is not linked to a provider, so vaccines cannot be saved. Ask your clinic admin.')}
          />
        ) : null}
        <fieldset className={styles.group}>
          <legend>{t('vaccine', 'Vaccine')}</legend>
          {vaccineBlock}
        </fieldset>
        <div className={styles.pair}>
          <Field
            label={t('dateGiven', 'Date given')}
            type="date"
            max={today}
            value={d.date}
            onChange={(e) => setD((p) => ({ ...p, date: e.target.value }))}
            error={showErrors && errors.date ? (errors.date === 'future' ? t('dateNotFuture', 'The date cannot be in the future.') : t('dateRequired', 'Enter the date.')) : undefined}
            disabled={saving}
          />
          <Field
            label={t('doseNumber', 'Dose number')}
            inputMode="numeric"
            value={dose}
            onChange={(e) => setDose(e.target.value.replace(/[^\d]/g, ''))}
            error={showErrors && errors.dose ? t('doseNumberInvalid', 'Use a whole number from 1 to 20.') : undefined}
            hint={d.vaccine ? (earlier.length ? t('earlierDoses', '{{count}} recorded before', { count: earlier.length }) : none.say(t('noEarlierDoses', 'None recorded before'))) : undefined}
            disabled={saving}
          />
        </div>
        <Field label={t('lotNumber', 'Lot number (optional)')} autoComplete="off" maxLength={255} value={d.lot ?? ''} onChange={(e) => setD((p) => ({ ...p, lot: e.target.value }))} disabled={saving} />
        {!online ? <OfflineNote text={t('offlineImmunization', 'Offline. Connect to save the immunization.')} /> : null}
        <SaveErrorAlert
            safeAgain
          error={error}
          forbidden={t('noImmunizationAccess', "You don't have access to record immunizations. Ask your clinic admin if you need it.")}
          failed={t('immunizationNotSaved', 'Immunization not saved. Your entries are kept. Try again.')}
        />
      </div>
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const ImmunizationSheet = perOpening(ImmunizationSheetBody, (p) => ({ open: p.open }));

// ---------------- section ----------------

function OpenImmunizations({ patientUuid, label }: { patientUuid: string; label: string }) {
  const navigate = useNavigate();
  return (
    <Button variant="ghost" size="sm" onClick={() => navigate(`/patient/${patientUuid}/immunizations`)}>
      {label}
    </Button>
  );
}

interface Props {
  result: TrackedResult<Array<ImmunizationItem>>;
  patientUuid: string;
  chartBasePath: string;
  savedAtStamp?: Date;
  /** Opens the Add immunization sheet. Absent = view only (deceased, no access). */
  onAdd?: () => void;
}

export default function ImmunizationsSection({ result, patientUuid, chartBasePath, savedAtStamp, onAdd }: Props) {
  const { t } = useTranslation();
  const { data, error, isLoading, retry } = result;
  // TASK-0029: no desktop chart link. TASK-0039 #6: the phone Immunizations screen has the schedule and every dose.
  const [all, setAll] = useState(false);
  const inRouter = useInRouterContext();
  const config = useConfig<{ immunizations?: { schedule?: string } }>();
  const { patient } = usePatient(patientUuid);
  const birth = (patient as { birthDate?: string } | undefined)?.birthDate;
  const schedules = useSchedules(Boolean(birth) && Boolean(data));
  const sched =
    data && scheduleApplies(schedules.data, birth) ? scheduleStatus(schedules.data!, config?.immunizations?.schedule, birth, data) : undefined;
  const overdue = sched?.rows.filter((r) => r.status === 'overdue').length ?? 0;
  const dueNow = sched?.rows.filter((r) => r.status === 'due').length ?? 0;
  const dueLine =
    overdue || dueNow ? (
      <p className={styles.actions} data-testid="imm-due-line">
        {overdue ? <AlertBadge level="warning">{t('nOverdue', '{{n}} overdue', { n: overdue })}</AlertBadge> : null}
        {dueNow ? <AlertBadge level="info">{t('nDueNow', '{{n}} due now', { n: dueNow })}</AlertBadge> : null}
      </p>
    ) : null;
  const openButton = inRouter ? (
    <div className={styles.actions}>
      <OpenImmunizations patientUuid={patientUuid} label={sched ? t('scheduleAndDoses', 'Schedule and all doses') : t('allDoses', 'All doses')} />
    </div>
  ) : null;
  const add = onAdd ? (
    <Button variant="secondary" size="sm" onClick={onAdd} aria-label={t('addImmunization', 'Add immunization')}>
      {t('add', 'Add')}
    </Button>
  ) : undefined;
  let content: React.ReactNode;
  let bare = false;
  if (error && isPermissionDenied(error)) {
    // TASK-0057 (patient-summary.md): refused for this role = the head + "Not available for your role.", not an error
    content = <SectionNoAccess />;
  } else if (error) {
    content = <SectionError message={t('immunizationsFailed', "Immunizations didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton lines={2} label={t('loadingImmunizations', 'Loading immunizations')} />;
  } else if (data.length === 0) {
    content = (
      <>
        {dueLine}
        <EmptyNote>{t('noImmunizations', 'No immunizations recorded.')}</EmptyNote>
        {sched ? openButton : null}
      </>
    );
  } else {
    bare = true;
    content = (
      <>
        {dueLine}
        <List>
          {(all ? data : data.slice(0, SHOWN)).map((i) => (
            <ListRow
              key={i.id}
              title={i.vaccine}
              subtitle={[i.dose ? t('doseN', 'Dose {{n}}', { n: i.dose }) : '', i.lot ? t('lotN', 'Lot {{lot}}', { lot: i.lot }) : ''].filter(Boolean).join(' · ') || undefined}
              end={dateOnly(i.date)}
            />
          ))}
        </List>
        {data.length > SHOWN ? (
          <div className={styles.actions}>
            <Button variant="ghost" size="sm" onClick={() => setAll((x) => !x)} aria-expanded={all}>
              {all ? t('showFewer', 'Show fewer') : t('viewAllImmunizations', 'View all {{count}} immunizations', { defaultValue_one: 'View {{count}} immunization', count: data.length })}
            </Button>
          </div>
        ) : null}
        {openButton}
      </>
    );
  }
  return (
    <Section id="amrs-immunizations" title={t('immunizations', 'Immunizations')} count={data?.length || undefined} savedAtStamp={savedAtStamp} bare={bare} action={error ? undefined : add}>
      {content}
    </Section>
  );
}
