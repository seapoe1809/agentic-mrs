/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import type { AssistContext } from './contract';

// TASK-0056 part 2: the assistant's screen names and the path -> screen mapping, in a module of their own so the app
// shell (drawer, assistant button) can use them without the whole assistant contract (28 KB of source) in its chunk.

export type AssistScreen =
  | 'today'
  | 'patients'
  | 'tasks'
  | 'more'
  | 'summary'
  | 'vitals'
  | 'notes'
  | 'checkout'
  | 'appointments'
  | 'queue'
  | 'orders'
  | 'results'
  | 'messages'
  // TASK-0037: chart lists
  | 'allergies'
  | 'medicines'
  | 'problems'
  | 'visits'
  // TASK-0042 #16: finishing a visit or a stay. Each opens a sheet / form prefilled; its own tap is the only write.
  | 'visit-summary'
  | 'discharge-summary'
  | 'med-review'
  | 'handover'
  | 'admit';

/** TASK-0042 #16: the open_screen targets that open a sheet or form inside the chart (never write). */
export const FINISH_SCREENS: ReadonlyArray<AssistScreen> = ['visit-summary', 'discharge-summary', 'med-review', 'handover', 'admit'];

export const SCREENS: ReadonlyArray<AssistScreen> = [
  'today',
  'patients',
  'tasks',
  'more',
  'summary',
  'vitals',
  'notes',
  'checkout',
  'appointments',
  'queue',
  'orders',
  'results',
  'messages',
  'allergies',
  'medicines',
  'problems',
  'visits',
  ...FINISH_SCREENS,
];
/** Screens that belong to one patient (/patient/:uuid/<screen>). `appointments` falls back to today's list without a patient. */
export const PATIENT_SCREENS: ReadonlyArray<AssistScreen> = [
  ...FINISH_SCREENS,
  'summary',
  'vitals',
  'notes',
  'checkout',
  'appointments',
  'orders',
  'results',
  'allergies',
  'medicines',
  'problems',
  'visits',
];
/** Which screen the user is on, for the request context and the suggestion chips. */
export function contextFromPath(pathname: string): Pick<AssistContext, 'screen' | 'patientUuid'> {
  const m = pathname.match(/^\/patient\/([^/]+)\/([a-z]+)/);
  if (m) {
    const screen = (PATIENT_SCREENS as ReadonlyArray<string>).includes(m[2]) ? (m[2] as AssistScreen) : 'summary';
    return { screen, patientUuid: decodeURIComponent(m[1]) };
  }
  const first = pathname.split('/').filter(Boolean)[0];
  const screen = (SCREENS as ReadonlyArray<string>).includes(first) ? (first as AssistScreen) : 'today';
  return { screen };
}
