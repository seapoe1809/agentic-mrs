/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0395 follow-up: /v1/transcribe answers {text, engine, check, checkReasons, refused, reason}. Refused = nothing in
// the box and plain words; check = words in the box plus a "check numbers and drug names" hint. Assistant voice and New
// note dictation (note.dictate). Nothing is ever sent or saved by itself. Synthetic data only.
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import AppShell from './shell/app-shell.component';
import { uiStore } from './assistant/assistant-store';
import { AssistantDepsContext, type AssistantDeps } from './assistant/client';
import { type ChartingClient, type Transcript, ChartingClientContext, gatewayChartingClient, parseTranscript } from './notes-ai/charting-client';
import { NoteComposeView } from './screens/notes.component';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';

jest.mock('./notes-ai/wav', () => ({ ...jest.requireActual('./notes-ai/wav'), toWav16k: jest.fn(async () => new Blob(['RIFF'], { type: 'audio/wav' })) }));

const P1 = '00000000-0000-4000-8000-000000000001';
const fetchMock = openmrsFetch as jest.Mock;
const REFUSED_TEXT = "The words weren't clear enough to use. Nothing was added. Tap the mic to try again, or type.";

class FakeRecorder {
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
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

const T = (over: Partial<Transcript>): Transcript => ({
  text: '',
  engine: 'asr',
  check: false,
  checkReasons: [],
  refused: false,
  reason: null,
  ...over,
});

beforeEach(() => {
  uiStore.reset();
  fetchMock.mockReset();
  track.stop.mockClear();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', person: { display: 'Nurse Sample' } } });
  (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }] }, isLoading: false, error: null });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: jest.fn(async () => ({ getTracks: () => [track] })) }, configurable: true });
  (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
});

afterEach(() => {
  delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
});

describe('parseTranscript / gateway client', () => {
  it('reads the new body; a refused transcript never carries text; reason words are kept, junk dropped', () => {
    expect(parseTranscript({ text: ' What is the BP? ', engine: 'asr', check: false, checkReasons: [] })).toEqual(
      T({ text: 'What is the BP?' }),
    );
    expect(parseTranscript({ text: 'is 120 over 80', refused: true, reason: 'numbers_unverified', check: true, checkReasons: ['unverified'] })).toEqual(
      T({ engine: null, refused: true, reason: 'numbers_unverified' }),
    );
    expect(parseTranscript({ text: 'metformin 500 mg', check: true, checkReasons: ['numbers', 'low_confidence', 7, '<b>'] })).toEqual(
      T({ engine: null, text: 'metformin 500 mg', check: true, checkReasons: ['numbers', 'low_confidence'] }),
    );
    // older gateway: only text
    expect(parseTranscript({ text: 'hi' })).toEqual(T({ text: 'hi', engine: null }));
  });

  it('the gateway client returns the parsed body (check flags reach the screen)', async () => {
    fetchMock.mockResolvedValueOnce({ data: { text: 'aspirin 75 mg', engine: 'asr', check: true, checkReasons: ['numbers'] } });
    const c = gatewayChartingClient('/agenticmrs-ai/v1');
    expect(await c.transcribe(new Blob(['x'], { type: 'audio/wav' }))).toEqual(T({ text: 'aspirin 75 mg', check: true, checkReasons: ['numbers'] }));
  });
});

// ---------------------------------------------------------------- assistant voice
async function assistant(reply: () => Promise<string | Transcript>) {
  const assist = jest.fn(async () => ({ source: 'llm', reply: 'ok', actions: [] }));
  const deps = {
    client: { kind: 'gateway' as const, status: jest.fn(async () => ({ mode: 'local', features: { assistant: true } })), assist },
    fallback: null,
  } as unknown as Partial<AssistantDeps>;
  fetchMock.mockImplementation(async (url: string) =>
    String(url).endsWith('/status') ? { data: { mode: 'local', features: { assistant: true, transcribe: true } } } : { data: { results: [] } },
  );
  const charting = { transcribe: jest.fn(reply), chartAssist: jest.fn() };
  render(
    <MemoryRouter initialEntries={['/today']}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ChartingClientContext.Provider value={charting as unknown as ChartingClient}>
          <AssistantDepsContext.Provider value={deps}>
            <AppShell title="Screen">
              <p>screen</p>
            </AppShell>
          </AssistantDepsContext.Provider>
        </ChartingClientContext.Provider>
      </SWRConfig>
    </MemoryRouter>,
  );
  act(() => uiStore.openAssistant());
  const dialog = await screen.findByRole('dialog', { name: 'Assistant' });
  await act(() => new Promise((r) => setTimeout(r, 60)));
  const speak = async () => {
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Speak instead of typing' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: /Stop recording/ }));
    await waitFor(() => expect(charting.transcribe).toHaveBeenCalled());
  };
  return { dialog, assist, speak, box: within(dialog).getByLabelText('Ask the assistant') as HTMLTextAreaElement };
}

describe('assistant voice: refused and check', () => {
  it('refused: plain words, nothing in the box (even if the body had text), not "Didn\'t catch any words", nothing sent', async () => {
    const { dialog, assist, speak, box } = await assistant(async () => ({ ...T({ refused: true, reason: 'too_many_words' }), text: 'invented 120 over 80' }));
    await speak();
    expect(await within(dialog).findByText(REFUSED_TEXT)).toBeInTheDocument();
    expect(box).toHaveValue('');
    expect(within(dialog).queryByText(/Didn't catch any words/)).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Check the words, then tap Send.')).not.toBeInTheDocument();
    expect(assist).not.toHaveBeenCalled();
  });

  it('check (numbers): words in the box, "Check numbers and drug names, then tap Send."; nothing sent until Send', async () => {
    const { dialog, assist, speak, box } = await assistant(async () => T({ text: 'give aspirin 75 mg', check: true, checkReasons: ['numbers'] }));
    await speak();
    await waitFor(() => expect(box).toHaveValue('give aspirin 75 mg'));
    expect(await within(dialog).findByText('Check numbers and drug names, then tap Send.')).toBeInTheDocument();
    expect(assist).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(assist).toHaveBeenCalledTimes(1));
  });

  it('check (low confidence / unverified engine): worded from checkReasons', async () => {
    let reply: Transcript = T({ text: 'no cast pain', check: true, checkReasons: ['low_confidence'] });
    const { dialog, speak } = await assistant(async () => reply);
    await speak();
    expect(await within(dialog).findByText('Some words were unclear. Check numbers and drug names, then tap Send.')).toBeInTheDocument();
    reply = T({ text: 'what is due', engine: 'local', check: true, checkReasons: ['unverified'] });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speak instead of typing' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: /Stop recording/ }));
    expect(
      await within(dialog).findByText('Speech-to-text could not be checked. Read every word, number and drug name, then tap Send.'),
    ).toBeInTheDocument();
  });

  it('not flagged: the usual "Check the words, then tap Send."; silence still says it caught no words', async () => {
    let reply: string | Transcript = T({ text: 'what is waiting' });
    const { dialog, speak } = await assistant(async () => reply);
    await speak();
    expect(await within(dialog).findByText('Check the words, then tap Send.')).toBeInTheDocument();
    reply = T({ text: '' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speak instead of typing' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: /Stop recording/ }));
    expect(await within(dialog).findByText("Didn't catch any words. Try again closer to the phone.")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------- New note dictation (note.dictate)
const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1968-02-14', identifier: [{ value: 'TEST-000123' }] };

function compose(reply: () => Promise<string | Transcript>) {
  fetchMock.mockImplementation(async () => ({ data: { results: [] } }));
  const client = { chartAssist: jest.fn(), transcribe: jest.fn(reply) } as unknown as ChartingClient;
  const onSaveClinical = jest.fn((..._a: Array<unknown>) => Promise.resolve());
  const onSave = jest.fn();
  renderInApp(
    <ChartingClientContext.Provider value={client}>
      <NoteComposeView
        patientUuid={P1}
        patient={patient}
        visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-04T08:00:00Z' })}
        allergies={ok([])}
        chartBasePath=""
        online
        onSave={onSave}
        onSaveClinical={onSaveClinical}
        facts={{ data: [] }}
        aiFacts={{}}
      />
    </ChartingClientContext.Provider>,
    `/patient/${P1}/notes/new`,
  );
  const writes = () => fetchMock.mock.calls.filter(([url, init]) => String(url).startsWith('/ws/') && init?.method && init.method !== 'GET');
  return { onSaveClinical, onSave, writes, client };
}

async function dictateInto(label: string) {
  await userEvent.click(screen.getByRole('button', { name: `Dictate into ${label}` }));
  await userEvent.click(await screen.findByRole('button', { name: /Stop dictation/ }));
}

describe('New note dictation: refused and check', () => {
  it('refused: nothing inserted, plain words with a next step, nothing saved', async () => {
    const { onSaveClinical, onSave, writes } = compose(async () => T({ refused: true, reason: 'hint_echo' }));
    const box = screen.getByLabelText('Subjective');
    await userEvent.type(box, 'Cough.');
    await dictateInto('Subjective');
    expect(await screen.findByText("The words weren't clear enough to use. Nothing was added. Try again, or type.")).toBeInTheDocument();
    expect(box).toHaveValue('Cough.');
    expect(screen.queryByText(/Didn't catch any words/)).not.toBeInTheDocument();
    expect(onSaveClinical).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it('check: words inserted, "Check numbers and drug names before you save."; nothing saved by itself', async () => {
    const { onSaveClinical, onSave, writes } = compose(async () => T({ text: 'BP 150 over 90', check: true, checkReasons: ['numbers'] }));
    const box = screen.getByLabelText('Plan');
    await dictateInto('Plan');
    await waitFor(() => expect(box).toHaveValue('BP 150 over 90'));
    expect(await screen.findByText('Check numbers and drug names before you save.')).toBeInTheDocument();
    expect(onSaveClinical).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it('check with low confidence: "Some words were unclear…"; an unflagged result shows no hint', async () => {
    let reply: string | Transcript = T({ text: 'no cast pain', check: true, checkReasons: ['low_confidence'] });
    compose(async () => reply);
    await dictateInto('Assessment');
    expect(await screen.findByText('Some words were unclear. Check numbers and drug names before you save.')).toBeInTheDocument();
    reply = 'no fever';
    await dictateInto('Assessment');
    await waitFor(() => expect(screen.getByLabelText('Assessment')).toHaveValue('no cast pain no fever'));
    expect(screen.queryByText(/before you save\./)).not.toBeInTheDocument();
  });
});
