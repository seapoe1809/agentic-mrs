/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { renderHook } from '@testing-library/react';
import { useConfig } from '@openmrs/esm-framework';
import { BUTTON_IDS, type ButtonId, useShowButton } from './buttons';
import { BUTTON_PRIVILEGES, buttonAllowed } from './button-privileges';
import { canLookUpUserNames } from '../resources/user-names.resource';
import { isForbidden, isPermissionDenied } from '../utils/errors';
import { toSaveError } from '../patient-summary/edit-common';
import { useSession } from '../utils/server-text';
// TASK-0057: the effective privilege set of every narrowed role, as applied on the server (setup's generator output).
// Synthetic role data only: no users, no patients.
import effective from '../../../../../docker/initializer/roles-tools/effective.json';

jest.mock('../utils/server-text', () => ({ ...jest.requireActual('../utils/server-text'), useSession: jest.fn() }));

type Effective = Record<string, Array<string>>;
const E = effective as Effective;
const session = (privileges: Array<string>, roles: Array<string>) => ({
  privileges: privileges.map((display) => ({ display })),
  roles: roles.map((display) => ({ display })),
});
const PERSONAS = {
  doctor: session(E['Organizational: Doctor'], ['Organizational: Doctor']),
  nurse: session(E['Organizational: Nurse'], ['Organizational: Nurse']),
  therapist: session(
    [...new Set([...E['Application: Uses Patient Summary'], ...E['Application: Writes Clinical Notes']])],
    ['Application: Uses Patient Summary', 'Application: Writes Clinical Notes'],
  ),
  frontdesk: session(E['Organizational: Registration Clerk'], ['Organizational: Registration Clerk']),
  cashier: session(E['Organizational: Cashier'], ['Organizational: Cashier']),
  labtech: session(E['Organizational: Lab Technician'], ['Organizational: Lab Technician']),
  // Inventory Dispensing (unchanged by TASK-0057), from the 2026-12-16 role dump
  pharmacist: session(
    ['App: stockmanagement.stockItems', 'Get Concepts', 'Get Locations', 'Get Users', 'Task: stockmanagement.stockItems.dispense'],
    ['Inventory Dispensing'],
  ),
};
type Persona = keyof typeof PERSONAS;
const shown = (p: Persona) => BUTTON_IDS.filter((id) => buttonAllowed(PERSONAS[p], id));
const hidden = (p: Persona) => BUTTON_IDS.filter((id) => !buttonAllowed(PERSONAS[p], id));

describe('TASK-0057 button -> privilege map (display only; the server decides)', () => {
  it('every key is a real button id; every privilege is a non-empty name', () => {
    for (const [id, alts] of Object.entries(BUTTON_PRIVILEGES)) {
      expect(BUTTON_IDS).toContain(id as ButtonId);
      expect(alts.length).toBeGreaterThan(0);
      alts.forEach((all) => all.forEach((p) => expect(p.trim()).toBe(p)));
    }
  });

  it('unknown privileges (signed out, no privilege list) and System Developer: every button shown', () => {
    expect(BUTTON_IDS.every((id) => buttonAllowed(undefined, id))).toBe(true);
    expect(BUTTON_IDS.every((id) => buttonAllowed({ roles: [] }, id))).toBe(true);
    expect(BUTTON_IDS.every((id) => buttonAllowed(session([], ['System Developer']), id))).toBe(true);
  });

  it('every non-admin persona: no "New metric" (Manage Concepts) and no "Add location" (Manage Locations)', () => {
    for (const p of Object.keys(PERSONAS) as Array<Persona>) {
      expect(hidden(p)).toEqual(expect.arrayContaining(['vitals.addMetric', 'location.add']));
    }
  });

  it('doctor: orders, problems, diagnoses, allergy void, programs, care team, lab; not register / edit patient', () => {
    expect(shown('doctor')).toEqual(
      expect.arrayContaining([
        'order.new', 'order.sign', 'order.stop', 'medicine.add', 'medicine.stop', 'diagnosis.add', 'condition.edit',
        'condition.delete', 'allergy.add', 'allergy.edit', 'allergy.delete', 'program.enrol', 'episode.start', 'carePlan.add',
        'careTeam.add', 'family.link', 'note.write', 'note.save', 'vitals.record', 'visit.start', 'visit.end', 'lab.enterResults',
      ]),
    );
    expect(hidden('doctor')).toEqual(expect.arrayContaining(['patient.register', 'patient.edit', 'contact.edit']));
  });

  it('nurse: vitals, allergies add/edit, programs, notes; no orders, medicines, diagnoses, problem edit, allergy delete, register', () => {
    expect(shown('nurse')).toEqual(
      expect.arrayContaining(['vitals.record', 'vitals.save', 'allergy.add', 'allergy.edit', 'program.enrol', 'note.write', 'visit.start', 'immunization.add', 'family.link']),
    );
    expect(hidden('nurse')).toEqual(
      expect.arrayContaining([
        'order.new', 'order.sign', 'order.stop', 'medicine.add', 'medicine.stop', 'diagnosis.add', 'condition.edit',
        'condition.delete', 'allergy.delete', 'patient.register', 'patient.edit',
      ]),
    );
  });

  it('therapist: notes and forms; no orders, diagnoses, problems, allergies, programs, lab, register, care team, check-in', () => {
    expect(shown('therapist')).toEqual(expect.arrayContaining(['note.write', 'note.save', 'form.fill', 'visit.start']));
    expect(hidden('therapist')).toEqual(
      expect.arrayContaining([
        'order.new', 'medicine.add', 'diagnosis.add', 'condition.edit', 'condition.delete', 'allergy.add', 'allergy.edit',
        'allergy.delete', 'program.enrol', 'episode.start', 'carePlan.add', 'lab.start', 'lab.enterResults',
        'patient.register', 'patient.edit', 'careTeam.add', 'appointment.checkIn',
      ]),
    );
  });

  it('front desk: register, edit, contact, visits, family / PCP links, photo; no clinical write at all', () => {
    expect(shown('frontdesk')).toEqual(
      expect.arrayContaining(['patient.register', 'patient.edit', 'contact.edit', 'visit.start', 'visit.end', 'family.link', 'pcp.edit', 'patient.photo']),
    );
    expect(hidden('frontdesk')).toEqual(
      expect.arrayContaining([
        'vitals.record', 'vitals.save', 'note.write', 'note.save', 'order.new', 'order.sign', 'medicine.add', 'allergy.add',
        'allergy.edit', 'allergy.delete', 'diagnosis.add', 'condition.edit', 'immunization.add', 'program.enrol', 'lab.start',
        'lab.enterResults', 'dispense.dispense', 'ward.admit', 'episode.start', 'carePlan.add', 'result.add', 'form.fill',
      ]),
    );
  });

  it('cashier: only bill / take payment among the mapped buttons', () => {
    const mapped = Object.keys(BUTTON_PRIVILEGES) as Array<ButtonId>;
    expect(mapped.filter((id) => buttonAllowed(PERSONAS.cashier, id)).sort()).toEqual(['checkout.addItem', 'checkout.takePayment']);
  });

  it('lab tech: start / decline / add result; nothing else clinical (enter ordered results waits for Edit Encounters)', () => {
    expect(shown('labtech')).toEqual(expect.arrayContaining(['lab.start', 'lab.decline', 'result.add']));
    expect(hidden('labtech')).toEqual(
      expect.arrayContaining(['order.new', 'allergy.add', 'patient.register', 'visit.start', 'program.enrol', 'family.link', 'diagnosis.add']),
    );
    // POST /encounter/{order's encounter} edits an EXISTING encounter (core asks Edit Encounters); the role lacks it
    // (TASK-0057 Progress 2026-12-17). Flip to shown when setup adds it to "Application: Enters Lab Results".
    expect(buttonAllowed(PERSONAS.labtech, 'lab.enterResults')).toBe(E['Application: Enters Lab Results'].includes('Edit Encounters'));
  });

  it('pharmacist (Inventory Dispensing): dispensing buttons stay', () => {
    expect(shown('pharmacist')).toEqual(expect.arrayContaining(['dispense.dispense', 'dispense.pause', 'dispense.close', 'dispense.substitute']));
    expect(hidden('pharmacist')).toEqual(expect.arrayContaining(['order.new', 'patient.register', 'vitals.record']));
  });

  it('useShowButton = persona matrix AND privilege map', () => {
    (useConfig as jest.Mock).mockReturnValue({ buttons: { default: 1 } });
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: PERSONAS.nurse });
    const { result } = renderHook(() => useShowButton());
    expect(result.current('vitals.save')).toBe(true);
    expect(result.current('order.sign')).toBe(false);
    (useConfig as jest.Mock).mockReturnValue({
      buttons: { default: 1, personas: [{ id: 'nurse', roles: ['Organizational: Nurse'], show: { 'vitals.save': 0 } }] },
    });
    const again = renderHook(() => useShowButton());
    expect(again.result.current('vitals.save')).toBe(false);
  });
});

describe('TASK-0057 403 vs 401', () => {
  const fhir500 = { response: { status: 500 }, responseBody: { issue: [{ diagnostics: 'Privileges required: Add Observations' }] } };
  it('isPermissionDenied: REST 403 and FHIR "Privileges required"; never 401 (ended sign-in)', () => {
    expect(isPermissionDenied({ response: { status: 403 } })).toBe(true);
    expect(isPermissionDenied(fhir500)).toBe(true);
    expect(isPermissionDenied({ response: { status: 401 } })).toBe(false);
    expect(isPermissionDenied({ response: { status: 401 }, responseBody: { error: { message: 'not authorized' } } })).toBe(false);
    expect(isPermissionDenied({ response: { status: 500 } })).toBe(false);
    expect(isPermissionDenied(new Error('Failed to fetch'))).toBe(false);
    // reads keep the wider rule (401 = "no access" screen, as before)
    expect(isForbidden({ response: { status: 401 } })).toBe(true);
  });

  it('toSaveError: 403 / FHIR privilege = forbidden ("You don\'t have access… Ask your clinic admin"); 401 = failed', () => {
    expect(toSaveError({ response: { status: 403 } }).kind).toBe('forbidden');
    expect(toSaveError(fhir500).kind).toBe('forbidden');
    expect(toSaveError({ response: { status: 401 } }).kind).toBe('failed');
  });
});

describe('TASK-0057 "Recorded by" names without Get Users (SEC-1220)', () => {
  it('no Get Users = no GET /user lookups; unknown privileges = try as before', () => {
    expect(canLookUpUserNames(PERSONAS.doctor)).toBe(false);
    expect(canLookUpUserNames(PERSONAS.labtech)).toBe(false);
    expect(canLookUpUserNames(session(['Get Users'], []))).toBe(true);
    expect(canLookUpUserNames(session([], ['System Developer']))).toBe(true);
    expect(canLookUpUserNames(undefined)).toBe(true);
  });
});
