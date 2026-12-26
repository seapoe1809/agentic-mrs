/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNone } from '../hooks/useNone';
import { useStillHere } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { ExtensionSlot, useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { NoActiveVisit, type VisitStartProps, unlessDeceased, useVisitStart } from '../components/visit-sheets.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { useShowButton } from '../shell/buttons';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useRevalidatePatient } from '../resources/revalidate';
import { type FormRow, useForms, useRecentFormEncounters, withLastFilled } from '../resources/forms.resource';
import type { SessionUserLike } from '../assistant/privileges';
import { OfflineNote, datePart } from '../patient-summary/edit-common';
import { formatDisplayDate } from '../utils/format';
import { usePlainFormErrorsInPage } from './form-errors';
import { type RangeProblem, useFormNumberRanges, useFormRangeGuard } from './form-range-guard';
import { Alert } from '../components/alert.component';
import styles from './forms.scss';

// Clinical forms (TASK-0026 P6; desktop "Clinical forms"). The phone lists the server's forms and hosts the server's own
// O3 form engine (@openmrs/esm-form-engine-app, extension `react-form-engine-widget` in `form-widget-slot`) for
// filling and saving. No form engine, question, rule or validation is written here: the schema (/o3/forms/{uuid}) and
// its rules come from the server, and the engine POSTs the encounter after its own Save tap (it refuses a second tap
// while saving). Screen spec: docs/design/screens/clinical-forms.md.

/** Show a search field above this many forms. */
const SEARCH_FROM = 8;

const formPath = (patientUuid: string, formUuid?: string) =>
  `/patient/${encodeURIComponent(patientUuid)}/forms${formUuid ? `/${encodeURIComponent(formUuid)}` : ''}`;

// ---------------- list ----------------

export interface FormsViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  forms: TrackedResult<Array<FormRow>>;
  /** BUG-0544: the read of what was filled lately. Not loaded = nobody knows, never "not filled". Absent = known. */
  filled?: Pick<TrackedResult<unknown>, 'data' | 'error' | 'retry'>;
  online: boolean;
  canFill: boolean;
  visitStart?: VisitStartProps;
  onOpen: (form: FormRow) => void;
}

export function FormsView({ patientUuid, patient, patientLoading, activeVisit, forms, filled, online, canFill, visitStart, onOpen }: FormsViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const [query, setQuery] = useState('');
  const name = patient ? displayName(patient) : '';
  const unknown = !filled || filled.data ? undefined : filled.error ? t('filledNotLoaded', "didn't load") : t('loading', 'Loading…');
  const rows = forms.data ?? [];
  const q = query.trim().toLowerCase();
  const shown = q ? rows.filter((f) => f.name.toLowerCase().includes(q)) : rows;

  let body: React.ReactNode;
  if (forms.error) {
    body = <SectionError blocking message={t('formsFailed', "The form list didn't load. Try again.")} onRetry={forms.retry} error={forms.error} />;
  } else if (!forms.data) {
    body = <SkeletonList rows={4} label={t('loadingForms', 'Loading forms')} />;
  } else if (!rows.length) {
    body = <EmptyLine always>{t('noForms', 'No clinical forms are set up for you. Your clinic admin adds them in the form builder.')}</EmptyLine>;
  } else {
    body = (
      <Section title={t('formsForVisit', 'Forms')} meta={String(rows.length)}>
        {filled?.error ? (
          <SectionError message={t('filledFailed', "When the forms were last filled didn't load. A form may be filled already. Try again.")} onRetry={filled.retry} error={filled.error} />
        ) : null}
        {rows.length > SEARCH_FROM ? (
          <Field label={t('searchForms', 'Search forms')} type="search" autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} />
        ) : null}
        {shown.length ? (
          <List label={t('formsList', 'Forms')}>
            {shown.map((f) => {
              const last = f.lastFilled
                ? t('lastFilled', 'Last filled {{date}}', { date: formatDisplayDate(datePart(f.lastFilled)) })
                : unknown
                  ? t('lastFilled', 'Last filled {{date}}', { date: unknown })
                  : none.say(t('notFilledYet', 'Not filled yet'));
              return (
                <ListRow
                  key={f.uuid}
                  title={f.name}
                  subtitle={f.encounterType}
                  end={f.lastFilled ? formatDisplayDate(datePart(f.lastFilled)) : undefined}
                  endSub={f.lastFilled ? t('lastFilledShort', 'last filled') : unknown ?? none.say(t('notFilledShort', 'not filled'))}
                  onClick={canFill ? () => onOpen(f) : undefined}
                  ariaLabel={canFill ? t('fillFormAria', 'Fill {{form}}. {{last}}', { form: f.name, last, interpolation: { escapeValue: false } }) : undefined}
                />
              );
            })}
          </List>
        ) : (
          <EmptyLine>{t('noFormMatch', 'No form matches "{{q}}".', { q: query.trim() })}</EmptyLine>
        )}
      </Section>
    );
  }

  return (
    <AppShell
      title={t('clinicalForms', 'Clinical forms')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {canFill && activeVisit === null ? <NoActiveVisit purpose="form" patientName={name} online={online} visitStart={visitStart} /> : null}
      {body}
      {forms.data && rows.length ? (
        <p className={kitStyles.small}>
          {canFill
            ? t('formsHelp', "Forms come from your clinic. Buttons in a form that open other chart panels (allergies, orders, appointments) are left out on the phone. Use the phone's own screens for those.")
            : t('formsReadOnly', "You can see which forms were filled, but your account can't fill forms on the phone.")}
        </p>
      ) : null}
    </AppShell>
  );
}

// ---------------- fill ----------------

/** What the server's form engine extension reads from the slot state (esm-form-engine-app 13, form-renderer). */
export type FormEngineSlotState = {
  view: 'form';
  formUuid: string;
  patientUuid: string;
  visit: { uuid: string; startDatetime?: string; stopDatetime: null };
  visitUuid: string;
  encounterUuid: string;
  hidePatientBanner: boolean;
  hideControls: boolean;
  additionalProps: { mode: 'enter' };
  closeWorkspace: (opts?: { discardUnsavedChanges?: boolean }) => void;
  closeWorkspaceWithSavedChanges: () => void;
  handlePostResponse: (encounter?: { uuid?: string }) => void;
  setHasUnsavedChanges: (dirty: boolean) => void;
  promptBeforeClosing: (fn: () => boolean) => void;
};

export interface FormFillViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  formUuid: string;
  /** From the form list (same request); the title falls back to "Form". */
  formName?: string;
  activeVisit?: ActiveVisit | null;
  /** The active-visit request failed (the form can't be placed in a visit until it loads). */
  visitRetry?: () => void;
  online: boolean;
  canFill: boolean;
  visitStart?: VisitStartProps;
  /** After the engine saved the encounter (toast, refresh the chart). */
  onSaved: (formName: string) => void;
  onLeave: () => void;
}

export function FormFillView({
  patientUuid,
  patient,
  patientLoading,
  formUuid,
  formName,
  activeVisit,
  visitRetry,
  online,
  canFill,
  visitStart,
  onSaved,
  onLeave,
}: FormFillViewProps) {
  const { t } = useTranslation();
  const name = patient ? displayName(patient) : '';
  const title = formName || t('form', 'Form');
  const dirty = useRef(false);
  const [discard, setDiscard] = useState(false);
  // Mount the engine only when online; once mounted it stays (a dropped connection must not wipe the answers:
  // the engine's own Save then shows the error and keeps them).
  const [started, setStarted] = useState(false);
  const ready = canFill && Boolean(activeVisit);
  // BUG-0016: the server's refusal of an out-of-range number reaches the engine's toast as a raw key; show plain words.
  usePlainFormErrorsInPage(started);
  // BUG-0016 follow-up: the concept's range is checked before the engine POSTs; the field is marked and focused.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const rangeMsgId = useId();
  const ranges = useFormNumberRanges(formUuid, started && canFill);
  const rangeProblems = useFormRangeGuard(host, ranges.questions, ranges.concepts, rangeMsgId);
  // BUG-0059: offline, the engine's Save must not POST (forms are not queued). Stop its submit on the host (capture
  // phase, before the engine's own handler), keep the answers, and say why in plain words.
  const offlineBlocked = useOfflineSaveBlock(host, online);
  useEffect(() => {
    if (ready && online) {
      setStarted(true);
    }
  }, [ready, online]);

  // Latest callbacks behind refs so the slot state keeps one identity (a new state object re-renders the engine).
  const cb = useRef({ onSaved, onLeave, title });
  cb.current = { onSaved, onLeave, title };
  const leave = () => (dirty.current ? setDiscard(true) : cb.current.onLeave());
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  const visitUuid = activeVisit?.uuid ?? '';
  const visitStarted = activeVisit?.started;
  const state = useMemo<FormEngineSlotState>(
    () => ({
      view: 'form',
      formUuid,
      patientUuid,
      visit: { uuid: visitUuid, startDatetime: visitStarted, stopDatetime: null },
      visitUuid,
      encounterUuid: '',
      hidePatientBanner: true,
      hideControls: false,
      additionalProps: { mode: 'enter' },
      closeWorkspace: (opts) => (opts?.discardUnsavedChanges ? cb.current.onLeave() : leaveRef.current()),
      closeWorkspaceWithSavedChanges: () => {
        dirty.current = false;
        cb.current.onLeave();
      },
      handlePostResponse: () => {
        dirty.current = false;
        cb.current.onSaved(cb.current.title);
      },
      setHasUnsavedChanges: (d) => {
        dirty.current = Boolean(d);
      },
      promptBeforeClosing: () => undefined,
    }),
    [formUuid, patientUuid, visitUuid, visitStarted],
  );

  let body: React.ReactNode;
  if (!canFill) {
    body = <EmptyLine always>{t('noFormFill', "Your account can't fill forms on the phone. Ask your clinic admin if you need it.")}</EmptyLine>;
  } else if (activeVisit === undefined && visitRetry) {
    body = <SectionError blocking message={t('visitFailedForm', "The visit didn't load, so the form can't open yet. Try again.")} onRetry={visitRetry} />;
  } else if (activeVisit === undefined) {
    body = <SkeletonList rows={3} label={t('loadingVisit', 'Loading the visit')} />;
  } else if (activeVisit === null) {
    body = <NoActiveVisit purpose="form" patientName={name} online={online} visitStart={visitStart} autoOpen />;
  } else if (!started) {
    body = <OfflineNote text={t('offlineForm', 'Offline. Connect to open the form. Forms are filled and saved online.')} />;
  } else {
    body = (
      <>
        {offlineBlocked ? (
          <Alert level="warning" role="alert" title={t('formOfflineNotSaved', 'Not saved. Saving needs a connection.')}>
            <p>{t('formOfflineNotSavedBody', "Your answers stay here. Tap Save again when you're back online.")}</p>
          </Alert>
        ) : !online ? (
          <OfflineNote text={t('offlineFormOpen', 'Offline. Your answers stay here. Saving needs a connection.')} />
        ) : null}
        {rangeProblems.length ? (
          <div id={rangeMsgId}>
            <Alert level="warning" role="alert" title={t('formRangeTitle', 'Not saved. Check the number, then tap Save again.')}>
              <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                {rangeProblems.map((p) => (
                  <li key={p.id}>{rangeWords(p, t)}</li>
                ))}
              </ul>
            </Alert>
          </div>
        ) : null}
        <div className={styles.formHost} data-testid="form-engine-host" ref={setHost}>
          <ExtensionSlot name="form-widget-slot" state={state} />
        </div>
      </>
    );
  }

  return (
    <AppShell
      title={title}
      crumb={name}
      back={{ label: t('backToForms', 'Back to forms'), to: formPath(patientUuid), onBack: leave }}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {body}
      <Sheet
        open={discard}
        onClose={() => setDiscard(false)}
        title={t('discardFormQ', 'Discard this form?')}
        footer={
          <>
            <Button onClick={() => setDiscard(false)}>{t('keepEditing', 'Keep editing')}</Button>
            <Button
              variant="primary"
              onClick={() => {
                dirty.current = false;
                setDiscard(false);
                onLeave();
              }}
            >
              {t('discard', 'Discard')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('discardFormBody', 'Your answers in {{form}} are not saved.', { form: title, interpolation: { escapeValue: false } })}
        </p>
      </Sheet>
    </AppShell>
  );
}

/**
 * BUG-0059: while offline, stop the form engine's submit (capture phase on the host, so the engine's handler never runs
 * and nothing is POSTed). Returns true after a blocked Save tap, until the phone is back online.
 * The engine's markup and answers are untouched; Save works again as soon as `online` is true.
 */
export function useOfflineSaveBlock(host: HTMLElement | null, online: boolean): boolean {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (online) {
      setBlocked(false);
    }
    if (!host || online) {
      return undefined;
    }
    const onSubmit = (e: Event) => {
      e.preventDefault();
      e.stopPropagation(); // capture phase on an ancestor: the engine's handler never runs
      setBlocked(true);
    };
    host.addEventListener('submit', onSubmit, true);
    return () => host.removeEventListener('submit', onSubmit, true);
  }, [host, online]);
  return blocked && !online;
}

/** "Taille: 99999 is more than 272 cm, the most this field allows." — limits come from the server's concept. */
function rangeWords(p: RangeProblem, t: (k: string, d: string, o?: Record<string, unknown>) => string) {
  const o = { label: p.label, value: p.value, limit: p.limit, units: p.units ? ` ${p.units}` : '' };
  return p.side === 'high'
    ? t('formRangeHigh', '{{label}}: {{value}} is more than {{limit}}{{units}}, the most this field allows.', o)
    : t('formRangeLow', '{{label}}: {{value}} is less than {{limit}}{{units}}, the least this field allows.', o);
}

// ---------------- containers ----------------

export default function FormsScreen({ patientUuid }: { patientUuid: string }) {
  const config = useConfig<AgenticConfig>();
  const { patient, isLoading } = usePatient(patientUuid);
  const session = useSession();
  const online = useOnline();
  const show = useShowButton();
  const navigate = useNavigate();
  const forms = useForms(session?.user as SessionUserLike | undefined);
  const recent = useRecentFormEncounters(patientUuid, config.forms?.recentDays ?? 500);
  const merged = useMemo(() => ({ ...forms, data: forms.data ? withLastFilled(forms.data, recent.data) : undefined }), [forms, recent.data]);
  return (
    <FormsView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      forms={merged}
      filled={recent}
      online={online}
      canFill={show('form.fill')}
      visitStart={unlessDeceased(patient, useVisitStart(patientUuid))}
      onOpen={(f) => navigate(formPath(patientUuid, f.uuid))}
    />
  );
}

export function FormFillScreen({ patientUuid, formUuid }: { patientUuid: string; formUuid: string }) {
  const { t } = useTranslation();
  const stillHere = useStillHere(); // BUG-0450: the form engine answers in its own time
  const { patient, isLoading } = usePatient(patientUuid);
  const session = useSession();
  const online = useOnline();
  const show = useShowButton();
  const navigate = useNavigate();
  const revalidate = useRevalidatePatient();
  const forms = useForms(session?.user as SessionUserLike | undefined);
  const visit = useActiveVisit(patientUuid);
  return (
    <FormFillView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      formUuid={formUuid}
      formName={forms.data?.find((f) => f.uuid === formUuid)?.name}
      activeVisit={visit.data}
      visitRetry={visit.error ? visit.retry : undefined}
      online={online}
      canFill={show('form.fill')}
      visitStart={unlessDeceased(patient, useVisitStart(patientUuid))}
      onSaved={(form) => {
        revalidate(patientUuid);
        const text = t('formSavedToast', '{{form}} saved.', { form, interpolation: { escapeValue: false } });
        const name = patient ? displayName(patient as BannerPatient) : '';
        showToast(stillHere() || !name ? text : t('leftNamed', '{{name}}: {{text}}', { name, text, interpolation: { escapeValue: false } }));
      }}
      onLeave={() => (stillHere() ? navigate(formPath(patientUuid)) : undefined)}
    />
  );
}
