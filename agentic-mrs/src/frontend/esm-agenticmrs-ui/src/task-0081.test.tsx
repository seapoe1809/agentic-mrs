/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0081: assistant voice input. Voice fills the composer at the caret; it never sends on its own (AI assists, the
// human taps Send). Audio goes to ai-gateway /v1/transcribe only (the charting client). Synthetic data only.
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import AppShell from './shell/app-shell.component';
import { uiStore } from './assistant/assistant-store';
import { AssistantDepsContext, type AssistantDeps } from './assistant/client';
import { type ChartingClient, ChartingClientContext } from './notes-ai/charting-client';
import { testConfig } from './test-utils/fixtures';

jest.mock('./notes-ai/wav', () => ({ ...jest.requireActual('./notes-ai/wav'), toWav16k: jest.fn(async () => new Blob(['RIFF'], { type: 'audio/wav' })) }));

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const fetchMock = openmrsFetch as jest.Mock;

class FakeRecorder {
  static last: FakeRecorder | null = null;
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() {
    FakeRecorder.last = this;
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

const track = { stop: jest.fn() };
let getUserMedia: jest.Mock;

function gateway(transcribeFlag: boolean) {
  const assist = jest.fn(async (_req: { message: string; context: unknown }) => ({ source: 'llm', reply: 'ok', actions: [] }));
  return {
    assist,
    deps: {
      client: { kind: 'gateway' as const, status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })), assist },
      fallback: null,
    } as unknown as Partial<AssistantDeps>,
    flag: transcribeFlag,
  };
}

function Nav() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(`/patient/${P2}/summary`)}>
      go elsewhere
    </button>
  );
}

async function setup(opts: { flag?: boolean; transcribe?: ChartingClient['transcribe']; route?: string } = {}) {
  const g = gateway(opts.flag ?? true);
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/status') ? { data: { mode: 'local', features: { assistant: true, transcribe: g.flag } } } : { data: { results: [] } },
  );
  const charting = { transcribe: jest.fn(opts.transcribe ?? (async () => 'what is waiting')), chartAssist: jest.fn() };
  const route = opts.route ?? '/today';
  render(
    <MemoryRouter initialEntries={[route]}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ChartingClientContext.Provider value={charting as unknown as ChartingClient}>
          <AssistantDepsContext.Provider value={g.deps}>
            <AppShell title="Screen" back={route.startsWith('/patient') ? { label: 'Back', to: '/patients' } : undefined}>
              <Nav />
            </AppShell>
          </AssistantDepsContext.Provider>
        </ChartingClientContext.Provider>
      </SWRConfig>
    </MemoryRouter>,
  );
  act(() => uiStore.openAssistant());
  const dialog = await screen.findByRole('dialog', { name: 'Assistant' });
  await act(() => new Promise((r) => setTimeout(r, 60)));
  return { dialog, charting, assist: g.assist };
}

beforeEach(() => {
  uiStore.reset();
  fetchMock.mockReset();
  track.stop.mockClear();
  FakeRecorder.last = null;
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', person: { display: 'Nurse Sample' } } });
  (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }] }, isLoading: false, error: null });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
  getUserMedia = jest.fn(async () => ({ getTracks: () => [track] }));
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
});

afterEach(() => {
  delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
  jest.useRealTimers();
});

describe('TASK-0081 assistant voice', () => {
  it('mic -> Stop -> text lands at the caret; nothing is sent; Send still needs a tap (3 taps)', async () => {
    const { dialog, charting, assist } = await setup();
    const box = within(dialog).getByLabelText('Ask the assistant') as HTMLTextAreaElement;
    await userEvent.type(box, 'Please now');
    box.setSelectionRange(7, 7);
    expect(within(dialog).queryByText(/Voice coming soon/)).not.toBeInTheDocument();
    const mic = await within(dialog).findByRole('button', { name: 'Speak instead of typing' });
    expect(mic).toBeEnabled();
    expect(mic).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(mic); // tap 1
    const stop = await within(dialog).findByRole('button', { name: /Stop recording \(0:00\)/ });
    expect(stop).toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog).getByText(/Recording 0:00 of 0:30\. Speak, then tap Stop\./)).toBeInTheDocument();
    await userEvent.click(stop); // tap 2
    await waitFor(() => expect(box).toHaveValue('Please what is waiting now'));
    expect(charting.transcribe).toHaveBeenCalledWith(expect.any(Blob), expect.anything());
    expect(track.stop).toHaveBeenCalled();
    expect(within(dialog).getByText('Check the words, then tap Send.')).toBeInTheDocument();
    expect(assist).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' })); // tap 3
    await waitFor(() => expect(assist).toHaveBeenCalledTimes(1));
    expect(assist.mock.calls[0][0]).toMatchObject({ message: 'Please what is waiting now' });
  });

  it('feature off at the gateway, or no secure context: mic hidden and no "coming soon" line', async () => {
    const { dialog } = await setup({ flag: false });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/status$/)));
    expect(within(dialog).queryByRole('button', { name: 'Speak instead of typing' })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Voice coming soon/)).not.toBeInTheDocument();
    expect(within(dialog).getByText('The assistant suggests; you confirm. It never saves to the chart.')).toBeInTheDocument();
  });

  it('no MediaRecorder (http on a LAN IP): mic hidden, typing works', async () => {
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
    const { dialog } = await setup();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(within(dialog).queryByRole('button', { name: 'Speak instead of typing' })).not.toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'typed');
    expect(within(dialog).getByLabelText('Ask the assistant')).toHaveValue('typed');
  });

  it('denied, nothing heard and failed each say what happened and what to do', async () => {
    let reply: () => Promise<string> = async () => '';
    const { dialog } = await setup({ transcribe: () => reply() });
    const mic = await within(dialog).findByRole('button', { name: 'Speak instead of typing' });
    await userEvent.click(mic);
    await userEvent.click(await within(dialog).findByRole('button', { name: /Stop recording/ }));
    expect(await within(dialog).findByText("Didn't catch any words. Try again closer to the phone.")).toBeInTheDocument();
    reply = async () => Promise.reject(new Error('503'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speak instead of typing' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: /Stop recording/ }));
    expect(await within(dialog).findByText("Voice didn't work this time. Tap the mic to try again, or type.")).toBeInTheDocument();
    getUserMedia.mockRejectedValueOnce(new Error('NotAllowedError'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speak instead of typing' }));
    expect(await within(dialog).findByText('Microphone is blocked. Allow it in the browser settings, or type.')).toBeInTheDocument();
  });

  it('auto-stops at the configured limit (assistant.maxVoiceSeconds)', async () => {
    const cfg = testConfig();
    (useConfig as jest.Mock).mockReturnValue({ ...cfg, assistant: { ...cfg.assistant, maxVoiceSeconds: 2 } });
    const { dialog, charting } = await setup();
    const box = within(dialog).getByLabelText('Ask the assistant');
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    await user.click(await within(dialog).findByRole('button', { name: 'Speak instead of typing' }));
    expect(await within(dialog).findByText(/of 0:02/)).toBeInTheDocument();
    await act(async () => {
      jest.advanceTimersByTime(2500);
    });
    jest.useRealTimers();
    await waitFor(() => expect(charting.transcribe).toHaveBeenCalled());
    await waitFor(() => expect(box).toHaveValue('what is waiting'));
  });

  it('closing the sheet, changing route or going to the background stops recording and releases the mic', async () => {
    const { dialog, charting } = await setup();
    // background
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Speak instead of typing' }));
    await within(dialog).findByRole('button', { name: /Stop recording/ });
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    delete (document as unknown as { visibilityState?: unknown }).visibilityState;
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(await within(dialog).findByRole('button', { name: 'Speak instead of typing' })).toBeInTheDocument();
    // route change
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speak instead of typing' }));
    await within(dialog).findByRole('button', { name: /Stop recording/ });
    await userEvent.click(screen.getByRole('button', { name: 'go elsewhere', hidden: true }));
    await waitFor(() => expect(track.stop).toHaveBeenCalledTimes(2));
    // sheet closes
    const d2 = await screen.findByRole('dialog', { name: 'Assistant' });
    await userEvent.click(await within(d2).findByRole('button', { name: 'Speak instead of typing' }));
    await within(d2).findByRole('button', { name: /Stop recording/ });
    act(() => uiStore.closeAssistant());
    await waitFor(() => expect(track.stop).toHaveBeenCalledTimes(3));
    // discarded, never transcribed
    expect(charting.transcribe).not.toHaveBeenCalled();
  });

  it('in a chart, voice text gets the same patient lock as typed text', async () => {
    const { dialog, assist } = await setup({ route: `/patient/${P1}/summary`, transcribe: async () => 'vitals for this patient' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Speak instead of typing' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: /Stop recording/ }));
    const box = within(dialog).getByLabelText('Ask the assistant');
    await waitFor(() => expect(box).toHaveValue('vitals for this patient'));
    expect(assist).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(assist).toHaveBeenCalledTimes(1));
    expect(assist.mock.calls[0][0]).toMatchObject({ message: 'vitals for this patient', context: { patientUuid: P1 } });
  });
});
