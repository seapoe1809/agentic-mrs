/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect } from 'react';
import { useTranslation } from '../utils/i18n';
import type { TFunction } from 'i18next';
import { Avatar } from '../kit/primitives.component';
import { ListRow } from '../kit/collections.component';
import type { PersonLite } from '../resources/today.resource';
import { formatAge } from '../utils/format';
import { AlertBadge } from '../components/alert.component';
import { useSafetyFlags } from '../resources/safety-flags.resource';
import { prefetchSummaryChunk } from '../shell/screen-loading.component';

/** "F · 32 y · 100006J": the second and third identifiers next to the name (patient-list-search.md). */
export function personMeta(p: PersonLite, t: TFunction): string {
  const sex = p.gender ? t(`sex_${p.gender.toLowerCase()}`, p.gender.charAt(0).toUpperCase()) : '';
  const age = p.birthdate ? formatAge(p.birthdate) : p.age !== undefined ? `${p.age} y` : '';
  return [sex, age, p.identifier].filter(Boolean).join(' · ');
}

/** Dense two-identifier patient row: avatar square, name, sex · age · ID, right-aligned time/status. */
export default function PatientRow({
  patient,
  end,
  endSub,
  extra,
  onOpen,
  trailing,
  trailingSide,
  spokenExtra,
}: {
  patient: PersonLite;
  end?: React.ReactNode;
  endSub?: React.ReactNode;
  extra?: React.ReactNode;
  onOpen: (p: PersonLite) => void;
  trailing?: React.ReactNode;
  /** TASK-0028: trailing action on the right of the row (one compact button). */
  trailingSide?: boolean;
  /** TASK-0041 #11 (additive): words read after the row's name when `extra` holds text (e.g. queue vitals line). */
  spokenExtra?: string;
}) {
  const { t } = useTranslation();
  // BUG-0076: a patient row on screen = a chart may be one tap away: get the summary's code in idle time (once)
  useEffect(() => {
    prefetchSummaryChunk();
  }, []);
  const meta = personMeta(patient, t);
  const flags = useSafetyFlags();
  // W-16: icon + word, never a bare colour; "not checked" when the lookup failed (absence must not read as "none").
  const safety: Array<{ level: 'critical' | 'neutral'; word: string }> = [];
  if (flags && patient.uuid) {
    const a = flags.allergies[patient.uuid];
    if (a) {
      safety.push({ level: 'critical', word: a.severe ? t('rowSevereAllergies', 'Severe allergy') : t('rowAllergies', 'Allergies') });
    } else if (!flags.loading && !flags.checked.has(patient.uuid)) {
      safety.push({ level: 'neutral', word: t('rowAllergiesNotChecked', 'Allergies not checked') });
    }
    if (flags.critical.has(patient.uuid)) {
      safety.push({ level: 'critical', word: t('rowCriticalResult', 'Critical result') });
    }
  }
  const spoken = [patient.name, meta, typeof endSub === 'string' ? endSub : '', ...safety.map((x) => x.word), spokenExtra].filter(Boolean).join(', ');
  const badges =
    safety.length || extra ? (
      <>
        {safety.map((x) => (
          <AlertBadge key={x.word} level={x.level}>
            {x.word}
          </AlertBadge>
        ))}
        {extra}
      </>
    ) : undefined;
  return (
    <ListRow
      lead={<Avatar name={patient.name} toneKey={patient.uuid} />}
      title={patient.name}
      subtitle={meta}
      end={end}
      endSub={endSub}
      extra={badges}
      onClick={() => onOpen(patient)}
      ariaLabel={spoken}
      trailing={trailing}
      trailingSide={trailingSide}
    />
  );
}
