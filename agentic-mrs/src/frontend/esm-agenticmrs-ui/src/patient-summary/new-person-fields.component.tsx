/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { Field, Segmented } from '../kit/collections.component';
import { kitStyles } from '../kit/primitives.component';
import { type NewPersonInput, type NewPersonProblem, type PersonSex } from '../resources/relationships.resource';
import styles from './patient-chart.scss';

// TASK-0034: the few facts needed to add someone who is not a patient here (an outside doctor as PCP, a relative or a
// health care proxy): name, sex, optional age or year of birth, optional phone. Same words as registration.

export const emptyPerson = (): NewPersonInput => ({ givenName: '', familyName: '', sex: '', ageOrYear: '', phone: '' });

export function NewPersonFields({
  value,
  onChange,
  problems,
  showProblems,
  disabled,
  phoneRequired,
}: {
  value: NewPersonInput;
  onChange: (v: NewPersonInput) => void;
  problems: Partial<Record<NewPersonProblem, true>>;
  showProblems: boolean;
  disabled?: boolean;
  /** TASK-0048: a new guardian needs a phone (who to call); the label and the error say so. */
  phoneRequired?: boolean;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<NewPersonInput>) => onChange({ ...value, ...patch });
  const show = (k: NewPersonProblem) => showProblems && problems[k];
  return (
    <div className={styles.formGrid}>
      <Field
        label={t('givenName', 'First name')}
        value={value.givenName}
        onChange={(e) => set({ givenName: e.target.value })}
        autoComplete="off"
        maxLength={50}
        disabled={disabled}
        error={show('given') ? t('enterGivenName', 'Enter the first name.') : undefined}
      />
      <Field
        label={t('familyName', 'Family name')}
        value={value.familyName}
        onChange={(e) => set({ familyName: e.target.value })}
        autoComplete="off"
        maxLength={50}
        disabled={disabled}
        error={show('family') ? t('enterFamilyName', 'Enter the family name.') : undefined}
      />
      <div className={kitStyles.fieldWrap}>
        {/* TASK-0036 (ui-tester S4, TASK-0034 review): same uppercase field label as the other fields; the
            segmented control carries the accessible name, so the visual label is not read twice */}
        <span className={kitStyles.fieldLabel} aria-hidden="true">
          {t('sex', 'Sex')}
        </span>
        <Segmented<PersonSex | ''>
          label={t('sex', 'Sex')}
          value={value.sex}
          onChange={(sex) => !disabled && set({ sex })}
          options={[
            { key: 'F', label: t('female', 'Female') },
            { key: 'M', label: t('male', 'Male') },
            { key: 'O', label: t('otherSex', 'Other') },
            { key: 'U', label: t('unknownSex', 'Unknown') },
          ]}
        />
        {show('sex') ? (
          <span className={kitStyles.small} role="alert" style={{ color: 'var(--danger)' }}>
            {t('chooseSex', 'Choose the sex.')}
          </span>
        ) : null}
      </div>
      <Field
        label={t('ageOrYearOptional', 'Age or year of birth (optional)')}
        value={value.ageOrYear ?? ''}
        onChange={(e) => set({ ageOrYear: e.target.value })}
        inputMode="numeric"
        autoComplete="off"
        maxLength={4}
        disabled={disabled}
        hint={t('ageOrYearHint', 'e.g. 45 or 1980. Saved as an estimate.')}
        error={show('ageOrYear') ? t('ageOrYearBad', 'Enter an age (0 to 120) or a year of birth (1900 to this year).') : undefined}
      />
      <Field
        label={phoneRequired ? t('phone', 'Phone') : t('phoneOptional', 'Phone (optional)')}
        value={value.phone ?? ''}
        onChange={(e) => set({ phone: e.target.value })}
        type="tel"
        inputMode="tel"
        autoComplete="off"
        maxLength={30}
        disabled={disabled}
        error={phoneRequired && showProblems && !(value.phone ?? '').trim() ? t('enterPhone', 'Enter a phone number.') : undefined}
      />
    </div>
  );
}
