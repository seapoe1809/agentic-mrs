/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import React, { useState } from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import SafetyStrip from './patient-summary/safety-strip.component';
import ProgramsScreen from './chart/programs.component';
import PatientAppointments from './appointments/appointments.component';
import LateAllergyChecks, { checkAllergiesLater, resetLateAllergyChecksForTests } from './components/late-allergy-check.component';
import { LeaveButton } from './components/leave-button.component';
import { EmptyLine, EmptyNote } from './components/section.component';
import { perOpening } from './hooks/per-opening';
import { STILL_SAVING_MS, leftSaves, useSaveSpot } from './hooks/useSaveSpot';
import { useRevalidatePatient } from './resources/revalidate';
import { Sheet, showToast } from './kit/overlays.component';
import { deleteAllergy } from './resources/allergies.resource';
import { MARK_AFTER_MS, markRowSaved, resetCurrencyForTests, rowKey } from './resources/list-currency';
import { useActiveVisit } from './resources/patient-summary.resource';
import { changeProgramState } from './resources/programs.resource';
import { useTrackedSWR } from './resources/use-tracked-swr';
import { OrdersToAcknowledgeView } from './screens/orders-to-acknowledge.component';
import DispensingScreen from './screens/dispensing.component';
import { usePatient as useShownPatient } from './utils/server-text';
import { testConfig } from './test-utils/fixtures';
import { resetSettleForTests } from './utils/settle';

// BUG-0475 to 0480, 0495, 0496: real components and resources over a fake server. Synthetic data only.

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const toast = showToast as jest.Mock;
const said = () => toast.mock.calls.map(([m]) => String(m));
const fetchMock = openmrsFetch as jest.Mock;
const P = '00000000-0000-4000-8000-000000000475';
const never = () => new Promise<never>(() => undefined);
const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status }, responseBody: { error: {} } });
const net = () => new TypeError('Failed to fetch');
const wait = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
type Init = { method?: string; body?: Record<string, unknown> };
let calls: Array<{ url: string; method: string }> = [];
function server(own: (url: string, method: string) => unknown) {
  calls = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: Init) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    const mine = await own(url, method);
    return { data: mine === undefined ? { results: [], entry: [] } : mine };
  });
}
const writes = () => calls.filter((c) => c.method !== 'GET' && !c.url.includes('/search'));
const session = (uuid = 'u-1') => (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid, display: uuid, roles: [{ display: 'System Developer' }] }, sessionLocation: { uuid: 'loc-1', display: 'Test ward' }, currentProvider: { uuid: 'prov-1' } });
const world = (ui: React.ReactElement, at = `/patient/${P}/summary`) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[at]}>{ui}</MemoryRouter>
  </SWRConfig>
);

beforeEach(() => {
  toast.mockReset();
  leftSaves.resetForTests();
  resetCurrencyForTests();
  resetSettleForTests();
  resetLateAllergyChecksForTests();
  window.history.replaceState({}, '', `/patient/${P}/summary`);
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  session();
  (usePatient as jest.Mock).mockReturnValue({ patient: { id: P, name: [{ given: ['Zzfirst'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false });
});
afterEach(() => jest.useRealTimers());

// ---------------- 0475 / 0495 ----------------

describe('BUG-0475 / 0495 a sheet closed while its save has no answer', () => {
  let answer: { ok: () => void; no: (e: unknown) => void };
  const send = jest.fn(() => new Promise<void>((ok, no) => (answer = { ok, no })));
  const closedBy = jest.fn();
  function Body({ item, onClose }: { item: string | null; onClose: () => void }) {
    const atSpot = useSaveSpot(P);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    if (!item) {
      return null;
    }
    const save = async () => {
      setBusy(true);
      try {
        await atSpot({ what: 'Test save', item }, async (spot) => {
          await send();
          spot.toast('Test saved.');
          spot.leave(onClose);
        });
      } catch {
        setError(`failed ${item}`);
      } finally {
        setBusy(false);
      }
    };
    return (
      <Sheet open title={`Sheet ${item}`} onClose={onClose} footer={<><LeaveButton saving={busy} onLeave={onClose}>Cancel</LeaveButton><button type="button" disabled={busy} onClick={save}>Save</button></>}>
        <p>{error}</p>
      </Sheet>
    );
  }
  const Item = perOpening(Body, (p) => ({ open: Boolean(p.item), item: p.item ?? undefined }));
  function Page() {
    useShownPatient(P); // as the banner: the name is known
    const [item, setItem] = useState<string | null>(null);
    return (
      <>
        <button type="button" onClick={() => setItem('a')}>open a</button>
        <button type="button" onClick={() => setItem('b')}>open b</button>
        <Item item={item} onClose={() => { closedBy(); setItem(null); }} />
      </>
    );
  }
  beforeEach(() => {
    send.mockClear();
    closedBy.mockClear();
    render(world(<Page />));
  });
  const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name, hidden: true }));
  const start = async () => {
    await click('open a');
    await click('Save');
    expect(send).toHaveBeenCalledTimes(1);
  };

  it.each([
    ["Don't wait", async () => click("Don't wait")],
    ['Escape / system Back', async () => userEvent.keyboard('{Escape}')],
    ['the X', async () => click('Close')],
  ])('%s closes it at once; the answer is told with the name and closes nothing', async (_n, out) => {
    await start();
    await out();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await click('open b');
    closedBy.mockClear();
    await act(async () => answer.ok());
    expect(screen.getByRole('dialog', { name: /Sheet b/ })).toBeInTheDocument();
    expect(closedBy).not.toHaveBeenCalled();
    expect(said()).toEqual([expect.stringMatching(/^Zzfirst Example: Test saved\./)]);
  });

  it('a failure after closing is kept for its record and never written into the next sheet', async () => {
    await start();
    await click("Don't wait");
    await click('open b');
    await act(async () => answer.no(refused(500)));
    expect(within(screen.getByRole('dialog', { name: /Sheet b/ })).queryByText(/failed/)).toBeNull();
    expect(leftSaves.get()).toEqual([expect.objectContaining({ state: 'not-saved', what: 'Test save' })]);
  });

  it('a save that hangs is told as "Still saving" although the page is the same', async () => {
    await start();
    await click("Don't wait");
    await wait(STILL_SAVING_MS + 400);
    expect(leftSaves.get()).toEqual([expect.objectContaining({ state: 'saving' })]);
    await act(async () => answer.ok());
    expect(leftSaves.get()).toEqual([]);
  });

  it('the same record opened again while the first try is unanswered: not sent twice', async () => {
    await start();
    await click("Don't wait");
    await click('open a');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeDisabled();
    await act(async () => answer.no(refused(500)));
    await click('Save');
    expect(send).toHaveBeenCalledTimes(2); // answered: a new try is allowed
  });

  it('another place in the app saves the same record while the first is unanswered: refused, nothing sent', async () => {
    const { result } = renderHook(() => useSaveSpot(P), { wrapper: ({ children }) => world(<>{children}</>) });
    const work = jest.fn(never);
    void result.current({ what: 'Stop', item: 'stop:1' }, work);
    await expect(result.current({ what: 'Stop', item: 'stop:1' }, work)).rejects.toMatchObject({ response: { status: 425 } });
    expect(work).toHaveBeenCalledTimes(1);
    expect(said().join()).toMatch(/nothing was sent again/);
    void result.current({ what: 'Stop', item: 'stop:2' }, work); // another record is free
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('nobody closed it: as always', async () => {
    await start();
    await act(async () => answer.ok());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(said()).toEqual(['Test saved.']);
  });
});

// ---------------- 0478 ----------------

const enrolment = (over: object = {}) => ({
  uuid: 'en-1', dateEnrolled: '2026-12-01T00:00:00.000+0000', dateCompleted: null, voided: false, states: [],
  program: { uuid: 'pr-1', display: 'Zz program', allWorkflows: [] }, ...over,
});
describe('BUG-0478 a program that was completed cannot be completed again from the old list', () => {
  async function complete(after: () => unknown) {
    let done = false;
    server((url, method) => {
      if (method === 'POST') {
        done = true;
        return {};
      }
      return url.includes('/programenrollment?') ? (done ? after() : { results: [enrolment()] }) : undefined;
    });
    render(world(<ProgramsScreen patientUuid={P} />, `/patient/${P}/programs`));
    await userEvent.click(await screen.findByRole('button', { name: 'Complete, Zz program' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Complete/ }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }
  const off = () => screen.queryByRole('button', { name: 'Complete, Zz program' }) === null;

  it('the reload hangs: the row stays, says it, and has no button, however long', async () => {
    await complete(never);
    expect(off()).toBe(true);
    await wait(MARK_AFTER_MS + 200);
    expect(off()).toBe(true);
    expect(screen.getByTestId('row-wait')).toHaveTextContent('Saved, updating…');
  });
  it('the reload fails: no button', async () => {
    await complete(() => Promise.reject(refused(500)));
    await wait(100);
    expect(off()).toBe(true);
  });
  it('slow, then the new list: the mark goes', async () => {
    await complete(() => new Promise((r) => setTimeout(() => r({ results: [enrolment({ dateCompleted: '2026-12-20T00:00:00.000+0000' })] }), 300)));
    expect(off()).toBe(true);
    await waitFor(() => expect(screen.queryByTestId('row-wait')).toBeNull());
    expect(screen.getByText('Completed')).toBeInTheDocument();
  });
  it('a new list that shows it is still open offers it again', async () => {
    await complete(() => ({ results: [enrolment()] }));
    await waitFor(() => expect(off()).toBe(false));
  });
});

describe('BUG-0478 the active visit', () => {
  const visit = { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-16T08:00:00.000+0000' }] };
  const use = () => renderHook(() => ({ visit: useActiveVisit(P), again: useRevalidatePatient() }), { wrapper: ({ children }) => world(<>{children}</>) });
  it('ended from here: not known until a list asked for after that answers', async () => {
    let now: () => unknown = () => visit;
    server((url) => (url.includes('/visit?') ? now() : undefined));
    const { result } = use();
    await waitFor(() => expect(result.current.visit.data?.uuid).toBe('v-1'));
    let reply: (v: unknown) => void = () => undefined;
    now = () => new Promise((r) => (reply = r));
    await act(async () => { markRowSaved(rowKey.visit('v-1')); result.current.again(P); });
    expect(result.current.visit).toMatchObject({ data: undefined, isLoading: true });
    await act(async () => reply({ results: [] }));
    await waitFor(() => expect(result.current.visit.data).toBeNull());
  });
  it('started from here: "no visit" is not known either, and a failed read says so', async () => {
    let now: () => unknown = () => ({ results: [] });
    server((url) => (url.includes('/visit?') ? now() : undefined));
    const { result } = use();
    await waitFor(() => expect(result.current.visit.data).toBeNull());
    now = () => Promise.reject(refused(500));
    await act(async () => { markRowSaved(rowKey.visitOf(P)); result.current.visit.retry(); });
    await waitFor(() => expect(result.current.visit).toMatchObject({ data: undefined, isLoading: false, error: expect.anything() }));
  });
});

// ---------------- 0496 ----------------

describe('BUG-0496 "none" is only said of a current list', () => {
  const Lines = () => {
    const list = useTrackedSWR<{ results: Array<string> }, Array<string>>(`/list?patient=${P}`, (r) => r.results);
    const again = useRevalidatePatient();
    return (
      <>
        <button type="button" onClick={() => again(P)}>saved</button>
        {(list.data ?? []).filter((x) => x.startsWith('new')).length ? <p>one</p> : <EmptyLine>Nothing here. Add one.</EmptyLine>}
        <EmptyNote always>Not available for your role.</EmptyNote>
      </>
    );
  };
  const open = async (after: () => unknown) => {
    let n = 0;
    server((url) => (url.includes('/list') ? (n++ ? after() : { results: ['old'] }) : undefined));
    render(world(<Lines />));
    await wait();
    expect(screen.getByText('Nothing here. Add one.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'saved' }));
  };
  it('hangs: the claim goes, other words stay', async () => {
    await open(never);
    await wait(MARK_AFTER_MS + 100);
    expect(screen.queryByText('Nothing here. Add one.')).toBeNull();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
  });
  it('fails: says that the page is not up to date', async () => {
    await open(() => Promise.reject(refused(500)));
    await wait(MARK_AFTER_MS + 100);
    expect(screen.getByText('This page is not up to date.')).toBeInTheDocument();
  });
  it('slow: the claim comes back only with the answer', async () => {
    await open(() => new Promise((r) => setTimeout(() => r({ results: ['old'] }), 900)));
    await wait(MARK_AFTER_MS + 100);
    expect(screen.queryByText('Nothing here. Add one.')).toBeNull();
    await waitFor(() => expect(screen.getByText('Nothing here. Add one.')).toBeInTheDocument());
  });
  it('fast: nothing changes on screen', async () => {
    await open(() => ({ results: ['old'] }));
    await wait(MARK_AFTER_MS + 100);
    expect(screen.getByText('Nothing here. Add one.')).toBeInTheDocument();
  });

  it('Appointments: "Book one below" and "0" are gone while the list after a save hangs', async () => {
    let hang = false;
    server((url) => (url.includes('/appointments/search') ? (hang ? never() : []) : undefined));
    const Again = () => {
      const again = useRevalidatePatient();
      return <button type="button" onClick={() => again(P)}>saved</button>;
    };
    render(world(<><Again /><PatientAppointments patientUuid={P} /></>, `/patient/${P}/appointments`));
    expect(await screen.findByText('No upcoming appointments. Book one below.')).toBeInTheDocument();
    hang = true;
    await userEvent.click(screen.getByRole('button', { name: 'saved' }));
    await wait(MARK_AFTER_MS + 200);
    expect(screen.queryByText(/Book one below/)).toBeNull();
    expect(screen.queryByText('0')).toBeNull();
  });
});

describe('BUG-0496 the safety strip after a save keeps what is known', () => {
  const strip = (over: object) => render(world(
    <SafetyStrip patientUuid={P} chartBasePath="/x" criticalCodes={[]} allergyStatus="list" acks={{ data: {} }}
      allergies={{ data: [{ id: 'al-1', allergen: 'Dust', reactions: [], severity: 'severe' } as never], isLoading: false, retry: jest.fn() }}
      criticalResults={{ data: [], isLoading: false, retry: jest.fn() }} flags={{ data: [], isLoading: false, retry: jest.fn() }} {...over} />,
  ));
  it('critical results are being loaded again: the known allergy stays', () => {
    strip({ criticalResults: { data: undefined, isLoading: true, behind: true, retry: jest.fn() } });
    expect(document.body).toHaveTextContent('Dust');
    expect(document.body).not.toHaveTextContent('No critical results');
  });
  it('a reload failed: the error is said and the known allergy stays, without "No critical results"', () => {
    strip({ criticalResults: { data: undefined, isLoading: false, behind: true, error: refused(500), retry: jest.fn() } });
    expect(document.body).toHaveTextContent('Dust');
    expect(screen.getByText(/didn't load\. Don't rely on this screen/)).toBeInTheDocument();
    expect(screen.queryByText(/No critical results/)).toBeNull();
  });
  it('the first load is as before: nothing is shown until it is known', () => {
    strip({ criticalResults: { data: undefined, isLoading: true, retry: jest.fn() } });
    expect(document.body).not.toHaveTextContent('Dust');
  });
});

// ---------------- 0477 ----------------

describe('BUG-0477 a lost reply to a status change or an allergy delete is read back', () => {
  const state = (over: object) => ({ dateCompleted: null, states: [{ voided: false, startDate: '2026-12-20T00:00:00.000+0000', state: { uuid: 'st-x' }, ...over }] });
  const lost = (read: () => unknown) => server((_u, m) => (m === 'GET' ? read() : Promise.reject(net())));
  it.each([
    ['open', state({}), true],
    ['a last state: ended at once, program completed', { ...state({ endDate: '2026-12-20T00:00:00.000+0000' }), dateCompleted: '2026-12-20T00:00:00.000+0000' }, true],
    ['an earlier change of the same day in an open program', state({ endDate: '2026-12-20T00:00:00.000+0000' }), false],
    ['not there', { states: [] }, false],
  ])('status: %s', async (_n, body, saved) => {
    lost(() => body);
    const res = changeProgramState('en-1', 'st-x', '2026-12-20');
    await (saved ? expect(res).resolves.toBe('already-saved') : expect(res).rejects.toMatchObject({ kind: 'not-saved', unchecked: false }));
  });
  it('status: the read fails too = not confirmed', async () => {
    lost(() => Promise.reject(net()));
    await expect(changeProgramState('en-1', 'st-x', '2026-12-20')).rejects.toMatchObject({ unchecked: true });
  });
  it.each([
    ['the only allergy: an empty body', null, true],
    ['others are left', { results: [{ uuid: 'al-2' }] }, true],
    ['it is still there', { results: [{ uuid: 'al-1' }] }, false],
  ])('allergy delete, %s', async (_n, body, saved) => {
    lost(() => body);
    const res = deleteAllergy(P, 'al-1');
    await (saved ? expect(res).resolves.toBeDefined() : expect(res).rejects.toMatchObject({ kind: 'not-saved', unchecked: false }));
  });
  it('allergy delete: the read fails too = not confirmed', async () => {
    lost(() => Promise.reject(net()));
    await expect(deleteAllergy(P, 'al-1')).rejects.toMatchObject({ unchecked: true });
  });
});

// ---------------- 0476 ----------------

it('BUG-0476 the late allergy warning waits for the user who signed', async () => {
  server((url) => (url.includes('/AllergyIntolerance') ? { entry: [{ resource: { resourceType: 'AllergyIntolerance', id: 'al-2', code: { text: 'Amoxicillin' }, clinicalStatus: { coding: [{ code: 'active' }] } } }] } : undefined));
  session('u-2');
  const ui = world(<LateAllergyChecks />);
  const { rerender } = render(ui);
  act(() => checkAllergiesLater({ by: 'u-1', step: 'sign', patientUuid: P, patientName: 'Zzfirst Example', medicines: [{ name: 'Amoxicillin 500mg', names: ['Amoxicillin'], seen: [] }] }));
  await wait(100);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.body).not.toHaveTextContent('Zzfirst');
  expect(calls).toHaveLength(0); // nothing is asked in the other user's name
  session('u-1');
  rerender(world(<LateAllergyChecks />));
  expect(await screen.findByRole('dialog', { name: 'Check this order again' })).toHaveTextContent('Amoxicillin 500mg');
});

// ---------------- 0479 ----------------

it('BUG-0479 an acknowledged order stays in its place with "Acknowledged" when the quick reload drops it', async () => {
  const row = (uuid: string, name: string) => ({ uuid, name, orderType: 'Test', isDrug: false, patient: { uuid: P, name: 'Zzfirst Example' } }) as never;
  const list = (rows: Array<never>) => ({ data: rows, total: rows.length, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() }) as never;
  server((_u, m) => (m === 'POST' ? { uuid: 'ack-1' } : undefined));
  const view = (rows: Array<never>) => world(<OrdersToAcknowledgeView feature={{ on: true, keys: ['lab'], path: undefined } as never} scope="lab" onScope={jest.fn()} list={list(rows)} online needsLocation={false} referralOrdersSetUp />, '/tasks');
  const { rerender } = render(view([row('o-1', 'Potassium'), row('o-2', 'Sodium')]));
  await userEvent.click(screen.getByRole('button', { name: /Acknowledge.*Potassium/ }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  rerender(view([row('o-2', 'Sodium')]));
  await wait();
  const text = document.body.textContent ?? '';
  expect(text.indexOf('Potassium')).toBeGreaterThan(-1);
  expect(text.indexOf('Potassium')).toBeLessThan(text.indexOf('Sodium'));
  expect(text).toContain('Acknowledged');
});

// ---------------- 0480 ----------------

describe('BUG-0480 /dispensing?show= opens that prescription', () => {
  const RX = '00000000-0000-4000-8000-0000000000a1';
  const rx = { resource: { resourceType: 'MedicationRequest', id: RX, status: 'active', intent: 'order', encounter: { reference: 'Encounter/e1' }, subject: { reference: `Patient/${P}`, display: 'Zzfirst Example (OpenMRS ID: TEST-475)' }, authoredOn: new Date().toISOString(), medicationReference: { reference: 'Medication/m1', display: 'Amoxicillin 500mg' }, dispenseRequest: { quantity: { value: 10, unit: 'Tablet' }, validityPeriod: { start: new Date().toISOString() } } } };
  const open = (id: string) => {
    server((url) => (url.includes('MedicationRequest') ? { resourceType: 'Bundle', entry: [rx] } : undefined));
    render(world(<DispensingScreen />, `/dispensing?show=${id}`));
  };
  it('in the list: its sheet; closed, it stays closed', async () => {
    open(RX);
    const sheet = await screen.findByRole('dialog', { name: /Amoxicillin 500mg/ });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await wait(100);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('not in the list: says so', async () => {
    open('gone');
    expect(await screen.findByText(/It is not in this list\./)).toBeInTheDocument();
  });
});

// ---------------- the rules, in the source ----------------

describe('source checks', () => {
  const files = walk('.'); // the whole src, no folder left out
  function walk(dir: string): Array<string> {
    return fs.readdirSync(path.join(__dirname, dir), { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? walk(path.join(dir, f.name)) : /\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) ? [path.join(dir, f.name)] : []));
  }
  const read = (f: string) => fs.readFileSync(path.join(__dirname, f), 'utf8');

  it('0475: no close refuses while a save is unanswered', () => {
    const found: Array<string> = [];
    for (const f of files) {
      const s = read(f);
      for (const m of s.matchAll(/(on(?:Close|Leave|Back|Cancel)|close|requestClose)\s*=\s*\{?\s*(?:\(\)\s*=>\s*)?\(?!?(busy|saving|sending|submitting)\b\s*(\?|&&|\|\|)/g)) {
        found.push(`${f}: ${m[0]}`);
      }
      for (const m of s.matchAll(/<Button\b(?:(?!<\/Button>)[\s\S]){0,400}?<\/Button>/g)) {
        if (/disabled=\{[^}]*\b(busy|saving)\b/.test(m[0]) && (/t\('(cancel|back|close|keep|notNow|keepIt|otKeep)'/.test(m[0]) || /onClick=\{(?:\(\) => )?(?:props\.)?(onClose|onCancel|onLeave|requestClose|close|guard\.requestClose)\b/.test(m[0]))) {
          found.push(`${f}: ${m[0].slice(0, 90)}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('0496: words about "none" in a plain paragraph go through EmptyLine, EmptyNote, NoneText or useNone', () => {
    const KEYS = ['noEncounters', 'noLabResultsYet', 'noPending', 'noGuardianLinked', 'consentNoneYet', 'noCriticalInWindow', 'noPatientFlags', 'noNotesInEpisode', 'noFacts', 'noRecords', 'nothingInEpisode', 'immNothingDue', 'noProxy', 'noPcp', 'nothingRecordedYet', 'headerNoGuardian', 'noVisitsYet'];
    const all = files.map((f) => read(f)).join('\n');
    for (const k of KEYS) {
      expect(all).toMatch(new RegExp(`(<NoneText>\\s*\\{|none\\.say\\()t\\('${k}'`));
      expect(all).not.toMatch(new RegExp(`<p[^>]*>\\s*\\{t\\('${k}'`));
    }
    expect(all).not.toMatch(/meta=\{String\((active|waiting|here|upcoming|pendingRows|withStaff|needsVitals)\.length\)\}/);
  });

  it('0478: every write that ends or removes a record marks it', () => {
    const NAMES: Record<string, Array<string>> = {
      'resources/conditions.resource.ts': ['condition|'], 'resources/programs.resource.ts': ['enrolment-end|', 'enrolment-state|'],
      'resources/appointments.resource.ts': ['check-in|'], 'resources/lab-worklist.resource.ts': ['lab-status|'],
      'resources/attachments.resource.ts': ['attachment-delete|'], 'resources/order-templates.resource.ts': ['ot-retire|'],
    };
    for (const [f, keys] of Object.entries(NAMES)) {
      keys.forEach((k) => expect(read(f)).toMatch(new RegExp(`ending\\(\\w+, saveAndSettle\\(\\{\\s*key: \`${k.replace('|', '\\|')}`)));
    }
    for (const f of fs.readdirSync(path.join(__dirname, 'resources')).filter((x) => /\.ts$/.test(x) && !/test|credentialing|pending-order|order-templates|order-ack|episodes|ward|queue\.resource|allergies|attachments/.test(x))) {
      read(`resources/${f}`).split('\n').forEach((line) => {
        if (/openmrsFetch\(.*method: 'DELETE'/.test(line)) {
          expect(`${f}: ${line}`).toMatch(/ending\(/);
        }
      });
    }
  });
});
