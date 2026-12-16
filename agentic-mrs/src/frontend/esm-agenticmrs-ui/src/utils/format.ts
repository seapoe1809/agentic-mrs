/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import dayjs from 'dayjs';
import type { TFunction } from 'i18next';

/** Copy guide 5: "Today 09:40", "Yesterday 18:05", "3 Dec 2026 09:40", never 03/12/2026. */
export function formatClinicalDateTime(iso: string | undefined, t: TFunction, now: Date = new Date()): string {
  if (!iso) {
    return '';
  }
  const d = dayjs(iso);
  if (!d.isValid()) {
    return '';
  }
  const time = d.format('HH:mm');
  const today = dayjs(now).startOf('day');
  if (d.isSame(today, 'day')) {
    return t('todayAt', 'Today {{time}}', { time });
  }
  if (d.isSame(today.subtract(1, 'day'), 'day')) {
    return t('yesterdayAt', 'Yesterday {{time}}', { time });
  }
  const sameYear = d.year() === today.year();
  return `${d.format(sameYear ? 'D MMM' : 'D MMM YYYY')} ${time}`;
}

export function formatDisplayDate(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const d = dayjs(iso);
  return d.isValid() ? d.format('D MMM YYYY') : '';
}

/**
 * BUG-0051: ISO calendar dates inside a sentence ("Book: Appointment, 2027-03-10") read as words ("10 Mar 2027"), the
 * copy-guide date style. Only whole YYYY-MM-DD tokens that are real dates change.
 */
export function isoDatesInWords(text: string): string;
export function isoDatesInWords(text: string | undefined): string | undefined;
export function isoDatesInWords(text: string | undefined): string | undefined {
  if (!text) {
    return text;
  }
  return text.replace(/(^|[^\d-])(\d{4}-\d{2}-\d{2})(?![\d-])/g, (m, pre: string, iso: string) => {
    const d = dayjs(iso);
    return d.isValid() && d.format('YYYY-MM-DD') === iso ? `${pre}${d.format('D MMM YYYY')}` : m;
  });
}

/** Date of death (TASK-0027): "3 Dec 2026, 14:20"; the time only when one was recorded (not midnight). */
export function formatDeathDateTime(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const d = dayjs(iso);
  if (!d.isValid()) {
    return '';
  }
  const timed = /T\d{2}:\d{2}/.test(iso) && (d.hour() !== 0 || d.minute() !== 0);
  return timed ? d.format('D MMM YYYY, HH:mm') : d.format('D MMM YYYY');
}

/** Copy guide 5: < 1 month "12 d"; < 2 years "8 mo"; else "35 y". */
export function formatAge(birthDate: string | undefined, now: Date = new Date()): string {
  if (!birthDate) {
    return '';
  }
  const b = dayjs(birthDate);
  if (!b.isValid()) {
    return '';
  }
  const n = dayjs(now);
  const days = n.diff(b, 'day');
  const months = n.diff(b, 'month');
  if (months < 1) {
    return `${days} d`;
  }
  if (months < 24) {
    return `${months} mo`;
  }
  return `${n.diff(b, 'year')} y`;
}

/** Value + space + unit (copy guide 4.1). Unit comes from the observation, never from copy. */
export function formatValueUnit(value: number | string | undefined, unit?: string): string {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  return unit ? `${value} ${unit}` : String(value);
}

/**
 * Waiting time for people, not a stopwatch (BUG-0006): "45 min", "2 h 5 min", "1 d 2 h".
 * Under 1 h: minutes; under 24 h: hours + minutes (minutes dropped when 0); from 24 h: days + hours.
 */
export function formatWait(minutes: number, t: TFunction): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) {
    return t('durMin', '{{m}} min', { m });
  }
  if (m < 24 * 60) {
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest ? t('durHourMin', '{{h}} h {{m}} min', { h, m: rest }) : t('durHour', '{{h}} h', { h });
  }
  const d = Math.floor(m / (24 * 60));
  const h = Math.floor((m % (24 * 60)) / 60);
  return h ? t('durDayHour', '{{d}} d {{h}} h', { d, h }) : t('durDay', '{{d}} d', { d });
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>' };

/**
 * BUG-0022 / TASK-0031 H12: the server's XSS filter (legacyui) stores free text with `&`, `<`, `>` as `&amp;`, `&lt;`,
 * `&gt;` on every REST write. Decode those three ONCE for display as plain text (React escapes it again when
 * rendering). Never use the result as HTML, and never post a decoded value back as-is (the server encodes again).
 * Single pass on purpose: a user who really typed "&amp;" (stored "&amp;amp;") sees "&amp;".
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(amp|lt|gt);/g, (_m, e: string) => ENTITIES[e]);
}
