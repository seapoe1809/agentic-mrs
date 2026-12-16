/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import dayjs from 'dayjs';
import { formatDisplayDate } from './format';

/**
 * TASK-0041 #2: date-only clinical values (problem onset / end, birth date, immunization date, program enrolment) are
 * CALENDAR DATES, not instants. The server sends them as midnight in its own zone ("2020-12-10T00:00:00.000+0000",
 * FHIR "2020-12-10T00:00:00+00:00"); `new Date()` / dayjs() would move that midnight into the device zone and a
 * UTC-minus clinic would read "9 Dec 2020". Take the `YYYY-MM-DD` the server wrote and never convert it.
 *
 * Use these for date-only values; keep `formatDisplayDate` for real moments (visit start, result time, order time).
 */
export function calendarDay(value: string | undefined | null): string | undefined {
  const m = (value ?? '').trim().match(/^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/);
  return m ? m[1] : undefined;
}

/** "10 Dec 2020" for a date-only value, the same in every device time zone ('' when missing or not a date). */
export function formatCalendarDate(value: string | undefined | null): string {
  const d = calendarDay(value);
  // dayjs('YYYY-MM-DD') parses as LOCAL midnight of that day, so formatting it back gives the same calendar day.
  return d ? formatDisplayDate(d) : '';
}

/**
 * TASK-0041 #3: "Year only" onset ("diabetes since 2018"). Core stores a full date, so a year-only onset is stored as
 * the middle of that year, YYYY-07-01 (the usual convention for imprecise dates: the error is at most ~6 months either
 * way), and shown as the year alone. Best guess, logged in DEFERRED (2026-12-10): a real 1 July onset also shows as
 * the year until a precision flag is stored.
 */
export const YEAR_ONLY_MONTH_DAY = '-07-01';

export function yearOnlyDate(year: string | number): string | undefined {
  const y = String(year).trim();
  return /^\d{4}$/.test(y) ? `${y}${YEAR_ONLY_MONTH_DAY}` : undefined;
}

export function isYearOnly(value: string | undefined | null): boolean {
  const d = calendarDay(value);
  return Boolean(d && d.endsWith(YEAR_ONLY_MONTH_DAY));
}

/** Onset for display: "2018" for a year-only onset, else "10 Dec 2020". */
export function formatOnset(value: string | undefined | null): string {
  const d = calendarDay(value);
  return d ? (isYearOnly(d) ? d.slice(0, 4) : formatCalendarDate(d)) : '';
}
