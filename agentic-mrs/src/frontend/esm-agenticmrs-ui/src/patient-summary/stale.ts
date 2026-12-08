/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import dayjs from 'dayjs';

// TASK-0036 #5: old readings must not look current. Display rule only (config staleVitalsHours, default 24 h).

type T = (k: string, d: string, o?: Record<string, unknown>) => string;

/** True when `iso` is older than `staleHours` (strictly). */
export function isStale(iso: string | undefined, staleHours: number, now: Date = new Date()): boolean {
  return Boolean(iso) && dayjs(now).diff(dayjs(iso), 'hour', true) > staleHours;
}

/** Plain-language age: "5 minutes ago", "3 hours ago", "2 days ago", "8 months ago", "2 years ago". */
export function ageInWords(iso: string | undefined, t: T, now: Date = new Date()): string {
  if (!iso) {
    return '';
  }
  const d = dayjs(iso);
  const n = dayjs(now);
  const units: Array<[dayjs.OpUnitType, string, string]> = [
    ['year', t('oneYearAgo', '1 year ago'), 'yearsAgo'],
    ['month', t('oneMonthAgo', '1 month ago'), 'monthsAgo'],
    ['day', t('oneDayAgo', '1 day ago'), 'daysAgo'],
    ['hour', t('oneHourAgo', '1 hour ago'), 'hoursAgo'],
    ['minute', t('oneMinuteAgo', '1 minute ago'), 'minutesAgo'],
  ];
  const defaults: Record<string, string> = {
    yearsAgo: '{{count}} years ago',
    monthsAgo: '{{count}} months ago',
    daysAgo: '{{count}} days ago',
    hoursAgo: '{{count}} hours ago',
    minutesAgo: '{{count}} minutes ago',
  };
  for (const [unit, one, key] of units) {
    const count = n.diff(d, unit as dayjs.QUnitType);
    if (count >= 1) {
      return count === 1 ? one : t(key, defaults[key], { count });
    }
  }
  return t('justNow', 'Just now');
}
