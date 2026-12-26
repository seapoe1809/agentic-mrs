/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0123 (sheet springs back after drag-down -> Keep editing), BUG-0131 (Discharge / Send to retry copy),
// BUG-0150 (note retry after "Sign in again" as another user). Synthetic data only.
import React, { useState } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { resetCurrencyForTests } from './resources/list-currency';
import { testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';
import { Sheet, showToast } from './kit/overlays.component';
import { signedInAs, useFirstTryBy, useSaveOutcomeCopy, withoutSessionContext } from './hooks/useClientUuid';
import { NoteComposeScreen } from './screens/notes.component';
import { WardScreen } from './screens/ward.component';
import { useSendToQueue } from './queue/send-to-queue.component';
import { findTransitioned, sendToQueue } from './resources/queue.resource';
import { discharge, mapAdmissions, mapEmrConfig, mapWards } from './resources/ward.resource';
import { LabCriticalStep } from './screens/lab-critical-step.component';
import { type CriticalNotice, mapLabOrder, normaliseCriticalNotification } from './resources/lab-worklist.resource';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
jest.mock('./resources/revalidate', () => ({
  ...jest.requireActual('./resources/revalidate'),
  useRevalidatePatient: () => async () => undefined,
  useRevalidate: () => async () => undefined,
}));
jest.mock('./resources/queue.resource', () => ({
  ...jest.requireActual('./resources/queue.resource'),
  sendToQueue: jest.fn(),
  findTransitioned: jest.fn(),
  useRefreshQueue: () => async () => undefined,
}));

const NOW_WARDS = mapWards({ results: [{ ward: { uuid: 'w1', display: 'Ward 1' }, totalBeds: 0, occupiedBeds: 1 }] });
const NOW_INPATIENTS = mapAdmissions({
  results: [
    {
      visit: { uuid: 'v1' },
      patient: { uuid: 'p1', display: 'TEST-1 - Asha Example' },
      currentInpatientLocation: { uuid: 'w1', display: 'Ward 1' },
      encounterAssigningToCurrentInpatientLocation: { encounterDatetime: '2026-12-05T08:00:00.000+0000' },
      currentInpatientRequest: null,
    },
  ],
});
const ADT = mapEmrConfig({
  admissionEncounterType: { uuid: 'adm' },
  transferWithinHospitalEncounterType: { uuid: 'xfer' },
  exitFromInpatientEncounterType: { uuid: 'dis' },
  transferRequestEncounterType: { uuid: 'treq' },
  clinicianEncounterRole: { uuid: 'role' },
  dispositions: [
    { type: 'ADMIT', conceptCode: 'CIEL:168619' },
    { type: 'TRANSFER', conceptCode: 'CIEL:167731' },
  ],
  dispositionDescriptor: { dispositionSetConcept: { uuid: 'set' }, dispositionConcept: { uuid: 'disp' }, internalTransferLocationConcept: { uuid: 'loc' } },
});
jest.mock('./resources/ward.resource', () => ({
  ...jest.requireActual('./resources/ward.resource'),
  discharge: jest.fn(),
  useWards: () => ({ ...jest.requireActual('./design-gallery/fixtures').ok(mockWard.wards), bedsModule: false }),
  useInpatients: () => jest.requireActual('./design-gallery/fixtures').ok(mockWard.inpatients),
  useWardRequests: () => jest.requireActual('./design-gallery/fixtures').ok([]),
  useWardBeds: () => jest.requireActual('./design-gallery/fixtures').ok([]),
  useAdtConfig: () => jest.requireActual('./design-gallery/fixtures').ok(mockWard.adt),
}));
const mockWard = { wards: NOW_WARDS, inpatients: NOW_INPATIENTS, adt: ADT };

const toast = showToast as jest.Mock;
const fetchMock = openmrsFetch as jest.Mock;
const P = '00000000-0000-4000-8000-0000000001c1';
const ADMIN = { authenticated: true, user: { uuid: 'u-admin', display: 'admin', person: { display: 'Test Admin' }, roles: [] }, sessionLocation: { uuid: 'loc-1', display: 'Test OPD' }, currentProvider: { uuid: 'prov-1' } };
const DOCTOR = { authenticated: true, user: { uuid: 'u-doc', display: 'doc', person: { display: 'Test Doctor' }, roles: [] }, sessionLocation: { uuid: 'loc-1', display: 'Test OPD' }, currentProvider: { uuid: 'prov-2' } };

beforeEach(() => {
  resetCurrencyForTests(); // BUG-0447: a discharged patient stays locked for the session, so also from one test to the next
  toast.mockClear();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [], entry: [] } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue(ADMIN);
  jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});

// ---------------- BUG-0123 ----------------

/** A sheet whose close is guarded (as the TASK-0051 "Discard what you entered?" prompt): Keep editing = stays open. */
function GuardedSheet({ onAsk }: { onAsk: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <Sheet open={open} onClose={onAsk} title="Add allergy" footer={<button onClick={() => setOpen(false)}>Cancel</button>}>
      <p>Typed entries</p>
    </Sheet>
  );
}

describe('BUG-0123: drag-down on a guarded sheet, then Keep editing: the sheet springs back', () => {
  // jsdom has no PointerEvent: without it fireEvent drops clientY / pointerId
  const had = (window as { PointerEvent?: unknown }).PointerEvent;
  beforeAll(() => {
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    }
    (window as { PointerEvent?: unknown }).PointerEvent = had ?? TestPointerEvent;
  });
  afterAll(() => {
    (window as { PointerEvent?: unknown }).PointerEvent = had;
  });
  const drag = (head: Element, dy: number) => {
    fireEvent.pointerDown(head, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(head, { pointerId: 1, clientY: 100 + dy });
    fireEvent.pointerUp(head, { pointerId: 1, clientY: 100 + dy });
  };

  it('a drag past the close threshold asks once; the sheet stays open with no drag offset', () => {
    const onAsk = jest.fn();
    render(<GuardedSheet onAsk={onAsk} />);
    const dialog = screen.getByRole('dialog', { name: 'Add allergy' });
    const head = dialog.querySelector('[class*="sheetHead"]') ?? dialog.firstElementChild!;
    fireEvent.pointerDown(head, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(head, { pointerId: 1, clientY: 260 });
    expect(dialog.style.getPropertyValue('--drag')).toBe('160px'); // follows the finger while dragging
    fireEvent.pointerUp(head, { pointerId: 1, clientY: 260 });
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Add allergy' })).toBe(dialog);
    expect(dialog.style.getPropertyValue('--drag')).toBe('0px');
    drag(head, 480); // a long drag too
    expect(dialog.style.getPropertyValue('--drag')).toBe('0px');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('an unguarded sheet still closes on drag-down', () => {
    function Plain() {
      const [open, setOpen] = useState(true);
      return (
        <Sheet open={open} onClose={() => setOpen(false)} title="Plain">
          <p>x</p>
        </Sheet>
      );
    }
    render(<Plain />);
    const dialog = screen.getByRole('dialog', { name: 'Plain' });
    drag(dialog.querySelector('[class*="sheetHead"]') ?? dialog.firstElementChild!, 300);
    expect(screen.queryByRole('dialog', { name: 'Plain' })).toBeNull();
  });
});

// ---------------- BUG-0131 ----------------

describe('BUG-0131: a retry that finds the first save says so on Discharge and Send to', () => {
  const dischargeMock = discharge as jest.Mock;
  async function confirmDischarge() {
    render(
      <MemoryRouter initialEntries={['/ward/w1']}>
        <Routes>
          <Route path="/ward/:wardUuid" element={<WardScreen />} />
        </Routes>
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Discharge' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Confirm discharge' }));
    await waitFor(() => expect(dischargeMock).toHaveBeenCalledTimes(1));
  }

  it('Discharge, first save found: "Saved. It reached the server the first time.", not "… discharged."', async () => {
    dischargeMock.mockReset();
    dischargeMock.mockResolvedValue('already-saved');
    await confirmDischarge();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    expect(toast.mock.calls.map((c) => c[0])).not.toContain('Asha Example discharged.');
  });

  it('Discharge, saved now: the usual "… discharged."', async () => {
    dischargeMock.mockReset();
    dischargeMock.mockResolvedValue('saved');
    await confirmDischarge();
    await waitFor(() => expect(toast.mock.calls.map((c) => c[0])).toContain('Asha Example discharged.'));
    expect(toast).not.toHaveBeenCalledWith('Saved. It reached the server the first time.');
  });

  const entry = { uuid: 'qe-1', status: 'Waiting', queue: 'Triage', patient: { uuid: 'p1', name: 'Asha Example' } } as never;
  const queue = { uuid: 'q-opd', name: 'Outpatient Consultation', statuses: [], priorities: [{ uuid: 'pr-1', name: 'Not Urgent' }] } as never;

  it('Send to: lost reply, Send again finds the move (no second POST): the §3.1 line, Undo kept', async () => {
    (sendToQueue as jest.Mock).mockReset().mockRejectedValueOnce(new TypeError('Failed to fetch'));
    (findTransitioned as jest.Mock).mockReset().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ uuid: 'qe-2' });
    const { result } = renderHook(() => useSendToQueue());
    await expect(result.current(entry, { queue, statusUuid: 's-wait', priorityUuid: 'pr-1' })).rejects.toBeTruthy();
    await act(async () => {
      await result.current(entry, { queue, statusUuid: 's-wait', priorityUuid: 'pr-1' });
    });
    expect(sendToQueue).toHaveBeenCalledTimes(1);
    const last = toast.mock.calls[toast.mock.calls.length - 1];
    expect(last[0]).toBe('Saved. It reached the server the first time.');
    expect(last[3]).toMatchObject({ label: 'Undo' });
  });

  it('Send to, first try: the usual "… sent to …" line', async () => {
    (sendToQueue as jest.Mock).mockReset().mockResolvedValueOnce({ data: { uuid: 'qe-2' } });
    const { result } = renderHook(() => useSendToQueue());
    await act(async () => {
      await result.current(entry, { queue, statusUuid: 's-wait', priorityUuid: 'pr-1' });
    });
    expect(toast.mock.calls[toast.mock.calls.length - 1][0]).toBe('Asha Example sent to Outpatient Consultation · Not Urgent.');
  });
});

describe('BUG-0131 (related): lab critical step, the re-read finds the record after a lost reply', () => {
  const CFG = normaliseCriticalNotification({
    status: 'draft',
    groupConcept: 'grp',
    personConcept: 'per',
    methodConcept: 'met',
    readBackConcept: 'rb',
    noteConcept: 'nte',
    methods: [{ id: 'secure-message', uuid: 'm-msg', label: 'Secure message', verbal: false }],
    defaultMethod: 'secure-message',
    readBackExpectedForVerbal: true,
  })!;
  const REQ = mapLabOrder({
    uuid: '1',
    orderNumber: 'ORD-1',
    dateActivated: '2026-12-10T08:00:00.000+0000',
    fulfillerStatus: null,
    urgency: 'ROUTINE',
    patient: { uuid: 'pt-1', display: 'TEST-1 - Asha Example' },
    concept: { uuid: 'k', display: 'Serum potassium' },
    encounter: { uuid: 'enc-1' },
    orderer: { display: 'P-1 - Dr Test' },
  } as never);

  it('closes with "Saved. It reached the server the first time."; no "Not saved" line once the record shows', async () => {
    let stored: Array<CriticalNotice> = [];
    let reread: (() => void) | undefined;
    const onRecord = jest.fn(async (r: { uuid: string }, input: { at: Date; person: string }) => {
      stored = [{ uuid: 'g1', orderUuid: r.uuid, at: input.at.toISOString().replace('Z', '+0000'), person: input.person, readBack: false }];
      throw new Error('reply lost');
    });
    function useNotices(patientUuid: string | undefined) {
      const [data, setData] = useState<Array<CriticalNotice>>([]);
      reread = () => setData(stored);
      return { data: patientUuid ? data : [], isLoading: false, retry: () => undefined };
    }
    const onClose = jest.fn();
    render(
      <LabCriticalStep
        request={REQ}
        criticals={[{ uuid: 'k', name: 'Serum potassium', value: 6.9, units: 'mmol/L', flag: 'critical-high' }]}
        online
        onClose={onClose}
        onRecord={onRecord as never}
        notification={CFG}
        useNotices={useNotices}
      />,
    );
    const step = screen.getByRole('dialog', { name: 'Critical result' });
    await userEvent.type(within(step).getByLabelText('Who you told'), 'Dr Test');
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect(await within(step).findByText('The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.')).toBeInTheDocument();
    act(() => reread!()); // the re-read now shows this tap's record
    expect(within(step).queryByText(/Not confirmed|Not saved/)).toBeNull(); // never flips to "Tap I told someone else again."
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.');
    expect(toast).not.toHaveBeenCalledWith('Recorded: critical value told.');
    expect(onRecord).toHaveBeenCalledTimes(1);
  });
});

// ---------------- BUG-0150 ----------------

describe('BUG-0150: retry after "Sign in again" as another user', () => {
  it('the session provider is not an edit; who is signed in is compared by user uuid', () => {
    expect(withoutSessionContext({ a: 1, encounterProviders: [{ provider: 'x' }], location: 'l' })).toEqual({ a: 1 });
    expect(signedInAs(ADMIN)).toEqual({ id: 'u-admin', name: 'Test Admin' });
    expect(signedInAs({ currentProvider: { uuid: 'prov-9' } })).toEqual({ id: 'prov-9', name: undefined });
  });

  it('useFirstTryBy: undefined for the same user; the first user\'s name after a switch; per record', () => {
    let who = signedInAs(ADMIN);
    let rec = 'r1';
    const { result, rerender } = renderHook(() => useFirstTryBy(rec, who));
    result.current.mark();
    expect(result.current.filedUnder()).toBeUndefined();
    who = signedInAs(DOCTOR);
    rerender();
    result.current.mark(); // the retry does not overwrite the first try
    expect(result.current.filedUnder()).toBe('Test Admin');
    rec = 'r2'; // a new note: starts again
    rerender();
    result.current.mark();
    expect(result.current.filedUnder()).toBeUndefined();
  });

  it('announce copy: saved under the earlier user (plain and edited)', () => {
    const { result } = renderHook(() => useSaveOutcomeCopy());
    result.current.announce('already-saved', false, 'Note saved.', { filedUnder: 'Test Admin' });
    expect(toast).toHaveBeenLastCalledWith('Saved. It reached the server the first time. It is saved under Test Admin, who was signed in then.', 'info', 8000);
    result.current.announce('already-saved', true, 'Note saved.', { filedUnder: 'Test Admin' });
    expect(toast).toHaveBeenLastCalledWith(
      'The first version was saved under Test Admin, who was signed in then. Your later changes were not saved. Check it and add the changes if needed.',
      'warning',
      8000,
    );
    result.current.announce('already-saved', false, 'Note saved.', { filedUnder: '' });
    expect(toast).toHaveBeenLastCalledWith('Saved. It reached the server the first time. It is saved under the user who was signed in then.', 'info', 8000);
    result.current.announce('saved', false, 'Note saved.', { filedUnder: 'Test Admin' });
    expect(toast).toHaveBeenLastCalledWith('Note saved.');
  });

  /** One encounter store: the first POST is stored and its reply lost; the read-back fails; the retry POST is a duplicate. */
  function noteServer() {
    const stored = new Map<string, unknown>();
    const posts: Array<Record<string, unknown>> = [];
    let lose = true;
    let readFails = true;
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url.split('?')[0].endsWith('/encounter')) {
        const body = init!.body!;
        posts.push(body);
        if (stored.has(body.uuid as string)) {
          return Promise.reject({ response: { status: 500 }, responseBody: { error: { message: 'Duplicate entry' } } });
        }
        stored.set(body.uuid as string, body);
        if (lose) {
          lose = false;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return { data: { uuid: body.uuid } };
      }
      const read = /\/encounter\/([0-9a-f-]{36})\?v=custom:\(uuid,voided/.exec(url);
      if (method === 'GET' && read) {
        if (readFails) {
          readFails = false;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return stored.has(read[1])
          ? { data: { uuid: read[1], voided: false, patient: { uuid: P } } }
          : Promise.reject({ response: { status: 404 }, responseBody: { error: { message: 'x' } } });
      }
      if (url.includes('/visit?patient=')) {
        return { data: { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-16T08:00:00.000+0000' }] } };
      }
      return { data: { results: [], entry: [] } };
    });
    return posts;
  }

  async function firstTryLost() {
    (usePatient as jest.Mock).mockReturnValue({ patient: { id: P, name: [{ given: ['Test'], family: 'Retry' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false });
    const view = renderInApp(<NoteComposeScreen patientUuid={P} />, `/patient/${P}/notes/new`);
    await userEvent.type(await screen.findByLabelText('Assessment'), 'Test assessment');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await screen.findByText(/may already be saved/);
    return view;
  }

  it('another user signed in, nothing edited: no "later changes" warning; says the note is under the earlier user', async () => {
    const posts = noteServer();
    const view = await firstTryLost();
    (useSession as jest.Mock).mockReturnValue(DOCTOR); // "Sign in again" as another user
    view.rerender(<MemoryRouter initialEntries={[`/patient/${P}/notes/new`]}><NoteComposeScreen patientUuid={P} /></MemoryRouter>);
    await userEvent.click(await screen.findByRole('button', { name: 'Save note' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time. It is saved under Test Admin, who was signed in then.', 'info', 8000),
    );
    expect(toast.mock.calls.map((c) => c[0])).not.toContain(
      'The first version was saved. Your later changes were not saved. Check it and add the changes if needed.',
    );
    expect(posts).toHaveLength(2);
    expect(posts[1].uuid).toBe(posts[0].uuid);
  });

  it('the same user signs in again: the plain §3.1 line, as before', async () => {
    noteServer();
    const view = await firstTryLost();
    view.rerender(<MemoryRouter initialEntries={[`/patient/${P}/notes/new`]}><NoteComposeScreen patientUuid={P} /></MemoryRouter>);
    await userEvent.click(await screen.findByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
  });
});
