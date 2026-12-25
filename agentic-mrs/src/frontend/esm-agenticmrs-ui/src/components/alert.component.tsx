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
import { CheckmarkFilled, CircleDash, Close, InformationFilled, WarningAltFilled, WarningFilled } from '@carbon/react/icons';
import styles from './alert.scss';

/**
 * The ONE alert design (docs/design/patterns/alerts.md). Five levels, two sizes. Each level has a fixed
 * soft-fill + ink token pair, a fixed icon and a fixed word, so colour is never the only signal.
 * Presentation only: callers decide the level from backend/config data, never from a value.
 */
export type AlertLevel = 'critical' | 'warning' | 'info' | 'success' | 'neutral';

export const ALERT_LEVELS: Array<AlertLevel> = ['critical', 'warning', 'info', 'success', 'neutral'];

const ICONS = {
  critical: WarningFilled,
  warning: WarningAltFilled,
  info: InformationFilled,
  success: CheckmarkFilled,
  neutral: CircleDash,
} as const;

export function useAlertWord() {
  const { t } = useTranslation();
  return (level: AlertLevel): string => {
    switch (level) {
      case 'critical':
        return t('alertCritical', 'Critical');
      case 'warning':
        return t('alertWarning', 'Warning');
      case 'info':
        return t('alertInfo', 'Info');
      case 'success':
        return t('alertOk', 'OK');
      default:
        return t('alertNote', 'Note');
    }
  };
}

export interface AlertProps {
  level: AlertLevel;
  /** Main line: what happened (copy guide 3.1). */
  title?: React.ReactNode;
  /** Detail, lists (allergies, results) or extra lines. */
  children?: React.ReactNode;
  /** Next action(s): 44 px buttons or links. */
  actions?: React.ReactNode;
  /** ARIA live role. Off by default so a screen never has several competing alerts. */
  role?: 'alert' | 'status';
  /** Shown only for non-critical levels: critical (safety) alerts are never dismissible. */
  onDismiss?: () => void;
  className?: string;
  id?: string;
  /** -1: focus can be moved to it from code (BUG-0363: a refusal in a sheet takes focus), never a Tab stop. */
  tabIndex?: number;
  'aria-labelledby'?: string;
  as?: 'div' | 'section';
  /**
   * Replaces the level word (TASK-0027: allergy alerts say "Allergy alert", so "Critical" keeps one meaning, a lab
   * critical result). Icon and colour stay the level's. BUG-0015: a critical alert with role="alert" and no word is an
   * error message (save/load failed), so it says "Error", not "Critical".
   */
  word?: string;
}

/** Block alert: icon + level word + title, optional body and actions. */
export function Alert({ level, title, children, actions, role, onDismiss, className, as = 'div', word: wordOverride, ...rest }: AlertProps) {
  const { t } = useTranslation();
  const levelWord = useAlertWord()(level);
  const word = wordOverride ?? (level === 'critical' && role === 'alert' ? t('alertError', 'Error') : levelWord);
  const Icon = ICONS[level];
  const Tag = as;
  const dismissible = Boolean(onDismiss) && level !== 'critical';
  return (
    <Tag className={classNames(styles.alert, styles[level], className)} role={role} data-level={level} {...rest}>
      <Icon size={20} aria-hidden="true" className={styles.icon} />
      <div className={styles.content}>
        <p className={styles.word}>{word}</p>
        {title ? <div className={styles.title}>{title}</div> : null}
        {children ? <div className={styles.body}>{children}</div> : null}
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      {dismissible ? (
        <button type="button" className={styles.dismiss} onClick={onDismiss} aria-label={t('dismiss', 'Dismiss')}>
          <Close size={20} aria-hidden="true" />
        </button>
      ) : null}
    </Tag>
  );
}

/** Compact inline badge/pill: icon + the clinical word (e.g. "High", "Critical low", "Modifier"). */
export function AlertBadge({ level, children, className }: { level: AlertLevel; children: React.ReactNode; className?: string }) {
  const Icon = ICONS[level];
  return (
    <span className={classNames(styles.badge, styles[level], className)} data-level={level}>
      <Icon size={16} aria-hidden="true" className={styles.icon} />
      <span className={styles.badgeText}>{children}</span>
    </span>
  );
}
