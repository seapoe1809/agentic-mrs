/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0072 (cycle 6): internal consults on the phone, against the TASK-0072 REST contract (episodes module 1.6.1,
// mocked here: the live server runs 1.5.x, where every /consult call is a 404). Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';
import { showToast } from './kit/overlays.component';
import { BUTTON_IDS } from './shell/buttons';
import { BUTTON_PRIVILEGES, READ_PRIVILEGES } from './shell/button-privileges';
import { consultUrgencyOptions, useConsultFeature } from './components/consult.component';
import { ConsultNewsAlert, ConsultTiles, ConsultsForMeSection, PatientConsultsSection, mineOrder } from './screens/consult-lists.component';
import { ConsultScreen, ConsultView } from './screens/consult.component';
import ConsultRequestScreen, { ConsultRequestView } from './chart/consult-new.component';
import { NoteComposeScreen } from './screens/notes.component';
import { routeTitle } from './shell/screen-frame.component';
import { chartParents } from './hooks/useLeaveGuard';
import {
  type ConsultItem,
  type RawConsult,
  assigneeUrl,
  byUrgency,
  consultNews,
  forgetAllUnlinkedAnswers,
  forgetConsultMissing,
  mapConsult,
  requestPayload,
  requesterUrl,
  servicesUrl,
  unlinkedAnswer,
} from './resources/consult.resource';
import { UUID_V4 } from './utils/client-uuid';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;
const toast = showToast as jest.Mock;

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
const files = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');

const REQ = 'AgenticMRS: Request Consults';
const RESP = 'AgenticMRS: Respond To Consults';
const NOTE = ['Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations'];
const P = '00000000-0000-4000-8000-0000000000e1';
const C = '00000000-0000-4000-8000-0000000000c7';
const BASE = '/ws/rest/v1/agenticmrs/consult';
// a served `consult` config as kb-sync writes it (knowledgebase/clinical/consult-services.json)
const CONSULT_CFG = {
  status: 'draft',
  urgencies: [
    { id: 'ROUTINE', label: 'Routine' },
    { id: 'URGENT', label: 'Urgent (today)' },
    { id: 'EMERGENCY', label: 'Emergency (now)' },
  ],
  defaultUrgency: 'ROUTINE',
};
const config = { ...testConfig(), consult: CONSULT_CFG };

const net = () => Promise.reject(new TypeError('Failed to fetch'));
const status = (s: number, message?: string) => Promise.reject({ response: { status: s }, responseBody: message ? { error: { message, code: 'agenticmrs.error' } } : undefined });
const page = (results: Array<unknown>) => ({ results, totalCount: results.length, startIndex: 0, limit: 50 });
const SERVICES = {
  results: [
    { uuid: 'a9e1c072-0000-4000-8000-000000000011', display: 'General medicine', member: false },
    { uuid: 'a9e1c072-0000-4000-8000-00000000001b', display: 'Clinical pharmacy', member: true },
  ],
  configured: true,
};

const rep = (over: Partial<RawConsult> = {}): RawConsult => ({
  uuid: C,
  status: 'REQUESTED',
  urgency: 'URGENT',
  patient: { uuid: P, display: 'Zzsc Example' },
  visit: { uuid: 'v-1' },
  requester: { uuid: 'u-doc', display: 'ada', provider: { uuid: 'prov-doc', display: 'Ada Okafor' } },
  service: { uuid: 'a9e1c072-0000-4000-8000-00000000001b', display: 'Clinical pharmacy' },
  consultant: null,
  assignee: null,
  question: 'Interaction check with warfarin?',
  context: 'INR 3.1 yesterday',
  dateRequested: '2026-12-19T10:15:00.000+0000',
  allowedActions: ['accept', 'decline', 'answer'],
  events: [{ action: 'REQUESTED', user: { uuid: 'u-doc', display: 'ada' }, provider: { uuid: 'prov-doc', display: 'Ada Okafor' }, date: '2026-12-19T10:15:00.000+0000', detail: null }],
  ...over,
});

const signIn = (privileges?: Array<string>, uuid = 'u-pharm', provider = 'prov-pharm') =>
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid, display: 'test user', roles: [], ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}) },
    sessionLocation: { uuid: 'loc-1', display: 'Test ward' },
    currentProvider: { uuid: provider },
  });

const PATIENT_RAW = { resourceType: 'Patient', id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-1', use: 'official' }] };
type Handler = (url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }) => unknown;
function serve(routes: Handler) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body });
    const r = routes(url, init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    // BUG-0320: the consult / cosign screens read the patient themselves (FHIR Patient/<uuid>), not via usePatient
    if (url === `/ws/fhir2/R4/Patient/${P}`) {
      return { data: PATIENT_RAW };
    }
    return { data: { results: [], entry: [] } };
  });
  return calls;
}
const fresh = (ui: React.ReactElement, route = '/tasks') => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>, route);
const posts = (calls: Array<{ url: string; method: string; body?: unknown }>, re: RegExp) => calls.filter((c) => c.method === 'POST' && re.test(c.url));

beforeEach(() => {
  toast.mockClear();
  forgetConsultMissing();
  forgetAllUnlinkedAnswers();
  configMock.mockReturnValue(config);
  (usePatient as jest.Mock).mockReturnValue({ patient: { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0072 config: two switches, privileges, persona files', () => {
  it('in BUTTON_IDS; gated switches in buttons.json (default 0, privileges = the map); gone from proposed', () => {
    for (const id of ['consult.request', 'consult.respond']) {
      expect(BUTTON_IDS).toContain(id);
      const sw = buttons.buttons.find((b: { id: string }) => b.id === id);
      expect(sw).toMatchObject({ gated: true, default: 0 });
      expect(sw.privileges).toEqual(BUTTON_PRIVILEGES[id as never]);
      for (const src of sw.sources) {
        expect([src, fs.existsSync(path.join(__dirname, src))]).toEqual([src, true]);
      }
    }
    expect(BUTTON_PRIVILEGES['consult.request']).toEqual([[REQ]]);
    expect(BUTTON_PRIVILEGES['consult.respond']).toEqual([[RESP, ...NOTE]]);
    expect(READ_PRIVILEGES['consults.read']).toEqual([[REQ], [RESP]]);
    const proposed = readJson('proposed-buttons.json');
    expect(proposed.buttons.map((b: { id: string }) => b.id)).not.toEqual(expect.arrayContaining(['consult.request', 'consult.respond'])); // TASK-0073/0074 built the rest
    expect(proposed.proposed_privileges).not.toEqual(expect.arrayContaining([REQ]));
    expect(proposed.proposed_privileges).not.toEqual(expect.arrayContaining([RESP]));
  });

  it('PERSONAS.md §9: request doctor / mid-level / admin; respond doctor / mid-level / pharmacist / admin; nobody else', () => {
    const row = (p: { show: Record<string, number>; proposed_show: Record<string, number> }) => {
      expect(p.proposed_show['consult.request']).toBeUndefined();
      expect(p.proposed_show['consult.respond']).toBeUndefined();
      return [p.show['consult.request'], p.show['consult.respond']];
    };
    expect(Object.fromEntries(files.map((p) => [p.id, row(p)]))).toEqual({
      doctor: [1, 1], nurse: [0, 0], midlevel: [1, 1], pharmacist: [0, 1], lab_tech: [0, 0], clerk: [0, 0], admin: [1, 1],
    });
  });

  it('urgency choices: ids from the server enum, labels from the served knowledgebase config; plain words without it', () => {
    expect(consultUrgencyOptions(CONSULT_CFG)).toEqual({
      options: [
        { key: 'ROUTINE', label: 'Routine' },
        { key: 'URGENT', label: 'Urgent (today)' },
        { key: 'EMERGENCY', label: 'Emergency (now)' },
      ],
      defaultUrgency: 'ROUTINE',
    });
    expect(consultUrgencyOptions(undefined).options.map((o) => o.label)).toEqual(['Routine', 'Urgent', 'Emergency']);
    expect(consultUrgencyOptions({ urgencies: [{ id: 'STAT', label: 'x' }], defaultUrgency: 'STAT' }).defaultUrgency).toBe('ROUTINE');
  });

  it('routes: titles and the cold-start back stack for the request form', () => {
    const t = (_k: string, d: string) => d;
    expect(routeTitle(`/patient/${P}/consults`, t)).toBe('Consults');
    expect(routeTitle(`/patient/${P}/consults/new`, t)).toBe('Request a consult');
    expect(routeTitle('/consults', t)).toBe('Consults for me');
    expect(routeTitle('/consults/mine', t)).toBe('My consult requests');
    expect(chartParents(`/patient/${P}/consults/new`)).toEqual(['/patients', `/patient/${P}/summary`, `/patient/${P}/consults`]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0072 contract mapping', () => {
  it('a service consult: target, urgency, allowed actions; unknown action words dropped', () => {
    const c = mapConsult(rep({ allowedActions: ['accept', 'ANSWER', 'sign'] }));
    expect(c).toMatchObject({ kind: 'service', targetName: 'Clinical pharmacy', urgency: 'URGENT', patientName: 'Zzsc Example', requesterName: 'Ada Okafor', allowedActions: ['accept', 'answer'] });
  });

  it('1.6.0 responseEncounter string and 1.6.1 {uuid, creator}: the uuid either way, the creator named', () => {
    expect(mapConsult(rep({ status: 'CLOSED', responseEncounter: 'enc-1' })).responseEncounter).toBe('enc-1');
    const c = mapConsult(
      rep({ status: 'CLOSED', responseEncounter: { uuid: 'enc-2', creator: { uuid: 'u-pharm', display: 'pia', provider: { uuid: 'prov-pharm', display: 'Pia Okoro - Pharmacist' } } } }),
    );
    expect([c.responseEncounter, c.noteWriterName]).toEqual(['enc-2', 'Pia Okoro']);
  });

  it('Consults for me: emergency, then urgent, then routine; oldest first inside each', () => {
    const rows = [
      mapConsult(rep({ uuid: 'r1', urgency: 'ROUTINE', dateRequested: '2026-12-19T08:00:00.000+0000' })),
      mapConsult(rep({ uuid: 'u2', urgency: 'URGENT', dateRequested: '2026-12-19T09:00:00.000+0000' })),
      mapConsult(rep({ uuid: 'e1', urgency: 'EMERGENCY', dateRequested: '2026-12-19T11:00:00.000+0000' })),
      mapConsult(rep({ uuid: 'u1', urgency: 'URGENT', dateRequested: '2026-12-19T07:00:00.000+0000' })),
    ];
    expect(byUrgency(rows).map((r) => r.uuid)).toEqual(['e1', 'u1', 'u2', 'r1']);
  });

  it('the requester news: answered (any time), answered-and-closed or declined in the last 72 h; open ones after', () => {
    const now = new Date('2026-12-20T12:00:00.000Z');
    const rows = [
      mapConsult(rep({ uuid: 'open', status: 'REQUESTED' })),
      mapConsult(rep({ uuid: 'ans', status: 'ANSWERED', dateAnswered: '2026-12-01T10:00:00.000+0000' })),
      mapConsult(rep({ uuid: 'closed-new', status: 'CLOSED', dateAnswered: '2026-12-20T09:00:00.000+0000', dateClosed: '2026-12-20T09:00:00.000+0000' })),
      mapConsult(rep({ uuid: 'closed-old', status: 'CLOSED', dateAnswered: '2026-12-10T09:00:00.000+0000', dateClosed: '2026-12-10T09:00:00.000+0000' })),
      mapConsult(rep({ uuid: 'dec', status: 'DECLINED', dateClosed: '2026-12-19T09:00:00.000+0000', declineReason: 'Not my area' })),
      mapConsult(rep({ uuid: 'wd', status: 'WITHDRAWN', dateClosed: '2026-12-20T09:00:00.000+0000' })),
    ];
    expect(consultNews(rows, now).map((r) => r.uuid)).toEqual(['closed-new', 'dec', 'ans']);
    expect(mineOrder(rows, now).map((r) => r.uuid)).toEqual(['closed-new', 'dec', 'ans', 'open']);
  });

  it('request body: uuid strings only, exactly one target, empty optional fields left out, text trimmed and capped', () => {
    const b = requestPayload({ uuid: 'u', patient: P, service: 's-1', question: '  Q?  ', urgency: 'URGENT', context: '  ', visit: undefined });
    expect(b).toEqual({ uuid: 'u', patient: P, service: 's-1', question: 'Q?', urgency: 'URGENT' });
    expect(Object.values(b).every((v) => typeof v === 'string')).toBe(true);
    const c = requestPayload({ uuid: 'u', patient: P, consultant: 'prov-x', question: 'x'.repeat(3000), urgency: 'ROUTINE', visit: 'v-1', context: 'ctx' });
    expect(c).toMatchObject({ consultant: 'prov-x', visit: 'v-1', context: 'ctx' });
    expect(c.question).toHaveLength(2048);
    expect('service' in c).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0072 useConsultFeature: hidden on a 404 or a missing privilege', () => {
  const hook = () =>
    renderHook(() => useConsultFeature(), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig> });

  it('no consult privilege, or an unknown privilege list: nothing is asked, nothing shown', async () => {
    const calls = serve(() => undefined);
    signIn(['Get Patients']);
    const a = hook();
    signIn(undefined);
    const b = hook();
    await act(async () => undefined);
    expect([a.result.current.on, b.result.current.on]).toEqual([false, false]);
    expect(calls).toEqual([]);
  });

  it('module older than 1.6 (404): hidden, and the probe is not sent again this tab session', async () => {
    signIn([REQ, RESP, ...NOTE]);
    const calls = serve((url) => (url.includes('/consult') ? status(404) : undefined));
    const a = hook();
    await waitFor(() => expect(a.result.current.availability).toBe('missing'));
    expect(a.result.current.on).toBe(false);
    const b = hook();
    await act(async () => undefined);
    expect(b.result.current.availability).toBe('missing');
    expect(calls.map((c) => c.url)).toEqual([servicesUrl(undefined)]);
  });

  it('module there: both sides on, then the two lists (consultant inbox, my requests)', async () => {
    signIn([REQ, RESP, ...NOTE]);
    const calls = serve((url) => (url === servicesUrl(undefined) ? SERVICES : url.includes('/consult?') ? page([]) : undefined));
    const a = hook();
    await waitFor(() => expect([a.result.current.canRequest, a.result.current.canRespond]).toEqual([true, true]));
    await waitFor(() => expect(calls.map((c) => c.url).sort()).toEqual([assigneeUrl(undefined), requesterUrl(undefined), servicesUrl(undefined)].sort()));
  });

  it('the pharmacist (respond only): no "my requests" read', async () => {
    signIn([RESP, ...NOTE]);
    const calls = serve((url) => (url === servicesUrl(undefined) ? SERVICES : url.includes('/consult?') ? page([]) : undefined));
    const a = hook();
    await waitFor(() => expect(a.result.current.canRespond).toBe(true));
    await waitFor(() => expect(calls.map((c) => c.url)).toContain(assigneeUrl(undefined)));
    expect(a.result.current.canRequest).toBe(false);
    expect(calls.map((c) => c.url)).not.toContain(requesterUrl(undefined));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0072 Today / Tasks / summary', () => {
  it('Tasks "Consults for me": emergency first, urgency badges; the tile counts emergency and urgent', async () => {
    signIn([RESP, ...NOTE]);
    serve((url) =>
      url === servicesUrl(undefined)
        ? SERVICES
        : url.startsWith(assigneeUrl(undefined))
          ? page([rep({ uuid: 'a', urgency: 'ROUTINE', question: 'Routine one' }), rep({ uuid: 'b', urgency: 'EMERGENCY', question: 'Emergency one' })])
          : undefined,
    );
    function Harness() {
      const f = useConsultFeature();
      return (
        <>
          <ConsultTiles feature={f} />
          <ConsultsForMeSection feature={f} />
        </>
      );
    }
    fresh(<Harness />);
    const list = await screen.findByRole('list', { name: 'Consults for me' });
    const rows = within(list).getAllByRole('button');
    expect(rows[0]).toHaveAccessibleName(expect.stringContaining('Emergency one'));
    expect(rows[1]).toHaveAccessibleName(expect.stringContaining('Routine one'));
    expect(screen.getByText('1 emergency')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /2 consults waiting for you, 1 emergency, 0 urgent/ })).toBeInTheDocument();
  });

  it('the requester: an answered consult is the notification at the top of Tasks', async () => {
    signIn([REQ]);
    const now = new Date();
    serve((url) =>
      url === servicesUrl(undefined)
        ? SERVICES
        : url.startsWith(requesterUrl(undefined))
          ? page([rep({ status: 'CLOSED', dateAnswered: now.toISOString(), dateClosed: now.toISOString(), allowedActions: [] })])
          : undefined,
    );
    function Harness() {
      return <ConsultNewsAlert feature={useConsultFeature()} />;
    }
    fresh(<Harness />);
    expect(await screen.findByText('Clinical pharmacy answered your consult for Zzsc Example.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Read the answer' })).toBeInTheDocument();
  });

  it('chart summary section: nothing on a 404; rows + Request when there', async () => {
    signIn([REQ]);
    serve((url) => (url.includes('/consult') ? status(404) : undefined));
    function Harness() {
      return <PatientConsultsSection patientUuid={P} feature={useConsultFeature({ lists: false })} />;
    }
    const a = fresh(<Harness />, `/patient/${P}/summary`);
    await act(async () => undefined);
    expect(screen.queryByRole('heading', { name: /Consults/ })).toBeNull();
    a.unmount();
    forgetConsultMissing();
    serve((url) => (url === servicesUrl(undefined) ? SERVICES : url.includes(`?patient=${P}`) ? page([rep()]) : undefined));
    fresh(<Harness />, `/patient/${P}/summary`);
    expect(await screen.findByRole('heading', { name: /Consults/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /To Clinical pharmacy/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0072 Request a consult', () => {
  const visitList = (url: string) =>
    url.includes('/visit?patient=') ? { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00.000+0000' }] } : undefined;

  it('service + question + urgency: ONE POST with a real UUID, uuid strings only; toast; back to the chart Consults', async () => {
    signIn([REQ], 'u-doc', 'prov-doc');
    const calls = serve((url, init) => {
      if (url === servicesUrl(undefined)) {
        return SERVICES;
      }
      if (init?.method === 'POST' && url === BASE) {
        return rep({ uuid: (init.body as { uuid: string }).uuid });
      }
      return visitList(url);
    });
    fresh(
      <Routes>
        <Route path="/patient/:p/consults/new" element={<ConsultRequestScreen patientUuid={P} />} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>,
      `/patient/${P}/consults/new`,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Clinical pharmacy' }));
    await userEvent.type(screen.getByLabelText('Question (required)'), 'Interaction check with warfarin?');
    await userEvent.click(screen.getByRole('button', { name: 'Urgent (today)' }));
    await waitFor(() => expect(screen.getByText(/Linked to the current visit/)).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Send consult request' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Consult request sent to Clinical pharmacy.'));
    const sent = posts(calls, /\/consult$/);
    expect(sent).toHaveLength(1);
    const body = sent[0].body as Record<string, unknown>;
    expect(body.uuid).toMatch(UUID_V4);
    // 1.6.1: the client uuid must be a real UUID (8-4-4-4-12 hex), else 400
    expect(body.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(body).toEqual({ uuid: body.uuid, patient: P, visit: 'v-1', service: 'a9e1c072-0000-4000-8000-00000000001b', question: 'Interaction check with warfarin?', urgency: 'URGENT' });
    expect(Object.values(body).every((v) => typeof v === 'string')).toBe(true);
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
  });

  it('nothing chosen / no question: says what is missing, sends nothing', async () => {
    signIn([REQ], 'u-doc', 'prov-doc');
    const calls = serve((url) => (url === servicesUrl(undefined) ? SERVICES : undefined));
    fresh(<ConsultRequestScreen patientUuid={P} />, `/patient/${P}/consults/new`);
    await screen.findByRole('button', { name: 'Clinical pharmacy' });
    await userEvent.click(screen.getByRole('button', { name: 'Send consult request' }));
    expect(screen.getByText('Choose a service.')).toBeInTheDocument();
    expect(screen.getByText('Write the question you want answered (at least 3 letters).')).toBeInTheDocument();
    expect(posts(calls, /\/consult$/)).toEqual([]);
  });

  it('a colleague: type-ahead on /consult/consultants (2+ letters); a 400 shows the server words as is', async () => {
    signIn([REQ], 'u-doc', 'prov-doc');
    const OLA = { uuid: 'prov-ola', display: 'Ola Okoro', familyName: 'Okoro', givenName: 'Ola', person: { uuid: 'pe-2', display: 'Ola Okoro' }, identifier: 'DOC-2', label: 'Doctor' };
    const calls = serve((url, init) => {
      if (url === servicesUrl(undefined)) {
        return SERVICES;
      }
      if (url.startsWith(`${BASE}/consultants?q=Ok`)) {
        return { results: [OLA] };
      }
      if (init?.method === 'POST' && url === BASE) {
        return status(400, 'the chosen colleague cannot answer consults (needs AgenticMRS: Respond To Consults)');
      }
      return undefined;
    });
    fresh(<ConsultRequestScreen patientUuid={P} />, `/patient/${P}/consults/new`);
    await userEvent.click(await screen.findByRole('radio', { name: 'A colleague' }));
    await userEvent.type(screen.getByRole('combobox', { name: 'Colleague' }), 'Ok');
    await userEvent.click(await screen.findByRole('option', { name: /Ola/ }));
    expect(screen.getByTestId('consultant-chosen')).toHaveTextContent('Ola Okoro');
    await userEvent.type(screen.getByLabelText('Question (required)'), 'Please review the ECG');
    await userEvent.click(screen.getByRole('button', { name: 'Send consult request' }));
    expect(await screen.findByText('Not sent. The server said: the chosen colleague cannot answer consults (needs AgenticMRS: Respond To Consults)')).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith(`${BASE}/consultants?q=Ok&limit=20`))).toBe(true);
    expect((posts(calls, /\/consult$/)[0].body as Record<string, unknown>).consultant).toBe('prov-ola');
  });

  it('lost reply: read back by uuid; the retry re-sends the SAME uuid and finds the first request (no duplicate)', async () => {
    signIn([REQ], 'u-doc', 'prov-doc');
    let stored: string | undefined;
    let lose = true;
    const calls = serve((url, init) => {
      if (url === servicesUrl(undefined)) {
        return SERVICES;
      }
      if (init?.method === 'POST' && url === BASE) {
        stored = stored ?? (init.body as { uuid: string }).uuid;
        if (lose) {
          lose = false;
          return net();
        }
        return rep({ uuid: stored });
      }
      if (url.startsWith(`${BASE}/`) && !url.includes('services')) {
        return net(); // the read-back cannot decide: same uuid kept
      }
      return undefined;
    });
    fresh(<ConsultRequestScreen patientUuid={P} />, `/patient/${P}/consults/new`);
    await userEvent.click(await screen.findByRole('button', { name: 'General medicine' }));
    await userEvent.type(screen.getByLabelText('Question (required)'), 'Chest pain review');
    await userEvent.click(screen.getByRole('button', { name: 'Send consult request' }));
    expect(await screen.findByText(/may already be saved/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Send consult request' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const sent = posts(calls, /\/consult$/).map((c) => (c.body as { uuid: string }).uuid);
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(1);
  });

  it('no services configured: says so and offers a colleague by name', async () => {
    fresh(
      <ConsultRequestView
          patientUuid={P}
          services={{ availability: 'available', data: { services: [], configured: false }, retry: jest.fn() }}
          visit={tracked({ data: null })}
          online
          onSend={jest.fn()}
          onDone={jest.fn()}
        />,
      `/patient/${P}/consults/new`,
    );
    expect(screen.getByRole('combobox', { name: 'Colleague' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0072 one consult: allowedActions only, right patient first', () => {
  const base = {
    online: true,
    onAccept: jest.fn(async () => undefined),
    onDecline: jest.fn(async () => undefined),
    onWriteAnswer: jest.fn(),
    onClose: jest.fn(async () => undefined),
    onWithdraw: jest.fn(async () => undefined),
    onOpenNotes: jest.fn(),
    onDone: jest.fn(),
  };
  const patient = { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01' };
  const view = (row: ConsultItem, extra: Partial<React.ComponentProps<typeof ConsultView>> = {}) =>
    renderInApp(<ConsultView {...base} item={tracked({ data: row })} patient={patient as never} {...extra} />, `/consult/${C}`);

  it('consultant: Accept + Write answer docked, Decline… in the body; the question and context shown', async () => {
    view(mapConsult(rep()));
    expect(screen.getByTestId('consult-question')).toHaveTextContent('Interaction check with warfarin?');
    expect(screen.getByTestId('consult-context')).toHaveTextContent('INR 3.1 yesterday');
    expect(screen.getByText('Urgent (today)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Write answer' }));
    expect(base.onWriteAnswer).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(base.onAccept).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Withdraw' })).toBeNull();
  });

  it('BUG-0280: every action off until the patient banner shows the name; a failed Patient read says so', () => {
    const a = view(mapConsult(rep()), { patient: undefined, patientLoading: true });
    expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Write answer' })).toBeDisabled();
    expect(screen.getByText("Loading the patient's name and ID…")).toBeInTheDocument();
    a.unmount();
    view(mapConsult(rep()), { patient: undefined, patientError: new Error('x') });
    expect(screen.getByText("The patient's name and ID didn't load. Try again before you act on this consult.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeDisabled();
  });

  it('Decline needs a reason; a 400 (e.g. voided patient, 1.6.1) shows the server words as is', async () => {
    const onDecline = jest.fn(async () => {
      throw { response: { status: 400 }, responseBody: { error: { message: 'the patient of this consult is voided' } } };
    });
    view(mapConsult(rep()), { onDecline });
    await userEvent.click(screen.getByRole('button', { name: 'Decline…' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Decline' }));
    expect(within(dialog).getByText('Write why you are declining (at least 3 letters).')).toBeInTheDocument();
    expect(onDecline).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText('Reason (required)'), 'Not my area');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Decline' }));
    expect(await within(dialog).findByText('Not done. The server said: the patient of this consult is voided')).toBeInTheDocument();
    expect(onDecline).toHaveBeenCalledWith(expect.anything(), 'Not my area');
  });

  it('requester: open = Withdraw only; answered = the note link + Close; no responder buttons', async () => {
    const a = view(mapConsult(rep({ allowedActions: ['withdraw'] })));
    expect(screen.getByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline…' })).toBeNull();
    a.unmount();
    view(
      mapConsult(
        rep({ status: 'ANSWERED', dateAnswered: '2026-12-19T12:00:00.000+0000', allowedActions: ['close'], responseEncounter: { uuid: 'enc-1', creator: { uuid: 'u-pharm', display: 'pia', provider: { uuid: 'p', display: 'Pia Okoro' } } } }),
      ),
    );
    expect(screen.getByText(/Answered by Pia Okoro/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Read the consult note' }));
    expect(base.onOpenNotes).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Close consult' }));
    await waitFor(() => expect(base.onClose).toHaveBeenCalled());
  });

  it('a declined consult: who and the reason', () => {
    view(mapConsult(rep({ status: 'DECLINED', allowedActions: [], declineReason: 'Please ask cardiology', closedBy: { uuid: 'u-p', display: 'pia', provider: { uuid: 'p', display: 'Pia Okoro' } } })));
    expect(screen.getByText(/Declined by Pia Okoro/)).toBeInTheDocument();
    expect(screen.getByText('Reason: Please ask cardiology')).toBeInTheDocument();
  });

  it('screen: 404 module = "Not available for your role."; the patient read is keyed on the consult patient', async () => {
    signIn([RESP, ...NOTE]);
    serve((url) => (url.includes('/consult') ? status(404) : undefined));
    fresh(
      <Routes>
        <Route path="/consult/:consultUuid" element={<ConsultScreen />} />
      </Routes>,
      `/consult/${C}`,
    );
    expect(await screen.findByText('Not available for your role.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0072 Answer: the visit-note composer, then POST /answer {encounter, close: true}', () => {
  const visitList = (url: string) =>
    url.includes('/visit?patient=') ? { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00.000+0000' }] } : undefined;

  function server(answer: 'ok' | 'fail' | 'hang') {
    return serve((url, init) => {
      const method = init?.method ?? 'GET';
      if (url === servicesUrl(undefined)) {
        return SERVICES;
      }
      if (method === 'GET' && url === `${BASE}/${C}`) {
        return rep();
      }
      if (method === 'POST' && url.endsWith('/encounter')) {
        return { uuid: (init!.body as { uuid: string }).uuid };
      }
      if (method === 'POST' && url === `${BASE}/${C}/answer`) {
        return answer === 'ok' ? rep({ status: 'CLOSED', allowedActions: [] }) : answer === 'hang' ? new Promise(() => undefined) : net();
      }
      return visitList(url);
    });
  }
  const open = () =>
    fresh(
      <Routes>
        <Route path="/patient/:p/notes/new" element={<NoteComposeScreen patientUuid={P} />} />
        <Route path="/consult/:consultUuid" element={<p>consult screen</p>} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>,
      `/patient/${P}/notes/new?consult=${C}`,
    );

  it('the question above the note, "Save and answer": the note encounter, then /answer with ITS uuid and close true', async () => {
    signIn([RESP, ...NOTE]);
    const calls = server('ok');
    open();
    expect(await screen.findByTestId('consult-answering')).toHaveTextContent('Interaction check with warfarin?');
    await userEvent.type(await screen.findByLabelText('Assessment'), 'No interaction of note. Continue.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and answer' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save and answer' }));
    expect(await screen.findByText('consult screen')).toBeInTheDocument();
    const enc = posts(calls, /\/encounter$/);
    const ans = posts(calls, /\/answer$/);
    expect(enc).toHaveLength(1);
    expect(ans).toHaveLength(1);
    const encUuid = (enc[0].body as { uuid: string }).uuid;
    expect(ans[0].body).toEqual({ encounter: encUuid, close: true });
    // the order: the note first, then the answer
    expect(calls.findIndex((c) => c.url.endsWith('/encounter'))).toBeLessThan(calls.findIndex((c) => c.url.endsWith('/answer')));
    expect(toast).toHaveBeenCalledWith('Note saved. Consult answered and closed. Ada Okafor can read it.');
  });

  it('the note saves but /answer does not land: the note is kept, the consult screen offers "Mark answered" with that note', async () => {
    signIn([RESP, ...NOTE]);
    const calls = server('fail');
    open();
    await userEvent.type(await screen.findByLabelText('Assessment'), 'Answer text');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and answer' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save and answer' }));
    expect(await screen.findByText('consult screen')).toBeInTheDocument();
    const encUuid = (posts(calls, /\/encounter$/)[0].body as { uuid: string }).uuid;
    expect(unlinkedAnswer(C)).toBe(encUuid);
    expect(toast).toHaveBeenCalledWith('Note saved. The consult is not confirmed as answered yet: open it, and tap Mark answered if it is still offered.', 'warning', 8000);
  });

  it('BUG-0448: /answer never answers: the saved note does not wait for it longer than the limit', async () => {
    signIn([RESP, ...NOTE]);
    const calls = server('hang');
    open();
    await userEvent.type(await screen.findByLabelText('Assessment'), 'Answer text');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and answer' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save and answer' }));
    expect(await screen.findByText('consult screen', undefined, { timeout: 6000 })).toBeInTheDocument();
    expect(posts(calls, /\/encounter$/)).toHaveLength(1);
    expect(toast).toHaveBeenCalledWith('Note saved. The consult is not confirmed as answered yet: open it, and tap Mark answered if it is still offered.', 'warning', 8000);
  });

  it('?consult= for another patient: a clear stop, Save is off', async () => {
    signIn([RESP, ...NOTE]);
    serve((url, init) => {
      if (url === servicesUrl(undefined)) {
        return SERVICES;
      }
      if ((init?.method ?? 'GET') === 'GET' && url === `${BASE}/${C}`) {
        return rep({ patient: { uuid: 'someone-else', display: 'Other Person' } });
      }
      return visitList(url);
    });
    open();
    expect(await screen.findByText('This consult is for another patient. Open it from the consult screen.')).toBeInTheDocument();
    await userEvent.type(await screen.findByLabelText('Assessment'), 'x');
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
  });

  it('a person without the respond side: ?consult= is ignored (no consult read), an ordinary note', async () => {
    signIn(NOTE);
    const calls = server('ok');
    open();
    await screen.findByLabelText('Assessment');
    await act(async () => undefined);
    expect(calls.some((c) => c.url.includes('/consult'))).toBe(false);
    expect(screen.queryByTestId('consult-answering')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0320 / BUG-0321: the consult screen after Back + reopen and after Save and answer', () => {
  const Go = ({ to }: { to: string }) => {
    const navigate = useNavigate();
    return <button onClick={() => navigate(to)}>{`go ${to}`}</button>;
  };
  // single-spa fires this on every route change; the framework usePatient then took the (absent) URL patient
  const routingEvent = () => act(() => void window.dispatchEvent(new Event('single-spa:routing-event')));
  const visitList = (url: string) =>
    url.includes('/visit?patient=') ? { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00.000+0000' }] } : undefined;
  const ACCEPTED = () =>
    rep({ status: 'ACCEPTED', allowedActions: ['decline', 'answer'] });
  const ANSWERED = () =>
    rep({
      status: 'CLOSED',
      allowedActions: [],
      dateAnswered: '2026-12-19T12:00:00.000+0000',
      responseEncounter: { uuid: 'enc-1', creator: { uuid: 'u-pharm', display: 'pia', provider: { uuid: 'prov-pharm', display: 'Pia Okoro' } } },
    });
  const app = (route: string) =>
    fresh(
      <>
        <Routes>
          <Route path="/consult/:consultUuid" element={<ConsultScreen />} />
          <Route path="/patient/:p/notes/new" element={<NoteComposeScreen patientUuid={P} />} />
          <Route path="/consults" element={<p>the list</p>} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
        <Go to="/consults" />
        <Go to={`/consult/${C}`} />
      </>,
      route,
    );

  // the framework usePatient as it behaves after a routing event: the URL patient, none on /consult/... or /cosign/...
  const urlOnlyPatient = () =>
    (usePatient as jest.Mock).mockImplementation(() =>
      (document.querySelector('[data-testid="location"]')?.textContent ?? '').includes('/patient/')
        ? { patient: { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false, error: null, patientUuid: P }
        : { patient: undefined, isLoading: false, error: null, patientUuid: null },
    );
  beforeEach(urlOnlyPatient);
  afterEach(() => window.sessionStorage.clear());

  it('Back to the list, then the same consult again (cached, routing events): the banner loads and Accept is on', async () => {
    signIn([RESP, ...NOTE]);
    const calls = serve((url) => (url === servicesUrl(undefined) ? SERVICES : url === `${BASE}/${C}` ? rep() : undefined));
    app(`/consult/${C}`);
    expect(within(await screen.findByTestId('patient-banner-compact')).getByText('Zzsc Example')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'go /consults' }));
    routingEvent();
    expect(await screen.findByText('the list')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: `go /consult/${C}` }));
    routingEvent();
    expect(within(await screen.findByTestId('patient-banner-compact')).getByText('Zzsc Example')).toBeInTheDocument();
    routingEvent();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept' })).toBeEnabled());
    expect(screen.queryByText("Loading the patient's name and ID…")).toBeNull();
    expect(calls.some((c) => c.url === `/ws/fhir2/R4/Patient/${P}`)).toBe(true);
  });

  it('/answer refused: back on the consult (in-app) the banner loads and "Mark answered with your note" links that note', async () => {
    signIn([RESP, ...NOTE]);
    let linked = false;
    const calls = serve((url, init) => {
      const method = init?.method ?? 'GET';
      if (url === servicesUrl(undefined)) {
        return SERVICES;
      }
      if (method === 'GET' && url === `${BASE}/${C}`) {
        return linked ? ANSWERED() : ACCEPTED();
      }
      if (method === 'POST' && url.endsWith('/encounter')) {
        return { uuid: (init!.body as { uuid: string }).uuid };
      }
      if (method === 'POST' && url === `${BASE}/${C}/answer`) {
        if (posts(calls, /\/answer$/).length === 1) {
          return status(400, 'the consult note must be one you wrote (you created it)');
        }
        linked = true;
        return ANSWERED();
      }
      return visitList(url);
    });
    app(`/patient/${P}/notes/new?consult=${C}`);
    await userEvent.type(await screen.findByLabelText('Assessment'), 'Answer text');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and answer' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save and answer' }));
    routingEvent();
    expect(within(await screen.findByTestId('patient-banner-compact')).getByText('Zzsc Example')).toBeInTheDocument();
    const encUuid = (posts(calls, /\/encounter$/)[0].body as { uuid: string }).uuid;
    // kept for the tab session, keyed by the consult (survives a reload)
    expect(window.sessionStorage.getItem(`agenticmrs.consult.unlinked:${C}`)).toBe(encUuid);
    const mark = await screen.findByRole('button', { name: 'Mark answered with your note' });
    await waitFor(() => expect(mark).toBeEnabled());
    await userEvent.click(mark);
    await waitFor(() => expect(posts(calls, /\/answer$/)).toHaveLength(2));
    expect(posts(calls, /\/answer$/)[1].body).toEqual({ encounter: encUuid, close: true });
    // cleared on success; the screen shows the server answer
    await waitFor(() => expect(window.sessionStorage.getItem(`agenticmrs.consult.unlinked:${C}`)).toBeNull());
    expect(unlinkedAnswer(C)).toBeUndefined();
    expect(await screen.findByText(/Answered by Pia Okoro/)).toBeInTheDocument();
  });

  it('the saved-note link survives a reload (memory gone, sessionStorage kept) and sign-out clears it', async () => {
    window.sessionStorage.setItem(`agenticmrs.consult.unlinked:${C}`, 'enc-9');
    expect(unlinkedAnswer(C)).toBe('enc-9');
    signIn([RESP, ...NOTE]);
    serve((url) => (url === servicesUrl(undefined) ? SERVICES : url === `${BASE}/${C}` ? ACCEPTED() : undefined));
    app(`/consult/${C}`);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark answered with your note' })).toBeEnabled());
    forgetAllUnlinkedAnswers();
    expect(window.sessionStorage.getItem(`agenticmrs.consult.unlinked:${C}`)).toBeNull();
    expect(unlinkedAnswer(C)).toBeUndefined();
  });

  it('BUG-0321: after Save and answer the consult shows "Answered and closed" at once, even while the re-read is slow', async () => {
    signIn([RESP, ...NOTE]);
    let answered = false;
    serve((url, init) => {
      const method = init?.method ?? 'GET';
      if (url === servicesUrl(undefined)) {
        return SERVICES;
      }
      if (method === 'GET' && url === `${BASE}/${C}`) {
        // after the answer the re-read never comes back (a slow line): only the /answer reply can update the screen
        return answered ? new Promise(() => undefined) : ACCEPTED();
      }
      if (method === 'POST' && url.endsWith('/encounter')) {
        return { uuid: (init!.body as { uuid: string }).uuid };
      }
      if (method === 'POST' && url === `${BASE}/${C}/answer`) {
        answered = true;
        return ANSWERED();
      }
      return visitList(url);
    });
    app(`/patient/${P}/notes/new?consult=${C}`);
    await userEvent.type(await screen.findByLabelText('Assessment'), 'No interaction of note. Continue.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and answer' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save and answer' }));
    expect(await screen.findByText(/Answered by Pia Okoro/)).toBeInTheDocument();
    expect(screen.getByText('Answered and closed')).toBeInTheDocument();
    expect(screen.queryByText('Accepted')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Write answer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline…' })).toBeNull();
    expect(toast).toHaveBeenCalledWith('Note saved. Consult answered and closed. Ada Okafor can read it.');
  });
});
