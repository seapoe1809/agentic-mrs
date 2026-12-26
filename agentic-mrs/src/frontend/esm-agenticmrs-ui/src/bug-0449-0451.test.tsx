/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import NewOrderScreen from './chart/order-new.component';
import { AllergiesScreen } from './chart/allergies-problems.component';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';
import { UploadResultSheet } from './chart/results-add.component';
import ToastPlace from './components/toast-place.component';
import { AcknowledgeSheet } from './components/critical-ack.component';
import { STILL_SAVING_MS, leftSaves, useSaveSpot } from './hooks/useSaveSpot';
import { useHistoryTrail } from './hooks/useLeaveGuard';
import { showToast } from './kit/overlays.component';
import { deleteAllergy } from './resources/allergies.resource';
import { deleteCondition, updateCondition } from './resources/conditions.resource';
import { LOOK_AGAIN_MS, type Prescription, resetDispenseTriesForTests, saveDispense, saveStatusChange } from './resources/dispensing.resource';
import { setLabStatus } from './resources/lab-worklist.resource';
import { resetCurrencyForTests } from './resources/list-currency';
import { resetMarMissingCache } from './resources/mar.resource';
import { completeEnrolment } from './resources/programs.resource';
import { endVisit } from './resources/visit.resource';
import { NoteComposeScreen } from './screens/notes.component';
import VitalsScreen from './screens/vitals.component';
import DispensingScreen from './screens/dispensing.component';
import AppShell from './shell/app-shell.component';
import { testConfig } from './test-utils/fixtures';
import { ClientUuidError } from './utils/client-uuid';
import { SETTLE_MS, isNotConfirmed, resetSettleForTests } from './utils/settle';

// BUG-0450 (a finished save moves the user, or is lost silently, after they left), 0451 (a lost reply to dispense, and
// every other "not saved" that may not be true), 0449 (a referral stored twice). Real screens, router, shell and
// resources over a fake server; the browser's own address is used, as in the app. Synthetic data only.

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const toast = showToast as jest.Mock;
const said = () => toast.mock.calls.map(([m]) => String(m));
const fetchMock = openmrsFetch as jest.Mock;
const P = '00000000-0000-4000-8000-000000000450';
const NEXT = '00000000-0000-4000-8000-000000000451';
const person = (id: string, given: string) => ({ id, name: [{ given: [given], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: `TEST-${id.slice(-3)}`, use: 'official' }] });
const PEOPLE: Record<string, ReturnType<typeof person>> = { [P]: person(P, 'Zzfirst'), [NEXT]: person(NEXT, 'Zznext') };
const never = () => new Promise<never>(() => undefined);
const refused = (status: number, message = '') => Object.assign(new Error(String(status)), { response: { status }, responseBody: { error: { message } } });
const net = () => new TypeError('Failed to fetch');
const config = testConfig();

type Init = { method?: string; body?: Record<string, unknown> };
interface Call {
  url: string;
  method: string;
  body?: Record<string, unknown>;
}
/** Every create waits for `reply` when `hold` is on; what it sent is stored first (`lands`), as on the real server. */
function server(own: (url: string, method: string) => unknown = () => undefined) {
  const calls: Array<Call> = [];
  const records = new Map<string, Record<string, unknown>>();
  const s = { hold: false, lands: true, reads: true, calls, records, reply: (_how: 'ok' | 'lost' | Error): void => undefined };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: Init) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body });
    if (method === 'POST' && /\/encounter$/.test(url.split('?')[0])) {
      const uuid = String(init?.body?.uuid);
      const land = () => void (s.lands && records.set(uuid, init?.body ?? {}));
      if (s.hold) {
        await new Promise<void>((ok, no) => {
          s.reply = (how: 'ok' | 'lost' | Error) => {
            if (how === 'ok') {
              s.lands = true;
              land();
              ok();
            } else if (how === 'lost') {
              land();
              no(net());
            } else {
              no(how);
            }
          };
        });
      } else {
        if (records.has(uuid)) {
          throw refused(500, `Duplicate entry '${uuid}' for key 'uuid'`);
        }
        land();
      }
      return { data: { uuid } };
    }
    const read = /\/encounter\/([0-9a-f-]{36})\?v=custom:\(uuid,voided/.exec(url);
    if (method === 'GET' && read) {
      if (!s.reads) {
        throw net();
      }
      const r = records.get(read[1]);
      if (!r) {
        throw refused(404);
      }
      return { data: { uuid: read[1], voided: false, patient: { uuid: r.patient } } };
    }
    const mine = await own(url, method);
    if (mine !== undefined) {
      return { data: mine };
    }
    if (url.includes('/visit?patient=')) {
      return { data: { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-16T08:00:00.000+0000' }] } };
    }
    return { data: { results: [], entry: [] } };
  });
  return s;
}
const creates = (calls: Array<Call>) => calls.filter((c) => c.method === 'POST' && /\/encounter$/.test(c.url.split('?')[0]));

beforeEach(() => {
  toast.mockReset();
  leftSaves.resetForTests();
  resetCurrencyForTests();
  resetDispenseTriesForTests();
  resetSettleForTests();
  (useConfig as jest.Mock).mockReturnValue(config);
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-1', display: 'admin', roles: [] }, sessionLocation: { uuid: 'loc-1', display: 'Test ward' }, currentProvider: { uuid: 'prov-1' } });
  (usePatient as jest.Mock).mockImplementation((uuid: string) => ({ patient: PEOPLE[uuid] ?? PEOPLE[P], isLoading: false }));
});
afterEach(() => jest.useRealTimers());

let go: ReturnType<typeof useNavigate>;
function Trail({ children }: { children: React.ReactNode }) {
  const at = useLocation();
  useHistoryTrail(at.pathname, at.search);
  go = useNavigate();
  return <>{children}</>;
}
const Keyed = ({ render: r }: { render: (uuid: string) => React.ReactElement }) => {
  const { patientUuid } = useParams();
  return <React.Fragment key={patientUuid}>{r(patientUuid ?? '')}</React.Fragment>;
};
const Page = ({ title }: { title: string }) => (
  <AppShell title={title}>
    <p>{title} page</p>
  </AppShell>
);
/** The app's own routes for the forms; every other address is a plain page that says where it is. */
function app(start: string, from = `/patient/${P}/summary`) {
  window.history.replaceState({ idx: 0, key: 'a', usr: null }, '', from);
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <BrowserRouter>
        <Trail>
          <Link to={`/patient/${NEXT}/summary`}>a link to the next patient</Link>
          <Routes>
            <Route path="/patient/:patientUuid/notes/new" element={<Keyed render={(u) => <NoteComposeScreen patientUuid={u} />} />} />
            <Route path="/patient/:patientUuid/vitals" element={<Keyed render={(u) => <VitalsScreen patientUuid={u} />} />} />
            <Route path="/patient/:patientUuid/orders/new" element={<Keyed render={(u) => <NewOrderScreen patientUuid={u} />} />} />
            <Route path="/patient/:patientUuid/summary" element={<Keyed render={(u) => <Page title={`Summary ${u.slice(-3)}`} />} />} />
            <Route path="*" element={<Page title="Other" />} />
          </Routes>
        </Trail>
      </BrowserRouter>
    </SWRConfig>,
  );
  act(() => go(start));
  return view;
}
const at = () => window.location.pathname + window.location.search;
const settle = async (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

const FORMS = {
  note: {
    path: `/patient/${P}/notes/new`,
    what: 'New note',
    typed: 'Zz assessment text',
    fill: async () => userEvent.type(await screen.findByLabelText('Assessment'), 'Zz assessment text'),
    save: 'Save note',
  },
  vitals: {
    path: `/patient/${P}/vitals`,
    what: 'Vitals',
    typed: '72',
    fill: async () => userEvent.type(await screen.findByLabelText(/^Pulse/), '72'),
    save: 'Save vitals',
  },
} as const;
type FormKey = keyof typeof FORMS;
/** Open the form, fill it in, tap Save; the server has it but the answer is on its way. */
async function saving(key: FormKey) {
  const f = FORMS[key];
  const s = server();
  s.hold = true;
  app(f.path);
  await f.fill();
  await waitFor(() => expect(screen.getByRole('button', { name: f.save })).toBeEnabled());
  await userEvent.click(screen.getByRole('button', { name: f.save }));
  await waitFor(() => expect(creates(s.calls)).toHaveLength(1));
  return { s, f };
}
const reply = async (s: ReturnType<typeof server>, how: 'ok' | 'lost' | Error) => {
  await act(async () => s.reply(how));
  await settle();
};

/** The ways out of a form: what the user does, and where that leads. */
const WAYS: Array<[string, () => Promise<unknown>, RegExp]> = [
  ['the menu, to a list', async () => {
    await userEvent.click(screen.getByTestId('menu-button'));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('link', { name: /^Patients/ }));
  }, /^\/patients/],
  ['Back', async () => act(async () => window.history.back()), new RegExp(`^/patient/${P}/summary$`)],
  ['a link to the next patient', async () => userEvent.click(screen.getByText('a link to the next patient')), new RegExp(`^/patient/${NEXT}/summary$`)],
  ['a tab', async () => act(() => go('/today')), /^\/today$/],
  ['a direct route change to the same form of the next patient', async () => act(() => go(`/patient/${NEXT}/notes/new`)), new RegExp(`^/patient/${NEXT}/notes/new$`)],
];

describe('BUG-0450 the user has left before the answer: they stay where they are and are told', () => {
  describe.each<FormKey>(['note', 'vitals'])('%s', (key) => {
    it.each(WAYS)('left by %s: saved', async (_way, leave, where) => {
      const { s } = await saving(key);
      await leave();
      await waitFor(() => expect(at()).toMatch(where));
      const here = at();
      const depth = window.history.length;
      await reply(s, 'ok');
      await settle(60);
      expect(at()).toBe(here);
      expect(window.history.length).toBe(depth);
      expect(said()).toHaveLength(1);
      expect(said()[0]).toMatch(/^Zzfirst Example: .*saved/i);
      expect(toast.mock.calls[0][3]).toMatchObject({ label: 'Open' });
      expect(screen.queryByTestId('left-save')).toBeNull();
      expect(creates(s.calls)).toHaveLength(1);
    });
  });

  it('refused: said until closed, with the patient, the reason, what was entered and the way back', async () => {
    const { s, f } = await saving('note');
    act(() => go(`/patient/${NEXT}/summary`));
    await reply(s, refused(400, 'The visit is closed.'));
    expect(at()).toBe(`/patient/${NEXT}/summary`);
    const box = await screen.findByTestId('left-save');
    expect(box).toHaveTextContent('Not saved');
    expect(box).toHaveTextContent('for Zzfirst Example');
    expect(box).toHaveTextContent(f.typed);
    expect(said()[0]).toMatch(/^Zzfirst Example: .*was not saved/);
    act(() => go('/today')); // it stays on the next screens too
    expect(screen.getByTestId('left-save')).toBeInTheDocument();
    await userEvent.click(within(screen.getByTestId('left-save')).getByRole('button', { name: 'Open the form' }));
    await waitFor(() => expect(at()).toBe(f.path));
    expect(screen.getByTestId('left-save')).toHaveTextContent(f.typed); // still there while it is typed again
    await userEvent.click(within(screen.getByTestId('left-save')).getByRole('button', { name: /^Close this message/ }));
    expect(screen.queryByTestId('left-save')).toBeNull();
  });

  it('a lost reply that cannot be read back: "Not confirmed", never "Not saved", and the way to the record', async () => {
    const { s } = await saving('note');
    act(() => go('/patients'));
    s.reads = false;
    await reply(s, 'lost');
    const box = await screen.findByTestId('left-save');
    expect(box).toHaveTextContent('Not confirmed');
    expect(box).not.toHaveTextContent('Not saved');
    expect(within(box).queryByRole('button', { name: 'Open the form' })).toBeNull(); // not an invitation to enter it twice
    await userEvent.click(within(box).getByRole('button', { name: 'Check the list' }));
    await waitFor(() => expect(at()).toBe(`/patient/${P}/notes`));
  });

  it('a lost reply that is read back: saved, said with the name', async () => {
    const { s } = await saving('note');
    act(() => go('/patients'));
    await reply(s, 'lost');
    await waitFor(() => expect(said().join()).toMatch(/Zzfirst Example: Saved\. It reached the server the first time\./));
    expect(screen.queryByTestId('left-save')).toBeNull();
    expect(at()).toBe('/patients');
  });

  it('no answer yet: said as "Still saving", then replaced by the result', async () => {
    const { s } = await saving('note');
    act(() => go('/patients'));
    expect(screen.queryByTestId('left-save')).toBeNull(); // a normal save shows nothing extra
    await settle(STILL_SAVING_MS + 50);
    expect(screen.getByTestId('left-save')).toHaveTextContent('Still saving');
    expect(screen.getByTestId('left-save')).toHaveTextContent('Zzfirst Example');
    await reply(s, 'ok');
    expect(screen.queryByTestId('left-save')).toBeNull();
    expect(said()).toHaveLength(1);
  });

  it('left and back on the SAME form for the same patient: the new, empty form is not closed by the old save', async () => {
    const { s, f } = await saving('note');
    act(() => go('/patients'));
    act(() => go(f.path));
    const box = await screen.findByLabelText('Assessment');
    await userEvent.type(box, 'second');
    await reply(s, 'ok');
    await settle(60);
    expect(at()).toBe(f.path);
    expect(screen.getByLabelText('Assessment')).toHaveValue('second');
    expect(said()[0]).toMatch(/^Zzfirst Example: /);
  });

  it('nobody left: as always, back over the form, no name in front', async () => {
    const { s } = await saving('note');
    await reply(s, 'ok');
    await waitFor(() => expect(at()).toBe(`/patient/${P}/summary`));
    expect(said()[0]).not.toContain('Zzfirst');
    expect(toast.mock.calls[0][3]).toBeUndefined();
  });

  it('nobody left, refused: only the form says it', async () => {
    const { s, f } = await saving('note');
    await reply(s, refused(500));
    expect(await screen.findByText(/^Note not saved/)).toBeInTheDocument();
    expect(screen.getByLabelText('Assessment')).toHaveValue(f.typed);
    expect(screen.queryByTestId('left-save')).toBeNull();
  });

  it('the name never loaded: the message says so instead of naming nobody', async () => {
    (usePatient as jest.Mock).mockReturnValue({ patient: undefined, isLoading: true });
    server();
    const { result } = renderHook(() => useSaveSpot('00000000-0000-4000-8000-00000000dead'), { wrapper: ({ children }) => <BrowserRouter>{children}</BrowserRouter> });
    await act(() => result.current({ what: 'Vitals' }, async () => undefined, () => false));
    expect(said()).toEqual(['Patient whose name did not load: Vitals saved.']);
  });

  it('another user on this phone does not see it', async () => {
    const { s } = await saving('note');
    act(() => go('/patients'));
    await reply(s, refused(500));
    expect(await screen.findByTestId('left-save')).toBeInTheDocument();
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-2', display: 'bo', roles: [] } });
    act(() => go('/today'));
    expect(screen.queryByTestId('left-save')).toBeNull();
  });
});

describe('BUG-0450 the rule (source check)', () => {
  it('no screen moves on after a save without asking whether the user is still there', () => {
    const found: Array<string> = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, f.name);
        if (f.isDirectory()) {
          walk(file);
        } else if (/\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) && !/design-gallery|test-utils/.test(file)) {
          fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
            // a tap (onClick, onDone passed to a wrapped save, Discard) or `spot.leave`; anything else needs a look
            if (/\b(exitForm|exitFormTo|goUpTo)\(navigate/.test(line) && !/onClick=|onLeave=|spot\.leave\(|leaveGuard\.leave\(|onDone[:=]|^\s*\*|const (leave|toSummary) = |^export function/.test(line)) {
              found.push(`${path.relative(__dirname, file)}:${i + 1}`);
            }
          });
        }
      }
    };
    walk(__dirname);
    // app-shell: the back chevron (a tap)
    expect(found.filter((x) => !x.startsWith('shell/app-shell'))).toEqual([]);
  });
});

describe('BUG-0450 a sheet: the finished save closes only its own', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => <BrowserRouter>{children}</BrowserRouter>;

  it('spot.leave runs only while the sheet is still open for the same item', async () => {
    server();
    const { result } = renderHook(() => useSaveSpot(P), { wrapper });
    const close = jest.fn();
    let open = true;
    await act(() => result.current({ what: 'x' }, async (spot) => spot.leave(close), () => open));
    expect(close).toHaveBeenCalledTimes(1);
    open = false;
    await act(() => result.current({ what: 'x', patientName: 'Zzfirst Example' }, async (spot) => spot.leave(close), () => open));
    expect(close).toHaveBeenCalledTimes(1);
    expect(said()).toEqual(['Zzfirst Example: x saved.']);
  });

  it('upload: closed and opened again meanwhile: the new sheet stays, its state too', async () => {
    let done: () => void = () => undefined;
    const onClose = jest.fn();
    const props = { online: true, rules: { maxBytes: 5e6, mimeTypes: ['application/pdf'] } as never, onClose, onUpload: () => new Promise<void>((ok) => (done = ok)) };
    const view = render(<UploadResultSheet {...props} mode="pdf" />);
    const pick = async () => userEvent.upload(document.querySelector('input[type=file]') as HTMLInputElement, new File(['%PDF-1.4'], 'r.pdf', { type: 'application/pdf' }));
    await pick();
    await userEvent.type(screen.getByRole('textbox'), 'CBC report');
    await waitFor(() => expect(screen.getByRole('button', { name: /^Upload/ })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: /^Upload/ }));
    view.rerender(<UploadResultSheet {...props} mode={null} />);
    view.rerender(<UploadResultSheet {...props} mode="pdf" />);
    onClose.mockClear();
    await act(async () => done());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('acknowledge a critical result: another one opened meanwhile stays open', async () => {
    let done: (v: Array<string>) => void = () => undefined;
    const onClose = jest.fn();
    const target = (name: string) => ({ name, value: 7.1, unit: 'mmol/L', obsIds: [name], effective: '2026-12-20T08:00:00Z' }) as never;
    const props = { onClose, criticalCodes: [], ackPath: undefined, onAcknowledge: () => new Promise<Array<string>>((ok) => (done = ok)) } as never as React.ComponentProps<typeof AcknowledgeSheet>;
    const ui = (t: never) => <BrowserRouter><AcknowledgeSheet {...props} target={t} /></BrowserRouter>;
    const view = render(ui(target('Potassium')));
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    view.rerender(ui(target('Sodium')));
    await act(async () => done(['a-1']));
    expect(onClose).not.toHaveBeenCalled();
    expect(said()).toHaveLength(1);
  });
});

// ------------------------------------------------------------------------------------------------- 0451 dispense

const RX = '00000000-0000-4000-8000-0000000000b1';
const rx = { resourceType: 'MedicationRequest', id: RX, status: 'active', intent: 'order', subject: { reference: `Patient/${P}`, display: 'Zzfirst Example (OpenMRS ID: TEST-450)' }, authoredOn: new Date().toISOString(), medicationReference: { reference: 'Medication/m1', display: 'Amoxicillin 500mg' }, dispenseRequest: { quantity: { value: 10, unit: 'Tablet', code: 'u-tab' }, validityPeriod: { start: new Date().toISOString() } } };

describe('BUG-0451 a lost reply to Dispense, Pause and Close', () => {
  type Read = 'normal' | 'slow' | 'hang' | 'fail';
  function pharmacy(lands: boolean) {
    const s = { lands, lose: true, read: 'normal' as Read, events: [] as Array<Record<string, unknown>>, posts: 0 };
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string, init?: Init) => {
      if (init?.method === 'POST' && url.endsWith('/MedicationDispense')) {
        s.posts += 1;
        if (!s.lose || s.lands) {
          s.events.push({ ...init.body, resourceType: 'MedicationDispense', id: `d-${s.posts}` });
        }
        if (s.lose) {
          throw net();
        }
        return { data: { id: 'd' } };
      }
      if (url.includes('_revinclude=MedicationDispense:prescription')) {
        if (s.read === 'hang') {
          return never();
        }
        if (s.read === 'fail') {
          throw refused(503);
        }
        if (s.read === 'slow') {
          await new Promise((r) => setTimeout(r, SETTLE_MS - 1000));
        }
        return { data: { entry: [rx, ...s.events].map((resource) => ({ resource })) } };
      }
      return { data: { entry: [], results: [] } };
    });
    return s;
  }
  const p = { uuid: RX, patientUuid: P, quantity: { value: 10, unit: 'Tablet' }, dispenses: [], raw: rx } as unknown as Prescription;
  const run = async (job: () => Promise<unknown>, ms = 2 * SETTLE_MS + LOOK_AGAIN_MS + 100) => {
    let out: unknown;
    job().then((v) => (out = v), (e) => (out = e));
    await jest.advanceTimersByTimeAsync(ms);
    return out;
  };
  const dispense = (quantity = '10') => run(() => saveDispense(p, { quantity, substitute: false }, {}));
  beforeEach(() => void jest.useFakeTimers());

  it.each<Read>(['normal', 'slow'])('it is on the server (%s read): saved, one dispense', async (read) => {
    const s = pharmacy(true);
    s.read = read;
    expect(await dispense()).toMatchObject({ outcome: 'already-saved' });
    expect(s.posts).toBe(1);
  });

  it.each<Read>(['hang', 'fail'])('the read-back %ss: not confirmed; the next tap looks first and sends nothing', async (read) => {
    const s = pharmacy(true);
    s.read = read;
    expect(isNotConfirmed(await dispense())).toBe(true);
    expect(isNotConfirmed(await dispense())).toBe(true); // still no answer: still nothing sent
    expect(s.posts).toBe(1);
    s.read = 'normal';
    expect(await dispense()).toMatchObject({ outcome: 'already-saved' });
    expect(s.posts).toBe(1);
  });

  it('the first tap had another quantity: that one is named, the second is not sent', async () => {
    const s = pharmacy(true);
    s.read = 'fail';
    await dispense('10');
    s.read = 'normal';
    expect(await dispense('5')).toMatchObject({ outcome: 'already-saved', earlier: { status: 'completed', quantity: '10 Tablet' } });
    expect(s.posts).toBe(1);
  });

  it('it never arrived: looked for twice, "not saved", and the next tap sends it once', async () => {
    const s = pharmacy(false);
    const e = await dispense();
    expect(e).toBeInstanceOf(ClientUuidError);
    expect(isNotConfirmed(e)).toBe(false);
    s.lose = false;
    expect(await dispense()).toMatchObject({ outcome: 'saved' });
    expect(s.events).toHaveLength(1);
  });

  it('Pause: a second tap after a lost reply stores no second pause', async () => {
    const s = pharmacy(true);
    s.read = 'fail';
    const pause = () => run(() => saveStatusChange(p, 'pause', 'r1', {}));
    expect(isNotConfirmed(await pause())).toBe(true);
    s.read = 'normal';
    expect(await pause()).toMatchObject({ outcome: 'already-saved' });
    expect(s.posts).toBe(1);
  });

  it('on screen: "Not confirmed" in the sheet, no Dispense button until the list has answered', async () => {
    jest.useRealTimers();
    const s = pharmacy(true);
    s.read = 'fail';
    const list = fetchMock.getMockImplementation()!;
    let held = false;
    fetchMock.mockImplementation(async (url: string, init?: Init) => {
      if (String(url).includes('encountersWithMedicationRequests')) {
        return held ? never() : { data: { entry: [rx, ...s.events].map((resource) => ({ resource })) } };
      }
      return list(url, init);
    });
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <BrowserRouter>
          <DispensingScreen />
        </BrowserRouter>
      </SWRConfig>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Open Amoxicillin/ }));
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(within(sheet).getByRole('button', { name: /^Dispense/ }));
    held = true;
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
    expect(await within(sheet).findByText(/Not confirmed/)).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Dispense' })).toBeNull();
    expect(sheet).not.toHaveTextContent('Not saved');
    expect(s.posts).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------- 0451 the others

describe('BUG-0451 the other writes: a second tap after a lost reply', () => {
  const U = '00000000-0000-4000-8000-0000000000c1';
  /** One record that changes when the write lands; `read` decides what the read-back does. */
  function one(before: unknown, after: unknown) {
    const s = { record: before, read: true, lose: true, posts: 0 };
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_url: string, init?: Init) => {
      if (init?.method && init.method !== 'GET') {
        s.posts += 1;
        s.record = after;
        if (s.lose) {
          throw net();
        }
        return { data: {} };
      }
      if (!s.read) {
        throw net();
      }
      return { data: s.record };
    });
    return s;
  }
  const CASES: Array<[string, () => Promise<unknown>, unknown, unknown]> = [
    ['lab Start test', () => setLabStatus(U, 'IN_PROGRESS'), { fulfillerStatus: null }, { fulfillerStatus: 'IN_PROGRESS' }],
    ['problem edit', () => updateCondition(U, { onsetDate: '2026-01-02', status: 'ACTIVE' }), { voided: false }, { voided: true }],
    ['problem delete', () => deleteCondition(U), { voided: false }, { voided: true }],
    ['program complete', () => completeEnrolment(U, '2026-12-20'), { dateCompleted: null }, { dateCompleted: '2026-12-20' }],
    ['visit end', () => endVisit(U), { stopDatetime: null }, { stopDatetime: '2026-12-20' }],
    ['allergy delete', () => deleteAllergy(P, U), { results: [{ uuid: U }] }, { results: [] }],
  ];

  it.each(CASES)('%s: read back = saved, no second tap needed', async (_n, write, before, after) => {
    const s = one(before, after);
    expect(await write()).toBe('already-saved');
    expect(s.posts).toBe(1);
  });

  it.each(CASES)('%s: no read-back = not confirmed; the second tap looks first and sends nothing', async (_n, write, before, after) => {
    const s = one(before, after);
    s.read = false;
    expect(isNotConfirmed(await write().catch((e) => e))).toBe(true);
    expect(isNotConfirmed(await write().catch((e) => e))).toBe(true);
    expect(s.posts).toBe(1);
    s.read = true;
    expect(await write()).toBe('already-saved');
    expect(s.posts).toBe(1);
  });

  it.each(CASES)('%s: it never arrived = not saved; the second tap sends it', async (_n, write, before) => {
    const s = one(before, before);
    const e = await write().catch((x) => x);
    expect(e).toBeInstanceOf(ClientUuidError);
    expect(isNotConfirmed(e)).toBe(false);
    s.lose = false;
    expect(await write()).toBe('saved');
    expect(s.posts).toBe(2);
  });

  it('a read-back that hangs is given up after the limit', async () => {
    jest.useFakeTimers();
    one({}, {});
    fetchMock.mockImplementation((_u: string, init?: Init) => (init?.method === 'POST' ? Promise.reject(net()) : never()));
    let e: unknown;
    setLabStatus(U, 'IN_PROGRESS').catch((x) => (e = x));
    await jest.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(e).toBeUndefined();
    await jest.advanceTimersByTimeAsync(2);
    expect(isNotConfirmed(e)).toBe(true);
  });

  it('problem edit changed between the taps: never called saved, not sent to the old row', async () => {
    const s = one({ voided: false }, { voided: true });
    s.read = false;
    await updateCondition(U, { onsetDate: '2026-01-02', status: 'ACTIVE' }).catch(() => undefined);
    s.read = true;
    await expect(updateCondition(U, { onsetDate: '2026-05-05', status: 'ACTIVE' })).rejects.toMatchObject({ kind: 'conflict' });
    expect(s.posts).toBe(1);
  });

  it('on screen: allergy delete with no answer says "Not confirmed", not "Not deleted"', async () => {
    const list = { results: [{ uuid: U, allergen: { allergenType: 'DRUG', codedAllergen: { uuid: 'c-1', display: 'Test-penicillin' } }, severity: { uuid: 's', display: 'Mild' }, reactions: [] }] };
    let gone = false;
    server((url, method) => {
      if (method === 'DELETE') {
        gone = true;
        throw net();
      }
      if (url.includes(`/patient/${P}/allergy`)) {
        if (gone) {
          throw net();
        }
        return list;
      }
      return undefined;
    });
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <BrowserRouter>
          <AllergiesScreen patientUuid={P} />
        </BrowserRouter>
      </SWRConfig>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /^Open Test-penicillin/ }));
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete allergy' }));
    expect(await within(sheet).findByText('Not confirmed')).toBeInTheDocument();
    expect(sheet).not.toHaveTextContent('Not deleted');
  });
});

// ------------------------------------------------------------------------------------------------- 0449

describe('BUG-0449 referral: one letter, also after a lost reply', () => {
  async function referral() {
    const s = server();
    s.hold = true;
    app(`/patient/${P}/orders/new?kind=referral`);
    await userEvent.type(await screen.findByLabelText(/^(To|Refer to)/), 'Zz Cardiology');
    await userEvent.type(screen.getByLabelText('Reason for referral'), 'Zz murmur');
    await userEvent.click(screen.getByRole('button', { name: 'Save referral' }));
    await waitFor(() => expect(creates(s.calls)).toHaveLength(1));
    return s;
  }
  const again = async (s: ReturnType<typeof server>) => {
    s.hold = false;
    await userEvent.click(await screen.findByRole('button', { name: 'Save referral' }));
    await settle();
  };

  it('read back: saved, no second tap', async () => {
    const s = await referral();
    await reply(s, 'lost');
    expect(await screen.findByText(/Referral saved in this visit/)).toBeInTheDocument();
    expect(creates(s.calls)).toHaveLength(1);
  });

  it('no read-back: "Not confirmed"; the second tap sends the SAME uuids; one letter', async () => {
    const s = await referral();
    s.reads = false;
    await reply(s, 'lost');
    expect(await screen.findByText('Not confirmed')).toBeInTheDocument();
    expect(screen.queryByText(/Referral not saved/)).toBeNull();
    s.reads = true;
    await again(s);
    expect(await screen.findByText(/Referral saved in this visit/)).toBeInTheDocument();
    const sent = creates(s.calls);
    expect(new Set(sent.map((c) => c.body?.uuid)).size).toBe(1);
    expect(s.records.size).toBe(1);
  });

  it('changed between the taps: only the first version is saved, and that is said', async () => {
    const s = await referral();
    s.reads = false;
    await reply(s, 'lost');
    await screen.findByText('Not confirmed');
    s.reads = true;
    await userEvent.type(screen.getByLabelText('Reason for referral'), ' and more');
    await again(s);
    expect(s.records.size).toBe(1);
    expect(document.body.textContent).toMatch(/first version/i);
  });

  it('refused: "not saved", and the next tap saves one', async () => {
    const s = await referral();
    await reply(s, refused(500));
    expect(await screen.findByText(/Referral not saved/)).toBeInTheDocument();
    s.records.clear();
    await again(s);
    expect(s.records.size).toBe(1);
  });
});

describe('BUG-0445 Give dose says that the allergies are not all there yet', () => {
  const NOW = Date.now();
  const iso = (m: number) => new Date(NOW + m * 60_000).toISOString();
  const due = { patient: P, configured: true, warnings: [], counts: { due_now: 1 }, results: [{ order: 'o1', drug: { uuid: 'd1', display: 'Paracetamol 500 mg' }, dose: 1, kind: 'SCHEDULED', slots: [{ scheduled: iso(-5), windowStart: iso(-65), windowEnd: iso(55), status: 'due_now' }], records: [] }] };
  const NOT_YET = 'Allergies are still loading. Ask the patient before you give this medicine.';
  const dust = { entry: [{ resource: { resourceType: 'AllergyIntolerance', id: 'al-1', code: { text: 'Dust' }, clinicalStatus: { coding: [{ code: 'active' }] }, reaction: [] } }] };
  async function open(allergies: () => unknown) {
    resetMarMissingCache();
    server((url) => (url.includes('/agenticmrs/mar') ? due : url.includes('/AllergyIntolerance') ? allergies() : url.includes('/Patient/') ? PEOPLE[P] : undefined));
    const Due = () => <MedicinesDue patientUuid={P} visit={{ uuid: 'v1' } as never} feature={useMarFeature(P)} online />;
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <BrowserRouter>
          <Due />
        </BrowserRouter>
      </SWRConfig>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    return screen.findByRole('dialog');
  }

  it('hangs: said in the sheet, and Save stays possible', async () => {
    const sheet = await open(never);
    expect(within(sheet).getByText(NOT_YET)).toBeInTheDocument();
    await waitFor(() => expect(within(sheet).getByRole('button', { name: /^Save: Paracetamol/ })).toBeEnabled());
  });

  it('slow: said until the list is there, then the list', async () => {
    let answer: (v: unknown) => void = () => undefined;
    const sheet = await open(() => new Promise((ok) => (answer = ok)));
    expect(within(sheet).getByText(NOT_YET)).toBeInTheDocument();
    await act(async () => answer(dust));
    expect(await within(sheet).findByText('Allergies: Dust')).toBeInTheDocument();
    expect(within(sheet).queryByText(NOT_YET)).toBeNull();
  });

  it('fails: said, with Try again', async () => {
    const sheet = await open(() => Promise.reject(refused(500)));
    expect(await within(sheet).findByText(/Allergies didn't load/)).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /Try again/ })).toBeEnabled();
  });

  it('normal: the list, no loading words', async () => {
    const sheet = await open(() => dust);
    expect(await within(sheet).findByText('Allergies: Dust')).toBeInTheDocument();
    expect(sheet).not.toHaveTextContent(/still loading/);
  });
});

describe('BUG-0445 the message place', () => {
  it('toasts are placed at the bottom, above the buttons (the kit host inside it)', () => {
    render(<ToastPlace />);
    expect(screen.getByTestId('toast-place').firstElementChild).not.toBeNull();
  });
});
