/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import { ConfigurableLink } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { type BannerPatient, displayIdentifier, displayName } from '../components/patient-banner-compact.component';
import { Avatar, Card } from '../kit/primitives.component';
import { Skeleton } from '../kit/collections.component';
import { formatAge, formatClinicalDateTime, formatDisplayDate, formatDeathDateTime } from '../utils/format';
import { phonePatientPath } from '../utils/paths';
import { useAllergies } from '../resources/patient-summary.resource';
import { usePatientBannerPresent } from '../shell/app-shell.component';
import styles from './screens.scss';
import banner from '../components/patient-banner-compact.scss';

export function patientMeta(patient: BannerPatient, t: (k: string, d: string) => string): string {
  const id = patient.identifier?.find((i) => i.use === 'official') ?? patient.identifier?.[0];
  const sex = patient.gender ? t(`sex_${patient.gender}`, patient.gender.charAt(0).toUpperCase()) : '';
  return [sex, formatAge(patient.birthDate), formatDisplayDate(patient.birthDate), displayIdentifier(id)].filter(Boolean).join(' · ');
}

/** Short meta for the compact banner: "F · 28 y · 10001A8" (two identifiers with the name: name + ID). */
export function patientMetaShort(patient: BannerPatient, t: (k: string, d: string) => string): string {
  const id = patient.identifier?.find((i) => i.use === 'official') ?? patient.identifier?.[0];
  const sex = patient.gender ? t(`sex_${patient.gender}`, patient.gender.charAt(0).toUpperCase()) : '';
  return [sex, formatAge(patient.birthDate), displayIdentifier(id)].filter(Boolean).join(' · ');
}

/**
 * TASK-0036 #14: the banner's own allergy chip, for screens that pass none (same words as the screens' chips:
 * severe ones by name in a critical chip, else all names in a warning chip). Reuses the summary's SWR key, so no
 * extra request when the chart is already open.
 */
function HeaderAllergyChip({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const allergies = useAllergies(patientUuid);
  const list = allergies.data ?? [];
  if (!list.length) {
    return null;
  }
  const severe = list.filter((a) => a.severity === 'severe' || a.highCriticality);
  return (
    <AlertBadge level={severe.length ? 'critical' : 'warning'}>
      {t('allergiesShort', 'Allergies: {{list}}', { list: (severe.length ? severe : list).map((a) => a.allergen).join(', ') })}
    </AlertBadge>
  );
}

/**
 * Identity card at the top of every patient screen: two identifiers (name + sex · age · DOB · ID), the
 * active visit, deceased. The `full` card clamps the name to 2 lines (BUG-0087; full name in the heading's text and the
 * identity sheet); the compact line never truncates.
 *
 * TASK-0036: two variants. `full` (summary): identity, badges and one row of visit actions. `compact` (every other
 * chart screen, the default when there is no avatar or visit action): one sticky line, avatar, name, "F · 28 y · ID"
 * and the allergy chip (the screen's own chip when it passes one, else the banner's); tap = back to the summary.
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
  variant,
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
  /** TASK-0036 #14: default = `full` when there is an avatar action or a visit action, else `compact`. */
  variant?: 'full' | 'compact';
}) {
  const { t } = useTranslation();
  // TASK-0038 #4: this banner is the identity line, so the app bar drops its name crumb (no cut-off duplicate)
  usePatientBannerPresent();
  const mode = variant ?? (onAvatar || visitAction ? 'full' : 'compact');
  if (mode === 'compact') {
    return (
      <CompactHeader patientUuid={patientUuid} patient={patient} isLoading={isLoading} photoSrc={photoSrc}>
        {children}
      </CompactHeader>
    );
  }
  if (isLoading || !patient) {
    return (
      // BUG-0087: same padding and row geometry as the loaded card, so the safety strip under it does not move
      // BUG-0280: role="status" so the label is allowed (axe aria-prohibited-attr on a generic div)
      <Card className={banner.fullCard} role="status" aria-busy="true" aria-label={t('loadingPatient', 'Loading patient')}>
        <div className={styles.identity}>
          <Skeleton width={48} height={48} radius="16px" />
          {/* BUG-0087: room for 2 name lines + the meta line (as the loaded card), so a long name does not move the strip */}
          <span className={banner.fullText} style={{ gap: 8 }}>
            <Skeleton width="70%" height={20} />
            <Skeleton width="85%" height={14} />
          </span>
        </div>
      </Card>
    );
  }
  const name = displayName(patient);
  const deceased = patient.deceasedBoolean || Boolean(patient.deceasedDateTime);
  return (
    <Card className={banner.fullCard}>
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
        <div className={banner.fullText}>
          {/* TASK-0036 #1: the bar says "Patient summary"; the name is the card's heading (screen readers jump to it) */}
          <h2 className={classNames(styles.identityName, banner.fullName)}>{name}</h2>
          <p className={styles.identityMeta}>{patientMeta(patient, t)}</p>
        </div>
      </div>
      {visit || deceased || children ? (
        <div className={banner.fullBadges}>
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
      {visitAction ? <div className={banner.fullActions}>{visitAction}</div> : null}
    </Card>
  );
}

/** TASK-0036 #14: one sticky line on chart sub-screens (64 px; grows when the name / ID / chip wrap, BUG-0035). The whole line opens the summary. */
function CompactHeader({
  patientUuid,
  patient,
  isLoading,
  photoSrc,
  children,
}: {
  patientUuid: string;
  patient?: BannerPatient;
  isLoading?: boolean;
  photoSrc?: string;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  // the line is fixed; the in-flow placeholder follows its height (a long allergy chip may wrap to 2 lines)
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>();
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return;
    }
    // BUG-0035: the name / ID wrap instead of being cut, so the line can grow: sticky section heads follow its height
    const screenEl = el.parentElement?.parentElement;
    const ro = new ResizeObserver(() => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      setHeight(h);
      screenEl?.style.setProperty('--amrs-banner-h', `${h}px`);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      screenEl?.style.removeProperty('--amrs-banner-h');
    };
  }, [isLoading, patient]);
  if (isLoading || !patient) {
    return (
      <div className={banner.compactWrap}>
        {/* BUG-0280: role="status" so the label is allowed (axe aria-prohibited-attr on a generic div) */}
        <div className={banner.compact} role="status" aria-busy="true" aria-label={t('loadingPatient', 'Loading patient')}>
          <Skeleton width={36} height={36} radius="12px" />
          <span style={{ display: 'grid', gap: 6 }}>
            <Skeleton width="60%" height={14} />
            <Skeleton width="40%" height={10} />
          </span>
        </div>
      </div>
    );
  }
  const name = displayName(patient);
  const deceased = patient.deceasedBoolean || Boolean(patient.deceasedDateTime);
  const hasChildren = React.Children.toArray(children).some(Boolean);
  return (
    <div className={banner.compactWrap} style={height ? { height } : undefined}>
      <div className={classNames(banner.compact, banner.compactFixed)} ref={ref} data-testid="patient-banner-compact">
        <ConfigurableLink
          to={phonePatientPath(patientUuid, 'summary')}
          className={banner.compactLink}
          aria-label={t('openSummaryOf', '{{name}}, {{meta}}. Open patient summary', { name, meta: patientMetaShort(patient, t) })}
        >
          {photoSrc ? <img src={photoSrc} alt="" className={banner.compactPhoto} /> : <Avatar name={name} toneKey={patientUuid} className={banner.compactAvatar} />}
          <span className={banner.compactText}>
            <span className={banner.compactName}>{name}</span>
            <span className={banner.compactMeta}>{patientMetaShort(patient, t)}</span>
          </span>
        </ConfigurableLink>
        <span className={banner.compactChips}>
          {deceased ? (
            <AlertBadge level="neutral">
              {t('deceased', 'Deceased')}
              {patient.deceasedDateTime ? ` · ${formatDeathDateTime(patient.deceasedDateTime)}` : ''}
            </AlertBadge>
          ) : null}
          {hasChildren ? children : <HeaderAllergyChip patientUuid={patientUuid} />}
        </span>
      </div>
    </div>
  );
}
