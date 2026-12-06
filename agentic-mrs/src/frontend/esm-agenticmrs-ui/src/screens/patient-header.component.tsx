/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { type BannerPatient, displayIdentifier, displayName } from '../components/patient-banner-compact.component';
import { Avatar, Card } from '../kit/primitives.component';
import { Skeleton } from '../kit/collections.component';
import { formatAge, formatClinicalDateTime, formatDisplayDate, formatDeathDateTime } from '../utils/format';
import styles from './screens.scss';

export function patientMeta(patient: BannerPatient, t: (k: string, d: string) => string): string {
  const id = patient.identifier?.find((i) => i.use === 'official') ?? patient.identifier?.[0];
  const sex = patient.gender ? t(`sex_${patient.gender}`, patient.gender.charAt(0).toUpperCase()) : '';
  return [sex, formatAge(patient.birthDate), formatDisplayDate(patient.birthDate), displayIdentifier(id)].filter(Boolean).join(' · ');
}

/**
 * Identity card at the top of every patient screen: two identifiers (name + sex · age · DOB · ID), the
 * active visit, deceased. Never truncated.
 */
export default function PatientHeader({
  patientUuid,
  patient,
  isLoading,
  visit,
  children,
  visitAction,
  photoSrc,
  onAvatar,
}: {
  patientUuid: string;
  patient?: BannerPatient;
  isLoading?: boolean;
  visit?: { type: string; started?: string } | null;
  children?: React.ReactNode;
  /** Start / End visit button (W-08), shown under the identity. */
  visitAction?: React.ReactNode;
  /** TASK-0029: the patient's photo (newest O3 photo obs) instead of the initials. */
  photoSrc?: string;
  /** TASK-0029: tap the avatar -> photo and identity details sheet. */
  onAvatar?: () => void;
}) {
  const { t } = useTranslation();
  if (isLoading || !patient) {
    return (
      <Card aria-busy="true" aria-label={t('loadingPatient', 'Loading patient')}>
        <div className={styles.identity}>
          <Skeleton width={48} height={48} radius="16px" />
          <span style={{ display: 'grid', gap: 8 }}>
            <Skeleton width="70%" height={18} />
            <Skeleton width="85%" height={12} />
          </span>
        </div>
      </Card>
    );
  }
  const name = displayName(patient);
  const deceased = patient.deceasedBoolean || Boolean(patient.deceasedDateTime);
  return (
    <Card>
      <div className={styles.identity}>
        {onAvatar ? (
          <button
            type="button"
            className={styles.avatarButton}
            onClick={onAvatar}
            aria-label={t('openPhotoDetails', 'Photo and details of {{name}}', { name })}
            aria-haspopup="dialog"
          >
            {photoSrc ? <img src={photoSrc} alt="" className={styles.avatarPhoto} /> : <Avatar name={name} toneKey={patientUuid} size="lg" />}
          </button>
        ) : photoSrc ? (
          <img src={photoSrc} alt="" className={styles.avatarPhoto} />
        ) : (
          <Avatar name={name} toneKey={patientUuid} size="lg" />
        )}
        <div>
          <p className={styles.identityName}>{name}</p>
          <p className={styles.identityMeta}>{patientMeta(patient, t)}</p>
          {visit || deceased || children ? (
            <div className={styles.identityBadges}>
              {deceased ? (
                <AlertBadge level="neutral">
                  {t('deceased', 'Deceased')}
                  {patient.deceasedDateTime ? ` · ${formatDeathDateTime(patient.deceasedDateTime)}` : ''}
                </AlertBadge>
              ) : null}
              {visit ? (
                <AlertBadge level="info">
                  {t('visitStarted', '{{type}} · started {{when}}', { type: visit.type, when: formatClinicalDateTime(visit.started, t) })}
                </AlertBadge>
              ) : null}
              {children}
            </div>
          ) : null}
        </div>
      </div>
      {visitAction ? <div className={styles.identityActions}>{visitAction}</div> : null}
    </Card>
  );
}
