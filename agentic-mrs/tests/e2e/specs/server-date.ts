/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * "Today" as the server sees it, read at assertion time (VERIFY43 harness fix): the credentialing module counts days left in
 * UTC, and a run that crosses 00:00 UTC made fixture-time expectations ("expires in 20 days", "24 Dec 2026") wrong by one.
 * Fixtures store absolute dates; specs call serverToday() right before the check and derive the day counts / labels from it.
 */
import { BASE } from '../fixtures';

/** YYYY-MM-DD of the server's clock in UTC (HTTP Date header of an anonymous GET /session); falls back to this machine's UTC day. */
export async function serverToday(): Promise<string> {
  try {
    const r = await fetch(`${BASE}/ws/rest/v1/session`, { method: 'HEAD' });
    const d = r.headers.get('date');
    if (d && !Number.isNaN(Date.parse(d))) return new Date(d).toISOString().slice(0, 10);
  } catch {
    /* server unreachable: fall through */
  }
  return new Date().toISOString().slice(0, 10);
}

const dayMs = 86_400_000;
const utc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));

/** Whole days from `today` to `iso` (negative = in the past), both YYYY-MM-DD. */
export const daysFrom = (today: string, iso: string) => Math.round((utc(iso) - utc(today)) / dayMs);

/** YYYY-MM-DD plus n days. */
export const addDays = (iso: string, n: number) => new Date(utc(iso) + n * dayMs).toISOString().slice(0, 10);

/** "24 Dec 2026" (the phone's en-US short date for credentialing rows). */
export function dayLabel(iso: string) {
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(iso.slice(5, 7)) - 1];
  return `${Number(iso.slice(8, 10))} ${m} ${iso.slice(0, 4)}`;
}

/** "1 day" / "20 days". */
export const nDays = (n: number) => `${n} day${Math.abs(n) === 1 ? '' : 's'}`;

/** The credentialing alert level for a number of days left: 0 = expired, else the 30 / 60 / 90 window, 999 = none. */
export const levelOf = (daysLeft: number) => (daysLeft < 0 ? 0 : daysLeft <= 30 ? 30 : daysLeft <= 60 ? 60 : daysLeft <= 90 ? 90 : 999);
export const levelChip = (lv: number) => (lv === 0 ? 'Expired' : lv === 999 ? '' : `Within ${lv} days`);

/** The home count line, e.g. "1 expired · 1 within 60 days · 1 within 90 days." */
export function countLine(levels: Array<number>) {
  const n = (lv: number) => levels.filter((x) => x === lv).length;
  const parts = [n(0) ? `${n(0)} expired` : '', ...[30, 60, 90].map((lv) => (n(lv) ? `${n(lv)} within ${lv} days` : ''))].filter(Boolean);
  return `${parts.join(' · ')}.`;
}

/** The server days before and after an action, so a check accepts the day the action happened on either side of 00:00 UTC. */
export async function daySpan(before: string): Promise<Array<string>> {
  const after = await serverToday();
  return Array.from(new Set([before, after]));
}
