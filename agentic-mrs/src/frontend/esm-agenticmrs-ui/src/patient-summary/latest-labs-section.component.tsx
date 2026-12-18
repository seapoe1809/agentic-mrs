/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import dayjs from 'dayjs';
import { fhirBaseUrl, useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { useTranslation } from '../utils/i18n';
import { FlagBadge, flagLevel, useFlagWord, type FlagLevel } from '../components/clinical-value.component';
import { EmptyNote, Section, SectionError, SectionNoAccess, SectionSkeleton } from '../components/section.component';
import { isPermissionDenied } from '../utils/errors';
import { List, ListRow } from '../kit/collections.component';
import { Button } from '../kit/primitives.component';
import { type Bundle, type FhirObservation, entries } from '../resources/fhir-types';
import { type ObservationItem, mapObservation } from '../resources/patient-summary.resource';
import { useTrackedSWR } from '../resources/use-tracked-swr';
import { formatValueDisplayUnit, labShortName, spokenValueUnit } from '../utils/units';
import styles from './summary-sections.scss';

// TASK-0036 #4: Latest labs on the summary (0 taps). The newest result day's tests, flagged first, at most 5, each with
// value, flag word and time; "All results" opens Results. Critical results stay in the safety strip. Reads the SAME
// request as the safety strip's critical-results hook (same SWR key = no extra request).

export const MAX_LATEST_LABS = 5;

/** The safety strip's lab request (patient-summary.resource useCriticalResults): kept identical so SWR shares it. */
export const latestLabsUrl = (patientUuid: string, lookback: number) =>
  `${fhirBaseUrl}/Observation?patient=${patientUuid}&category=laboratory&_sort=-date&_count=${lookback}&_summary=data`;

export interface LatestLabs {
  /** Local calendar day of the newest result (YYYY-MM-DD). */
  day?: string;
  /** That day's tests (flagged first, then newest), at most MAX_LATEST_LABS. */
  items: Array<ObservationItem>;
  /** How many tests that day in all. */
  total: number;
}

const rank = (o: ObservationItem, criticalCodes: Array<string>): number => {
  const l = flagLevel(o.interpretationCode, criticalCodes);
  return l.startsWith('critical') ? 0 : l === 'high' || l === 'low' || l === 'abnormal' ? 1 : 2;
};

/** Pure: pick the newest day's results (panels without a value are skipped: their members are listed). */
export function pickLatestLabs(items: Array<ObservationItem>, criticalCodes: Array<string>, max = MAX_LATEST_LABS): LatestLabs {
  const withValue = items.filter((o) => o.effective && o.value !== '' && o.value !== undefined);
  if (!withValue.length) {
    return { items: [], total: 0 };
  }
  const newest = withValue.reduce((m, o) => (o.effective! > m ? o.effective! : m), '');
  const day = dayjs(newest).format('YYYY-MM-DD');
  const sameDay = withValue.filter((o) => dayjs(o.effective).format('YYYY-MM-DD') === day);
  const sorted = [...sameDay].sort((a, b) => rank(a, criticalCodes) - rank(b, criticalCodes) || (b.effective ?? '').localeCompare(a.effective ?? ''));
  return { day, items: sorted.slice(0, max), total: sameDay.length };
}

export function useLatestLabs(patientUuid: string, criticalCodes: Array<string>, lookback: number) {
  return useTrackedSWR<Bundle<FhirObservation>, LatestLabs>(patientUuid ? latestLabsUrl(patientUuid, lookback) : null, (bundle) =>
    pickLatestLabs(entries(bundle).map(mapObservation), criticalCodes),
  );
}

/** "Today", "Yesterday", "7 Dec", "7 Dec 2025". */
export function relativeDay(day: string | undefined, t: (k: string, d: string) => string, now: Date = new Date()): string {
  if (!day) {
    return '';
  }
  const d = dayjs(day);
  const today = dayjs(now).startOf('day');
  if (d.isSame(today, 'day')) {
    return t('today', 'Today');
  }
  if (d.isSame(today.subtract(1, 'day'), 'day')) {
    return t('yesterday', 'Yesterday');
  }
  return d.format(d.year() === today.year() ? 'D MMM' : 'D MMM YYYY');
}

export default function LatestLabsSection({
  patientUuid,
  criticalCodes,
  lookback,
  savedAtStamp,
  onAll,
  onOrderLab,
  now,
}: {
  patientUuid: string;
  criticalCodes: Array<string>;
  lookback: number;
  savedAtStamp?: Date;
  /** "All results": the Results screen. */
  onAll: () => void;
  /** Empty state: "Order a lab" (order.new). Absent = no button. */
  onOrderLab?: () => void;
  now?: Date;
}) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  const labNames = useConfig<AgenticConfig>()?.labDisplayNames;
  const { data, error, isLoading, retry } = useLatestLabs(patientUuid, criticalCodes, lookback);
  let content: React.ReactNode;
  let bare = false;
  let action: React.ReactNode;
  let sharedTime: string | undefined;
  if (error && isPermissionDenied(error)) {
    content = <SectionNoAccess />; // TASK-0057: refused for this role, not a load error
  } else if (error) {
    content = <SectionError message={t('labsFailed', "Lab results didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton lines={2} label={t('loadingLabs', 'Loading lab results')} />;
  } else if (!data.items.length) {
    content = <EmptyNote>{t('noLabsYet', 'No lab results yet.')}</EmptyNote>;
    action = onOrderLab ? (
      <Button variant="secondary" size="sm" onClick={onOrderLab} aria-label={t('orderLab', 'Order a lab')}>
        {t('order', 'Order')}
      </Button>
    ) : undefined;
  } else {
    bare = true;
    action = (
      <Button variant="ghost" size="sm" onClick={onAll}>
        {t('allResults', 'All results')}
      </Button>
    );
    // TASK-0038 #12: one time for the whole day's results goes in the head ("Today · 15:35"), not on every row
    const times = new Set(data.items.map((o) => dayjs(o.effective).format('HH:mm')));
    sharedTime = times.size === 1 ? [...times][0] : undefined;
    content = (
      <>
        <List label={t('latestLabsList', 'Latest lab results, flagged first')}>
          {data.items.map((o) => {
            const level: FlagLevel = flagLevel(o.interpretationCode, criticalCodes);
            const flagged = level !== 'none' && level !== 'normal';
            // TASK-0038 #12: units as people read them ("×10³/µL"); the screen reader hears them in words
            const value = formatValueDisplayUnit(o.value, o.unit);
            const spoken = spokenValueUnit(o.value, o.unit);
            // BUG-0050: knowledgebase short name ("Serum creatinine", "HbA1c"), never the long concept name
            const name = labShortName(o.name, o.conceptUuid, labNames);
            return (
              <ListRow
                key={o.id}
                title={name}
                subtitle={sharedTime ? undefined : dayjs(o.effective).format('HH:mm')}
                end={value}
                extra={flagged ? <FlagBadge level={level} /> : undefined}
                onClick={onAll}
                ariaLabel={t('labRowOpen', '{{reading}}. Open results', {
                  reading: [name, spoken, flagged ? flagWord(level) : '', dayjs(o.effective).format('HH:mm')].filter(Boolean).join(', '),
                  interpolation: { escapeValue: false },
                })}
              />
            );
          })}
        </List>
        {data.total > data.items.length ? (
          <p className={styles.more}>
            {t('latestLabsMore', '{{shown}} of {{total}} tests that day. All results shows the rest.', { shown: data.items.length, total: data.total })}
          </p>
        ) : null}
      </>
    );
  }
  return (
    <Section
      id="amrs-labs"
      title={t('latestLabs', 'Latest labs')}
      meta={data?.day ? [relativeDay(data.day, t, now), sharedTime].filter(Boolean).join(' · ') : undefined}
      savedAtStamp={savedAtStamp}
      bare={bare}
      action={action}
    >
      {content}
    </Section>
  );
}
