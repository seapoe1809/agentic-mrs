/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0089 lane B: H4 (docked long sheets), H6 (day of a dose time), H13 (dictation limit + resend), H23 (password
 * layout), H26 (messages), BUG-0404 (results in the summaries), BUG-0405 (menu roles), BUG-0407 (exact doses in Medicines
 * due), discard guard labels. Synthetic only.
 */
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from './test-utils/fixtures';
import { GlassMenu, MenuItem, MenuNote, MenuSeparator, Sheet } from './kit/overlays.component';
import { SwitchRow } from './kit/collections.component';
import { useDiscardGuard } from './components/discard-guard.component';
import { MedicinesDue, dueTime, useMarFeature } from './chart/medicines-due.component';
import { MAR, formatNumber, resetMarMissingCache, resetMyDoses, slotDoseText } from './resources/mar.resource';
import { VisitSummarySheet, mapVisitSummary, notResultConcepts, useSummaryWords, visitSummaryHtml } from './chart/visit-summary.component';
import { mapEmrConfig } from './resources/ward.resource';
import { DictateButton } from './notes-ai/dictation.component';
import { type ChartingClient, ChartingClientContext } from './notes-ai/charting-client';
import { toWav16k } from './notes-ai/wav';
import { SetPasswordView } from './screens/set-password.component';
import { MessagesInboxView, ThreadView } from './messages/messages.component';
import { newIdentity } from './messages/nostr';

jest.mock('./notes-ai/wav', () => ({ ...jest.requireActual('./notes-ai/wav'), toWav16k: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;
const wavMock = toWav16k as jest.Mock;
const session = (uuid = 'u-nurse') => ({ authenticated: true, user: { uuid, display: 'nurse1', person: { display: 'Asha Rao' }, roles: [] }, sessionLocation: { uuid: 'loc', display: 'Ward A' }, currentProvider: { uuid: 'prov' } });
const t = ((_k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? ''))) as never;

beforeEach(() => {
  fetchMock.mockReset();
  configMock.mockReturnValue(testConfig());
  sessionMock.mockReturnValue(session());
  wavMock.mockReset();
  wavMock.mockResolvedValue(new Blob(['RIFF'], { type: 'audio/wav' }));
});

// ---------------- H4 ----------------

describe('H4: a sheet taller than the screen docks its title and footer', () => {
  /** jsdom has no layout: the body wants `want` px and gets `room` px. */
  let want = 0;
  let room = 0;
  let resize: Array<() => void> = [];
  const originals = {
    rect: HTMLElement.prototype.getBoundingClientRect,
    sh: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!,
    ch: Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!,
  };
  const isBody = (el: Element) => el.classList.contains('stack');
  beforeEach(() => {
    resize = [];
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: () => void) {
        resize.push(cb);
      }
      observe() {}
      disconnect() {}
    };
    HTMLElement.prototype.getBoundingClientRect = function () {
      const height = isBody(this) ? (this.style.flexShrink === '0' ? want : Math.min(want, room)) : 0;
      return { height, width: 0, top: 0, left: 0, right: 0, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };
    Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get() { return isBody(this) ? want : 0; } });
    Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get() { return isBody(this) ? Math.min(want, room) : 0; } });
  });
  afterEach(() => {
    delete (window as unknown as { ResizeObserver?: unknown }).ResizeObserver;
    HTMLElement.prototype.getBoundingClientRect = originals.rect;
    Object.defineProperty(Element.prototype, 'scrollHeight', originals.sh);
    Object.defineProperty(Element.prototype, 'clientHeight', originals.ch);
  });
  const sheet = (props: Partial<React.ComponentProps<typeof Sheet>> = {}) => (
    <Sheet open onClose={jest.fn()} title="Add staff member" footer={<button type="button">Save</button>} {...props}>
      <input aria-label="Name" />
    </Sheet>
  );
  const foot = () => document.querySelector('[data-sheet-foot]') as HTMLElement;

  it('long: only the body scrolls (a named, focusable region); the footer is docked after it', () => {
    want = 1200;
    room = 500;
    render(sheet());
    const body = screen.getByRole('region', { name: 'Add staff member' });
    expect(body).toHaveClass('sheetBodyLong');
    expect(body).toHaveAttribute('tabindex', '0');
    expect(body).toHaveAttribute('data-scroll-body', 'true');
    expect(foot()).toHaveClass('sheetLongFoot');
    expect(foot().previousElementSibling).toBe(body);
    expect(within(body).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('short: as before, no region, no dock, the 16px gap', () => {
    want = 200;
    room = 500;
    render(sheet());
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(foot()).not.toHaveClass('sheetLongFoot');
    expect(foot().style.marginTop).toBe('16px');
  });

  it('content that grows, then shrinks, by itself docks and undocks; the scroll position is kept while it stays long', () => {
    want = 200;
    room = 500;
    render(sheet());
    want = 1200;
    act(() => resize.forEach((f) => f()));
    const body = screen.getByRole('region', { name: 'Add staff member' });
    body.scrollTop = 300;
    want = 1300;
    act(() => resize.forEach((f) => f()));
    expect(body.scrollTop).toBe(300);
    want = 200;
    act(() => resize.forEach((f) => f()));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('more content in a body that is already at its full height (no size change to observe) still docks', async () => {
    want = 500;
    room = 500;
    render(sheet());
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    want = 900;
    screen.getByLabelText('Name').parentElement!.appendChild(document.createElement('p'));
    expect(await screen.findByRole('region', { name: 'Add staff member' })).toBeInTheDocument();
  });

  it('keyboard or large text leaves no room: the body keeps a minimum height, so the sheet can scroll to it', () => {
    want = 1200;
    room = 10;
    render(sheet());
    expect(parseFloat(screen.getByRole('region').style.minHeight)).toBeGreaterThanOrEqual(100);
  });

  it('typing focus stays, Escape and the scrim still close; full and held sheets are not measured', async () => {
    want = 1200;
    room = 500;
    const onClose = jest.fn();
    const { rerender, unmount } = render(sheet({ onClose }));
    const name = screen.getByLabelText('Name');
    name.focus();
    rerender(sheet({ onClose, title: 'Add staff' }));
    expect(name).toHaveFocus();
    fireEvent.keyDown(name, { key: 'Escape' });
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    expect(onClose).toHaveBeenCalledTimes(2);
    unmount();
    const full = render(sheet({ full: true }));
    expect(screen.getByRole('region')).not.toHaveClass('sheetBodyLong');
    full.unmount();
    render(sheet({ ready: false }));
    expect(screen.getByRole('region')).not.toHaveClass('sheetBodyLong');
    expect(foot()).toHaveClass('sheetHeldFoot');
  });
});

// ---------------- Medicines due: H6, H4 top line, BUG-0407 ----------------

/** Local wall-clock time as ISO, so the cases hold in any timezone. */
const local = (d: number, h: number, m: number, month = 11) => new Date(2026, month, d, h, m).toISOString();
const NIGHT = new Date(2026, 11, 25, 3, 51);

function Panel({ at }: { at: Date }) {
  const feature = useMarFeature(PATIENT_UUID);
  return feature.shown ? <MedicinesDue patientUuid={PATIENT_UUID} visit={{ uuid: 'v' } as never} feature={feature} online now={at} /> : null;
}
function showDue(at: Date, slot: Record<string, unknown>, over: Record<string, unknown> = {}, birthDate = fakePatient.birthDate) {
  resetMarMissingCache();
  resetMyDoses();
  const item = {
    order: 'o1',
    drug: { uuid: 'd1', display: 'Metformin 1000mg' },
    concept: { uuid: 'c1', display: 'Metformin' },
    dose: 1,
    doseUnits: { display: 'Tablet' },
    route: { display: 'Oral' },
    kind: 'SCHEDULED',
    slots: [{ status: 'overdue', ...slot }],
    records: [],
    warnings: [],
    ...over,
  };
  const posts: Array<{ obs: Array<{ groupMembers: Array<{ concept: string; value: unknown }> }> }> = [];
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === 'POST') {
      posts.push((typeof init.body === 'string' ? JSON.parse(init.body) : init.body) as never);
      return { data: init.body };
    }
    return url.includes('/mar?')
      ? { data: { patient: PATIENT_UUID, configured: true, secondCheckMode: 'off', warnings: [], counts: {}, results: [item] } }
      : url.includes('/Patient/')
        ? { data: { ...fakePatient, birthDate } }
        : url.includes('/Observation') && url.includes('_count=1&')
          ? { data: { resourceType: 'Bundle', entry: [{ resource: { valueQuantity: { value: 14.399999618530273, unit: 'kg' }, effectiveDateTime: at.toISOString() } }] } }
          : { data: { results: [], entry: [] } };
  });
  renderInApp(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Panel at={at} />
    </SWRConfig>,
    `/patient/${PATIENT_UUID}/medicines`,
  );
  return posts;
}

describe('H6: a dose time names its day when it is not today', () => {
  it('today, yesterday, tomorrow, older, another year; missing or bad = nothing', () => {
    expect(dueTime(local(25, 2, 0), t, NIGHT)).toBe('02:00');
    expect(dueTime(local(24, 14, 30), t, NIGHT)).toBe('Yesterday 14:30');
    expect(dueTime(local(24, 14, 30), t, NIGHT, true)).toBe('yesterday 14:30');
    expect(dueTime(local(26, 0, 0), t, NIGHT)).toBe('Tomorrow 00:00');
    expect(dueTime(local(26, 0, 0), t, NIGHT, true)).toBe('tomorrow 00:00');
    expect(dueTime(local(22, 14, 30), t, NIGHT)).toBe('22 Dec 14:30');
    expect(dueTime(local(31, 22, 0), t, new Date(2027, 0, 2, 1, 0))).toBe('31 Dec 2026 22:00');
    expect(dueTime(undefined, t, NIGHT)).toBe('');
    expect(dueTime('nonsense', t, NIGHT)).toBe('');
  });

  it('just after midnight: 23:59 is yesterday, 00:00 is today', () => {
    const past = new Date(2026, 11, 25, 0, 1);
    expect(dueTime(local(24, 23, 59), t, past)).toBe('Yesterday 23:59');
    expect(dueTime(local(25, 0, 0), t, past)).toBe('00:00');
  });

  it('row, spoken label and late line say yesterday; "Overdue 13 h 21 min" is unchanged', async () => {
    showDue(NIGHT, { scheduled: local(24, 14, 30), windowStart: local(24, 13, 30), windowEnd: local(24, 15, 30) });
    expect(await screen.findByText('Yesterday 14:30')).toBeInTheDocument();
    expect(screen.getByText('Overdue 13 h 21 min')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Metformin 1000mg.*due yesterday 14:30/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Given: Metformin 1000mg' }));
    expect(await screen.findByTestId('mar-timing')).toHaveTextContent('Late: due yesterday 14:30, window closed 15:30');
  });

  it('a window that closed after midnight says so; H4: name, ID and medicine are in the fixed top line', async () => {
    showDue(new Date(2026, 11, 25, 1, 10), { scheduled: local(24, 23, 30), windowStart: local(24, 22, 30), windowEnd: local(25, 0, 30) });
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Metformin 1000mg' }));
    expect(await screen.findByTestId('mar-timing')).toHaveTextContent('Late: due yesterday 23:30, window closed today 00:30');
    const who = screen.getByTestId('mar-sheet-who');
    await waitFor(() => expect(who).toHaveTextContent('Asha Example · TEST-000123 · Metformin 1000mg'));
    expect(who.closest('.sheetHead')).not.toBeNull();
  });
});

describe('BUG-0407: Medicines due shows the ordered dose exactly', () => {
  const DIGOXIN = { drug: { uuid: 'd2', display: 'Digoxin 0.0625 mg' }, concept: { uuid: 'c2', display: 'Digoxin' }, doseUnits: { display: 'Milligram' }, frequency: { display: 'Once daily' } };
  const NOW_SLOT = { scheduled: local(25, 3, 45), windowStart: local(25, 2, 45), windowEnd: local(25, 4, 45), status: 'due_now' };

  it('formatNumber: exact; no float noise, exponent or grouping', () => {
    const cases: Array<[number, string]> = [
      [0.0625, '0.0625'],
      [0.0125, '0.0125'],
      [0.00025, '0.00025'],
      [0.00000025, '0.00000025'],
      [0.1 + 0.2, '0.3'],
      [2.5, '2.5'],
      [650, '650'],
      [1000000, '1000000'],
    ];
    cases.forEach(([n, s]) => expect(formatNumber(n)).toBe(s));
    expect(slotDoseText({ scheduled: 'x', dose: 0.0625, doseUnits: { display: 'Milligram' } } as never)).toBe('0.0625 Milligram');
  });

  it.each([
    [0.0625, '0.0625'],
    [0.0125, '0.0125'],
    [0.00025, '0.00025'],
    [0.1 + 0.2, '0.3'],
  ])('%d: list line, spoken label, Give dose and history read %s; the number itself is saved', async (dose, text) => {
    const posts = showDue(NIGHT, NOW_SLOT, { ...DIGOXIN, dose });
    const line = `${text} Milligram · Oral · Once daily`;
    const row = await screen.findByRole('button', { name: new RegExp(`^Digoxin 0\\.0625 mg, ${text.replace('.', '\\.')} Milligram · Oral`) });
    expect(within(row).getByText(line)).toBeInTheDocument();
    await userEvent.click(row);
    const history = await screen.findByRole('dialog', { name: 'Digoxin 0.0625 mg' });
    expect(within(history).getByText(line)).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Given: Digoxin 0.0625 mg' }));
    expect(await screen.findByTestId('mar-sheet-dose')).toHaveTextContent(`Dose: ${text} Milligram (as ordered)`);
    const save = screen.getByRole('button', { name: /^Save: Digoxin/ });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].obs[0].groupMembers.find((m) => m.concept === MAR.doseGiven)?.value).toBe(dose);
  });

  it("a child's measured weight still reads to the gram, not as a long decimal", async () => {
    showDue(NIGHT, NOW_SLOT, { ...DIGOXIN, dose: 0.0625 }, '2023-01-10');
    expect(await screen.findByText('Weight 14.4 kg')).toBeInTheDocument();
  });
});

// ---------------- H13 ----------------

describe('H13: dictation shows its limit and can send a failed recording again', () => {
  const track = { stop: jest.fn() };
  let recorders = 0;
  class FakeRecorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor() {
      recorders++;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['a']) });
      this.onstop?.();
    }
  }
  beforeEach(() => {
    recorders = 0;
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: jest.fn(async () => ({ getTracks: () => [track] })) }, configurable: true });
    (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
  });
  afterEach(() => {
    jest.useRealTimers();
    delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
  });

  const KEPT = "Dictation didn't work this time. Your recording is kept while this screen is open. Try again, or type.";
  const retryButton = () => screen.queryByRole('button', { name: 'Try again: send the recording for Plan again' });
  let go: (to: string) => void;
  function Nav() {
    go = useNavigate();
    return null;
  }
  const tree = (client: ChartingClient, onText: (w: string) => void) => (
    <MemoryRouter initialEntries={['/patient/p1/notes/new']}>
      <Nav />
      <ChartingClientContext.Provider value={client}>
        <DictateButton label="Plan" onText={onText} />
      </ChartingClientContext.Provider>
    </MemoryRouter>
  );
  const setup = (transcribe: jest.Mock) => {
    const onText = jest.fn();
    const client = { transcribe, chartAssist: jest.fn() } as unknown as ChartingClient;
    const view = render(tree(client, onText));
    return { onText, transcribe, view, client };
  };
  const record = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Dictate into Plan' }));
    await userEvent.click(await screen.findByRole('button', { name: /^Stop dictation/ }));
  };
  const down = () => Promise.reject(new Error('503'));

  it('elapsed "of" the limit from config; at the limit it stops, says so at once and after', async () => {
    jest.useFakeTimers();
    configMock.mockReturnValue(testConfig({ notesAi: { ...testConfig().notesAi!, maxDictationSeconds: 75 } }));
    let answer: (v: string) => void = () => undefined;
    const { onText } = setup(jest.fn(() => new Promise<string>((r) => (answer = r))));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Dictate into Plan' })));
    act(() => void jest.advanceTimersByTime(5000));
    expect(screen.getByText('Recording 0:05 of 1:15. Speak, then tap Stop.')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Recording. Speak, then tap Stop. It stops by itself at 1:15.')).toBeInTheDocument();
    await act(async () => void jest.advanceTimersByTime(70_500));
    expect(screen.getByText('Stopped at 1:15. Turning speech into text…')).toBeInTheDocument();
    await act(async () => answer('rest'));
    expect(screen.getByText('Stopped at 1:15. Tap Dictate to go on.')).toBeInTheDocument();
    expect(onText).toHaveBeenCalledTimes(1);
  });

  it('stopped by hand: nothing about the limit', async () => {
    const { onText } = setup(jest.fn(async () => 'rest'));
    await record();
    await waitFor(() => expect(onText).toHaveBeenCalled());
    expect(screen.queryByText(/Stopped at/)).not.toBeInTheDocument();
  });

  it('Try again sends the SAME recording without the microphone; still down = still kept; success drops it', async () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem');
    const { onText, transcribe } = setup(jest.fn().mockImplementationOnce(down).mockImplementationOnce(down).mockResolvedValue('rest'));
    await record();
    expect(await screen.findByText(KEPT)).toBeInTheDocument();
    await userEvent.click(retryButton()!);
    await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(2));
    await screen.findByText(KEPT);
    await userEvent.dblClick(retryButton()!); // a double tap is one send
    await waitFor(() => expect(onText).toHaveBeenCalledTimes(1));
    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(new Set(transcribe.mock.calls.map((c) => c[0])).size).toBe(1);
    expect(recorders).toBe(1);
    expect(retryButton()).not.toBeInTheDocument();
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it('refused words and "no words" are answers, not failures: present wording, nothing to send again', async () => {
    const refused = { text: '', engine: 'x', check: false, checkReasons: [], refused: true, reason: 'low' };
    const { onText, transcribe } = setup(jest.fn().mockImplementationOnce(down).mockResolvedValueOnce(refused).mockResolvedValueOnce(''));
    await record();
    await screen.findByText(KEPT);
    await userEvent.click(retryButton()!);
    expect(await screen.findByText("The words weren't clear enough to use. Nothing was added. Try again, or type.")).toBeInTheDocument();
    expect(retryButton()).not.toBeInTheDocument();
    await record();
    expect(await screen.findByText("Didn't catch any words. Try again closer to the phone.")).toBeInTheDocument();
    expect(retryButton()).not.toBeInTheDocument();
    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(onText).not.toHaveBeenCalled();
  });

  it('Discard and a new recording drop it', async () => {
    const { transcribe } = setup(jest.fn(down));
    await record();
    await screen.findByText(KEPT);
    await userEvent.click(screen.getByRole('button', { name: 'Discard the recording for Plan' }));
    expect(screen.queryByText(KEPT)).not.toBeInTheDocument();
    expect(retryButton()).not.toBeInTheDocument();
    await record();
    await screen.findByText(KEPT);
    await userEvent.click(screen.getByRole('button', { name: 'Dictate into Plan' }));
    expect(await screen.findByRole('button', { name: /^Stop dictation/ })).toBeInTheDocument();
    expect(retryButton()).not.toBeInTheDocument();
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it("another patient's note or another user in the same mounted screen: the recording is gone", async () => {
    const { onText, view, client } = setup(jest.fn(down));
    await record();
    await screen.findByText(KEPT);
    act(() => go('/patient/p2/notes/new'));
    expect(retryButton()).not.toBeInTheDocument();
    await record();
    await screen.findByText(KEPT);
    sessionMock.mockReturnValue({ authenticated: false });
    view.rerender(tree(client, onText));
    expect(retryButton()).not.toBeInTheDocument();
  });

  it('an answer that comes after leaving for another patient is never put in a box', async () => {
    let answer: (v: string) => void = () => undefined;
    const { onText, transcribe } = setup(jest.fn(() => new Promise<string>((r) => (answer = r))));
    await record();
    await waitFor(() => expect(transcribe).toHaveBeenCalled());
    act(() => go('/patient/p2/notes/new'));
    expect((transcribe.mock.calls[0] as Array<AbortSignal>)[1].aborted).toBe(true);
    await act(async () => answer('words for p1'));
    expect(onText).not.toHaveBeenCalled();
  });

  it('a recording the phone itself cannot read is not offered again', async () => {
    wavMock.mockRejectedValue(new Error('decode'));
    const { transcribe } = setup(jest.fn());
    await record();
    expect(await screen.findByText("Dictation didn't work this time. Try again, or type.")).toBeInTheDocument();
    expect(retryButton()).not.toBeInTheDocument();
    expect(transcribe).not.toHaveBeenCalled();
  });
});

// ---------------- H23 ----------------

it('H23: Show passwords is above the boxes, the rules sit between "New password" and "again"', () => {
  render(
    <SetPasswordView
      username="nurse1"
      online
      rules={{ known: true, minLength: 8, mixedCase: true, digit: true, letter: true, notUsername: true } as never}
      onChange={jest.fn()}
      onSignOut={jest.fn()}
    />,
  );
  const order = [
    screen.getByRole('button', { name: 'Show passwords' }),
    screen.getByLabelText('Temporary password'),
    screen.getByLabelText('New password'),
    screen.getByRole('heading', { name: 'Your new password needs' }),
    screen.getByLabelText('Type the new password again'),
    screen.getByRole('button', { name: 'Save new password' }),
  ];
  order.slice(1).forEach((el, i) => expect(order[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
});

// ---------------- H26 ----------------

describe('H26: messages', () => {
  const me = newIdentity();
  const peer = newIdentity();
  const thread = (email: string | null) =>
    renderInApp(
      <ThreadView
        peer={peer.pubkey}
        colleague={{ providerUuid: 'p', personUuid: 'x', name: 'Test Nurse-Two', identifier: 'N2', category: 'Nurse', pubkey: peer.pubkey, email }}
        messages={[{ id: 'm', from: peer.pubkey, peer: peer.pubkey, at: Math.floor(new Date(2026, 11, 24, 9, 0).getTime() / 1000), mine: false, text: 'Bed 4 ready?' }]}
        status="connected"
        online
        myName="Me"
        onSend={jest.fn()}
        onRetry={jest.fn()}
        onOpenChart={jest.fn()}
        now={new Date(2026, 11, 25, 9, 0)}
      />,
      '/messages/x',
    );
  it('no email on file: nothing at the top; with one: the Email link; yesterday is said', () => {
    const { unmount } = thread(null);
    expect(screen.queryByText(/No email/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Email' })).not.toBeInTheDocument();
    expect(screen.getByText(/Yesterday/)).toBeInTheDocument();
    unmount();
    thread('a@example.org');
    expect(screen.getByRole('link', { name: 'Email' })).toBeInTheDocument();
  });
  it('not listed yet: says who to ask, without "messaging key"', () => {
    renderInApp(
      <MessagesInboxView identity="ready" listed={false} threads={[]} loaded status="connected" online colleagues={tracked({ data: [] })} me={me.pubkey} onOpen={jest.fn()} onCompose={jest.fn()} onRetry={jest.fn()} onRetryIdentity={jest.fn()} />,
      '/messages',
    );
    expect(screen.getByText(/ask your clinic admin to turn on messages for you/)).toBeInTheDocument();
    expect(screen.queryByText(/messaging key/)).not.toBeInTheDocument();
  });
});

// ---------------- BUG-0404 ----------------

describe('BUG-0404: Results holds test results only', () => {
  const EMR = {
    admissionEncounterType: { uuid: 't-admit' },
    transferRequestEncounterType: { uuid: 't-request' },
    dispositionDescriptor: {
      dispositionSetConcept: { uuid: 'c-set' },
      dispositionConcept: { uuid: 'c-disp' },
      admissionLocationConcept: { uuid: 'c-admit-loc' },
      internalTransferLocationConcept: { uuid: 'c-transfer-loc' },
    },
  };
  const NOTIFY = { groupConcept: 'c-notify', personConcept: 'p', methodConcept: 'm', readBackConcept: 'r', methods: [{ uuid: 'x', label: 'Phone' }] };
  const visit = {
    uuid: 'v1',
    startDatetime: '2026-12-24T08:00:00.000+0000',
    encounters: [
      {
        uuid: 'e-req',
        encounterType: { uuid: 't-request', display: 'Transfer Request' },
        obs: [
          { concept: { uuid: 'c-set', display: 'Inpatient disposition construct' }, value: null, display: 'Inpatient disposition construct: Admit to hospital, 11' },
          // real results filed in the same ADT encounter stay
          { concept: { uuid: 'lab-k', display: 'Potassium' }, value: 6.1, interpretation: 'CRITICALLY_HIGH' },
        ],
      },
      { uuid: 'e-dose', encounterType: { uuid: MAR.encounterType, display: 'Medication administration' }, obs: [{ concept: { uuid: MAR.group, display: 'Dose record' }, value: null, display: 'Dose record: Given, 2' }] },
      {
        uuid: 'e-lab',
        encounterType: { display: 'Lab Results' },
        obs: [
          { concept: { uuid: 'c-notify', display: 'Critical result notification' }, value: null, display: 'Critical result notification: Phone, yes' },
          { concept: { uuid: 'lab-odd', display: 'Transfer factor' }, value: 3 }, // reads like an admission word, is a test
          { concept: { uuid: 'lab-cbc', display: 'Complete blood count' }, value: null, display: 'Complete blood count: 5.6, 12' }, // a panel: no value of its own
          { concept: { uuid: 'lab-mal', display: 'Malaria smear' }, value: { uuid: 'neg', display: 'Negative' } },
        ],
      },
    ],
  };
  const LABS = ['Potassium', 'Transfer factor', 'Complete blood count', 'Malaria smear'];
  const names = (doc: ReturnType<typeof mapVisitSummary>) => doc.results.map((r) => r.name);
  const known = () => mapVisitSummary(visit, { notResultConceptUuids: notResultConcepts(mapEmrConfig(EMR), NOTIFY) });

  it('left out by concept uuid; every lab result stays, also inside an ADT encounter', () => {
    expect(names(known())).toEqual(LABS);
    expect(known().results.find((r) => r.name === 'Potassium')).toMatchObject({ value: '6.1', flag: 'critical-high' });
  });

  it('unknown config drops no result (a missing uuid never matches an entry without a concept uuid)', () => {
    const none = notResultConcepts(undefined, undefined);
    const bare = { ...visit, encounters: [{ uuid: 'e', encounterType: { display: 'Lab Results' }, obs: [{ concept: { display: 'Glucose' }, value: 5 }] }] };
    expect(names(mapVisitSummary(bare, { notResultConceptUuids: none }))).toEqual(['Glucose']);
    expect(names(mapVisitSummary(visit, { notResultConceptUuids: none }))).toEqual(expect.arrayContaining(LABS));
  });

  it('print: visit and discharge summary', () => {
    const w = renderHook(() => useSummaryWords()).result.current;
    const h = { patientName: 'Asha', date: 'd', allergies: [] };
    for (const html of [visitSummaryHtml(known(), h, w), visitSummaryHtml(known(), h, w, { discharge: { admitted: 'a', discharged: 'b' } })]) {
      expect(html).toContain('Potassium 6.1');
      expect(html).toContain('Malaria smear Negative');
      expect(html).not.toContain('Admit to hospital');
      expect(html).not.toContain('Dose record');
      expect(html).not.toContain('Critical result notification');
    }
  });

  const open = (configReply: () => Promise<unknown>, discharge?: { admitted: string; discharged: string }) => {
    fetchMock.mockImplementation((url: string) =>
      url.includes('/emrapi/configuration') ? configReply() : Promise.resolve({ data: url.includes('/visit/v1') ? visit : { results: [], entry: [] } }),
    );
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter>
          <VisitSummarySheet open onClose={jest.fn()} patientUuid="p1" visitUuid="v1" discharge={discharge} />
        </MemoryRouter>
      </SWRConfig>,
    );
  };
  const printButton = () => screen.getByRole('button', { name: 'Print or save PDF' });
  const POTASSIUM = /Results:.*Potassium 6.1/;
  const clinicianResults = () => screen.queryByText((_x, el) => el?.tagName === 'P' && POTASSIUM.test(el.textContent ?? ''));

  it.each([undefined, { admitted: '24 Dec 2026', discharged: '25 Dec 2026' }])('on screen (discharge: %j): labs shown, no admission request', async (discharge) => {
    open(() => Promise.resolve({ data: EMR }), discharge);
    await waitFor(() => expect(clinicianResults()).toBeInTheDocument());
    expect(screen.queryByText(/Admit to hospital/)).not.toBeInTheDocument();
    await waitFor(() => expect(printButton()).toBeEnabled());
  });

  it('nothing is shown or printed before the server said which concepts these are; a failed read never blocks the paper', async () => {
    let fail: () => void = () => undefined;
    open(() => new Promise((_r, rej) => (fail = () => rej(new Error('500')))));
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    expect(clinicianResults()).not.toBeInTheDocument();
    expect(printButton()).toBeDisabled();
    await act(async () => fail());
    await waitFor(() => expect(clinicianResults()).toBeInTheDocument());
    await waitFor(() => expect(printButton()).toBeEnabled());
  });
});

// ---------------- BUG-0405 ----------------

describe('BUG-0405: only menu roles in a menu', () => {
  function Menu() {
    const [on, setOn] = React.useState(false);
    return (
      <GlassMenu label="Account menu" trigger={(p) => <button {...p}>me</button>}>
        {() => (
          <>
            <SwitchRow label="Dark mode" checked={on} onChange={setOn} />
            <MenuSeparator />
            <MenuItem onClick={jest.fn()}>Settings</MenuItem>
            <MenuNote>Ask your clinic admin.</MenuNote>
          </>
        )}
      </GlassMenu>
    );
  }
  it('Dark mode is a menuitemcheckbox that says its state; every role is one a menu may hold; arrows reach the note', async () => {
    render(<Menu />);
    await userEvent.click(screen.getByRole('button', { name: 'me' }));
    const menu = screen.getByRole('menu', { name: 'Account menu' });
    const dark = within(menu).getByRole('menuitemcheckbox', { name: 'Dark mode' });
    expect(dark).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(dark);
    expect(dark).toHaveAttribute('aria-checked', 'true');
    await act(async () => void (await new Promise((r) => setTimeout(r, 40)))); // the menu's own first focus (30 ms) is over
    menu.querySelectorAll('[role]').forEach((el) => expect(['menuitem', 'menuitemcheckbox', 'menuitemradio', 'group', 'separator']).toContain(el.getAttribute('role')));
    dark.focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    expect(within(menu).getByText('Ask your clinic admin.')).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(dark).toHaveFocus();
  });
  it('outside a menu it stays a switch', () => {
    render(<SwitchRow label="Large print" checked onChange={jest.fn()} />);
    expect(screen.getByRole('switch', { name: 'Large print' })).toBeChecked();
  });
});

// ---------------- discard guard labels ----------------

describe('useDiscardGuard button labels', () => {
  function Guarded({ copy, onClose }: { copy?: Parameters<typeof useDiscardGuard>[2]; onClose: () => void }) {
    const g = useDiscardGuard(true, onClose, copy);
    return (
      <>
        <button onClick={g.requestClose}>leave</button>
        {g.prompt}
      </>
    );
  }
  it('default words as before; own labels keep and leave; the X always stays', async () => {
    const onClose = jest.fn();
    const v = render(<Guarded onClose={onClose} />);
    await userEvent.click(screen.getByText('leave'));
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    v.unmount();
    render(<Guarded onClose={onClose} copy={{ title: 'Sure?', keep: 'Keep it open', leave: 'Close', leaveSpoken: 'Close without the password' }} />);
    for (const stay of ['Keep it open', 'Close']) {
      await userEvent.click(screen.getByText('leave'));
      await userEvent.click(screen.getByRole('button', { name: stay }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    }
    await userEvent.click(screen.getByText('leave'));
    const leave = screen.getByRole('button', { name: 'Close without the password' });
    expect(leave).toHaveTextContent('Close');
    await userEvent.click(leave);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
