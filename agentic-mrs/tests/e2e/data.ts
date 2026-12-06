/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Test data lookups on the seeded dev server (admin REST). Synthea data only: every patient a test uses must have a
 * Synthea-style name (letters + digits, e.g. "Abel832 Streich926"); assertSynthetic() refuses anything else, so a
 * suite pointed at a real server stops instead of touching a real chart.
 */
import { type APIRequestContext, FHIR, LOCATION, REST, expect } from './fixtures';

export interface PatientRef {
  uuid: string;
  name: string;
  identifier?: string;
}

export function assertSynthetic(p: { name: string }) {
  expect(p.name, 'test patients must be Synthea (names with digits), never real').toMatch(/\d/);
}

const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

async function json<T>(api: APIRequestContext, url: string): Promise<T> {
  const r = await api.get(url);
  expect(r.ok(), `GET ${url} -> ${r.status()}`).toBeTruthy();
  return (await r.json()) as T;
}

const nameOf = (display: string) => display.replace(/^[^-]+ - /, '').trim();

/** Patients with an ACTIVE visit started today at the seed location (seed-workflow). */
export async function patientsWithActiveVisit(api: APIRequestContext): Promise<Array<PatientRef & { visitUuid: string }>> {
  const r = await json<{ results: Array<{ uuid: string; stopDatetime: string | null; patient: { uuid: string; display: string } }> }>(
    api,
    `${REST}/visit?includeInactive=false&fromStartDate=${today()}&location=${LOCATION}&limit=100&v=custom:(uuid,stopDatetime,patient:(uuid,display))`,
  );
  return r.results
    .filter((v) => !v.stopDatetime)
    .map((v) => ({ uuid: v.patient.uuid, name: nameOf(v.patient.display), visitUuid: v.uuid }))
    .filter((p) => /\d/.test(p.name));
}

export async function activeVisitOf(api: APIRequestContext, patientUuid: string): Promise<string | null> {
  const r = await json<{ results: Array<{ uuid: string }> }>(api, `${REST}/visit?patient=${patientUuid}&includeInactive=false&v=custom:(uuid)`);
  return r.results[0]?.uuid ?? null;
}

/** A Synthea patient with NO active visit (start-visit tests). Skips the first `skip` matches. */
export async function patientWithoutVisit(api: APIRequestContext, skip = 0): Promise<PatientRef> {
  const bundle = await json<{ entry?: Array<{ resource: { id: string; name?: Array<{ given?: Array<string>; family?: string }>; deceasedBoolean?: boolean; deceasedDateTime?: string } }> }>(
    api,
    `${FHIR}/Patient?_count=60&_summary=data`,
  );
  let seen = 0;
  for (const e of bundle.entry ?? []) {
    const r = e.resource;
    if (r.deceasedBoolean || r.deceasedDateTime) {
      continue;
    }
    const n = r.name?.[0];
    const name = [...(n?.given ?? []), n?.family ?? ''].join(' ').trim();
    if (!/\d/.test(name)) {
      continue;
    }
    if ((await activeVisitOf(api, r.id)) === null) {
      if (seen++ >= skip) {
        return { uuid: r.id, name };
      }
    }
  }
  throw new Error('no Synthea patient without an active visit: run make seed-patients');
}

export interface AppointmentRef extends PatientRef {
  appointmentUuid: string;
  status: string;
}

export async function appointmentsToday(api: APIRequestContext): Promise<Array<AppointmentRef>> {
  const d = today();
  const r = await api.post(`${REST}/appointments/search`, { data: { startDate: `${d}T00:00:00.000`, endDate: `${d}T23:59:59.999` } });
  expect(r.ok()).toBeTruthy();
  const rows = (await r.json()) as Array<{ uuid: string; status: string; voided?: boolean; patient: { uuid: string; name: string; identifier?: string } }>;
  return rows
    .filter((a) => !a.voided)
    .map((a) => ({ uuid: a.patient.uuid, name: a.patient.name, identifier: a.patient.identifier, appointmentUuid: a.uuid, status: a.status }))
    .filter((p) => /\d/.test(p.name));
}

export interface QueueEntryRef extends PatientRef {
  entryUuid: string;
  status: string;
  queue: string;
  queueUuid: string;
}

export async function openQueueEntries(api: APIRequestContext): Promise<Array<QueueEntryRef>> {
  const r = await json<{ results: Array<{ uuid: string; status: { display: string }; queue: { uuid: string; display: string }; patient: { uuid: string; display: string } }> }>(
    api,
    `${REST}/queue-entry?isEnded=false&v=custom:(uuid,status:(display),queue:(uuid,display),patient:(uuid,display))`,
  );
  return r.results
    .map((e) => ({ uuid: e.patient.uuid, name: nameOf(e.patient.display), entryUuid: e.uuid, status: e.status.display, queue: e.queue.display, queueUuid: e.queue.uuid }))
    .filter((p) => /\d/.test(p.name));
}

export async function pendingBillPatients(api: APIRequestContext): Promise<Array<PatientRef>> {
  const r = await json<{ results: Array<{ uuid: string; patient: { uuid: string; display: string } }> }>(
    api,
    `${REST}/billing/bill?status=PENDING&limit=50&v=custom:(uuid,patient:(uuid,display))`,
  );
  const seen = new Set<string>();
  return r.results
    .map((b) => ({ uuid: b.patient.uuid, name: nameOf(b.patient.display) }))
    .filter((p) => /\d/.test(p.name) && !seen.has(p.uuid) && Boolean(seen.add(p.uuid)));
}

/** Seeded synthetic phone (555-01xx, reserved fictional range) of a patient with a visit today. */
export async function seededPhone(api: APIRequestContext): Promise<{ patient: PatientRef; phone: string }> {
  for (const p of await patientsWithActiveVisit(api)) {
    const r = await json<{ attributes: Array<{ display: string; value: string; attributeType: { display: string } }> }>(
      api,
      `${REST}/person/${p.uuid}?v=custom:(attributes:(display,value,attributeType:(display)))`,
    );
    const phone = r.attributes.find((a) => /telephone/i.test(a.attributeType.display))?.value;
    if (phone && /^555-01\d\d$/.test(phone)) {
      return { patient: p, phone };
    }
  }
  throw new Error('no seeded 555-01xx phone: run make seed-workflow');
}

export async function identifierOf(api: APIRequestContext, patientUuid: string): Promise<string> {
  const r = await json<{ identifiers: Array<{ identifier: string; preferred: boolean; voided?: boolean }> }>(
    api,
    `${REST}/patient/${patientUuid}?v=custom:(identifiers:(identifier,preferred,voided))`,
  );
  const ids = r.identifiers.filter((i) => !i.voided);
  return (ids.find((i) => i.preferred) ?? ids[0]).identifier;
}

// ---- cleanup helpers (admin) ----
export const endVisitNow = (api: APIRequestContext, visitUuid: string) => api.post(`${REST}/visit/${visitUuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } });
export const voidEncounter = (api: APIRequestContext, uuid: string) => api.delete(`${REST}/encounter/${uuid}`);
export const cancelAppointment = (api: APIRequestContext, uuid: string) => api.post(`${REST}/appointments/${uuid}/status-change`, { data: { toStatus: 'Cancelled', onDate: new Date().toISOString() } });

/** Newest encounter of a type for a patient created in the last `minutes` (to void what a test saved). */
export async function newestEncounter(api: APIRequestContext, patientUuid: string, encounterType: string): Promise<string | undefined> {
  const r = await json<{ results: Array<{ uuid: string }> }>(api, `${REST}/encounter?patient=${patientUuid}&encounterType=${encounterType}&order=desc&limit=1&v=custom:(uuid)`);
  return r.results[0]?.uuid;
}

export const VITALS_ENCOUNTER_TYPE = '67a71486-1a54-468f-ac3e-7091a9a79584';
export const VISIT_NOTE_ENCOUNTER_TYPE = 'd7151f82-c1f3-4152-a605-2f9ea7414a79';

/**
 * TASK-0028 (H5): a user's saved default location (user property defaultLocation). Tests that sign in through the UI
 * save one; restore it afterwards so later specs see the sign-in location step as before. POST /user replaces the
 * WHOLE property map, so every other property is sent back unchanged (never logged: it holds a messaging key).
 */
export async function userWithProps(api: APIRequestContext, username: string): Promise<{ uuid: string; props: Record<string, string> }> {
  // `username` can be null in the REST rep (admin's login name is its systemId): match on display / systemId too.
  const r = await json<{ results: Array<{ uuid: string; display?: string; systemId?: string; username?: string | null; userProperties?: Record<string, string> }> }>(
    api,
    `${REST}/user?username=${encodeURIComponent(username)}&v=custom:(uuid,display,systemId,username,userProperties)`,
  );
  const u = r.results.find((x) => [x.username, x.systemId, x.display].includes(username)) ?? r.results[0];
  return { uuid: u.uuid, props: u.userProperties ?? {} };
}

export async function setDefaultLocation(api: APIRequestContext, username: string, location: string | null) {
  const { uuid, props } = await userWithProps(api, username);
  const next = { ...props };
  if (location) {
    next.defaultLocation = location;
  } else {
    delete next.defaultLocation;
  }
  const res = await api.post(`${REST}/user/${uuid}`, { data: { userProperties: next } });
  expect(res.ok(), `POST /user/${uuid} -> ${res.status()}`).toBeTruthy();
}
