/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { type SaveError, toSaveError } from '../patient-summary/edit-common';
import { NotConfirmed } from '../components/not-confirmed.component';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { Field, SwitchRow } from '../kit/collections.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';
import { type CustomMetric, MetricNameTakenError, type NewMetric, newMetricProblems } from '../resources/vitals-sections.resource';
import { httpStatus, serverMessage } from '../utils/errors';
import editStyles from '../patient-summary/summary-edit.scss';

const numOrUndef = (s: string) => {
  const v = s.trim().replace(',', '.');
  if (!v) {
    return undefined;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/**
 * TASK-0030 admin "New metric" (custom vitals): name, unit, optional normal range, decimals -> ONE Create tap makes
 * a numeric concept in the custom-metrics set (server REST). Then it can be recorded like any vital.
 */
function NewMetricSheetBody({
  open,
  onClose,
  existing,
  online,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  existing: Array<CustomMetric>;
  online: boolean;
  onCreate: (m: NewMetric) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [units, setUnits] = useState('');
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  const [decimals, setDecimals] = useState(true);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  // BUG-0023: the server already has a concept with this name (checked before sending); cleared when the name changes
  const [takenName, setTakenName] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setName('');
      setUnits('');
      setLow('');
      setHigh('');
      setDecimals(true);
      setTouched(false);
      setError(null);
      setTakenName(null);
    }
  }, [open]);

  const lowN = numOrUndef(low);
  const highN = numOrUndef(high);
  const m: NewMetric = { name, units, lowNormal: lowN, hiNormal: highN, allowDecimal: decimals };
  const problems = newMetricProblems(m, existing);
  const notNumber = Number.isNaN(lowN) || Number.isNaN(highN);
  const show = (p: (typeof problems)[number]) => (touched || p === 'duplicate') && problems.includes(p);

  const taken = takenName !== null && takenName.toLowerCase() === name.trim().toLowerCase();
  const create = async () => {
    setTouched(true);
    if (problems.length || notNumber || taken || busy || !online) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(m);
      onClose();
    } catch (e) {
      if (e instanceof MetricNameTakenError) {
        setTakenName(e.metricName);
      } else {
        setError(toSaveError(e));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('newMetric', 'New custom metric')}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={create} disabled={busy || !online}>
            {busy ? t('creating', 'Creating…') : t('createMetric', 'Create metric')}
          </Button>
        </>
      }
    >
      <div className={editStyles.form}>
        <Field
          label={t('metricName', 'Name')}
          value={name}
          onChange={(e) => (setName(e.target.value), setTakenName(null))}
          maxLength={100}
          autoComplete="off"
          error={show('name') ? t('metricNameNeeded', 'Enter a name, like "Peak flow".') : show('duplicate')
                ? t('metricExists', 'A metric with this name already exists.')
                : taken
                  ? t('conceptNameTaken', 'A concept called {{name}} already exists. Choose another name.', { name: takenName })
                  : undefined
          }
        />
        <Field
          label={t('metricUnit', 'Unit')}
          value={units}
          onChange={(e) => setUnits(e.target.value)}
          maxLength={50}
          autoComplete="off"
          hint={t('metricUnitHint', 'As it should be shown, e.g. L/min, cm, score')}
          error={show('units') ? t('metricUnitNeeded', 'Enter the unit.') : undefined}
        />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field
            label={t('normalLow', 'Normal low (optional)')}
            inputMode="decimal"
            value={low}
            onChange={(e) => setLow(e.target.value)}
            error={touched && Number.isNaN(lowN) ? t('enterNumber', 'Enter a number.') : undefined}
          />
          <Field
            label={t('normalHigh', 'Normal high (optional)')}
            inputMode="decimal"
            value={high}
            onChange={(e) => setHigh(e.target.value)}
            error={
              touched && Number.isNaN(highN)
                ? t('enterNumber', 'Enter a number.')
                : show('range')
                  ? t('metricRangeOrder', 'High must be more than low.')
                  : undefined
            }
          />
        </div>
        <SwitchRow label={t('allowDecimals', 'Allow decimals')} checked={decimals} onChange={setDecimals} />
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('metricNote', 'Creates the metric for every patient. Values outside the normal range are shown as High or Low.')}
        </p>
        {!online ? <p className={kitStyles.small}>{t('offlineMetric', 'Offline. Connect to create a metric.')}</p> : null}
        {error?.kind === 'unknown' ? (
          <NotConfirmed />
        ) : error ? (
          <Alert
            level="critical"
            role="alert"
            title={
              error.kind === 'forbidden'
                ? t('noMetricAccess', "You don't have access to add metrics. Ask your clinic admin.")
                : t('metricNotCreated', 'Metric not created. Try again.')
            }
          >
            {error.kind === 'failed' && error.detail ? error.detail : null}
          </Alert>
        ) : null}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const NewMetricSheet = perOpening(NewMetricSheetBody, (p) => ({ open: p.open }));
