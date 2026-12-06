/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo } from 'react';
import dayjs from 'dayjs';
import { AssistantDepsContext, type AssistantClient, type AssistantDeps, mockClient } from '../assistant/client';
import { type ChatMessage, uiStore } from '../assistant/assistant-store';
import { cleanAction } from '../assistant/contract';
import { rememberPatient } from '../resources/patients.resource';
import type { VisitNoteRow } from '../resources/notes.resource';
import { NoteComposeView, NotesListView } from '../screens/notes.component';
import { TodayView } from '../screens/today.component';
import { ShellPathOverride } from '../shell/shell-path';
import { failed, fixtureToday, loading, ok, people } from './fixtures';

// SYNTHETIC fixtures only (see ./fixtures.ts): the top-left menu, both bottom bars, the assistant and the
// Notes screen for design review (TASK-0013). No backend calls: the assistant uses the on-phone mock and
// a fixture patient search.

export const FX_PATIENT = '00000000-0000-4000-8000-0000000000a1';
const fxName = 'Asha Example';
const fhirPatient = {
  name: [{ given: ['Asha'], family: 'Example' }],
  gender: 'female',
  birthDate: '1991-02-14',
  identifier: [{ value: 'TEST-000123' }],
};
const visitOk = ok({ uuid: 'v1', type: 'OPD visit', started: dayjs().hour(8).minute(5).toISOString() });
const allergies = ok([{ id: 'a1', allergen: 'Penicillin', reactions: ['Hives'], severity: 'severe' as const, highCriticality: true }]);

export function fixtureNotes(now = new Date()): Array<VisitNoteRow> {
  return [
    {
      uuid: 'n1',
      datetime: dayjs(now).hour(8).minute(40).toISOString(),
      text: 'Cough for 3 days, no fever. Chest clear. Advised fluids and rest. Review if breathless.',
      author: 'Nurse Sample',
      visitType: 'OPD visit',
    },
    {
      uuid: 'n2',
      datetime: dayjs(now).subtract(9, 'day').hour(11).minute(15).toISOString(),
      text: 'Follow-up for blood pressure. Taking medicine daily. BP better today. Continue same dose; recheck in 2 weeks.',
      author: 'Dr Test Clinician',
      visitType: 'OPD visit',
    },
  ];
}

/** Fixture search: matches the synthetic people by name. */
const fixtureSearch: AssistantDeps['searchPatients'] = async (q) => {
  const s = q.toLowerCase();
  return people.filter((p) => p.name.toLowerCase().includes(s) || s.split(/\s+/).some((w) => w.length > 2 && p.name.toLowerCase().includes(w)));
};

function offClient(): AssistantClient {
  const base = mockClient();
  return {
    ...base,
    kind: 'gateway',
    status: async () => ({ mode: 'off', provider: null, model: null, features: { assistant: false } }),
    assist: async (req) => ({ ...(await base.assist(req)), source: 'off' }),
  };
}
function failingClient(): AssistantClient {
  return {
    kind: 'gateway',
    status: async () => {
      throw new Error('fixture: gateway down');
    },
    assist: async () => {
      throw new Error('fixture: gateway down');
    },
  };
}
function llmClient(): AssistantClient {
  const base = mockClient();
  return {
    ...base,
    kind: 'gateway',
    status: async () => ({ mode: 'local', provider: 'local', model: 'fixture-model', features: { assistant: true } }),
    assist: async (req) => ({ ...(await base.assist(req)), source: 'llm' }),
  };
}

const action = (raw: unknown) => {
  const a = cleanAction(raw);
  return a ? [a] : [];
};

type Seed = Array<Omit<ChatMessage, 'id'>>;

/** Seeds the in-memory overlay state for one gallery screen (drawer / assistant open, sample conversation). */
function Seeded({ drawer, assistant, seed, children }: { drawer?: boolean; assistant?: boolean; seed?: Seed; children: React.ReactNode }) {
  useEffect(() => {
    uiStore.reset();
    rememberPatient(people[1]);
    rememberPatient(people[0]);
    seed?.forEach((m) => uiStore.addMessage(m));
    if (drawer) {
      uiStore.openDrawer();
    }
    if (assistant) {
      uiStore.openAssistant();
    }
    return () => uiStore.reset();
  }, [drawer, assistant, seed]);
  return <>{children}</>;
}

function WithDeps({ client, children }: { client: AssistantClient; children: React.ReactNode }) {
  const value = useMemo<Partial<AssistantDeps>>(() => ({ client, fallback: mockClient(200), searchPatients: fixtureSearch }), [client]);
  return <AssistantDepsContext.Provider value={value}>{children}</AssistantDepsContext.Provider>;
}

function Today() {
  const fx = fixtureToday();
  return (
    <TodayView
      visits={ok(fx.visits)}
      queue={ok(fx.queue)}
      history={ok(fx.history)}
      bills={ok(fx.bills)}
      critical={ok(fx.critical)}
      statusNames={{ waiting: ['Waiting'], consult: ['In Service'] }}
      locationName="OPD Block A"
    />
  );
}

function PatientCtx({ screen = 'notes', children }: { screen?: string; children: React.ReactNode }) {
  return <ShellPathOverride.Provider value={{ pathname: `/patient/${FX_PATIENT}/${screen}`, patientName: fxName }}>{children}</ShellPathOverride.Provider>;
}

function Notes({ notes = ok(fixtureNotes()) }: { notes?: ReturnType<typeof ok<Array<VisitNoteRow>>> }) {
  return (
    <PatientCtx>
      <NotesListView patientUuid={FX_PATIENT} patient={fhirPatient} visit={visitOk} allergies={allergies} notes={notes} />
    </PatientCtx>
  );
}

function Compose({ draft, visit = true }: { draft?: string; visit?: boolean }) {
  return (
    <PatientCtx screen="notes">
      <NoteComposeView
        patientUuid={FX_PATIENT}
        patient={fhirPatient}
        visit={visit ? visitOk : ok(null)}
        allergies={allergies}
        draft={draft}
        chartBasePath="${openmrsSpaBase}patient/${patientUuid}/chart"
        online
        onSave={async () => undefined}
      />
    </PatientCtx>
  );
}

const SEED_OPEN_PATIENT: Seed = [
  { role: 'user', text: 'Open patient Ravi Sample' },
  {
    role: 'assistant',
    text: 'Here is what I found. Tap to continue.',
    source: 'llm',
    actions: action({ tool: 'open_patient', args: { query: 'Ravi Sample' }, summary: 'Open patient: Ravi Sample' }),
  },
];
const SEED_PICK: Seed = [
  { role: 'user', text: 'Open patient Example' },
  { role: 'assistant', text: 'Here is what I found. Tap to continue.', source: 'rules', actions: action({ tool: 'open_patient', args: { query: 'Example' } }) },
  { role: 'app', text: 'Several patients match "Example". Pick one:', picks: { query: 'Example', patients: [people[0], { ...people[3], name: 'Asha Examplar' }] } },
];
const SEED_VITALS: Seed = [
  { role: 'user', text: 'BP 150/95, pulse 88, temp 37.9', patientUuid: FX_PATIENT },
  {
    role: 'assistant',
    text: 'I filled in a vitals draft. Check it, then save.',
    source: 'llm',
    patientUuid: FX_PATIENT,
    actions: action({
      tool: 'record_vitals',
      args: { patientUuid: FX_PATIENT, values: { systolic: 150, diastolic: 95, pulse: 88, temperature: 37.9 } },
      summary: 'Record vitals (review): BP 150/95, Pulse 88, Temp 37.9',
    }),
  },
];
const SEED_NOTE: Seed = [
  { role: 'user', text: 'Add a note: cough 3 days, no fever, chest clear, fluids and rest', patientUuid: FX_PATIENT },
  {
    role: 'assistant',
    text: 'I drafted a note. Review and save it.',
    source: 'llm',
    patientUuid: FX_PATIENT,
    actions: action({ tool: 'draft_note', args: { patientUuid: FX_PATIENT, text: 'Cough 3 days, no fever, chest clear. Advised fluids and rest.' } }),
  },
];

export const navGalleryScreens: Record<string, () => React.ReactElement> = {
  drawer: () => (
    <WithDeps client={llmClient()}>
      <Seeded drawer>
        <Today />
      </Seeded>
    </WithDeps>
  ),
  'drawer-patient': () => (
    <WithDeps client={llmClient()}>
      <Seeded drawer>
        <Notes />
      </Seeded>
    </WithDeps>
  ),
  'app-bar': () => (
    <WithDeps client={llmClient()}>
      <Seeded>
        <Today />
      </Seeded>
    </WithDeps>
  ),
  'patient-bar': () => (
    <WithDeps client={llmClient()}>
      <Seeded>
        <Notes />
      </Seeded>
    </WithDeps>
  ),
  assistant: () => (
    <WithDeps client={llmClient()}>
      <Seeded assistant>
        <Today />
      </Seeded>
    </WithDeps>
  ),
  'assistant-open-patient': () => (
    <WithDeps client={llmClient()}>
      <Seeded assistant seed={SEED_OPEN_PATIENT}>
        <Today />
      </Seeded>
    </WithDeps>
  ),
  'assistant-pick': () => (
    <WithDeps client={llmClient()}>
      <Seeded assistant seed={SEED_PICK}>
        <Today />
      </Seeded>
    </WithDeps>
  ),
  'assistant-vitals': () => (
    <WithDeps client={llmClient()}>
      <Seeded assistant seed={SEED_VITALS}>
        <Notes />
      </Seeded>
    </WithDeps>
  ),
  'assistant-note': () => (
    <WithDeps client={llmClient()}>
      <Seeded assistant seed={SEED_NOTE}>
        <Notes />
      </Seeded>
    </WithDeps>
  ),
  'assistant-off': () => (
    <WithDeps client={offClient()}>
      <Seeded assistant>
        <Today />
      </Seeded>
    </WithDeps>
  ),
  'assistant-error': () => (
    <WithDeps client={failingClient()}>
      <Seeded assistant>
        <Today />
      </Seeded>
    </WithDeps>
  ),
  'assistant-mock': () => (
    <WithDeps client={mockClient()}>
      <Seeded assistant>
        <Notes />
      </Seeded>
    </WithDeps>
  ),
  notes: () => <Notes />,
  'notes-loading': () => <Notes notes={loading()} />,
  'notes-empty': () => <Notes notes={ok([])} />,
  'notes-error': () => <Notes notes={failed()} />,
  'notes-compose': () => <Compose />,
  'notes-draft': () => <Compose draft="Cough 3 days, no fever, chest clear. Advised fluids and rest." />,
  'notes-novisit': () => <Compose visit={false} />,
};
