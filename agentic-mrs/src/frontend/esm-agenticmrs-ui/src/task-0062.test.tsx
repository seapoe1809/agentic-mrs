/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0062: persona files -> config personas with policies; usePersonaPolicy merge (PERSONAS.md 2.5); wired: note
// types, visit diagnoses, sign = none, referral.save. Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { renderHook, screen } from '@testing-library/react';
import { useConfig, useSession } from '@openmrs/esm-framework';
import { BUTTON_IDS, buttonVisible, useShowButton } from './shell/buttons';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import {
  DEFAULT_POLICY,
  NOTE_TYPES,
  ORDER_ENTRY_IDS,
  noteKindsFor,
  resolvePersonaPolicy,
  usePersonaPolicy,
} from './shell/persona-policy';
import { NoteComposeView } from './screens/notes.component';
import { NewOrderView } from './chart/order-new.component';
import type { DrugItem, OrderEntryConfig } from './resources/orders.resource';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
type PersonaFile = {
  id: string;
  roles: Array<string>;
  show: Record<string, number>;
  proposed_show: Record<string, number>;
  order_policy: unknown;
  note_policy: unknown;
  acknowledge_scope: unknown;
};
const files: Array<PersonaFile> = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
/** Same shape as kb_sync.py buttons_config (the frontend config `buttons`). */
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default])),
  personas: files.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy, acknowledge_scope: p.acknowledge_scope })),
};
const ROLE = {
  doctor: 'Organizational: Doctor',
  nurse: 'Organizational: Nurse',
  pharmacist: 'Inventory Dispensing',
  lab: 'Organizational: Lab Technician',
  clerk: 'Organizational: Registration Clerk',
  admin: 'System Developer',
};
const useAs = (roles: Array<string>) => {
  (useConfig as jest.Mock).mockReturnValue({ buttons: KB_CFG });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'u', roles: roles.map((display) => ({ display })) } });
};
afterEach(() => {
  (useConfig as jest.Mock).mockReset();
});

describe('persona files (one source)', () => {
  it('buttons.json has no inline personas; super_admin.json is the admin persona; ids unique', () => {
    expect(buttons.personas).toBeUndefined();
    expect(files.map((p) => p.id)).toEqual(['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'admin']);
    const admin = files.find((p) => p.id === 'admin')!;
    expect(Object.values(admin.show).every((v) => v === 1)).toBe(true);
  });

  it('every show has exactly BUTTON_IDS; no role held by many logins is a persona role', () => {
    for (const p of files) {
      expect(Object.keys(p.show).sort()).toEqual([...BUTTON_IDS].sort());
      expect(p.roles).not.toContain('Application: Uses Patient Summary');
    }
    expect(files.find((p) => p.id === 'pharmacist')!.roles).toEqual(['Organizational: Pharmacist', 'Inventory Dispensing']);
  });

  it('referral.save is a switch (doctor, mid-level, admin = 1); Print follows it; gone from proposed', () => {
    expect(BUTTON_IDS).toContain('referral.save');
    // TASK-0064 v5: a new encounter = Add Encounters + Add Observations + the REST reads Get Visits + Get Concepts;
    // v6 (BUG-0228): + Get Observations (the reply reads the new obs)
    expect(BUTTON_PRIVILEGES['referral.save']).toEqual([['Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations']]);
    const sw = buttons.buttons.find((b: { id: string }) => b.id === 'referral.save');
    expect(sw.gated).toBe(true);
    expect(buttons.catalogue.find((b: { id: string }) => b.id === 'referral.save')).toBeUndefined();
    expect(buttons.catalogue.find((b: { id: string }) => b.id === 'referral.print').gated_by).toBe('referral.save');
    expect(readJson('proposed-buttons.json').buttons.map((b: { id: string }) => b.id)).not.toContain('referral.save');
    expect(Object.fromEntries(files.map((p) => [p.id, p.show['referral.save']]))).toEqual({
      doctor: 1, nurse: 0, midlevel: 1, pharmacist: 0, lab_tech: 0, clerk: 0, admin: 1,
    });
    for (const p of files) {
      expect(p.proposed_show['referral.save']).toBeUndefined();
    }
    expect(buttonVisible(KB_CFG, [ROLE.nurse], 'referral.save')).toBe(false);
    expect(buttonVisible(KB_CFG, [ROLE.doctor], 'referral.save')).toBe(true);
  });
});

describe('resolvePersonaPolicy (PERSONAS.md 2.5)', () => {
  it('single persona: clerk signs none, writes admin notes only, no visit diagnoses', () => {
    const p = resolvePersonaPolicy(KB_CFG, [ROLE.clerk]);
    expect(p).toMatchObject({ personas: ['clerk'], sign: 'none', orderTypes: [], noteTypes: ['admin'], visitDiagnoses: false, requiresSupervisor: false });
    expect(p.acknowledgeScope).toHaveLength(1);
    expect(noteKindsFor(p)).toEqual(['free']);
  });

  it('doctor + nurse: signs directly, union of order and note types, diagnoses offered', () => {
    const p = resolvePersonaPolicy(KB_CFG, [ROLE.nurse, ROLE.doctor]);
    // TASK-0064 v5: midlevel.json now keys on its own role (Organizational: Mid-level Provider), so Doctor no longer matches it
    expect(p.personas).toEqual(['doctor', 'nurse']);
    expect(p.sign).toBe('direct');
    expect(p.orderTypes.sort()).toEqual(['consult', 'drug', 'lab', 'order_set', 'other', 'referral']);
    expect(p.noteTypes).toEqual(expect.arrayContaining(['visit', 'nursing', 'hand-over']));
    expect(p.canCosignFor.sort()).toEqual(['nurse', 'pharmacist']);
    expect(p.visitDiagnoses).toBe(true);
    // doctor signs directly without a supervisor, so the mid-level's requirement drops
    expect(p.requiresSupervisor).toBe(false);
  });

  it('no match / no config: the permissive default (same rule as the buttons)', () => {
    expect(resolvePersonaPolicy(KB_CFG, ['Some other role'])).toEqual(DEFAULT_POLICY);
    expect(resolvePersonaPolicy(undefined, [])).toEqual(DEFAULT_POLICY);
    expect(noteKindsFor(DEFAULT_POLICY)).toEqual(['clinician', 'free', 'handover']);
  });

  it('merge edge cases: mid-level alone or with a cosigner keeps the supervisor; nurse + pharmacist = direct, drug only (TASK-0067); admin "all"; missing policy = permissive', () => {
    const mid = { id: 'm', roles: ['M'], order_policy: { sign: 'direct', order_types: ['lab'], requires_supervisor: true } };
    const nurse = { id: 'n', roles: ['N'], order_policy: { sign: 'cosign', order_types: ['drug'] }, note_policy: { note_types: ['nursing'], visit_diagnoses: false } };
    expect(resolvePersonaPolicy({ personas: [mid] }, ['M']).requiresSupervisor).toBe(true);
    expect(resolvePersonaPolicy({ personas: [mid, nurse] }, ['M', 'N'])).toMatchObject({ sign: 'direct', requiresSupervisor: true, orderTypes: ['lab', 'drug'] });
    // TASK-0067: the pharmacist signs drug orders directly, so a nurse + pharmacist login signs (most permissive) and the
    // order types are the union (the nurse file's lab / order set / drug / other, the pharmacist's drug)
    expect(resolvePersonaPolicy(KB_CFG, [ROLE.nurse])).toMatchObject({ sign: 'cosign', visitDiagnoses: false });
    expect(resolvePersonaPolicy(KB_CFG, [ROLE.nurse, ROLE.pharmacist])).toMatchObject({ sign: 'direct', visitDiagnoses: false });
    expect(resolvePersonaPolicy(KB_CFG, [ROLE.admin]).noteTypes).toEqual([...NOTE_TYPES]);
    expect(resolvePersonaPolicy({ personas: [{ id: 'x', roles: ['X'], show: {} }] }, ['X'])).toMatchObject({ sign: 'direct', visitDiagnoses: true });
    expect(resolvePersonaPolicy(KB_CFG, [ROLE.lab])).toMatchObject({ sign: 'none', noteTypes: [] });
    expect(noteKindsFor(resolvePersonaPolicy(KB_CFG, [ROLE.lab]))).toEqual(['free']);
  });

  it('usePersonaPolicy reads the session roles and the config', () => {
    useAs([ROLE.clerk]);
    expect(renderHook(() => usePersonaPolicy()).result.current.sign).toBe('none');
    useAs([ROLE.doctor]);
    expect(renderHook(() => usePersonaPolicy()).result.current.sign).toBe('direct');
  });
});

describe('wired: sign = none hides order entry points even where show has 1', () => {
  it('a persona with show 1 but sign none (or cosign, until cycle 4: BUG-0225) sees no order button; direct keeps its own', () => {
    const cfg = {
      personas: [
        { id: 'x', roles: ['X'], show: Object.fromEntries(BUTTON_IDS.map((id) => [id, 1])), order_policy: { sign: 'none', order_types: [] } },
        { id: 'c', roles: ['C'], show: Object.fromEntries(BUTTON_IDS.map((id) => [id, 1])), order_policy: { sign: 'cosign', order_types: ['drug'] } },
      ],
    };
    (useConfig as jest.Mock).mockReturnValue({ buttons: cfg });
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { roles: [{ display: 'X' }] } });
    const none = renderHook(() => useShowButton()).result.current;
    for (const id of ORDER_ENTRY_IDS) {
      expect(none(id as never)).toBe(false);
    }
    expect(none('note.write')).toBe(true);
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { roles: [{ display: 'C' }] } });
    expect(renderHook(() => useShowButton()).result.current('order.new')).toBe(false);
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { roles: [{ display: 'X' }, { display: 'C' }] } });
    expect(renderHook(() => useShowButton()).result.current('order.new')).toBe(false);
  });
});

const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' };
const visit = ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-18T08:00:00Z' });
function note(initialMode?: 'handover') {
  const onSaveClinical = jest.fn((..._a: Array<unknown>) => Promise.resolve());
  renderInApp(
    <NoteComposeView
      patientUuid="p1"
      patient={patient}
      visit={visit}
      allergies={ok([])}
      chartBasePath=""
      online
      onSave={jest.fn()}
      onSaveClinical={onSaveClinical}
      useDxSearch={() => ok([])}
      initialMode={initialMode}
    />,
    '/patient/p1/notes/new',
  );
  return onSaveClinical;
}

describe('wired: New note follows note_policy', () => {
  it('clerk: Quick note only (no kind switch, no diagnoses), even when opened as a hand-over', () => {
    useAs([ROLE.clerk]);
    note('handover');
    expect(screen.queryByRole('radiogroup', { name: 'Kind of note' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toBeInTheDocument();
    expect(screen.queryByLabelText('Search diagnoses')).not.toBeInTheDocument();
  });

  it('nurse: clinician / quick / hand-over offered, visit diagnoses hidden', () => {
    useAs([ROLE.nurse]);
    note();
    // BUG-0171: the structured kind is named for the nurse's note type (progress note); same kind, same save
    expect(screen.getByRole('radio', { name: 'Progress note' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Hand-over' })).toBeInTheDocument();
    expect(screen.getByLabelText('Assessment')).toBeInTheDocument();
    expect(screen.queryByLabelText('Search diagnoses')).not.toBeInTheDocument();
  });

  it('doctor: visit diagnoses offered', () => {
    useAs([ROLE.doctor]);
    note();
    expect(screen.getByLabelText('Search diagnoses')).toBeInTheDocument();
  });
});

describe('wired: Refer tab follows referral.save', () => {
  const orderConfig: OrderEntryConfig = {
    doseUnits: [{ uuid: 'u-mg', display: 'Milligram' }],
    routes: [{ uuid: 'r-oral', display: 'Oral' }],
    frequencies: [{ uuid: 'f-tds', display: 'Thrice daily' }],
    durationUnits: [{ uuid: 'd-days', display: 'Days' }],
    dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  };
  const order = () =>
    renderInApp(
      <NewOrderView
        patientUuid="p1"
        patient={patient}
        visit={visit}
        allergies={ok([])}
        online
        providerUuid="pr1"
        orderConfig={ok(orderConfig)}
        labTests={ok([])}
        useDrugs={() => ok<Array<DrugItem>>([])}
        onSign={jest.fn(() => Promise.resolve())}
        onSaveReferral={jest.fn(() => Promise.resolve())}
        initialKind="referral"
      />,
      '/patient/p1/orders/new?kind=referral',
    );

  it('nurse: no Refer tab; ?kind=referral opens on Labs', () => {
    useAs([ROLE.nurse]);
    order();
    expect(screen.queryByRole('radio', { name: 'Refer' })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Labs' })).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Save referral' })).not.toBeInTheDocument();
  });

  it('doctor: Refer tab and Save referral', () => {
    useAs([ROLE.doctor]);
    order();
    expect(screen.getByRole('radio', { name: 'Refer' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Save referral' })).toBeInTheDocument();
  });
});
