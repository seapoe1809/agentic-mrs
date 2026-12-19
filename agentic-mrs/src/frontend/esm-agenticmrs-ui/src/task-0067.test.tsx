/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0067 (owner 2026-12-19): read for all roles, clerk front-desk writes (beds, queues, registration, admin notes),
// pharmacist medication orders signed directly for drug orders only, and the phone's order_types filter (New order tabs,
// order entry buttons, row actions). Synthetic data only; personas from knowledgebase/ui.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { renderHook, screen } from '@testing-library/react';
import { useConfig, useSession } from '@openmrs/esm-framework';
import { useShowButton } from './shell/buttons';
import {
  COSIGN_BUILT,
  NEW_ORDER_KINDS,
  newOrderKindsFor,
  newOrderStartKind,
  orderEntry,
  orderListKindAllowed,
  orderTypeAllowed,
  policyAllowsButton,
  resolvePersonaPolicy,
} from './shell/persona-policy';
import { READ_PRIVILEGES, readAllowed } from './shell/button-privileges';
import { NewOrderView } from './chart/order-new.component';
import { OrdersView } from './chart/chart-lists.component';
import type { DrugItem, ExistingOrder, OrderEntryConfig } from './resources/orders.resource';
import type { OrderItem } from './resources/chart-lists.resource';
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
  order_policy: { sign: string; order_types: Array<string>; cosigners?: Array<string>; cosign_mode?: string };
  note_policy: { note_types: Array<string> };
  roles_note?: string;
  privileges: { for_shown_buttons: Array<string>; baseline_read: Array<string>; must_not_have: Array<string> };
};
const files: Record<string, PersonaFile> = Object.fromEntries(FILES.map((f) => [f, readJson(`${f}.json`)]));
const buttons = readJson('buttons.json');
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(
    buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default]),
  ),
  personas: Object.values(files).map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const ROLE = {
  doctor: 'Organizational: Doctor',
  midlevel: 'Organizational: Mid-level Provider',
  nurse: 'Organizational: Nurse',
  pharmacist: 'Organizational: Pharmacist',
  clerk: 'Organizational: Registration Clerk',
  admin: 'System Developer',
};
const useAs = (roles: Array<string>, privileges?: Array<string>) => {
  (useConfig as jest.Mock).mockReturnValue({ buttons: KB_CFG });
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'u', roles: roles.map((display) => ({ display })), ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}) },
  });
};
afterEach(() => {
  (useConfig as jest.Mock).mockReset();
  (useSession as jest.Mock).mockReset();
});

/** TASK-0067 §1: the clinical read baseline (+ the metadata reads the phone needs) every persona file lists. */
const CLINICAL_READ = [
  'Get Patients', 'Get People', 'Get Visits', 'Get Encounters', 'Get Observations', 'Get Orders', 'Get Allergies',
  'Get Conditions', 'Get Problems', 'Get Concepts', 'Get Providers', 'Get Patient Programs', 'Get Relationships',
  'Get Care Settings', 'Get Queue Entries', 'Get Queues', 'Get Beds', 'Get Admission Locations', 'View Attachments',
  'Get Medication Dispense', 'View Appointments',
];

describe('TASK-0067 persona files', () => {
  it('every persona holds the same read baseline, with every TASK-0067 §1 read', () => {
    const first = files.doctor.privileges.baseline_read;
    for (const f of FILES) {
      expect({ f, read: files[f].privileges.baseline_read }).toEqual({ f, read: first });
    }
    expect(CLINICAL_READ.filter((p) => !first.includes(p))).toEqual([]);
    expect(new Set(first).size).toBe(first.length);
  });

  it('clerk: registration, beds, queues, appointments, checkout, admin note and uploads on; clinical writes off', () => {
    const s = files.clerk.show;
    const on = [
      'patient.register', 'patient.edit', 'contact.edit', 'record.add', 'note.write', 'note.save', 'patient.photo',
      'ward.admit', 'ward.transfer', 'ward.discharge', 'queue.add', 'queue.callIn', 'queue.callNext', 'queue.done',
      'appointment.book', 'appointment.checkIn', 'visit.start', 'visit.end', 'checkout.takePayment', 'checkout.addItem', 'family.link',
    ];
    const off = [
      'allergy.add', 'allergy.edit', 'allergy.delete', 'diagnosis.add', 'condition.edit', 'condition.delete', 'medicine.add',
      'medicine.stop', 'order.new', 'order.sign', 'order.stop', 'result.add', 'lab.start', 'lab.decline', 'lab.enterResults',
      'dispense.dispense', 'dispense.pause', 'dispense.close', 'dispense.substitute', 'vitals.record', 'vitals.save',
      'program.enrol', 'program.complete', 'program.changeState', 'episode.start', 'episode.end', 'carePlan.add',
      // queue admin stays admin-only; record.delete stays clinical (judgement in roles_note)
      'queue.create', 'queue.edit', 'queue.retire', 'record.delete',
    ];
    expect(on.filter((id) => s[id] !== 1)).toEqual([]);
    expect(off.filter((id) => s[id] !== 0)).toEqual([]);
    expect(files.clerk.note_policy.note_types).toEqual(['admin']);
    expect(files.clerk.order_policy).toMatchObject({ sign: 'none', order_types: [] });
    expect(files.clerk.privileges.must_not_have).toEqual(['Add Orders', 'Add Allergies', 'Edit Allergies', 'Edit Conditions']);
    expect(files.clerk.privileges.for_shown_buttons).toEqual(expect.arrayContaining(['Assign Beds', 'Edit Admission Locations', 'Edit Visits', 'Add Observations', 'Add Encounters']));
    expect(files.clerk.roles_note).toMatch(/record\.delete stays 0/);
  });

  it('pharmacist: signs drug orders directly; no cosign fields; Add Orders no longer must-not-have', () => {
    const p = files.pharmacist;
    expect(p.order_policy).toEqual({ sign: 'direct', order_types: ['drug'], can_cosign_for: [], requires_supervisor: false });
    expect(['medicine.add', 'medicine.stop', 'order.new', 'order.sign', 'order.stop'].map((id) => p.show[id])).toEqual([1, 1, 1, 1, 1]);
    expect(p.show['referral.save']).toBe(0);
    // TASK-0070: the cosign switches are built (show, not proposed_show); the pharmacist has neither
    expect([p.show['order.submitForCosign'], p.show['order.cosign'], p.show['nav.cosignInbox']]).toEqual([0, 0, 0]);
    expect(p.privileges.must_not_have).not.toContain('Add Orders');
    expect(p.privileges.for_shown_buttons).toContain('Add Orders');
    expect(p.roles_note).toMatch(/SEC-1430/);
  });

  it('doctor, mid-level and admin keep every order type; the nurse stays cosign (Send for cosign since cycle 4, TASK-0070)', () => {
    for (const f of ['doctor', 'midlevel', 'super_admin']) {
      expect(files[f].order_policy).toMatchObject({ sign: 'direct', order_types: ['lab', 'order_set', 'drug', 'other', 'referral', 'consult'] });
    }
    expect(files.nurse.order_policy.sign).toBe('cosign');
    expect(COSIGN_BUILT).toBe(true);
  });
});

describe('TASK-0067 order_types filter (shell/persona-policy.ts)', () => {
  it('New order tabs: pharmacist = Medicines only; doctor, mid-level, admin and no persona = every tab', () => {
    expect(newOrderKindsFor(resolvePersonaPolicy(KB_CFG, [ROLE.pharmacist]))).toEqual(['drug']);
    expect(newOrderKindsFor(resolvePersonaPolicy(KB_CFG, ['Inventory Dispensing']))).toEqual(['drug']);
    for (const roles of [[ROLE.doctor], [ROLE.midlevel], [ROLE.admin], ['Some other role']]) {
      expect({ roles, kinds: newOrderKindsFor(resolvePersonaPolicy(KB_CFG, roles)) }).toEqual({ roles, kinds: [...NEW_ORDER_KINDS] });
    }
    // a doctor + pharmacist login gets the union (every tab)
    expect(newOrderKindsFor(resolvePersonaPolicy(KB_CFG, [ROLE.doctor, ROLE.pharmacist]))).toEqual([...NEW_ORDER_KINDS]);
  });

  it('start tab: an allowed ?kind= wins; a lab / referral link falls back to the first allowed tab', () => {
    expect(newOrderStartKind('lab', ['drug'])).toBe('drug');
    expect(newOrderStartKind('referral', ['drug'])).toBe('drug');
    expect(newOrderStartKind(undefined, ['drug'])).toBe('drug');
    expect(newOrderStartKind('drug', ['drug'])).toBe('drug');
    expect(newOrderStartKind(undefined, ['lab', 'drug', 'other'])).toBe('lab');
    expect(newOrderStartKind('referral', ['lab', 'drug', 'other'])).toBe('lab');
    expect(newOrderStartKind('referral', ['lab', 'drug', 'other', 'referral'])).toBe('referral');
  });

  it('buttons: the pharmacist gets New order / Add medicine / Sign / Stop, not Save referral; rows: drug only', () => {
    const ph = resolvePersonaPolicy(KB_CFG, [ROLE.pharmacist]);
    expect(orderEntry(ph)).toBe('sign');
    expect(['order.new', 'order.sign', 'order.stop', 'medicine.add', 'medicine.stop', 'referral.save'].map((id) => policyAllowsButton(ph, id))).toEqual([
      true, true, true, true, true, false,
    ]);
    expect([orderListKindAllowed(ph, 'meds'), orderListKindAllowed(ph, 'labs'), orderListKindAllowed(ph, 'other')]).toEqual([true, false, false]);
    const dr = resolvePersonaPolicy(KB_CFG, [ROLE.doctor]);
    expect([orderListKindAllowed(dr, 'meds'), orderListKindAllowed(dr, 'labs'), orderListKindAllowed(dr, 'other')]).toEqual([true, true, true]);
    expect(orderTypeAllowed(dr, 'referral')).toBe(true);
    // a persona that signs but lists no types has no order entry at all
    const empty = { ...dr, orderTypes: [] };
    expect(['order.new', 'medicine.add', 'referral.save'].map((id) => policyAllowsButton(empty, id))).toEqual([false, false, false]);
  });

  it('useShowButton: pharmacist sees the medicine order buttons; the nurse sees none without the submit privilege (TASK-0070)', () => {
    useAs([ROLE.pharmacist]);
    const ph = renderHook(() => useShowButton()).result.current;
    expect(['order.new', 'medicine.add', 'order.sign', 'order.stop', 'medicine.stop', 'referral.save'].map((id) => ph(id as never))).toEqual([
      true, true, true, true, true, false,
    ]);
    useAs([ROLE.nurse]);
    const nu = renderHook(() => useShowButton()).result.current;
    expect(['order.new', 'medicine.add', 'order.sign'].map((id) => nu(id as never))).toEqual([false, false, false]);
  });

  it('clerk: ward admit / transfer / discharge shown; with the v7 reads "For the patient" can load', () => {
    useAs([ROLE.clerk]);
    const show = renderHook(() => useShowButton()).result.current;
    expect(['ward.admit', 'ward.transfer', 'ward.discharge', 'queue.add', 'patient.register'].map((id) => show(id as never))).toEqual([true, true, true, true, true]);
    expect(['allergy.add', 'order.new', 'vitals.save', 'record.delete'].map((id) => show(id as never))).toEqual([false, false, false, false]);
    const v7 = { privileges: files.clerk.privileges.baseline_read.map((display) => ({ display })) };
    expect(READ_PRIVILEGES['instructions.open'][0].every((p) => files.clerk.privileges.baseline_read.includes(p))).toBe(true);
    expect(readAllowed(v7, 'instructions.open')).toBe(true);
  });
});

describe('TASK-0067 New order screen: only the allowed tabs', () => {
  const orderConfig: OrderEntryConfig = {
    doseUnits: [{ uuid: 'u-mg', display: 'Milligram' }],
    routes: [{ uuid: 'r-oral', display: 'Oral' }],
    frequencies: [{ uuid: 'f-tds', display: 'Thrice daily' }],
    durationUnits: [{ uuid: 'd-days', display: 'Days' }],
    dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  };
  const patient = { uuid: 'p1', person: { display: 'Asha Example', gender: 'F', age: 40, birthdate: '1986-01-01' } } as never;
  const cbc: ExistingOrder = { uuid: 'o-cbc', type: 'testorder', conceptUuid: 't-cbc', conceptName: 'Complete blood count', urgency: 'ROUTINE', active: true };
  const order = (extra: Partial<React.ComponentProps<typeof NewOrderView>> = {}, url = '/patient/p1/orders/new?kind=lab') =>
    renderInApp(
      <NewOrderView
        patientUuid="p1"
        patient={patient}
        visit={ok({ uuid: 'v1', visitType: { display: 'OPD' }, startDatetime: '2026-12-19T08:00:00Z' } as never)}
        allergies={ok([])}
        online
        providerUuid="pr1"
        orderConfig={ok(orderConfig)}
        labTests={ok([])}
        useDrugs={() => ok<Array<DrugItem>>([])}
        orderSets={ok([])}
        onSign={jest.fn(() => Promise.resolve())}
        onSaveReferral={jest.fn(() => Promise.resolve())}
        initialKind="lab"
        {...extra}
      />,
      url,
    );

  it('pharmacist: no tab row, the medicine search; ?kind=lab and ?kind=referral fall back to Medicines', () => {
    useAs([ROLE.pharmacist]);
    order();
    expect(screen.queryByRole('radio', { name: 'Labs' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Sets' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Other' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Refer' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Search medicines')).toBeInTheDocument();
    expect(screen.queryByLabelText('Search tests')).not.toBeInTheDocument();
  });

  it('pharmacist: ?kind=referral also opens Medicines', () => {
    useAs([ROLE.pharmacist]);
    order({ initialKind: 'referral' }, '/patient/p1/orders/new?kind=referral');
    expect(screen.getByLabelText('Search medicines')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save referral' })).not.toBeInTheDocument();
  });

  it('pharmacist: an assistant test draft is not used; Order again of a test is not copied (plain line)', () => {
    useAs([ROLE.pharmacist]);
    order({ draft: { kind: 'lab', name: 'CBC' }, prefill: { mode: 'again', order: ok(cbc) }, initialKind: undefined }, '/patient/p1/orders/new?again=o-cbc');
    expect(screen.getByText('This type of order is not available for your role. Nothing was copied.')).toBeInTheDocument();
    expect(screen.getByLabelText('Search medicines')).toBeInTheDocument();
    expect(screen.queryByText('Draft from Assistant: check every value')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign order' })).not.toBeInTheDocument();
  });

  it('doctor: every tab as before (Labs, Sets, Meds, Other, Refer), opening on Labs', () => {
    useAs([ROLE.doctor]);
    order();
    for (const name of ['Labs', 'Sets', 'Meds', 'Other', 'Refer']) {
      expect(screen.getByRole('radio', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('radio', { name: 'Labs' })).toBeChecked();
  });
});

describe('TASK-0067 Orders list: Stop / Renew / Order again only on allowed order types', () => {
  const DRUG = 'ot-drug';
  const TEST = 'ot-test';
  const orders: Array<OrderItem> = [
    { uuid: 'o-acet', type: 'Drug Order', name: 'Acetaminophen', detail: '650 mg oral', orderTypeUuid: DRUG, conceptUuid: 'c-acet', activated: '2026-12-04T01:58:34Z' },
    { uuid: 'o-cbc', type: 'Test Order', name: 'Complete blood count', orderTypeUuid: TEST, conceptUuid: 't-cbc', activated: '2026-12-05T08:00:00Z' },
  ];
  const common = {
    patientUuid: 'p1',
    allergies: ok([]),
    chartBasePath: '',
    dashboard: 'orders',
    kinds: { drugOrderTypeUuid: DRUG, testOrderTypeUuid: TEST },
    orders: ok(orders),
    onStop: jest.fn(() => Promise.resolve()),
    onRenew: jest.fn(),
    onChangeDose: jest.fn(),
  };

  it('drug only (pharmacist): Renew on the medicine, no Stop on the test', () => {
    useAs([ROLE.pharmacist]);
    renderInApp(<OrdersView {...common} canActOn={(k) => k === 'meds'} />, '/patient/p1/orders');
    expect(screen.getByRole('button', { name: 'Renew Acetaminophen' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop Complete blood count' })).not.toBeInTheDocument();
  });

  it('every type (doctor, default): Stop on the test as before', () => {
    useAs([ROLE.doctor]);
    renderInApp(<OrdersView {...common} />, '/patient/p1/orders');
    expect(screen.getByRole('button', { name: 'Stop Complete blood count' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Renew Acetaminophen' })).toBeInTheDocument();
  });
});
