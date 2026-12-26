/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { NoteComposeView, NotesListView } from './notes.component';
import { aiMarkerComment, buildVisitNotePayload, mapVisitNotes, saveVisitNote } from '../resources/notes.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import {
  buildClinicalNotePayload,
  buildObjectiveFacts,
  composeNoteText,
  notePreview,
  parseNoteText,
} from '../resources/clinical-note.resource';
import { setOnline, testConfig } from '../test-utils/fixtures';

// Synthetic only.
const P1 = '00000000-0000-4000-8000-000000000001';
const patient = {
  name: [{ given: ['Asha'], family: 'Example' }],
  gender: 'female',
  birthDate: '1991-02-14',
  identifier: [{ value: 'TEST-000123' }],
};
const visit = ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' });
const allergies = ok([
  { id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe' as const, highCriticality: true },
]);
const cfg = testConfig().visitNote;
const fetchMock = openmrsFetch as jest.Mock;

beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
});

describe('visit note resource (O3 visit-note conventions)', () => {
  it('config defaults mirror esm-patient-notes-app (no uuid hard-coded in code)', () => {
    expect(cfg.encounterTypeUuid).toBe('d7151f82-c1f3-4152-a605-2f9ea7414a79');
    expect(cfg.noteConceptUuid).toBe('162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect(cfg.encounterRoleUuid).toBe('240b26f9-dd88-4172-823d-4a8bfeb7841f');
  });

  it('payload: Visit Note encounter in the active visit, text as one obs, provider in the Clinician role', () => {
    expect(
      buildVisitNotePayload({
        patientUuid: P1,
        visitUuid: 'v1',
        text: 'Cough.',
        cfg,
        locationUuid: 'l1',
        providerUuid: 'pr1',
      }),
    ).toEqual({
      patient: P1,
      encounterType: cfg.encounterTypeUuid,
      visit: 'v1',
      location: 'l1',
      encounterProviders: [{ provider: 'pr1', encounterRole: cfg.encounterRoleUuid }],
      obs: [{ concept: cfg.noteConceptUuid, value: 'Cough.' }],
    });
    // no provider record (e.g. a system user): saved without encounterProviders, as REST allows
    expect(buildVisitNotePayload({ patientUuid: P1, visitUuid: 'v1', text: 'x', cfg })).not.toHaveProperty(
      'encounterProviders',
    );
    expect(
      buildVisitNotePayload({ patientUuid: P1, visitUuid: 'v1', text: 'x', cfg: { ...cfg, formUuid: 'f1' } }).form,
    ).toBe('f1');
  });

  it('list mapping keeps encounters with note text, newest first', () => {
    const rows = mapVisitNotes(
      {
        results: [
          {
            uuid: 'e1',
            encounterDatetime: '2026-11-01T10:00:00Z',
            obs: [{ uuid: 'o1', concept: { uuid: cfg.noteConceptUuid }, value: 'Old' }],
          },
          {
            uuid: 'e2',
            encounterDatetime: '2026-12-01T10:00:00Z',
            obs: [{ uuid: 'o2', concept: { uuid: cfg.noteConceptUuid }, value: 'New' }],
            encounterProviders: [{ encounterRole: { uuid: cfg.encounterRoleUuid }, provider: { person: { display: 'Dr Test' } } }],
          },
          {
            uuid: 'e3',
            encounterDatetime: '2026-12-02T10:00:00Z',
            obs: [{ uuid: 'o3', concept: { uuid: 'other' }, value: 'Diagnosis only' }],
          },
        ],
      },
      cfg,
    );
    expect(rows.map((r) => r.text)).toEqual(['New', 'Old']);
    expect(rows[0].author).toBe('Dr Test');
  });

  it('saveVisitNote POSTs one encounter', async () => {
    fetchMock.mockResolvedValueOnce({ data: {} });
    const payload = buildVisitNotePayload({ patientUuid: P1, visitUuid: 'v1', text: 'x', cfg });
    await saveVisitNote(payload);
    expect(fetchMock).toHaveBeenCalledWith(
      '/ws/rest/v1/encounter',
      expect.objectContaining({ method: 'POST', body: payload }),
    );
  });
});

describe('Notes list', () => {
  const render = (
    notes = ok([{ uuid: 'n1', datetime: '2026-12-03T08:40:00Z', text: 'Cough for 3 days.', author: 'Nurse Sample' }]),
  ) =>
    renderInApp(
      <NotesListView patientUuid={P1} patient={patient} visit={visit} allergies={allergies} notes={notes} />,
      `/patient/${P1}/notes`,
    );

  it('shows notes with the patient bar (Notes current) and a Write note action', async () => {
    render();
    expect(screen.getByText('Cough for 3 days.')).toBeInTheDocument();
    expect(screen.getByText('Allergies: Penicillin (severe)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Notes' })).toHaveAttribute('aria-current', 'page');
    await userEvent.click(screen.getByRole('button', { name: 'Write note' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/notes/new`);
  });

  it('loading / empty / error states', () => {
    const { unmount } = render(loading());
    expect(screen.getByLabelText('Loading notes')).toBeInTheDocument();
    unmount();
    const r2 = render(ok([]));
    expect(screen.getByText('No visit notes yet for this patient.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Write the first note' })).toBeInTheDocument();
    r2.unmount();
    render(failed());
    expect(screen.getByText("Notes didn't load. Try again.")).toBeInTheDocument();
  });
});

describe('Note compose', () => {
  function setup(over: Partial<React.ComponentProps<typeof NoteComposeView>> = {}) {
    const onSave = jest.fn(() => Promise.resolve());
    renderInApp(
      <NoteComposeView
        patientUuid={P1}
        patient={patient}
        visit={visit}
        allergies={allergies}
        chartBasePath="${openmrsSpaBase}patient/${patientUuid}/chart"
        online
        onSave={onSave}
        {...over}
      />,
      `/patient/${P1}/notes/new`,
    );
    return { onSave };
  }

  it('saves only on the human Save tap, trimmed', async () => {
    const { onSave } = setup();
    const save = screen.getByRole('button', { name: 'Save note' });
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Note'), '  Chest clear.  ');
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(save);
    expect(onSave).toHaveBeenCalledWith('Chest clear.');
  });

  it('draft from the assistant is prefilled and clearly marked; still needs Save', async () => {
    const { onSave } = setup({ draft: 'Cough 3 days, no fever.' });
    expect(screen.getByText('Draft from Assistant: review before saving')).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Cough 3 days, no fever.');
    expect(screen.getByText('Draft')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Note'), ' Fluids.');
    expect(screen.getByText('Draft · edited')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    // TASK-0027 item 8: saved with the AI marker (the assistant drafted it, the clinician reviewed and signed)
    expect(screen.getByRole('note')).toHaveTextContent('Drafted with AI assistant · reviewed and signed by');
    expect(onSave).toHaveBeenCalledWith('Cough 3 days, no fever. Fluids.', { engine: 'assistant' });
  });

  it('no active visit: Save blocked with the reason and a way forward (same as Vitals)', () => {
    setup({
      visit: ok(null),
      draft: 'x',
      visitStart: { visitTypes: ok([{ uuid: 'vt', name: 'Facility Visit' }]), locationName: 'OPD', onStart: jest.fn() },
    });
    expect(screen.getByText('No active visit')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Start a visit to write a note?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
    expect(screen.getByText('Notes are saved to a visit. Start a visit first.')).toBeInTheDocument();
  });

  it('save failed: text kept, error says what to do; 403 says who to ask', async () => {
    const onSave = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 500 } }) // BUG-0451: an answer of the server; no answer = "Not confirmed"
      .mockRejectedValueOnce({ response: { status: 403 } });
    setup({ onSave, draft: 'Keep me.' });
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(
      await screen.findByText('Note not saved. The server did not respond. Your text is kept. Try again.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Keep me.');
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(await screen.findByText(/You don't have access to write notes/)).toBeInTheDocument();
  });

  it('offline: Save disabled with the reason', () => {
    setOnline(false);
    setup({ online: false, draft: 'x' });
    expect(screen.getByText('Offline. Connect to save the note.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
    setOnline(true);
  });

  it('cancel with text asks before discarding', async () => {
    setup({ draft: 'x' });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
  });
});

// ---------------- TASK-0020: clinician note ----------------

describe('clinician note resource', () => {
  const facts = [
    { id: 'vitals', kind: 'vitals' as const, text: 'Vitals (Today 09:20): BP 150/95 mmHg, Pulse 98 bpm' },
    {
      id: 'lab-1',
      kind: 'lab' as const,
      text: 'Serum potassium 6.9 mmol/L (Critical high, normal 3.5–5.1) · Today 08:15',
      level: 'critical-high' as const,
    },
  ];

  it('composes headed sections, chart facts first in Objective, empty sections left out; round-trips', () => {
    const text = composeNoteText(
      {
        subjective: 'Palpitations 2 days.',
        objective: 'Irregular pulse.',
        assessment: 'Hyperkalaemia, likely drug-related.',
        reasoning: 'ACE inhibitor + CKD; ECG to rule out arrhythmia.',
        plan: '',
      },
      facts,
    );
    expect(text).toBe(
      'Subjective:\nPalpitations 2 days.\n\nObjective:\nVitals (Today 09:20): BP 150/95 mmHg, Pulse 98 bpm\nSerum potassium 6.9 mmol/L (Critical high, normal 3.5–5.1) · Today 08:15\nIrregular pulse.\n\nAssessment:\nHyperkalaemia, likely drug-related.\n\nClinical reasoning:\nACE inhibitor + CKD; ECG to rule out arrhythmia.',
    );
    expect(parseNoteText(text)).toMatchObject({
      structured: true,
      sections: { assessment: 'Hyperkalaemia, likely drug-related.' },
    });
    expect(notePreview(text)).toEqual({ structured: true, preview: 'Assessment: Hyperkalaemia, likely drug-related.' });
    expect(notePreview('Cough for 3 days.')).toEqual({ structured: false, preview: 'Cough for 3 days.' });
  });

  it('payload: same Visit Note encounter; full text obs + one obs per CONFIGURED existing section concept', () => {
    const full = testConfig().visitNote;
    const p = buildClinicalNotePayload({
      patientUuid: P1,
      visitUuid: 'v1',
      note: { subjective: 'S', assessment: 'A', reasoning: 'R' },
      facts: [],
      cfg: full,
      providerUuid: 'pr1',
    });
    expect(p.encounterType).toBe(full.encounterTypeUuid);
    expect(p.obs).toEqual([
      { concept: full.noteConceptUuid, value: 'Subjective:\nS\n\nAssessment:\nA\n\nClinical reasoning:\nR' },
      { concept: '61675c28-e628-4173-bc65-d5e0df78a6da', value: 'S' }, // CIEL 167954 Subjective narrative
      { concept: '159395AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', value: 'A' }, // CIEL 159395 Clinical impression comment
    ]);
  });

  it('objective facts: latest vitals in one line, then only FLAGGED latest labs (server flags), one per test', () => {
    const f = buildObjectiveFacts({
      vitals: {
        latest: {
          systolicBloodPressure: { id: 's', name: 'SBP', value: '150', unit: 'mmHg' },
          diastolicBloodPressure: { id: 'd', name: 'DBP', value: '95', unit: 'mmHg' },
          pulse: { id: 'p', name: 'Pulse', value: '98', unit: 'beats/min' },
        },
        history: {},
        lastRecorded: '2026-12-04T09:20:00Z',
      },
      labs: [
        {
          id: 'k2',
          conceptUuid: 'K',
          name: 'Serum potassium',
          value: '6.9',
          unit: 'mmol/L',
          interpretationCode: 'HH',
          effective: 'x',
          range: '3.5–5.1',
        },
        {
          id: 'n',
          conceptUuid: 'NA',
          name: 'Serum sodium',
          value: '140',
          unit: 'mmol/L',
          interpretationCode: 'N',
          effective: 'x',
        },
        {
          id: 'k1',
          conceptUuid: 'K',
          name: 'Serum potassium',
          value: '5.8',
          unit: 'mmol/L',
          interpretationCode: 'H',
          effective: 'y',
        },
      ],
      criticalCodes: ['HH', 'LL'],
      flagWord: (l) => (l === 'critical-high' ? 'Critical high' : l === 'high' ? 'High' : ''),
      when: (iso) => (iso === 'x' ? 'Today' : 'then'),
      unitLabels: { 'beats/min': 'bpm' },
    });
    expect(f.map((x) => x.text)).toEqual([
      'Vitals (then): BP 150/95 mmHg, Pulse 98 bpm',
      'Serum potassium 6.9 mmol/L (Critical high, normal 3.5–5.1) · Today',
    ]);
  });
});

describe('Clinician note compose', () => {
  const facts = {
    data: [
      { id: 'vitals', kind: 'vitals' as const, text: 'Vitals (Today): BP 150/95' },
      {
        id: 'lab-k',
        kind: 'lab' as const,
        text: 'Serum potassium 6.9 mmol/L (Critical high)',
        level: 'critical-high' as const,
      },
    ],
  };
  function setupClinical(over: Partial<React.ComponentProps<typeof NoteComposeView>> = {}) {
    const onSave = jest.fn(() => Promise.resolve());
    const onSaveClinical = jest.fn(() => Promise.resolve());
    renderInApp(
      <NoteComposeView
        patientUuid={P1}
        patient={patient}
        visit={visit}
        allergies={allergies}
        chartBasePath=""
        online
        onSave={onSave}
        onSaveClinical={onSaveClinical}
        facts={facts}
        {...over}
      />,
      `/patient/${P1}/notes/new`,
    );
    return { onSave, onSaveClinical };
  }

  it('opens on the structured note: 5 sections incl. Clinical reasoning; facts included by default, can be left out; saves only on tap', async () => {
    const { onSaveClinical } = setupClinical();
    expect(screen.getByRole('radio', { name: 'Clinician note' })).toHaveAttribute('aria-checked', 'true');
    for (const l of ['Subjective', 'Objective', 'Assessment', 'Clinical reasoning', 'Plan']) {
      expect(screen.getByLabelText(l)).toBeInTheDocument();
    }
    // BUG-0010: chart facts alone are not a note; Save waits for something the clinician writes
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
    expect(screen.getByText('Write at least one part of the note. Chart facts are added for you.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: /Vitals/ }));
    await userEvent.type(screen.getByLabelText('Assessment'), 'Hyperkalaemia');
    await userEvent.type(screen.getByLabelText('Clinical reasoning'), 'DDx: lab artefact vs drug effect');
    expect(onSaveClinical).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(onSaveClinical).toHaveBeenCalledWith(
      { assessment: 'Hyperkalaemia', reasoning: 'DDx: lab artefact vs drug effect' },
      [facts.data[1]],
    );
  });

  it('assistant draft fills the sections, marked as a draft; Quick note still available', async () => {
    const { onSaveClinical, onSave } = setupClinical({
      clinicalDraft: { subjective: 'Cough 3 days', plan: 'Review in 1 week' },
    });
    expect(screen.getByText('Draft from Assistant: review before saving')).toBeInTheDocument();
    expect(screen.getByLabelText('Subjective')).toHaveValue('Cough 3 days');
    expect(screen.getByLabelText('Plan')).toHaveValue('Review in 1 week');
    expect(onSaveClinical).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('radio', { name: 'Quick note' }));
    await userEvent.type(screen.getByLabelText('Note'), 'Short');
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(onSave).toHaveBeenCalledWith('Short');
    expect(onSaveClinical).not.toHaveBeenCalled();
  });

  it('facts loading', () => {
    setupClinical({ facts: { isLoading: true } });
    expect(screen.getByLabelText('Loading vitals and lab results')).toBeInTheDocument();
  });

  it('facts failed: the note can still be written', () => {
    setupClinical({ facts: { error: new Error('x') } });
    expect(screen.getByText("Vitals and lab results didn't load. You can still write the note.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
  });

  it('no facts: says so', () => {
    setupClinical({ facts: { data: [] } });
    expect(screen.getByText('No vitals or flagged lab results to copy in.')).toBeInTheDocument();
  });

  it('offline and no visit block Save with the reason', () => {
    setOnline(false);
    setupClinical({ online: false });
    expect(screen.getByText('Offline. Connect to save the note.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
    setOnline(true);
  });

  it('list: type badge and assessment preview; full note on request', async () => {
    const text = 'Subjective:\nCough\n\nAssessment:\nViral URTI\n\nPlan:\nFluids';
    renderInApp(
      <NotesListView
        patientUuid={P1}
        patient={patient}
        visit={visit}
        allergies={allergies}
        notes={ok([{ uuid: 'n1', datetime: '2026-12-03T08:40:00Z', text }])}
      />,
    );
    // TASK-0038 #13: the type is meta text, not a badge
    expect(screen.getByText(/Clinician note/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Recent notes' }).querySelector('[data-level]')).toBeNull();
    expect(screen.getByText('Assessment: Viral URTI')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Read full note' }));
    expect(screen.getByText(/Plan:\s*Fluids/)).toBeInTheDocument();
  });
});

describe('TASK-0027 item 8: AI-drafted notes are marked in the record', () => {
  it('payloads carry the AIAST marker on the note obs only when the text came from an AI draft', () => {
    const plain = buildVisitNotePayload({ patientUuid: P1, visitUuid: 'v1', text: 'x', cfg });
    expect(plain.obs[0]).not.toHaveProperty('comment');
    const ai = buildVisitNotePayload({ patientUuid: P1, visitUuid: 'v1', text: 'x', cfg, ai: { engine: 'cloud/model-1' } });
    expect(ai.obs[0].comment).toBe('AIAST: Drafted with AI assistant (cloud/model-1)');
    const clinical = buildClinicalNotePayload({ patientUuid: P1, visitUuid: 'v1', note: { assessment: 'Viral URTI' }, facts: [], cfg: { ...cfg }, ai: {} });
    expect(clinical.obs[0].comment).toBe('AIAST: Drafted with AI assistant');
    expect(aiMarkerComment({ engine: 'x'.repeat(400) }).length).toBeLessThanOrEqual(255);
  });

  it('the marker read back from the server shows "Drafted with AI assistant · reviewed and signed by <name>"', () => {
    const rows = mapVisitNotes(
      {
        results: [
          {
            uuid: 'e1',
            encounterDatetime: '2026-12-03T08:40:00Z',
            encounterProviders: [{ encounterRole: { uuid: cfg.encounterRoleUuid }, provider: { person: { display: 'Dr Sample' } } }],
            obs: [{ uuid: 'o1', concept: { uuid: cfg.noteConceptUuid }, value: 'Cough.', comment: 'AIAST: Drafted with AI assistant (assistant)' }],
          },
          { uuid: 'e2', encounterDatetime: '2026-12-02T08:40:00Z', obs: [{ uuid: 'o2', concept: { uuid: cfg.noteConceptUuid }, value: 'Typed by hand.' }] },
        ],
      },
      cfg,
    );
    expect(rows.map((r) => Boolean(r.aiAssisted))).toEqual([true, false]);
    renderInApp(<NotesListView patientUuid={P1} patient={patient} visit={visit} allergies={allergies} notes={ok(rows)} />, `/patient/${P1}/notes`);
    expect(screen.getByText('Drafted with AI assistant · reviewed and signed by Dr Sample')).toBeInTheDocument();
    expect(screen.getAllByText(/Drafted with AI assistant/)).toHaveLength(1);
  });
});
