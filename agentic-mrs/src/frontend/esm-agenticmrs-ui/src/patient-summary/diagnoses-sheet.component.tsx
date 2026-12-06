/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type AddConditionsResult, type ConditionInput, type ConditionStatus, type DiagnosisOption } from '../resources/conditions.resource';
import { OfflineNote, SaveErrorAlert, type SaveError, toSaveError, todayIso } from './edit-common';
import styles from './summary-edit.scss';

// Add diagnoses (TASK-0022): several in one sheet. Each row: coded search (Diagnosis class) or the clinician's own
// words (non-coded), active / inactive, optional onset. "Add another" adds a row. ONE Save tap records all rows
// (one request per diagnosis, see conditions.resource). Rows that failed stay in the sheet; saved rows leave it, so
// "Try again" never duplicates a saved diagnosis.

interface Row extends ConditionInput {
  key: number;
  query: string;
}

const blankRow = (key: number): Row => ({ key, query: '', status: 'active' });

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
                <SectionError message={t('diagnosisSearchFailed', "Diagnosis search didn't work. Try again.")} onRetry={search.retry} />
              ) : !search.data ? (
                <SkeletonList rows={2} label={t('searchingDiagnoses', 'Searching diagnoses')} />
              ) : search.data.length ? (
                <div className={styles.results}>
                  <ChoiceList<string>
                    label={t('matchingDiagnoses', 'Matching diagnoses')}
                    value={undefined}
                    onChange={(uuid) => onChange({ concept: search.data!.find((c) => c.uuid === uuid) })}
                    options={search.data.map((c) => ({ key: c.uuid, label: c.display }))}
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
      <Field
        label={t('onsetDateOptional', 'Onset date (optional)')}
        type="date"
        max={today}
        value={row.onsetDate ?? ''}
        onChange={(e) => onChange({ onsetDate: e.target.value || undefined })}
        error={showErrors && future ? t('dateNotFuture', 'The date cannot be in the future.') : undefined}
        disabled={disabled}
      />
    </fieldset>
  );
}

export default function DiagnosesSheet({ open, onClose, online, existingNames, useSearch, onSave }: DiagnosesSheetProps) {
  const { t } = useTranslation();
  const next = useRef(1);
  const [rows, setRows] = useState<Array<Row>>([blankRow(0)]);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const [partial, setPartial] = useState<number>(0);

  useEffect(() => {
    if (open) {
      setRows([blankRow(next.current++)]);
      setShowErrors(false);
      setError(null);
      setPartial(0);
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
      const items: Array<ConditionInput> = rows.map(({ concept, freeText, status, onsetDate }) => ({ concept, freeText, status, onsetDate }));
      const res = await onSave(items);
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
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('addDiagnoses', 'Add diagnoses')}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant="primary" onClick={save} disabled={saving || !online}>
            {saving ? t('saving', 'Saving…') : count > 1 ? t('saveNDiagnoses', 'Save {{count}} diagnoses', { count }) : t('save', 'Save')}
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
          error={error}
          forbidden={t('noDiagnosisAccess', "You don't have access to record diagnoses. Ask your clinic admin if you need it.")}
          failed={t('diagnosesNotSaved', 'Not saved. Your entries are kept. Try again.')}
        />
      </div>
    </Sheet>
  );
}
