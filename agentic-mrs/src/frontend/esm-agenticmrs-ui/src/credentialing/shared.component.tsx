/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useId } from 'react';
import classNames from 'classnames';
import { useTranslation } from '../utils/i18n';
import { AlertBadge, type AlertLevel } from '../components/alert.component';
import { kitStyles } from '../kit/primitives.component';
import { formatCalendarDate } from '../utils/calendar-date';
import type { AlertItem, AlertLevelKey, CheckIssue, CredStatus, RefStatus } from '../resources/credentialing.resource';
import styles from './credentialing.scss';

// TASK-0077: the words and chips every credentialing screen shares (docs/design/screens/credentialing.md §Copy).
// Status is always icon + word (ADR 0004): colour is never the only signal.

type T = (k: string, d: string, o?: Record<string, unknown>) => string;

export function credStatusChip(status: CredStatus | null | undefined, t: T): { level: AlertLevel; text: string } {
  switch (status) {
    case 'active':
      return { level: 'success', text: t('credActive', 'Active') };
    case 'pending':
      return { level: 'info', text: t('credPending', 'Pending') };
    case 'expired':
      return { level: 'critical', text: t('credExpired', 'Expired') };
    case 'suspended':
      return { level: 'critical', text: t('credSuspended', 'Suspended') };
    case 'revoked':
      return { level: 'critical', text: t('credRevoked', 'Revoked') };
    default:
      return { level: 'neutral', text: t('credNoRecords', 'No records yet') };
  }
}

/**
 * H17: "Active" said of one record, in a word that is true for its type ("Licence active" only for a licence), so it is
 * not read as "works here" or "may order". Types the phone has no word for stay "Active".
 */
export function recordStatusChip(status: CredStatus | null | undefined, type: string, t: T): { level: AlertLevel; text: string } {
  const chip = credStatusChip(status, t);
  if (status !== 'active') {
    return chip;
  }
  const text = /licen[cs]e/.test(type)
    ? t('credActiveLicence', 'Licence active')
    : /registration|^dea$|^state_csr$/.test(type)
      ? t('credActiveRegistration', 'Registration active')
      : /certification|^bls$|^acls$|^pals$/.test(type)
        ? t('credActiveCertification', 'Certification active')
        : /insurance/.test(type)
          ? t('credActiveInsurance', 'Insurance active')
          : chip.text;
  return { ...chip, text };
}

/** H17: the staff list's status is the worst of ALL the person's records, so active = "Records active" (not one licence). */
export function staffStatusChip(status: CredStatus | null | undefined, t: T): { level: AlertLevel; text: string } {
  const chip = credStatusChip(status, t);
  return status === 'active' ? { ...chip, text: t('credActiveRecords', 'Records active') } : chip;
}

export function appStatusChip(status: string | null | undefined, t: T): { level: AlertLevel; text: string } {
  switch (status) {
    case 'approved':
      return { level: 'success', text: t('appApproved', 'Approved') };
    case 'submitted':
      return { level: 'info', text: t('appSubmitted', 'Submitted') };
    case 'in_review':
      return { level: 'info', text: t('appInReview', 'In review') };
    case 'denied':
      return { level: 'critical', text: t('appDenied', 'Denied') };
    case 'withdrawn':
      return { level: 'neutral', text: t('appWithdrawn', 'Withdrawn') };
    default:
      return { level: 'neutral', text: t('appDraft', 'Draft') };
  }
}

export function refStatusChip(status: RefStatus | string | null | undefined, t: T): { level: AlertLevel; text: string } {
  switch (status) {
    case 'requested':
      return { level: 'info', text: t('refRequested', 'Requested') };
    case 'received':
      return { level: 'success', text: t('refReceived', 'Received') };
    case 'declined':
      return { level: 'warning', text: t('refDeclined', 'Declined') };
    default:
      return { level: 'neutral', text: t('refNotRequested', 'Not requested') };
  }
}

/** H10: an application has no expiry, it has a due date: past it is "Overdue", never "Expired" (words only, same level). */
export function alertLevelChip(level: AlertLevelKey | null | undefined, t: T, kind: 'credential' | 'application' = 'credential'): { level: AlertLevel; text: string } | null {
  switch (level) {
    case 'expired':
      return { level: 'critical', text: kind === 'application' ? t('appOverdue', 'Overdue') : t('credExpired', 'Expired') };
    case '30':
      return { level: 'warning', text: t('credWithin30', 'Within 30 days') };
    case '60':
      return { level: 'warning', text: t('credWithin60', 'Within 60 days') };
    case '90':
      return { level: 'info', text: t('credWithin90', 'Within 90 days') };
    default:
      return null;
  }
}

/** "Expires in 22 days" / "Expires today" / "Expired 3 days ago" (credentials); "Due …" for applications. */
export function dueWords(daysLeft: number | null | undefined, kind: 'credential' | 'application', t: T): string {
  if (daysLeft === null || daysLeft === undefined || !Number.isFinite(daysLeft)) {
    return kind === 'credential' ? t('credNoExpiry', 'No expiry date') : '';
  }
  const n = Math.abs(daysLeft);
  if (kind === 'application') {
    if (daysLeft < 0) {
      return n === 1 ? t('appDueYesterday', 'Was due yesterday') : t('appDueAgo', 'Was due {{n}} days ago', { n });
    }
    return daysLeft === 0 ? t('appDueToday', 'Due today') : daysLeft === 1 ? t('appDueTomorrow', 'Due tomorrow') : t('appDueIn', 'Due in {{n}} days', { n });
  }
  if (daysLeft < 0) {
    return n === 1 ? t('credExpiredYesterday', 'Expired yesterday') : t('credExpiredAgo', 'Expired {{n}} days ago', { n });
  }
  return daysLeft === 0 ? t('credExpiresToday', 'Expires today') : daysLeft === 1 ? t('credExpiresTomorrow', 'Expires tomorrow') : t('credExpiresIn', 'Expires in {{n}} days', { n });
}

/** "1 application overdue" / "2 applications overdue" (H10). */
export const overdueAppsWords = (n: number, t: T): string => (n === 1 ? t('credOneAppOverdue', '1 application overdue') : t('credNAppsOverdue', '{{n}} applications overdue', { n }));

/** The alert line in plain words: "DEA registration for Test Doctor-Two expires in 22 days." */
export function alertSentence(a: AlertItem, t: T): string {
  const what = a.record.label || a.record.type || a.record.kind || t('credRecord', 'Record');
  const who = a.provider.display;
  const n = Math.abs(a.daysLeft);
  if (a.kind === 'application') {
    if (a.daysLeft < 0) {
      return n === 1 ? t('alertAppYesterday', '{{what}} for {{who}} was due yesterday.', { what, who }) : t('alertAppOverdue', '{{what}} for {{who}} was due {{n}} days ago.', { what, who, n });
    }
    return a.daysLeft === 0
      ? t('alertAppToday', '{{what}} for {{who}} is due today.', { what, who })
      : a.daysLeft === 1
        ? t('alertAppTomorrow', '{{what}} for {{who}} is due tomorrow.', { what, who })
        : t('alertAppSoon', '{{what}} for {{who}} is due in {{n}} days.', { what, who, n });
  }
  if (a.daysLeft < 0) {
    return n === 1 ? t('alertExpiredYesterday', '{{what}} for {{who}} expired yesterday.', { what, who }) : t('alertExpired', '{{what}} for {{who}} expired {{n}} days ago.', { what, who, n });
  }
  if (a.daysLeft === 0) {
    return t('alertExpiresToday', '{{what}} for {{who}} expires today.', { what, who });
  }
  return a.daysLeft === 1 ? t('alertExpiresTomorrow', '{{what}} for {{who}} expires tomorrow.', { what, who }) : t('alertExpiresIn', '{{what}} for {{who}} expires in {{n}} days.', { what, who, n });
}

/** The codes the server sends with a date field when that date is in the future. */
const DATE_FIELDS = ['submittedOn', 'requestedOn', 'receivedOn', 'sentOn'];

/** `invalid` says which field, not what is wrong: the words for the fields the server uses it for. */
function invalidText(field: string | undefined, t: T): string {
  if (field && DATE_FIELDS.includes(field)) {
    return t('credErrDateFuture', 'This date cannot be in the future.');
  }
  switch (field) {
    case 'refereeName':
      return t('credRefNameRequired', 'Enter the referee’s name.');
    case 'jurisdiction':
      return t('credErrJurisdiction', 'Enter the state or country that issued it.');
    case 'expiresOn':
      return t('credErrNoExpiryForType', 'This type has no expiry date. Clear the date.');
    case 'uuid':
      return t('credNotFound', 'This record was removed. Close and reload.');
    default:
      return t('credErrInvalid', 'Something in the form is not right. Check it and try again.');
  }
}

/**
 * Plain words for every check code (REST contract "Errors" / "Warnings") and the phone's own codes ("_…").
 * BUG-0396: `i.message` (the server's text) is NEVER shown; a code the phone does not know gets `fallback`, or one fixed line.
 */
export function issueText(i: CheckIssue, t: T, fallback?: string): string {
  const m: Record<string, string> = {
    _forbidden: t('credForbidden', 'Only a credentialing admin can change this.'),
    _notFound: t('credNotFound', 'This record was removed. Close and reload.'),
    _signIn: t('credSignIn', 'Sign in again, then press Save.'),
    _failed: t('credSaveFailed', "Didn't save. Check the connection and try again."),
    // BUG-0451: the reply was lost, so the server may have it: never "not saved"
    _unsure: t('credNotConfirmed', 'Not confirmed. The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.'),
    _chooseKind: t('credChooseKind', 'Choose what the application is for.'),
    _refereeName: t('credRefNameRequired', 'Enter the referee’s name.'),
    invalid: invalidText(i.field, t),
    required: invalidText(undefined, t),
    tooLong: t('credErrTooLong', 'This text is too long. Make it shorter.'),
    unknownKind: t('credChooseKind', 'Choose what the application is for.'),
    unknownStatus: t('credErrUnknownStatus', 'Choose the status.'),
    unknownApplicationStatus: t('credErrUnknownStatus', 'Choose the status.'),
    unknownReferenceStatus: t('credErrUnknownStatus', 'Choose the status.'),
    unknownVerificationMethod: t('credErrUnknownMethod', 'Choose how it was verified.'),
    providerChange: t('credErrOtherPerson', 'This record belongs to another staff member. Close and reload.'),
    ownerMismatch: t('credErrOtherPerson', 'This record belongs to another staff member. Close and reload.'),
    notConfigured: t('credErrNotConfigured', 'Credentialing is not set up on this server yet. Ask your system administrator.'),
    numberRequired: t('credErrNumberRequired', 'Enter the number.'),
    deaFormat: t('credErrDeaFormat', 'A DEA number is 2 letters and 7 digits, for example AB1234563.'),
    deaCheckDigit: t('credErrDeaCheckDigit', "This DEA number's last digit doesn't match. Check the number on the certificate."),
    npiFormat: t('credErrNpiFormat', 'An NPI is 10 digits.'),
    npiCheckDigit: t('credErrNpiCheckDigit', "This NPI's last digit doesn't match. Check the number."),
    expiryRequired: t('credErrExpiryRequired', 'Enter the expiry date.'),
    expiryBeforeIssue: t('credErrExpiryBeforeIssue', 'The expiry date must be after the issue date.'),
    issuedInFuture: t('credErrIssuedFuture', 'The issue date cannot be in the future.'),
    verifiedInFuture: t('credErrVerifiedFuture', 'The verified date cannot be in the future.'),
    schedulesNotAllowed: t('credErrSchedulesNotAllowed', 'Schedules are only for DEA and controlled-substance registrations.'),
    schedulesRequired: t('credErrSchedulesRequired', 'Choose at least one schedule.'),
    unknownSchedule: t('credErrUnknownSchedule', 'One of the schedules is not known.'),
    unknownType: t('credErrUnknownType', 'Choose the type.'),
    decisionBeforeSubmit: t('credErrDecisionBeforeSubmit', 'The decision date must be on or after the submitted date.'),
    badEmail: t('credErrBadEmail', "This email address doesn't look right."),
    noRefereeEmail: t('credErrNoRefereeEmail', 'Add the referee’s email address first.'),
    receivedBeforeRequested: t('credErrReceivedBeforeRequested', 'The received date must be on or after the requested date.'),
    fileRequired: t('credErrFileRequired', 'Choose a file.'),
    fileEmpty: t('credErrFileEmpty', 'This file is empty.'),
    fileTooLarge: t('credErrFileTooLarge', 'This file is too big. The limit is 10 MB.'),
    fileType: t('credErrFileType', 'Use a PDF, JPG or PNG file.'),
    fileUnreadable: t('credErrFileUnreadable', "The file couldn't be read. Choose it again and try again."),
    // BUG-0385: an upload refused with 401 (same words as the sign-in sheet)
    uploadSignIn: t('reauthBodyUpload', "Your sign-in ended, so the file wasn't uploaded. Sign in, then pick the file again."),
    duplicateActive: t('credWarnDuplicate', 'There is already an active record of this type for this person. Saving adds another one.'),
    deaNameInitial: t('credWarnDeaInitial', "The DEA number's 2nd letter is usually the last-name initial. Check it."),
    holderNameMismatch: t('credWarnHolderName', "The name on the document doesn't match this person. Check it is the right document."),
    expired: t('credWarnExpired', 'This is already past its expiry date. It will show as expired.'),
    duplicateDocument: t('credWarnDuplicateDocument', 'This same file is already stored for this person.'),
  };
  return (
    (Object.prototype.hasOwnProperty.call(m, i.code) ? m[i.code] : undefined) ??
    fallback ??
    t('credErrUnknown', "The server didn't accept this. Check the details and try again. If it happens again, ask your system administrator.")
  );
}

export const dateText = (iso: string | null | undefined) => formatCalendarDate(iso ?? undefined);

export function Chip({ level, text }: { level: AlertLevel; text: string }) {
  return <AlertBadge level={level}>{text}</AlertBadge>;
}

/** Select with the kit field look (48 px, 16 px text). */
export function SelectField({
  label,
  value,
  onChange,
  options,
  placeholder,
  disabled,
  error,
  hint,
  below,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder?: string;
  disabled?: boolean;
  error?: React.ReactNode;
  hint?: React.ReactNode;
  /** Extra node under the field (as `Field` below). */
  below?: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className={kitStyles.fieldWrap}>
      <label className={kitStyles.fieldLabel} htmlFor={id}>
        <span>{label}</span>
      </label>
      <select
        id={id}
        className={classNames(kitStyles.field, styles.select)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-hint` : undefined}
      >
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {error ? (
        <span id={`${id}-hint`} className={classNames(kitStyles.hint, kitStyles.hintError)}>
          {error}
        </span>
      ) : hint ? (
        <span id={`${id}-hint`} className={kitStyles.hint}>
          {hint}
        </span>
      ) : null}
      {below}
    </div>
  );
}

export const useCredT = () => useTranslation().t as unknown as T;
