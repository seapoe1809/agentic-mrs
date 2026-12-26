/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { NoteComposeView } from '../screens/notes.component';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';
import { type ChartDraft, type ChartingClient, ChartingClientContext, gatewayChartingClient, parseChartDraft } from './charting-client';
import { buildChartFacts } from './chart-facts';
import { bestConcept, toConditionInputs } from './chart-assist.component';
import { insertAt } from './dictation.component';
import { encodeWav } from './wav';
import { AttachmentList, AttachSheet } from './attachments.component';
import { checkAttachment, mapAttachments, uploadName } from '../resources/attachments.resource';

jest.mock('./wav', () => ({ ...jest.requireActual('./wav'), toWav16k: jest.fn(async () => new Blob(['RIFF'], { type: 'audio/wav' })) }));

// TASK-0023 tests. Synthetic data only.
const P1 = '00000000-0000-4000-8000-000000000001';
const fetchMock = openmrsFetch as jest.Mock;
const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1968-02-14', identifier: [{ value: 'TEST-000123' }] };
const visit = ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-04T08:00:00Z' });
const allergies = ok([{ id: 'a', allergen: 'Penicillin', reactions: ['Rash'], severity: 'severe' as const, highCriticality: true }]);
const FACTS = { conditions: ['Essential hypertension'], medications: ['Lisinopril 10 mg oral'], allergies: ['Penicillin (severe): Rash'] };
const DRAFT: ChartDraft = {
  source: 'llm',
  provider: 'medgemma',
  model: 'medgemma2:latest',
  sections: {
    subjective: 'Cough for 3 days, worse at night. Takes lisinopril 10 mg.',
    assessment: 'Likely ACE inhibitor cough.',
    reasoning: 'Lisinopril can cause a dry cough.',
    plan: 'Consider an angiotensin receptor blocker.',
  },
  suggestedDiagnoses: [{ name: 'ACE inhibitor-induced cough' }, { name: 'Cough' }, { name: 'Essential hypertension', existing: true }],
  dropped: 1,
};

function fakeClient(over: Partial<ChartingClient> = {}): ChartingClient & { chartAssist: jest.Mock; transcribe: jest.Mock } {
  return { chartAssist: jest.fn(async () => DRAFT), transcribe: jest.fn(async () => 'no fever'), ...over } as never;
}

const restWrites = () => fetchMock.mock.calls.filter(([url, init]) => String(url).startsWith('/ws/') && init?.method && init.method !== 'GET');

beforeEach(() => {
  fetchMock.mockReset();
  // diagnosis concept search (read only): one coded match for the first suggestion, none for "Cough"
  fetchMock.mockImplementation(async (url: string) => {
    if (url.includes('/concept?name=ACE')) {
      return { data: { results: [{ uuid: 'c-ace', display: 'ACE inhibitor-induced cough' }] } };
    }
    return { data: { results: [] } };
  });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

function compose(client: ChartingClient, over: Partial<React.ComponentProps<typeof NoteComposeView>> = {}) {
  const onSaveClinical = jest.fn((..._a: Array<unknown>) => Promise.resolve());
  renderInApp(
    <ChartingClientContext.Provider value={client}>
      <NoteComposeView
        patientUuid={P1}
        patient={patient}
        visit={visit}
        allergies={allergies}
        chartBasePath=""
        online
        onSave={jest.fn()}
        onSaveClinical={onSaveClinical}
        facts={{ data: [] }}
        aiFacts={FACTS}
        {...over}
      />
    </ChartingClientContext.Provider>,
    `/patient/${P1}/notes/new`,
  );
  return { onSaveClinical };
}

describe('pure helpers', () => {
  it('encodeWav: 16 kHz mono PCM16 header + samples', async () => {
    const blob = encodeWav(new Float32Array([0, 1, -1, 0.5]), 16000);
    const buf: ArrayBuffer = await new Promise((r) => {
      const fr = new FileReader();
      fr.onload = () => r(fr.result as ArrayBuffer);
      fr.readAsArrayBuffer(blob);
    });
    const v = new DataView(buf);
    const tag = (o: number) => String.fromCharCode(...new Uint8Array(buf, o, 4));
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect([v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([1, 16000, 16, 8]);
    expect([v.getInt16(46, true), v.getInt16(48, true)]).toEqual([32767, -32768]);
    expect(blob.type).toBe('audio/wav');
  });

  it('insertAt: at the caret with spaces, or appended', () => {
    expect(insertAt('cough worse', 'for 3 days', 5, 5)).toEqual({ value: 'cough for 3 days worse', caret: 16 });
    expect(insertAt('', 'no fever')).toEqual({ value: 'no fever', caret: 8 });
    expect(insertAt('cough.', 'No fever.').value).toBe('cough. No fever.');
  });

  it('parseChartDraft keeps known sections only, caps diagnoses, flags non-answers', () => {
    const d = parseChartDraft({ source: 'llm', provider: 'medgemma', sections: { subjective: 'x', evil: 'y', plan: '' }, suggestedDiagnoses: [{ name: 'A' }, { name: 'B', existing: true }, { name: '' }, { name: 'C' }, { name: 'D' }], dropped: [{}, {}] });
    expect(d.sections).toEqual({ subjective: 'x' });
    expect(d.suggestedDiagnoses).toEqual([{ name: 'A' }, { name: 'B', existing: true }, { name: 'C' }]);
    expect(d.dropped).toBe(2);
    expect(parseChartDraft({ source: 'llm', sections: {} }).source).toBe('unavailable');
    expect(parseChartDraft({ source: 'off' }).source).toBe('off');
    expect(parseChartDraft(null).source).toBe('unavailable');
  });

  it('buildChartFacts: loaded lists sent ([] = none recorded), unknown left out, age from birth date', () => {
    const f = buildChartFacts({
      conditions: { active: [{ id: '1', name: 'Asthma' }], everRecorded: true },
      medications: { active: [{ id: 'm', name: 'Salbutamol', dose: '100 mcg', frequency: 'as needed', highAlert: false }], everRecorded: true },
      allergies: [],
      facts: [
        { id: 'v', kind: 'vitals', text: 'Vitals: SpO2 94 %' },
        { id: 'l', kind: 'lab', text: 'Potassium 6.9 mmol/L' },
      ],
      notes: [{ uuid: 'n', datetime: '2026-12-01', text: 'Assessment:\nAsthma, stable.' }],
      birthDate: '2000-12-05',
      gender: 'female',
      today: new Date('2026-12-04T10:00:00Z'),
    });
    expect(f).toEqual({
      conditions: ['Asthma'],
      medications: ['Salbutamol 100 mcg as needed'],
      allergies: [],
      vitals: ['Vitals: SpO2 94 %'],
      labs: ['Potassium 6.9 mmol/L'],
      lastNote: expect.stringContaining('Asthma, stable.'),
      patient: { age: 25, sex: 'female' },
    });
    expect(buildChartFacts({})).toEqual({});
  });

  it('diagnosis -> condition input: coded concept when matched, else free text; same-name concept preferred', () => {
    expect(bestConcept('Cough', [{ uuid: 'a', display: 'Chronic cough' }, { uuid: 'b', display: 'cough' }])?.uuid).toBe('b');
    expect(toConditionInputs([{ suggestion: 'X', concept: { uuid: 'c', display: 'X' } }, { suggestion: 'Y' }])).toEqual([
      { concept: { uuid: 'c', display: 'X' }, status: 'active' },
      { freeText: 'Y', status: 'active' },
    ]);
  });

  it('gateway client: chart-assist JSON + transcribe as audio/wav to the configured base, nothing else', async () => {
    fetchMock.mockResolvedValueOnce({ data: { source: 'llm', provider: 'claude-code', sections: { plan: 'p' } } }).mockResolvedValueOnce({ data: { text: ' hi ' } });
    const c = gatewayChartingClient('/agenticmrs-ai/v1/');
    expect((await c.chartAssist('cough', FACTS)).sections).toEqual({ plan: 'p' });
    expect(fetchMock.mock.calls[0][0]).toBe('/agenticmrs-ai/v1/chart-assist');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', body: { words: 'cough', context: FACTS } });
    const wav = new Blob(['x'], { type: 'audio/wav' });
    expect(await c.transcribe(wav)).toMatchObject({ text: 'hi', check: false, refused: false });
    expect(fetchMock.mock.calls[1][0]).toBe('/agenticmrs-ai/v1/transcribe');
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'audio/wav' } });
    expect(fetchMock.mock.calls[1][1].body).toBe(wav); // raw audio, not JSON
  });
});

describe('Draft with AI in the clinician note', () => {
  it('fills only empty boxes, marks them "AI draft", shows who drafted; no chart write until Save note', async () => {
    const client = fakeClient();
    const { onSaveClinical } = compose(client);
    await userEvent.type(screen.getByLabelText('Plan'), 'Review in 2 weeks.');
    await userEvent.type(screen.getByLabelText('A few words'), 'cough 3d, worse at night, on lisinopril');
    await userEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));
    expect(client.chartAssist).toHaveBeenCalledWith('cough 3d, worse at night, on lisinopril', FACTS, expect.anything());
    expect(await screen.findByText('AI draft (MedGemma): check every line before saving')).toBeInTheDocument();
    expect(screen.getByText(/1 sentence was left out because it named/)).toBeInTheDocument();
    expect(screen.getByLabelText('Subjective')).toHaveValue(DRAFT.sections!.subjective);
    expect(screen.getByLabelText('Assessment')).toHaveValue('Likely ACE inhibitor cough.');
    expect(screen.getByLabelText('Plan')).toHaveValue('Review in 2 weeks.'); // typed text kept
    expect(screen.getAllByText('AI draft')).toHaveLength(3 + 1); // 3 boxes filled (Plan was typed) + diagnoses legend
    await userEvent.type(screen.getByLabelText('Assessment'), ' Viral URTI possible.');
    expect(screen.getByText('AI draft · edited')).toBeInTheDocument();

    // suggested diagnoses: matched through the concept search (GET), nothing ticked by default, existing one disabled
    const ace = await screen.findByRole('checkbox', { name: /ACE inhibitor-induced cough · Saved as: ACE inhibitor-induced cough/ });
    const cough = await screen.findByRole('checkbox', { name: /Cough · No matching diagnosis concept: saved as free text/ });
    expect(screen.getByRole('checkbox', { name: /Essential hypertension · Already on the problem list/ })).toBeDisabled();
    expect(ace).not.toBeChecked();
    await userEvent.click(ace);
    await userEvent.click(cough);
    await userEvent.click(cough); // untick again

    expect(onSaveClinical).not.toHaveBeenCalled();
    expect(restWrites()).toEqual([]); // AI, chips and edits wrote nothing to the chart
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(onSaveClinical).toHaveBeenCalledTimes(1);
    const [note, , dx] = onSaveClinical.mock.calls[0] as [Record<string, string>, unknown, unknown];
    expect(note.assessment).toBe('Likely ACE inhibitor cough. Viral URTI possible.');
    expect(note.plan).toBe('Review in 2 weeks.');
    expect(dx).toEqual([{ concept: { uuid: 'c-ace', display: 'ACE inhibitor-induced cough' }, status: 'active' }]);
  });

  it('states: drafting, failed (words kept), off, unavailable; offline disables; button needs words', async () => {
    let resolve!: (d: ChartDraft) => void;
    const client = fakeClient({ chartAssist: jest.fn(() => new Promise<ChartDraft>((r) => (resolve = r))) });
    compose(client);
    expect(screen.getByRole('button', { name: 'Draft with AI' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('A few words'), 'headache');
    await userEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));
    expect(screen.getByRole('button', { name: /Drafting/ })).toHaveAttribute('aria-busy', 'true');
    await act(async () => resolve({ ...DRAFT, source: 'off', sections: null }));
    expect(screen.getByText('AI drafting is turned off on this server. Write the note yourself.')).toBeInTheDocument();

    client.chartAssist.mockResolvedValueOnce({ ...DRAFT, source: 'unavailable', sections: null });
    await userEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));
    expect(await screen.findByText(/The AI engine is not available right now/)).toBeInTheDocument();

    client.chartAssist.mockRejectedValueOnce(new Error('504'));
    await userEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));
    expect(await screen.findByText(/AI draft didn't work this time. Your words are kept/)).toBeInTheDocument();
    expect(screen.getByLabelText('A few words')).toHaveValue('headache');
    expect(screen.getByLabelText('Subjective')).toHaveValue('');
  });

  it('offline: Draft with AI disabled with the reason', () => {
    compose(fakeClient(), { online: false });
    expect(screen.getByRole('button', { name: 'Draft with AI' })).toBeDisabled();
    expect(screen.getByText('Offline. Connect to draft with AI.')).toBeInTheDocument();
  });

  it('no AI panel or mic without aiFacts (feature off for this screen)', () => {
    compose(fakeClient(), { aiFacts: undefined });
    expect(screen.queryByLabelText('A few words')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Dictate/ })).not.toBeInTheDocument();
  });
});

describe('Dictation', () => {
  class FakeRecorder {
    static last: FakeRecorder;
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
  beforeEach(() => {
    getUserMedia = jest.fn(async () => ({ getTracks: () => [track] }));
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
    (window as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
  });
  afterEach(() => {
    delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
  });

  it('record -> stop -> local transcription inserted at the caret; mic released; nothing saved', async () => {
    const client = fakeClient({ transcribe: jest.fn(async () => 'no fever') });
    const { onSaveClinical } = compose(client);
    const box = screen.getByLabelText('Subjective') as HTMLTextAreaElement;
    await userEvent.type(box, 'Cough. Worse at night.');
    box.setSelectionRange(6, 6);
    await userEvent.click(screen.getByRole('button', { name: 'Dictate into Subjective' }));
    expect(await screen.findByText('Recording 0:00 of 1:50. Speak, then tap Stop.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Stop dictation/ }));
    await waitFor(() => expect(box).toHaveValue('Cough. no fever Worse at night.'));
    expect(client.transcribe).toHaveBeenCalledWith(expect.any(Blob), expect.anything());
    expect(track.stop).toHaveBeenCalled();
    expect(onSaveClinical).not.toHaveBeenCalled();
    expect(restWrites()).toEqual([]);
  });

  it('failed transcription and blocked microphone say so; typing still works', async () => {
    const client = fakeClient({ transcribe: jest.fn(async () => Promise.reject(new Error('503'))) });
    compose(client);
    await userEvent.click(screen.getByRole('button', { name: 'Dictate into Plan' }));
    await userEvent.click(await screen.findByRole('button', { name: /Stop dictation/ }));
    expect(await screen.findByText("Dictation didn't work this time. Your recording is kept while this screen is open. Try again, or type.")).toBeInTheDocument();
    getUserMedia.mockRejectedValueOnce(new Error('NotAllowedError'));
    await userEvent.click(screen.getByRole('button', { name: 'Dictate into Assessment' }));
    expect(await screen.findByText('Microphone is blocked. Allow it in the browser settings, or type.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Assessment'), 'typed');
    expect(screen.getByLabelText('Assessment')).toHaveValue('typed');
  });

  it('browser without recording (http on a LAN IP): no mic buttons, typing works', () => {
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
    compose(fakeClient());
    expect(screen.queryByRole('button', { name: /Dictate/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Subjective')).toBeEnabled();
  });
});

describe('Scanned records (attachments)', () => {
  const rules = { maxBytes: 5 * 1024 * 1024, mimeTypes: ['image/jpeg', 'image/png', 'application/pdf'] };

  it('checks type, size, caption; upload name carries the real extension', () => {
    expect(checkAttachment({ type: 'text/plain', size: 10 }, 'x', rules)).toBe('type');
    expect(checkAttachment({ type: 'image/png', size: 6 * 1024 * 1024 }, 'x', rules)).toBe('size');
    expect(checkAttachment({ type: 'image/png', size: 10 }, ' ', rules)).toBe('caption');
    expect(checkAttachment(null, 'x', rules)).toBe('empty');
    expect(checkAttachment({ type: 'application/pdf', size: 10 }, 'Letter', rules)).toBeNull();
    expect(uploadName({ name: 'IMG 0001.jpeg', type: 'image/jpeg' })).toBe('IMG_0001.jpg');
    expect(uploadName({ type: 'application/pdf' })).toBe('record.pdf');
  });

  it('maps the REST list newest first', () => {
    expect(
      mapAttachments({
        results: [
          { uuid: 'a', dateTime: '2026-12-01T10:00:00Z', comment: 'Old', bytesMimeType: 'image/png', bytesContentFamily: 'IMAGE' },
          { uuid: 'b', dateTime: '2026-12-04T10:00:00Z', comment: 'New', bytesMimeType: 'application/pdf', bytesContentFamily: 'OTHER' },
        ],
      }).map((a) => a.caption),
    ).toEqual(['New', 'Old']);
  });

  it('wrong type: message, no request; valid photo + caption: ONE multipart POST on Upload', async () => {
    const onUploaded = jest.fn();
    fetchMock.mockResolvedValue({ data: { uuid: 'att-1' } });
    renderInApp(<AttachSheet open onClose={jest.fn()} patientUuid={P1} visitUuid="v1" online onUploaded={onUploaded} />);
    await userEvent.upload(screen.getByTestId('attach-file'), new File(['x'], 'notes.txt', { type: 'text/plain' }), { applyAccept: false });
    expect(screen.getByText('Only photos (JPG, PNG) and PDF files can be added.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload' })).toBeDisabled();
    await userEvent.upload(screen.getByTestId('attach-camera'), new File(['img'], 'photo.png', { type: 'image/png' }));
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(screen.getByText(/Add a short description/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Description'), 'Wound photo');
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(onUploaded).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/ws/rest/v1/attachment');
    expect(init.method).toBe('POST');
    const form = init.body as FormData;
    expect([form.get('fileCaption'), form.get('patient'), form.get('visit'), (form.get('file') as File).name]).toEqual(['[Lab report] Wound photo', P1, 'v1', 'photo.png']); // TASK-0041 #9: type prefix (default Lab report)
  });

  it('list: image thumbnails and PDF tiles open the file; empty and error states', async () => {
    const { rerender } = renderInApp(
      <AttachmentList
        result={ok([
          { uuid: 'a', caption: 'ECG', mimeType: 'image/png', family: 'IMAGE', dateTime: '2026-12-04T10:00:00Z' },
          { uuid: 'b', caption: 'Referral letter', mimeType: 'application/pdf', family: 'OTHER' },
        ])}
      />,
    );
    const list = screen.getByRole('list', { name: 'Records' });
    // TASK-0041 #9: tiles open the in-app viewer (no new tab)
    expect(list.querySelector('a[target="_blank"]')).toBeNull();
    await userEvent.click(within(list).getByRole('button', { name: /^Open ECG/ }));
    expect(screen.getByTestId('record-open-other')).toHaveAttribute('href', '/openmrs/ws/rest/v1/attachment/a/bytes');
    expect(screen.getByRole('img', { name: 'ECG' })).toHaveAttribute('src', '/openmrs/ws/rest/v1/attachment/a/bytes');
    expect(within(list).getByText('PDF')).toBeInTheDocument();
    rerender(<AttachmentList result={ok([])} />);
    expect(screen.getByText('No scanned records or photos yet.')).toBeInTheDocument();
  });
});
