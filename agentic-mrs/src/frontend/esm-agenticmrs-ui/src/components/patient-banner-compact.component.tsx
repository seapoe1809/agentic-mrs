/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { formatAge, formatClinicalDateTime, formatDisplayDate, formatDeathDateTime } from '../utils/format';
import { AlertBadge } from './alert.component';
import styles from './patient-banner-compact.scss';

interface FhirName {
  given?: Array<string>;
  family?: string;
  text?: string;
  use?: string;
}
interface FhirIdentifier {
  value?: string;
  use?: string;
  type?: { text?: string };
}
export interface BannerPatient {
  name?: Array<FhirName>;
  gender?: string;
  birthDate?: string;
  identifier?: Array<FhirIdentifier>;
  deceasedBoolean?: boolean;
  deceasedDateTime?: string;
}

export function displayName(p: BannerPatient | undefined): string {
  const n = p?.name?.find((x) => x.use === 'official') ?? p?.name?.[0];
  if (!n) {
    return '';
  }
  // India: single names are common; never print "Unknown" for a missing family name (copy guide 6).
  return n.text || [...(n.given ?? []), n.family].filter(Boolean).join(' ');
}

/** National IDs are never shown in full (copy guide 6): Aadhaar shows the last 4 only. */
export function displayIdentifier(id: FhirIdentifier | undefined): string {
  if (!id?.value) {
    return '';
  }
  if (/aadhaar/i.test(id.type?.text ?? '')) {
    return `XXXX XXXX ${id.value.replace(/\s/g, '').slice(-4)}`;
  }
  return id.value;
}

interface Props {
  patient?: BannerPatient;
  isLoading?: boolean;
  visit?: { type: string; started?: string } | null;
}

/** Compact sticky banner: two identifiers (name + DOB/age + ID) always visible while scrolling. */
export default function PatientBannerCompact({ patient, isLoading, visit }: Props) {
  const { t } = useTranslation();
  if (isLoading || !patient) {
    return (
      <div className={styles.wrap}>
        <header className={styles.banner} aria-busy="true">
          {/* TASK-0056: Carbon's SkeletonText markup (cds-- classes from the global styles), without importing
              @carbon/react's index, which pulled ~135 KB of Carbon into every phone screen */}
          <p className="cds--skeleton__text cds--skeleton__heading" style={{ width: '60%' }} />
          <p className="cds--skeleton__text" style={{ width: '80%' }} />
        </header>
      </div>
    );
  }
  const id = patient.identifier?.find((i) => i.use === 'official') ?? patient.identifier?.[0];
  const sex = patient.gender ? t(`sex_${patient.gender}`, patient.gender.charAt(0).toUpperCase()) : '';
  const deceased = patient.deceasedBoolean || Boolean(patient.deceasedDateTime);
  return (
    <div className={styles.wrap}>
    <header className={styles.banner}>
      <p className={styles.name}>{displayName(patient)}</p>
      <p className={styles.meta}>
        {[sex, formatAge(patient.birthDate), formatDisplayDate(patient.birthDate), displayIdentifier(id)]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {deceased ? (
        <AlertBadge level="neutral" className={styles.badge}>
          {t('deceased', 'Deceased')}
          {patient.deceasedDateTime ? ` · ${formatDeathDateTime(patient.deceasedDateTime)}` : ''}
        </AlertBadge>
      ) : null}
      {visit ? (
        <p className={styles.visit}>
          {t('visitStarted', '{{type}} · started {{when}}', {
            type: visit.type,
            when: formatClinicalDateTime(visit.started, t),
          })}
        </p>
      ) : null}
    </header>
    </div>
  );
}
