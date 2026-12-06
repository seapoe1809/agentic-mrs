/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import classNames from 'classnames';
import { formatValueUnit } from '../utils/format';
import { flagSymbol } from '../resources/lab-flags';
import { AlertBadge, type AlertLevel } from './alert.component';
import styles from './clinical-value.scss';

export type FlagLevel = 'critical-high' | 'critical-low' | 'critical' | 'high' | 'low' | 'abnormal' | 'normal' | 'none';

/**
 * Map a backend-computed FHIR v3 interpretation code to a display level. This is presentation only:
 * the UI never computes whether a value is abnormal (tokens.md 1.3).
 */
export function flagLevel(code: string | undefined, criticalCodes: Array<string>): FlagLevel {
  if (!code) {
    return 'none';
  }
  if (criticalCodes.includes(code)) {
    if (code === 'HH' || code === 'HU' || code === '>') {
      return 'critical-high';
    }
    if (code === 'LL' || code === 'LU' || code === '<') {
      return 'critical-low';
    }
    return 'critical';
  }
  switch (code) {
    case 'H':
      return 'high';
    case 'L':
      return 'low';
    case 'A':
      return 'abnormal';
    case 'N':
      return 'normal';
    default:
      return 'none';
  }
}

export function useFlagWord() {
  const { t } = useTranslation();
  return (level: FlagLevel): string => {
    switch (level) {
      case 'critical-high':
        return t('criticalHigh', 'Critical high');
      case 'critical-low':
        return t('criticalLow', 'Critical low');
      case 'critical':
        return t('critical', 'Critical');
      case 'high':
        return t('high', 'High');
      case 'low':
        return t('low', 'Low');
      case 'abnormal':
        return t('abnormal', 'Abnormal');
      default:
        return '';
    }
  };
}

interface ClinicalValueProps {
  label: string;
  value: string;
  unit?: string;
  level: FlagLevel;
}

/** Flag level -> alert level: critical flags are critical alerts, every other flag is a warning (abnormal). */
export function alertLevelForFlag(level: FlagLevel): AlertLevel | null {
  if (level.startsWith('critical')) {
    return 'critical';
  }
  return level === 'high' || level === 'low' || level === 'abnormal' ? 'warning' : null;
}

/**
 * A result flag as word + arrow + colour ("↑↑ Critical high", "↓ Low"; TASK-0027). The arrow is aria-hidden: the word
 * carries the meaning for screen readers, so callers put the word in the row's accessible name.
 */
export function FlagBadge({ level, className }: { level: FlagLevel; className?: string }) {
  const word = useFlagWord()(level);
  const alert = alertLevelForFlag(level);
  if (!alert || !word) {
    return null;
  }
  const symbol = flagSymbol(level);
  return (
    <AlertBadge level={alert} className={className}>
      {symbol ? <span aria-hidden="true">{symbol} </span> : null}
      <span>{word}</span>
    </AlertBadge>
  );
}

/**
 * Vitals tile: label, Fraunces big number + unit, then the flag as an alert badge (icon + word).
 * The full "value unit" string is one text node for screen readers; the split visual is aria-hidden.
 * Never truncated; wraps instead.
 */
export default function ClinicalValue({ label, value, unit, level }: ClinicalValueProps) {
  const word = useFlagWord()(level);
  const alertLevel = alertLevelForFlag(level);
  return (
    <div className={classNames(styles.value, { [styles.critical]: alertLevel === 'critical' })}>
      <span className={styles.label}>{label}</span>
      <span className={styles.srOnly}>{formatValueUnit(value, unit)}</span>
      <span className={styles.reading} aria-hidden="true">
        <span className={styles.number}>{value}</span>
        {unit ? <span className={styles.unit}>{unit}</span> : null}
      </span>
      {alertLevel ? (
        <AlertBadge level={alertLevel} className={styles.badge}>
          {word}
        </AlertBadge>
      ) : null}
    </div>
  );
}
