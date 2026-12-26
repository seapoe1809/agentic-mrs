/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0052 / ADR 0014 phase 2: notes (+ diagnoses), problem add, stop order, lab critical notice, ward "Admit now",
 * look-before-resend (immunization, queue transition, appointment, attachment), the 401 read-back (security review
 * 2026-12-16b), the assistant card uuid and the Discard prompt. A fake server keeps records by uuid and answers like
 * the dev stack did live (same-uuid create = duplicate-key 500). "Lost reply" = the server commits, the phone sees a
 * network error. Synthetic data only.
 */
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';
import { ClientUuidError, UUID_V4, saveOnce } from './utils/client-uuid';
import { showToast } from './kit/overlays.component';
import { NoteComposeScreen } from './screens/notes.component';
import DiagnosesSheet from './patient-summary/diagnoses-sheet.component';
import { addConditions } from './resources/conditions.resource';
import { discontinueOrderOnce } from './resources/orders.resource';
import { recordCriticalNotification, type LabRequest } from './resources/lab-worklist.resource';
import { requestAdmission } from './resources/ward.resource';
import { buildImmunizationPayload, findSavedImmunization, immunizationKey } from './resources/immunizations.resource';
import { findTransitioned } from './resources/queue.resource';
import { findBookedAppointment } from './resources/appointments.resource';
import { findSavedAttachment } from './resources/attachments.resource';
import { useLookBeforeResend } from './hooks/useClientUuid';
import { verifyEncounter } from './resources/verify.resource';
import ReauthSheet from './components/reauth-sheet.component';
import { cardClientUuid } from './assistant/executors';
import { offerCardUuid, takeCardUuid } from './assistant/card-uuid';
import type { AssistAction } from './assistant/contract';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const revalidateSpy = jest.fn(async () => undefined);
jest.mock('./resources/revalidate', () => ({ ...jest.requireActual('./resources/revalidate'), useRevalidatePatient: () => revalidateSpy }));

const P = '00000000-0000-4000-8000-0000000000c1';
const fetchMock = openmrsFetch as jest.Mock;
const toast = showToast as jest.Mock;

type Mode = 'ok' | 'lose-reply' | 'drop';
interface Rec {
  uuid: string;
  patient?: string;
  url: string;
  body: Record<string, unknown>;
}
const CREATE = /\/(encounter|visit|condition|obs|programenrollment|relationship|person)$/;
const net = () => Promise.reject(new TypeError('Failed to fetch'));

/** The fake server: records by uuid, queues of POST / read behaviours, every create POST logged. */
function fakeServer(gets: (url: string, init?: { method?: string; body?: unknown }) => unknown = () => undefined) {
  const records = new Map<string, Rec>();
  const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
  const postModes: Array<Mode> = [];
  const readModes: Array<'ok' | 'network' | 401 | 500> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET';
    const path = url.split('?')[0];
    if (method === 'POST' && CREATE.test(path)) {
      const body = (init?.body ?? {}) as Record<string, unknown>;
      posts.push({ url: path, body });
      const uuid = body.uuid as string | undefined;
      if (uuid && records.has(uuid)) {
        return Promise.reject({
          response: { status: 500 },
          responseBody: { error: { message: `Duplicate entry '${uuid}' for key 'uuid'`, detail: 'java.sql.SQLIntegrityConstraintViolationException\n\tat org.hibernate.X.y(X.java:1)' } },
        });
      }
      const mode = postModes.shift() ?? 'ok';
      if (mode === 'drop') {
        return net();
      }
      const rec: Rec = { uuid: uuid ?? `srv-${records.size + 1}`, patient: (body.patient ?? body.person) as string, url: path, body };
      records.set(rec.uuid, rec);
      return mode === 'lose-reply' ? net() : { data: { uuid: rec.uuid } };
    }
    const read = /\/(?:encounter|visit|condition|obs|programenrollment)\/([0-9a-f-]{36})\?v=custom:\(uuid,voided/.exec(url);
    if (method === 'GET' && read) {
      const m = readModes.shift() ?? 'ok';
      if (m === 'network') {
        return net();
      }
      if (typeof m === 'number') {
        return Promise.reject({ response: { status: m }, responseBody: { error: { message: 'x' } } });
      }
      const rec = records.get(read[1]);
      if (!rec) {
        return Promise.reject({ response: { status: 404 }, responseBody: { error: { message: "Object with given uuid doesn't exist" } } });
      }
      return { data: { uuid: rec.uuid, voided: false, patient: { uuid: rec.patient }, person: { uuid: rec.patient } } };
    }
    const own = gets(url, init);
    if (own !== undefined) {
      return { data: own };
    }
    return { data: { results: [], entry: [] } };
  });
  return { records, posts, postModes, readModes };
}

const config = testConfig();
beforeEach(() => {
  toast.mockClear();
  revalidateSpy.mockClear();
  (useConfig as jest.Mock).mockReturnValue(config);
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'admin', roles: [] },
    sessionLocation: { uuid: 'loc-1', display: 'Test ward' },
    currentProvider: { uuid: 'prov-1' },
  });
  (usePatient as jest.Mock).mockReturnValue({ patient: { id: P, name: [{ given: ['Test'], family: 'Retry' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false });
});

const visitList = (url: string) =>
  url.includes('/visit?patient=') ? { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-16T08:00:00.000+0000' }] } : undefined;
const sameUuidOnEveryPost = (posts: Array<{ body: Record<string, unknown> }>) => {
  const all = posts.map((p) => p.body.uuid);
  expect(all[0]).toMatch(UUID_V4);
  expect(new Set(all).size).toBe(1);
};

describe('TASK-0052 phase 2: visit note', () => {
  it('lost reply + no read-back, Save again: same encounter and obs uuids, ONE note, "reached the server the first time"', async () => {
    const s = fakeServer(visitList);
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    renderInApp(<NoteComposeScreen patientUuid={P} />, `/patient/${P}/notes/new`);
    await userEvent.type(await screen.findByLabelText('Assessment'), 'Test assessment');
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled());
    await save();
    expect(await screen.findByText('The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.')).toBeInTheDocument();
    await save();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    const enc = s.posts.filter((p) => p.url.endsWith('/encounter'));
    expect(enc).toHaveLength(2);
    sameUuidOnEveryPost(enc);
    const obs = enc.map((p) => (p.body.obs as Array<{ uuid: string }>).map((o) => o.uuid));
    expect(obs[0][0]).toMatch(UUID_V4);
    expect(obs[1]).toEqual(obs[0]);
    expect([...s.records.values()].filter((r) => r.url.endsWith('/encounter'))).toHaveLength(1);
    expect(screen.queryByText(/Duplicate entry|SQLIntegrity/)).toBeNull();
  });

  it('a check that answers 500 keeps the uuid (not a conflict): the retry finds the first note', async () => {
    const s = fakeServer(visitList);
    s.postModes.push('lose-reply');
    s.readModes.push(500);
    renderInApp(<NoteComposeScreen patientUuid={P} />, `/patient/${P}/notes/new`);
    await userEvent.type(await screen.findByLabelText('Assessment'), 'Test assessment');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText(/may already be saved/);
    expect(screen.queryByText(/could not confirm this save/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    sameUuidOnEveryPost(s.posts);
    expect(s.records.size).toBe(1);
  });
});

describe('TASK-0052 phase 2: add diagnoses (problem list, summary, note)', () => {
  const useSearch = (() => ({ data: [{ uuid: 'c-mal', display: 'Test-malaria' }], isLoading: false, retry: jest.fn() })) as unknown as React.ComponentProps<
    typeof DiagnosesSheet
  >['useSearch'];

  it('lost reply, Save again: the row keeps its uuid, ONE condition; the sheet closes', async () => {
    const s = fakeServer();
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    const onClose = jest.fn();
    render(<DiagnosesSheet open onClose={onClose} online existingNames={[]} useSearch={useSearch} onSave={(items) => addConditions(P, items)} />);
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Search diagnoses'), 'mal');
    await userEvent.click(await within(dialog).findByRole('radio', { name: 'Test-malaria' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    sameUuidOnEveryPost(s.posts);
    expect(s.posts[0].body).toMatchObject({ patient: P, condition: { coded: 'c-mal' } });
    expect(s.records.size).toBe(1);
  });

  it('TASK-0051 handoff: a picked diagnosis asks before Cancel throws it away; Keep editing keeps it', async () => {
    fakeServer();
    const onClose = jest.fn();
    render(<DiagnosesSheet open onClose={onClose} online existingNames={[]} useSearch={useSearch} onSave={jest.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Add diagnoses' });
    await userEvent.type(within(dialog).getByLabelText('Search diagnoses'), 'mal');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard what you entered?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(within(dialog).getByLabelText('Search diagnoses')).toHaveValue('mal');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Discard what you entered?' })).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-0052 phase 2: resource writes with client uuids', () => {
  const ordersCfg = { ...config.orders, encounterTypeUuid: 'et', encounterRoleUuid: 'er', careSettingUuid: 'cs' };

  it('Stop order: lost reply, the read-back finds the stop: no second POST', async () => {
    const s = fakeServer((url) => (url.includes('/order/o-1') ? { uuid: 'o-1', type: 'drugorder', concept: { uuid: 'c' }, drug: { uuid: 'd' } } : undefined));
    s.postModes.push('lose-reply');
    const renew = jest.fn();
    const ids = { encounterUuid: '11111111-1111-4111-8111-111111111111', orderUuid: '22222222-2222-4222-8222-222222222222', renew };
    const res = await discontinueOrderOnce({ patientUuid: P, visitUuid: 'v-1', providerUuid: 'prov-1', cfg: ordersCfg }, 'o-1', 'side effect', ids);
    expect(res.outcome).toBe('already-saved');
    expect(s.posts).toHaveLength(1);
    expect(s.posts[0].body).toMatchObject({ uuid: ids.encounterUuid, orders: [{ uuid: ids.orderUuid, action: 'DISCONTINUE', previousOrder: 'o-1' }] });
    expect(renew).toHaveBeenCalled();
  });

  it('critical-value notice: never reached the server, Try again with the SAME group and member uuids, one record', async () => {
    const s = fakeServer();
    s.postModes.push('drop');
    const cfg = { groupConcept: 'g', personConcept: 'pc', methodConcept: 'mc', readBackConcept: 'rb', methods: [], status: 'approved' } as never;
    const req = { uuid: 'ord-1', patientUuid: P, encounterUuid: 'enc-1' } as LabRequest;
    const ids = new Map<string, string>();
    const uuidFor = (k: string) => ids.get(k) ?? (ids.set(k, `0000000${ids.size}-0000-4000-8000-00000000000${ids.size}`), ids.get(k)!);
    const input = { person: 'Dr Test', methodUuid: 'm-phone', readBack: true, at: new Date('2026-12-16T10:00:00Z') };
    const first = await (recordCriticalNotification(req, cfg, input, uuidFor) as Promise<unknown>).catch((e) => e);
    expect(first).toBeInstanceOf(ClientUuidError);
    expect((first as ClientUuidError).kind).toBe('not-saved');
    await recordCriticalNotification(req, cfg, input, uuidFor);
    expect(s.posts).toHaveLength(2);
    expect(s.posts[1].body).toEqual(s.posts[0].body);
    expect((s.posts[0].body.groupMembers as Array<{ uuid: string }>).every((m) => typeof m.uuid === 'string')).toBe(true);
    expect(s.records.size).toBe(1);
  });

  it('ward "Admit now": the request reply is lost; the retry finds the request by uuid and admits ONCE', async () => {
    const s = fakeServer();
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    const c = { admissionRequestType: 'art', admissionType: 'at', dispositionSet: 'ds', dispositionConcept: 'dc', admissionLocationConcept: 'alc', admitDisposition: 'ad' } as never;
    const ids = new Map<string, string>();
    const uuidFor = (k: string) => ids.get(k) ?? (ids.set(k, k === 'request' ? '33333333-3333-4333-8333-333333333333' : '44444444-4444-4444-8444-444444444444'), ids.get(k)!);
    const p = { patientUuid: P, visitUuid: 'v-1' };
    await expect(requestAdmission(p, 'ward-1', 'loc-1', c, {}, true, uuidFor)).rejects.toBeInstanceOf(ClientUuidError);
    await expect(requestAdmission(p, 'ward-1', 'loc-1', c, {}, true, uuidFor)).resolves.toBe('saved');
    expect(s.posts.map((x) => x.body.uuid)).toEqual([ids.get('request'), ids.get('request'), ids.get('admit')]);
    expect(s.records.size).toBe(2);
  });

  it('security review 2026-12-16b: a read-back 401 asks for a sign-in in place and keeps the uuid; the retry after it saves once', async () => {
    const s = fakeServer();
    s.postModes.push('lose-reply');
    s.readModes.push(401);
    render(<ReauthSheet />);
    const uuid = '55555555-5555-4555-8555-555555555555';
    const save = () => saveOnce({ uuid, post: () => openmrsFetch('/ws/rest/v1/encounter', { method: 'POST', body: { uuid, patient: P } }), verify: verifyEncounter, sameRecord: (r) => r.patient?.uuid === P });
    let err: unknown;
    await act(async () => {
      err = await save().catch((e) => e);
    });
    expect(err).toMatchObject({ kind: 'not-saved', signIn: true });
    expect(await screen.findByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
    await expect(save()).resolves.toMatchObject({ outcome: 'already-saved' });
    sameUuidOnEveryPost(s.posts);
    expect(s.records.size).toBe(1);
  });
});

describe('TASK-0052 phase 2: look before resend (no client id possible)', () => {
  it('immunization: lost reply, the look cannot run; the next tap LOOKS FIRST, finds the dose, and does not post again', async () => {
    const posted: Array<unknown> = [];
    let lookFails = true;
    let saved: Record<string, unknown> | undefined;
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
      if (init?.method === 'POST' && url.endsWith('/Immunization')) {
        posted.push(init.body);
        saved = { id: 'imm-1', status: 'completed', vaccineCode: init.body!.vaccineCode, occurrenceDateTime: `${init.body!.occurrenceDateTime}T00:00:00+00:00`, meta: { lastUpdated: new Date().toISOString() } };
        return net();
      }
      if (url.includes('/Immunization?patient=')) {
        if (lookFails) {
          lookFails = false;
          return net();
        }
        return { data: { entry: saved ? [{ resource: saved }] : [] } };
      }
      return { data: {} };
    });
    const body = buildImmunizationPayload({ patientUuid: P, visitUuid: 'v-1', providerUuid: 'prov-1', draft: { vaccine: { uuid: 'vac-1', display: 'Test-BCG' }, date: '2026-12-16' } });
    const { result } = renderHook(() => useLookBeforeResend());
    const run = () => result.current.run({ post: () => openmrsFetch('/ws/fhir2/R4/Immunization', { method: 'POST', body }), lookup: (since) => findSavedImmunization(body, since) }, immunizationKey(body));
    await expect(run()).rejects.toMatchObject({ kind: 'not-saved', unchecked: true });
    await expect(run()).resolves.toMatchObject({ outcome: 'already-saved', record: { id: 'imm-1' } });
    expect(posted).toHaveLength(1);
  });

  it('queue Call in / Send to: a new entry in the target queue + status, started now, counts as done; the moved entry does not', async () => {
    const now = Date.now();
    fakeServer((url) =>
      url.includes('/queue-entry?isEnded=false&patient=')
        ? {
            results: [
              { uuid: 'old', startedAt: new Date(now - 3600_000).toISOString(), status: { uuid: 'st-in' }, queue: { uuid: 'q-2' } },
              { uuid: 'new', startedAt: new Date(now).toISOString(), status: { uuid: 'st-in' }, queue: { uuid: 'q-2' } },
            ],
          }
        : undefined,
    );
    await expect(findTransitioned(P, 'new', { statusUuid: 'st-in', queueUuid: 'q-2' }, now)).resolves.toBeUndefined();
    await expect(findTransitioned(P, 'from', { statusUuid: 'st-in', queueUuid: 'q-2' }, now)).resolves.toEqual({ uuid: 'new' });
    await expect(findTransitioned(P, 'from', { statusUuid: 'st-wait', queueUuid: 'q-2' }, now)).resolves.toBeUndefined();
  });

  it('appointment: same service and start, not Cancelled = booked; attachment: same caption + file, within 2 minutes', async () => {
    const start = new Date('2026-12-20T09:30:00Z');
    const now = Date.now();
    fakeServer((url, init) => {
      if (url.includes('/appointments/search') && init?.method === 'POST') {
        return [
          { uuid: 'a-x', startDateTime: start.getTime(), status: 'Cancelled', service: { uuid: 's-1' } },
          { uuid: 'a-1', startDateTime: start.getTime(), status: 'Scheduled', service: { uuid: 's-1' } },
        ];
      }
      if (url.includes('/attachment?patient=')) {
        return { results: [{ uuid: 'f-1', comment: 'Lab result: CBC', filename: 'scan.jpg', dateTime: new Date(now).toISOString() }] };
      }
      return undefined;
    });
    const book = { patientUuid: P, serviceUuid: 's-1', start, durationMins: 15, locationUuid: 'loc-1' };
    await expect(findBookedAppointment(book)).resolves.toEqual({ uuid: 'a-1' });
    await expect(findBookedAppointment({ ...book, serviceUuid: 's-2' })).resolves.toBeUndefined();
    const file = Object.assign(new Blob(['x'], { type: 'image/jpeg' }), { name: 'scan.jpg' });
    await expect(findSavedAttachment({ patientUuid: P, file, caption: 'Lab result: CBC' }, now)).resolves.toEqual({ uuid: 'f-1' });
    await expect(findSavedAttachment({ patientUuid: P, file, caption: 'Lab result: CBC' }, now - 10 * 60_000)).resolves.toBeUndefined();
  });
});

describe('TASK-0052 phase 2: assistant card uuid', () => {
  it('minted once per card, kept on that card; handed to the form it opens, taken once', () => {
    const card = { tool: 'record_vitals', confirm: 'review', args: { values: {} } } as unknown as AssistAction;
    const other = { ...card } as AssistAction;
    const u = cardClientUuid(card);
    expect(u).toMatch(UUID_V4);
    expect(cardClientUuid(card)).toBe(u);
    expect(cardClientUuid(other)).not.toBe(u);
    offerCardUuid(`/patient/${P}/vitals?x=1`, u);
    expect(takeCardUuid(`/patient/${P}/vitals`)).toBe(u);
    expect(takeCardUuid(`/patient/${P}/vitals`)).toBeUndefined();
  });
});
