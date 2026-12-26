/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { fingerprint, newClientUuid } from '../utils/client-uuid';
import { useDiscardGuard } from '../components/discard-guard.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type AddConditionsResult, type ConditionInput, type ConditionStatus, type DiagnosisOption } from '../resources/conditions.resource';
import { OfflineNote, SaveErrorAlert, type SaveError, toSaveError, todayIso } from './edit-common';
import { calendarDay, isYearOnly, yearOnlyDate } from '../utils/calendar-date';
import styles from './summary-edit.scss';

// Add diagnoses (TASK-0022): several in one sheet. Each row: coded search (Diagnosis class) or the clinician's own
// words (non-coded), active / inactive, optional onset. "Add another" adds a row. ONE Save tap records all rows
// (one request per diagnosis, see conditions.resource). Rows that failed stay in the sheet; saved rows leave it, so
// "Try again" never duplicates a saved diagnosis.

interface Row extends ConditionInput {
  key: number;
  query: string;
}

// TASK-0052 (ADR 0014): each row carries its own condition uuid from the moment it appears; a retry resends the same
// uuid, so a diagnosis whose reply was lost is found by uuid instead of saved twice
const blankRow = (key: number): Row => ({ key, query: '', status: 'active', uuid: newClientUuid() });
const rowBody = ({ concept, freeText, status, onsetDate }: ConditionInput) => fingerprint({ concept: concept?.uuid, freeText, status, onsetDate });

export interface DiagnosesSheetProps {
  open: boolean;
  onClose: () => void;
  online: boolean;
  /** Names already on the active problem list (shown as a warning, not blocked). */
  existingNames: Array<string>;
  /** Search hook (injected so tests can use fixtures). */
  useSearch: (q: string) => TrackedResult<Array<DiagnosisOption>>;
  /** ONE call per Save tap with every filled row. Resolves with which were saved and which failed. */
  onSave: (items: Array<ConditionInput>) => Promise<AddConditionsResult>;
}

/**
 * TASK-0041 #3: onset as an exact date or "Year only" (stored YYYY-07-01, shown as the year; see utils/calendar-date).
 * `value` is YYYY-MM-DD or undefined; `onChange` gets the same. Used by Add diagnoses and the Problems Edit sheet.
 */
export function OnsetField({
  label,
  value,
  onChange,
  error,
  disabled,
  min,
}: {
  label: string;
  value: string | undefined;
  onChange: (next: string | undefined) => void;
  error?: string;
  disabled?: boolean;
  min?: string;
}) {
  const { t } = useTranslation();
  const today = todayIso();
  const [mode, setMode] = useState<'date' | 'year'>(isYearOnly(value) ? 'year' : 'date');
  const [year, setYear] = useState(isYearOnly(value) ? (value ?? '').slice(0, 4) : '');
  const thisYear = Number(today.slice(0, 4));
  const yearBad = mode === 'year' && year !== '' && (!/^\d{4}$/.test(year) || Number(year) > thisYear || Number(year) < 1900);
  return (
    <div className={styles.form}>
      <Segmented<'date' | 'year'>
        label={t('onsetPrecision', '{{label}}: exact date or year only', { label, interpolation: { escapeValue: false } })}
        value={mode}
        onChange={(m) => {
          setMode(m);
          if (m === 'year') {
            const y = calendarDay(value)?.slice(0, 4) ?? '';
            setYear(y);
            onChange(y ? yearOnlyDate(y) : undefined);
          } else {
            onChange(undefined);
          }
        }}
        options={[
          { key: 'date', label: t('onsetExactDate', 'Date') },
          { key: 'year', label: t('onsetYearOnly', 'Year only') },
        ]}
      />
      {mode === 'date' ? (
        <Field
          label={label}
          type="date"
          min={min}
          max={today}
          value={calendarDay(value) && !isYearOnly(value) ? calendarDay(value) : ''}
          onChange={(e) => onChange(e.target.value || undefined)}
          error={error}
          disabled={disabled}
        />
      ) : (
        <Field
          label={t('onsetYearLabel', '{{label}}: year', { label, interpolation: { escapeValue: false } })}
          inputMode="numeric"
          autoComplete="off"
          placeholder={String(thisYear)}
          maxLength={4}
          value={year}
          onChange={(e) => {
            const y = e.target.value.replace(/\D/g, '').slice(0, 4);
            setYear(y);
            onChange(/^\d{4}$/.test(y) ? yearOnlyDate(y) : undefined);
          }}
          hint={t('onsetYearHint', 'Saved as the middle of that year (1 July) and shown as the year.')}
          error={yearBad ? t('onsetYearBad', 'Enter a year from 1900 to {{year}}.', { year: thisYear }) : error}
          disabled={disabled}
        />
      )}
    </div>
  );
}

function DiagnosisRow({
  row,
  index,
  count,
  disabled,
  showErrors,
  existing,
  useSearch,
  onChange,
  onRemove,
}: {
  row: Row;
  index: number;
  count: number;
  disabled: boolean;
  showErrors: boolean;
  existing: boolean;
  useSearch: DiagnosesSheetProps['useSearch'];
  onChange: (patch: Partial<Row>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const picked = row.concept || row.freeText;
  const search = useSearch(picked ? '' : row.query);
  const q = row.query.trim();
  const today = todayIso();
  const n = index + 1;
  const missing = showErrors && !picked;
  const future = Boolean(row.onsetDate && row.onsetDate > today);
  return (
    <fieldset className={styles.item} aria-label={t('diagnosisN', 'Diagnosis {{n}}', { n })}>
      <div className={styles.itemHead}>
        <span aria-hidden="true">{t('diagnosisN', 'Diagnosis {{n}}', { n })}</span>
        {count > 1 ? (
          <Button variant="ghost" size="sm" onClick={onRemove} disabled={disabled} aria-label={t('removeDiagnosisN', 'Remove diagnosis {{n}}', { n })}>
            {t('remove', 'Remove')}
          </Button>
        ) : null}
      </div>
      {picked ? (
        <div className={styles.picked}>
          <span>
            {row.concept?.display ?? row.freeText}
            {row.freeText ? <span className={kitStyles.small}> · {t('freeTextNotCoded', 'free text, not coded')}</span> : null}
          </span>
          <Button variant="ghost" size="sm" onClick={() => onChange({ concept: undefined, freeText: undefined })} disabled={disabled}>
            {t('change', 'Change')}
          </Button>
        </div>
      ) : (
        <>
          <Field
            label={t('searchDiagnoses', 'Search diagnoses')}
            type="search"
            autoComplete="off"
            value={row.query}
            onChange={(e) => onChange({ query: e.target.value })}
            error={missing ? t('pickDiagnosis', 'Choose a diagnosis, use what you typed, or remove this one.') : undefined}
            disabled={disabled}
          />
          {q.length < 2 ? (
            <p className={kitStyles.small}>{t('typeToSearch', 'Type at least 2 letters.')}</p>
          ) : (
            <>
              {search.error ? (
                <SectionError message={t('diagnosisSearchFailed', "Diagnosis search didn't work. Try again.")} onRetry={search.retry} error={search.error} />
              ) : !search.data ? (
                <SkeletonList rows={2} label={t('searchingDiagnoses', 'Searching diagnoses')} />
              ) : search.data.length ? (
                <div className={styles.results}>
                  <ChoiceList<string>
                    label={t('matchingDiagnoses', 'Matching diagnoses')}
                    value={undefined}
                    onChange={(uuid) => onChange({ concept: search.data!.find((c) => c.uuid === uuid) })}
                    options={search.data.map((c) => ({ key: c.uuid, label: c.code ? `${c.display} · ${c.code}` : c.display }))}
                  />
                </div>
              ) : (
                <p className={kitStyles.small}>{t('noDiagnosisMatch', 'No coded diagnosis matches "{{q}}".', { q })}</p>
              )}
              <Button variant="secondary" size="sm" onClick={() => onChange({ freeText: q })} disabled={disabled}>
                {t('useAsFreeText', 'Use "{{q}}" as written', { q })}
              </Button>
            </>
          )}
        </>
      )}
      {existing ? <Alert level="warning" role="status" title={t('diagnosisAlreadyListed', 'Already on the active problem list.')} /> : null}
      <Segmented<ConditionStatus>
        label={t('diagnosisStatusN', 'Status of diagnosis {{n}}', { n })}
        value={row.status}
        onChange={(s) => onChange({ status: s })}
        options={[
          { key: 'active', label: t('active', 'Active') },
          { key: 'inactive', label: t('inactive', 'Inactive') },
        ]}
      />
      <OnsetField
        label={t('onsetDateOptional', 'Onset date (optional)')}
        value={row.onsetDate}
        onChange={(d) => onChange({ onsetDate: d })}
        error={showErrors && future ? t('dateNotFuture', 'The date cannot be in the future.') : undefined}
        disabled={disabled}
      />
    </fieldset>
  );
}

function DiagnosesSheetBody({ open, onClose, online, existingNames, useSearch, onSave }: DiagnosesSheetProps) {
  const { t } = useTranslation();
  const next = useRef(1);
  const [rows, setRows] = useState<Array<Row>>([blankRow(0)]);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const [partial, setPartial] = useState<number>(0);
  // TASK-0052: what each row (by uuid) held on its first try, to tell "the first version was saved"
  const firstTry = useRef(new Map<string, string>());

  useEffect(() => {
    if (open) {
      setRows([blankRow(next.current++)]);
      setShowErrors(false);
      setError(null);
      setPartial(0);
      firstTry.current = new Map();
    }
  }, [open]);

  const today = todayIso();
  const lowerExisting = existingNames.map((n) => n.trim().toLowerCase());
  const nameOf = (r: Row) => (r.concept?.display ?? r.freeText ?? '').trim().toLowerCase();
  const invalid = rows.some((r) => !(r.concept || r.freeText) || (r.onsetDate && r.onsetDate > today));
  const patch = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  const save = async () => {
    if (saving || !online) {
      return;
    }
    if (invalid) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const items: Array<ConditionInput> = rows.map(({ concept, freeText, status, onsetDate, uuid }) => ({ concept, freeText, status, onsetDate, uuid }));
      const edited = new Set<string>();
      for (const i of items) {
        const fp = rowBody(i);
        const first = firstTry.current.get(i.uuid!);
        if (first === undefined) {
          firstTry.current.set(i.uuid!, fp);
        } else if (first !== fp) {
          edited.add(i.uuid!);
        }
      }
      const res = await onSave(items);
      if (res.saved.some((x) => x.outcome === 'already-saved' && edited.has(x.uuid))) {
        // the FIRST version of that diagnosis is on the list, not the edited one (the list shows what is saved)
        showToast(
          t('firstVersionSaved', 'The first version was saved. Your later changes were not saved. Check it and add the changes if needed.'),
          'warning',
          8000,
        );
      }
      if (res.failed.length === 0) {
        onClose();
        return;
      }
      // Keep only the rows that failed (by position), so a retry cannot record a saved diagnosis twice.
      const failedIdx = new Set(res.failed.map((f) => items.indexOf(f.input)));
      setRows((rs) => rs.filter((_, i) => failedIdx.has(i)));
      setPartial(res.saved.length);
      setError(toSaveError(res.failed[0].error));
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  const count = rows.length;
  // TASK-0051 handoff: X / Back / Cancel with a diagnosis picked or typed asks first
  const guard = useDiscardGuard(open && !saving && rows.some((r) => r.query.trim() || r.concept || r.freeText), onClose);
  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={t('addDiagnoses', 'Add diagnoses')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={saving || !online}>
            {saving ? t('saving', 'Saving…') : count > 1 ? t('saveNDiagnoses', 'Save {{count}} diagnoses', { defaultValue_one: 'Save {{count}} diagnosis', count }) : t('save', 'Save')}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {rows.map((r, i) => (
          <DiagnosisRow
            key={r.key}
            row={r}
            index={i}
            count={count}
            disabled={saving}
            showErrors={showErrors}
            existing={Boolean(nameOf(r)) && lowerExisting.includes(nameOf(r))}
            useSearch={useSearch}
            onChange={(p) => patch(r.key, p)}
            onRemove={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
          />
        ))}
        <Button variant="secondary" onClick={() => setRows((rs) => [...rs, blankRow(next.current++)])} disabled={saving || count >= 10}>
          {t('addAnotherDiagnosis', 'Add another')}
        </Button>
        {!online ? <OfflineNote text={t('offlineDiagnoses', 'Offline. Connect to save diagnoses.')} /> : null}
        {partial ? <Alert level="success" role="status" title={t('diagnosesPartlySaved', '{{count}} saved. The ones below were not saved.', { count: partial })} /> : null}
        <SaveErrorAlert
            safeAgain
          error={error}
          forbidden={t('noDiagnosisAccess', "You don't have access to record diagnoses. Ask your clinic admin if you need it.")}
          failed={t('diagnosesNotSaved', 'Not saved. Your entries are kept. Try again.')}
        />
      </div>
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
const DiagnosesSheet = perOpening(DiagnosesSheetBody, (p) => ({ open: p.open }));
export default DiagnosesSheet;
