/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Persona cycle 1 follow-ups (ui-tester VERIFY21): BUG-0170 route gates for hidden-entry routes, BUG-0171 note framing
// per persona note type, BUG-0173 lab-only mode shows what lab_tech.json turns on. Synthetic data only; the persona
// config is built from the real knowledgebase/ui files, the same way kb_sync.py does.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { useConfig, useSession } from '@openmrs/esm-framework';
import RoleGate, { SCREEN_SWITCHES, screenAllowed } from './shell/role-gate.component';
import { useShowButton } from './shell/buttons';
import { noteFraming, resolvePersonaPolicy } from './shell/persona-policy';
import { PERSONA_SCREENS, appAccess } from './shell/app-access';
import AppShell from './shell/app-shell.component';
import { NoteComposeView } from './screens/notes.component';
import { QueueView } from './queue/queue.component';
import { uiStore } from './assistant/assistant-store';
import { ok } from './design-gallery/fixtures';
import { fixtureQueueEntries, fixtureQueues } from './design-gallery/wire-gallery';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
type PersonaFile = { id: string; roles: Array<string>; show: Record<string, number>; order_policy: unknown; note_policy: unknown; acknowledge_scope: unknown };
const files: Array<PersonaFile> = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
const kbCfg = (edit: (p: PersonaFile) => PersonaFile = (p) => p) => ({
  default: buttons.default,
  defaults: Object.fromEntries(
    buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default]),
  ),
  personas: files.map(edit).map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy, acknowledge_scope: p.acknowledge_scope })),
});
const KB_CFG = kbCfg();
const ROLE = {
  doctor: 'Organizational: Doctor',
  nurse: 'Organizational: Nurse',
  pharmacist: 'Inventory Dispensing',
  lab: 'Organizational: Lab Technician',
  clerk: 'Organizational: Registration Clerk',
};
const useAs = (roles: Array<string>, buttonsCfg: unknown = KB_CFG, privileges?: Array<string>) => {
  (useConfig as jest.Mock).mockReturnValue({ ...testConfig(), buttons: buttonsCfg });
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: {
      display: 'u',
      person: { display: 'Test User' },
      roles: roles.map((display) => ({ display })),
      ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}),
    },
    sessionLocation: { uuid: 'l1', display: 'OPD Block A' },
  });
};
beforeEach(() => uiStore.reset());
afterEach(() => (useConfig as jest.Mock).mockReset());

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0170: hidden-entry routes follow the persona switches', () => {
  const at = (screenKey: 'newOrder' | 'newNote', route: string, pattern: string) =>
    renderInApp(
      <Routes>
        <Route path={pattern} element={<RoleGate screen={screenKey}><p>the form</p></RoleGate>} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>,
      route,
    );

  it('clerk (sign = none) opening /orders/new by link: "Not available for your role.", no order form, one way back', async () => {
    useAs([ROLE.clerk]);
    at('newOrder', '/patient/p1/orders/new?kind=referral', '/patient/:patientUuid/orders/new');
    expect(screen.queryByText('the form')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'New order' })).toBeInTheDocument();
    const line = screen.getByText('Not available for your role.').closest('[data-level]')!;
    expect(line).toHaveAttribute('role', 'status');
    expect(line).toHaveTextContent('Ask your clinic admin if you need it.');
    // the old dead end blamed a missing provider record
    expect(screen.queryByText(/provider record/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('not-for-role-back'));
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/orders');
  });

  it('doctor, no persona and the pharmacist (direct, drug only: TASK-0067) open New order; the nurse (sign = cosign) is turned away until cycle 4 (BUG-0225)', () => {
    for (const [roles, want] of [
      [[ROLE.doctor], true],
      [['Some other role'], true],
      [[ROLE.nurse], false],
      [[ROLE.pharmacist], true],
    ] as Array<[Array<string>, boolean]>) {
      useAs(roles);
      const show = renderHook(() => useShowButton()).result.current;
      expect({ roles, allowed: screenAllowed(show, 'newOrder') }).toEqual({ roles, allowed: want });
    }
  });

  it('a persona with order.new = 1 but sign = none is still turned away (policy, not only show)', () => {
    const cfg = kbCfg((p) => (p.id === 'clerk' ? { ...p, show: { ...p.show, 'order.new': 1, 'medicine.add': 1 } } : p));
    useAs([ROLE.clerk], cfg);
    at('newOrder', '/patient/p1/orders/new', '/patient/:patientUuid/orders/new');
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
  });

  it('the other gated routes follow their own switch (persona files): register, edit patient, form fill, new note', () => {
    const allowed = (roles: Array<string>) => {
      useAs(roles);
      const show = renderHook(() => useShowButton()).result.current;
      return Object.fromEntries(Object.keys(SCREEN_SWITCHES).map((k) => [k, screenAllowed(show, k as keyof typeof SCREEN_SWITCHES)]));
    };
    expect(allowed([ROLE.clerk])).toEqual({ newOrder: false, newNote: true, register: true, editPatient: true, formFill: false });
    expect(allowed([ROLE.doctor])).toEqual({ newOrder: true, newNote: true, register: false, editPatient: false, formFill: true });
    expect(allowed([ROLE.lab])).toEqual({ newOrder: false, newNote: false, register: false, editPatient: false, formFill: false });
  });

  it('a session without the write privilege is turned away too (privilege map, TASK-0057)', () => {
    useAs([ROLE.doctor], KB_CFG, ['Get Patients']);
    at('newNote', '/patient/p1/notes/new', '/patient/:patientUuid/notes/new');
    expect(screen.getByRole('heading', { name: 'New note' })).toBeInTheDocument();
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
  });

  it('allowed: the screen itself renders (doctor); the nurse (sign = cosign) is turned away until cycle 4 (BUG-0225)', () => {
    useAs([ROLE.doctor]);
    const { unmount } = at('newOrder', '/patient/p1/orders/new', '/patient/:patientUuid/orders/new');
    expect(screen.getByText('the form')).toBeInTheDocument();
    unmount();
    useAs([ROLE.nurse]);
    at('newOrder', '/patient/p1/orders/new', '/patient/:patientUuid/orders/new');
    expect(screen.queryByText('the form')).not.toBeInTheDocument();
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0171: New note is named for the persona note type', () => {
  const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' };
  const visit = ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-18T08:00:00Z' });
  const note = () =>
    renderInApp(
      <NoteComposeView
        patientUuid="p1"
        patient={patient}
        visit={visit}
        allergies={ok([])}
        chartBasePath=""
        online
        onSave={jest.fn()}
        onSaveClinical={jest.fn(() => Promise.resolve())}
        useDxSearch={() => ok([])}
      />,
      '/patient/p1/notes/new',
    );

  it('noteFraming: visit stays generic; nurse progress + nursing; pharmacist consult + pharmacy; clerk admin', () => {
    const f = (roles: Array<string>) => noteFraming(resolvePersonaPolicy(KB_CFG, roles));
    expect(f([ROLE.doctor])).toEqual({ structured: 'visit', quick: 'visit' });
    expect(f(['Some other role'])).toEqual({ structured: 'visit', quick: 'visit' });
    expect(f([ROLE.nurse])).toEqual({ structured: 'progress', quick: 'nursing' });
    expect(f([ROLE.pharmacist])).toEqual({ structured: 'consult', quick: 'pharmacy' });
    expect(f([ROLE.clerk])).toEqual({ structured: 'visit', quick: 'admin' });
    // doctor + clerk: the doctor's visit note wins (union of note types includes visit)
    expect(f([ROLE.doctor, ROLE.clerk])).toEqual({ structured: 'visit', quick: 'visit' });
  });

  it('clerk: "New admin note", plain placeholder, hint names the admin note; no SOAP words', () => {
    useAs([ROLE.clerk]);
    note();
    expect(screen.getByRole('heading', { name: 'New admin note' })).toBeInTheDocument();
    const box = screen.getByLabelText('Note');
    expect(box).toHaveAttribute('placeholder', 'What happened at the desk, e.g. called to rebook…');
    expect(screen.getByText('Saved as an admin note in the current visit, under your name.')).toBeInTheDocument();
    expect(screen.queryByText(/visit note/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Subjective/)).not.toBeInTheDocument();
  });

  it('nurse: Progress note (SOAP) / Nursing note (narrative) / Hand-over; each kind has its own title', async () => {
    useAs([ROLE.nurse]);
    note();
    const kinds = screen.getByRole('radiogroup', { name: 'Kind of note' });
    expect(within(kinds).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Progress note', 'Nursing note', 'Hand-over']);
    expect(screen.getByRole('heading', { name: 'New progress note' })).toBeInTheDocument();
    expect(screen.getByLabelText('Assessment')).toBeInTheDocument();
    expect(screen.getByText(/Saved as one progress note in the current visit/)).toBeInTheDocument();
    await userEvent.click(within(kinds).getByRole('radio', { name: 'Nursing note' }));
    expect(screen.getByRole('heading', { name: 'New nursing note' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveAttribute('placeholder', 'What you saw, what you did and how the patient responded…');
    expect(screen.getByText('Saved as a nursing note in the current visit, under your name.')).toBeInTheDocument();
    await userEvent.click(within(kinds).getByRole('radio', { name: 'Hand-over' }));
    expect(screen.getByRole('heading', { name: 'New hand-over note' })).toBeInTheDocument();
  });

  it('pharmacist: Consult note / Pharmacy note', async () => {
    useAs([ROLE.pharmacist]);
    note();
    const kinds = screen.getByRole('radiogroup', { name: 'Kind of note' });
    expect(within(kinds).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Consult note', 'Pharmacy note']);
    expect(screen.getByRole('heading', { name: 'New consult note' })).toBeInTheDocument();
    await userEvent.click(within(kinds).getByRole('radio', { name: 'Pharmacy note' }));
    expect(screen.getByLabelText('Note')).toHaveAttribute('placeholder', 'Medicines reviewed, advice given, follow-up…');
  });

  it('doctor: the words used before (Clinician note / Quick note, SOAP prompt)', async () => {
    useAs([ROLE.doctor]);
    note();
    const kinds = screen.getByRole('radiogroup', { name: 'Kind of note' });
    expect(within(kinds).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Clinician note', 'Quick note', 'Hand-over']);
    expect(screen.getByRole('heading', { name: 'New clinician note' })).toBeInTheDocument();
    await userEvent.click(within(kinds).getByRole('radio', { name: 'Quick note' }));
    expect(screen.getByRole('heading', { name: 'New visit note' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveAttribute('placeholder', 'Subjective, findings, assessment, plan…');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0173: lab-only mode shows what lab_tech.json turns on', () => {
  // TASK-0064 v5: the queue call-in / done writes also read the entry and the queue (Get Queue Entries, Get Queues)
  const LAB_PRIVS = ['Get Patients', 'Get Orders', 'Edit Orders', 'Manage Queue Entries', 'Get Queue Entries', 'Get Queues'];
  const access = () => testConfig().access;

  it('appAccess: the lab entry opens Queue + Assistant from show; Messages route kept; others still go to /lab', () => {
    useAs([ROLE.lab], KB_CFG, LAB_PRIVS);
    const show = renderHook(() => useShowButton()).result.current;
    const user = { privileges: LAB_PRIVS.map((display) => ({ display })), roles: [{ display: ROLE.lab }] };
    const a = appAccess(user, access(), show);
    expect(a.mode).toBe('limited');
    expect(a.entry?.path).toBe('/lab');
    expect(a.assistant).toBe(true);
    expect(a.screens).toEqual(['queue', 'messages']);
    for (const p of ['/lab', '/queue', '/patient/x/results', '/messages', '/more']) {
      expect({ p, ok: a.allowed(p) }).toEqual({ p, ok: true });
    }
    for (const p of ['/today', '/patients', '/patient/x/summary', '/patient/x/orders/new', '/ward', '/dispensing']) {
      expect({ p, ok: a.allowed(p) }).toEqual({ p, ok: false });
    }
    // without the show function (old callers) or for the fallback dispensing entry: as before
    expect(appAccess(user, access()).allowed('/queue')).toBe(false);
    expect(appAccess(user, access()).assistant).toBe(false);
  });

  it('driven by the persona file: queue + assistant switched off -> no Queue, no Assistant', () => {
    const off = kbCfg((p) =>
      p.id === 'lab_tech'
        ? { ...p, show: { ...p.show, 'queue.callIn': 0, 'queue.callNext': 0, 'queue.done': 0, 'assistant.open': 0 } }
        : p,
    );
    useAs([ROLE.lab], off, LAB_PRIVS);
    const show = renderHook(() => useShowButton()).result.current;
    const user = { privileges: LAB_PRIVS.map((display) => ({ display })), roles: [{ display: ROLE.lab }] };
    const a = appAccess(user, access(), show);
    expect(a.allowed('/queue')).toBe(false);
    expect(a.assistant).toBe(false);
    expect(a.screens).toEqual(['messages']);
    expect(PERSONA_SCREENS.map((p) => p.key)).toEqual(['queue', 'messages']);
  });

  it('bottom bar: Laboratory, Queue, Ask, More', () => {
    useAs([ROLE.lab], KB_CFG, LAB_PRIVS);
    renderInApp(<AppShell title="Laboratory">x</AppShell>, '/lab');
    const bar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(bar).getAllByRole('link').map((l) => l.textContent)).toEqual(['Laboratory', 'Queue', 'More']);
    expect(within(bar).getByRole('button', { name: 'Ask the assistant' })).toBeInTheDocument();
  });

  it('menu: Laboratory, Queue, Messages, Assistant, More, Settings; still no patients or recent patients', async () => {
    useAs([ROLE.lab], KB_CFG, LAB_PRIVS);
    renderInApp(<AppShell title="Laboratory">x</AppShell>, '/lab');
    await userEvent.click(screen.getByTestId('menu-button'));
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    const nav = within(dialog).getByRole('navigation', { name: 'Menu' });
    expect(within(nav).getAllByRole('link').map((l) => l.querySelector('span span')?.textContent)).toEqual([
      'Laboratory',
      'Queue',
      'Messages',
      'Assistant',
      'More',
      'Settings',
    ]);
    expect(within(dialog).queryByRole('heading', { name: 'Recent patients' })).not.toBeInTheDocument();
    await userEvent.click(within(nav).getByRole('link', { name: /Queue/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/queue');
  });

  it('the pharmacist fallback (Dispensing entry, no personaScreens) is unchanged: Dispensing + More, no Assistant', () => {
    useAs([ROLE.pharmacist], KB_CFG, ['Get Locations', 'Task: stockmanagement.stockItems.dispense']);
    renderInApp(<AppShell title="Dispensing">x</AppShell>, '/dispensing');
    const bar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(bar).getAllByRole('link').map((l) => l.textContent)).toEqual(['Dispensing', 'More']);
    expect(within(bar).queryByRole('button', { name: /assistant/i })).not.toBeInTheDocument();
  });

  it('Queue in lab-only mode: a row opens the patient\'s Results (the summary would bounce back to /lab)', async () => {
    useAs([ROLE.lab], KB_CFG, LAB_PRIVS);
    const now = new Date('2026-12-03T10:00:00Z');
    renderInApp(
      <QueueView
        queues={ok(fixtureQueues)}
        entries={ok(fixtureQueueEntries(now))}
        selected="q-consult"
        onSelect={jest.fn()}
        statusNames={{ waiting: ['Waiting'], consult: ['In Service'] }}
        online
        onCallIn={jest.fn(() => Promise.resolve())}
        onDone={jest.fn(() => Promise.resolve())}
        now={now}
      />,
      '/queue',
    );
    await userEvent.click(screen.getAllByText('Ravi Sample')[0]);
    expect(screen.getByTestId('location').textContent).toMatch(/^\/patient\/[^/]+\/results$/);
  });
});
