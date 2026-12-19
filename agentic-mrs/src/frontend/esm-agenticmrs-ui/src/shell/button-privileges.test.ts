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
import { ATTACHMENT_UPLOAD, BUTTON_PRIVILEGES, attachmentUploadAllowed, buttonAllowed } from './button-privileges';
import { canLookUpUserNames } from '../resources/user-names.resource';
import { isForbidden, isPermissionDenied } from '../utils/errors';
import { toSaveError } from '../patient-summary/edit-common';
import { useSession } from '../utils/server-text';
// TASK-0064 v6 (live in dev and kept 2026-12-19): the effective privilege set of every narrowed role as applied (setup's
// generator output, -nopending variant) and the server write-path privileges read from the deployed omods. Synthetic
// role data only: no users, no patients.
import effectiveV6 from '../../../../../docker/initializer/roles-tools/effective-v6-nopending.json';
import writePaths from '../../../../../docker/initializer/roles-tools/write-path-privileges.json';
import expectations from '../../../../../docker/initializer/roles-tools/persona-expectations-v6.json';
// TASK-0057 roles: only the Cashier role (empty in live, kept for the billing-only check). TASK-0068: the file moved
// to roles-tools/archive/ (superseded generator output, kept as cited evidence).
import effective from '../../../../../docker/initializer/roles-tools/archive/effective.json';

jest.mock('../utils/server-text', () => ({ ...jest.requireActual('../utils/server-text'), useSession: jest.fn() }));

type Effective = Record<string, Array<string>>;
const E = effectiveV6 as Effective;
const session = (privileges: Array<string>, roles: Array<string>) => ({
  privileges: privileges.map((display) => ({ display })),
  roles: roles.map((display) => ({ display })),
});
const org = (role: string) => session(E[role], [role]);
const PERSONAS = {
  doctor: org('Organizational: Doctor'),
  midlevel: org('Organizational: Mid-level Provider'),
  nurse: org('Organizational: Nurse'),
  pharmacist: org('Organizational: Pharmacist'),
  labtech: org('Organizational: Lab Technician'),
  frontdesk: org('Organizational: Registration Clerk'),
  therapist: session(
    [...new Set([...E['Application: Uses Patient Summary'], ...E['Application: Writes Clinical Notes']])],
    ['Application: Uses Patient Summary', 'Application: Writes Clinical Notes'],
  ),
  cashier: session((effective as Effective)['Organizational: Cashier'], ['Organizational: Cashier']),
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

  it('doctor and mid-level: orders, problems, diagnoses, allergy void, programs, care team, lab, visits, ward; not register / edit patient', () => {
    for (const p of ['doctor', 'midlevel'] as Array<Persona>) {
      expect(shown(p)).toEqual(
        expect.arrayContaining([
          'order.new', 'order.sign', 'order.stop', 'medicine.add', 'medicine.stop', 'diagnosis.add', 'condition.edit',
          'condition.delete', 'allergy.add', 'allergy.edit', 'allergy.delete', 'program.enrol', 'episode.start', 'carePlan.add',
          'careTeam.add', 'family.link', 'note.write', 'note.save', 'vitals.record', 'visit.start', 'visit.end', 'lab.enterResults',
          'ward.admit', 'ward.transfer', 'ward.discharge', 'record.add', 'record.delete',
        ]),
      );
      expect(hidden(p)).toEqual(expect.arrayContaining(['patient.register', 'patient.edit', 'contact.edit', 'dispense.dispense']));
    }
  });

  it('nurse: vitals, allergies add/edit, programs, episodes, ward, notes, visits; no diagnoses, problem edit, allergy delete, lab, register', () => {
    expect(shown('nurse')).toEqual(
      expect.arrayContaining([
        'vitals.record', 'vitals.save', 'allergy.add', 'allergy.edit', 'program.enrol', 'episode.start', 'carePlan.add', 'note.write',
        'visit.start', 'visit.end', 'immunization.add', 'family.link', 'ward.admit', 'ward.discharge', 'record.add', 'patient.photo',
      ]),
    );
    expect(hidden('nurse')).toEqual(
      expect.arrayContaining([
        'diagnosis.add', 'condition.edit', 'condition.delete', 'allergy.delete', 'lab.enterResults', 'patient.register', 'patient.edit',
        'family.unlink',
      ]),
    );
  });

  it('v6 cosign rule (BUG-0225, SEC-1354 closed): nurse and pharmacist have no Add Orders, so no order entry; stop / sign need it too', () => {
    const cosign = (writePaths as unknown as { cosign_hidden: { buttons: Array<ButtonId> } }).cosign_hidden.buttons;
    for (const p of ['nurse', 'pharmacist'] as Array<Persona>) {
      expect(E[p === 'nurse' ? 'Organizational: Nurse' : 'Organizational: Pharmacist']).not.toContain('Add Orders');
      expect(hidden(p)).toEqual(expect.arrayContaining([...cosign, 'medicine.stop', 'order.stop']));
    }
    expect(shown('doctor')).toEqual(expect.arrayContaining(cosign));
  });

  it('therapist: notes, forms and visits; no orders, diagnoses, problems, allergies, programs, lab, register, care team, queue', () => {
    expect(shown('therapist')).toEqual(expect.arrayContaining(['note.write', 'note.save', 'form.fill', 'visit.start', 'visit.end']));
    expect(hidden('therapist')).toEqual(
      expect.arrayContaining([
        'order.new', 'medicine.add', 'diagnosis.add', 'condition.edit', 'condition.delete', 'allergy.add', 'allergy.edit',
        'allergy.delete', 'program.enrol', 'episode.start', 'carePlan.add', 'lab.start', 'lab.enterResults',
        'patient.register', 'patient.edit', 'careTeam.add', 'appointment.checkIn', 'queue.add',
      ]),
    );
  });

  it('front desk: register, edit, contact, visits, queue, family / PCP links, photo, add record; no orders, allergies, problems, programs, lab, dispense', () => {
    expect(shown('frontdesk')).toEqual(
      expect.arrayContaining([
        'patient.register', 'patient.edit', 'contact.edit', 'visit.start', 'visit.end', 'queue.add', 'queue.callIn', 'family.link',
        'pcp.edit', 'patient.photo', 'record.add', 'note.save', 'appointment.book', 'checkout.takePayment',
      ]),
    );
    // new-encounter buttons (vitals, notes ...) pass the map (front desk holds Add Encounters + Get Observations for the
    // visit note); the persona file (knowledgebase/ui/clerk.json) hides them. Ward needs View Metadata Via Mapping: hidden
    expect(hidden('frontdesk')).toEqual(
      expect.arrayContaining([
        'order.new', 'order.sign', 'medicine.add', 'allergy.add', 'allergy.edit', 'allergy.delete', 'diagnosis.add', 'condition.edit',
        'program.enrol', 'lab.start', 'lab.enterResults', 'dispense.dispense', 'episode.start', 'carePlan.add', 'record.delete',
        'family.unlink', 'ward.admit', 'ward.transfer', 'ward.discharge',
      ]),
    );
  });

  it('cashier: only bill / take payment among the mapped buttons', () => {
    const mapped = Object.keys(BUTTON_PRIVILEGES) as Array<ButtonId>;
    expect(mapped.filter((id) => buttonAllowed(PERSONAS.cashier, id)).sort()).toEqual(['checkout.addItem', 'checkout.takePayment']);
  });

  it('lab tech: start / decline / enter ordered results / add result; no orders, allergies, register, visits, programs, ward', () => {
    expect(shown('labtech')).toEqual(expect.arrayContaining(['lab.start', 'lab.decline', 'lab.enterResults', 'result.add', 'record.add']));
    expect(hidden('labtech')).toEqual(
      expect.arrayContaining(['order.new', 'allergy.add', 'patient.register', 'visit.start', 'visit.end', 'program.enrol', 'family.link', 'diagnosis.add', 'ward.admit']),
    );
  });

  it('pharmacist: dispense / substitute / pause / close; the stock dispense task alone no longer shows them', () => {
    expect(shown('pharmacist')).toEqual(expect.arrayContaining(['dispense.dispense', 'dispense.pause', 'dispense.close', 'dispense.substitute']));
    expect(hidden('pharmacist')).toEqual(expect.arrayContaining(['patient.register', 'visit.start', 'lab.enterResults', 'allergy.delete']));
    // the 2026-12-16 Inventory Dispensing stock role: none of the fhir2 dispense privileges, so the Save would be refused
    const inventoryOnly = session(
      ['App: stockmanagement.stockItems', 'Get Concepts', 'Get Locations', 'Task: stockmanagement.stockItems.dispense'],
      ['Inventory Dispensing'],
    );
    expect(buttonAllowed(inventoryOnly, 'dispense.dispense')).toBe(false);
  });

  it('useShowButton = persona matrix AND privilege map', () => {
    (useConfig as jest.Mock).mockReturnValue({ buttons: { default: 1 } });
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: PERSONAS.nurse });
    const { result } = renderHook(() => useShowButton());
    expect(result.current('vitals.save')).toBe(true);
    expect(result.current('diagnosis.add')).toBe(false);
    (useConfig as jest.Mock).mockReturnValue({
      buttons: { default: 1, personas: [{ id: 'nurse', roles: ['Organizational: Nurse'], show: { 'vitals.save': 0 } }] },
    });
    const again = renderHook(() => useShowButton());
    expect(again.result.current('vitals.save')).toBe(false);
  });
});

describe('TASK-0064 v6: the map covers what the server checks on each button write path (write-path-privileges.json)', () => {
  type Path = { requires: Array<Array<string>>; includes?: Array<string> };
  const WP = writePaths as unknown as { paths: Record<string, Path>; buttons: Record<string, Array<string>> };
  // GET /session does not list the implicit Authenticated role's privileges, so the map cannot name them
  const AUTHENTICATED = new Set((expectations as { implicitAuthenticated: Array<string> }).implicitAuthenticated);
  const groups = (path: string): Array<Array<string>> => [
    ...(WP.paths[path].includes ?? []).flatMap(groups),
    ...WP.paths[path].requires,
  ];
  // the record LIST read (BUG-0113: front desk may upload but not read clinical obs; the list says "Not available for
  // your role."), and the Results photo / PDF sub-action, which attachmentUploadAllowed (ATTACHMENT_UPLOAD) gates
  const SUB_ACTIONS: Record<string, Record<string, ReadonlyArray<string>>> = {
    'result.add': { ATTACHMENT_UPLOAD_VISIT: ATTACHMENT_UPLOAD },
  };
  const NOT_THE_BUTTON = new Set(['ATTACHMENT_LIST']);

  it('every privilege-checked button has a map entry, and every map entry is a button with a traced write path', () => {
    for (const [id, paths] of Object.entries(WP.buttons)) {
      if (paths.length) {
        expect([id, Boolean(BUTTON_PRIVILEGES[id as ButtonId])]).toEqual([id, true]);
      }
    }
    for (const id of Object.keys(BUTTON_PRIVILEGES)) {
      expect([id, id in WP.buttons]).toEqual([id, true]);
    }
  });

  it('each alternative of each button holds one privilege of every server requirement on its paths', () => {
    const gaps: Array<string> = [];
    for (const [id, paths] of Object.entries(WP.buttons)) {
      const alts = BUTTON_PRIVILEGES[id as ButtonId];
      if (!alts) {
        continue;
      }
      for (const path of paths) {
        if (NOT_THE_BUTTON.has(path)) {
          continue;
        }
        const checked = SUB_ACTIONS[id]?.[path] ? [SUB_ACTIONS[id][path]] : alts;
        for (const g of groups(path)) {
          if (g.some((p) => AUTHENTICATED.has(p))) {
            continue;
          }
          checked.forEach((alt, i) => {
            if (!g.some((p) => alt.includes(p))) {
              gaps.push(`${id} alternative ${i} -> ${path} needs one of ${g.join(' | ')}`);
            }
          });
        }
      }
    }
    expect(gaps).toEqual([]);
  });

  it('handoff items: Get Beds on visits and lab results, Delete Relationships on unlink, Get Care Settings on orders, Edit Orders on pause / close', () => {
    expect(BUTTON_PRIVILEGES['visit.start']![0]).toEqual(expect.arrayContaining(['Add Visits', 'Get Beds', 'Get Admission Locations']));
    expect(BUTTON_PRIVILEGES['visit.end']![0]).toEqual(expect.arrayContaining(['Edit Visits', 'Get Beds', 'Assign Beds', 'Edit Admission Locations']));
    expect(BUTTON_PRIVILEGES['lab.enterResults']![0]).toEqual(expect.arrayContaining(['Edit Encounters', 'Get Beds', 'Get Admission Locations']));
    expect(BUTTON_PRIVILEGES['family.unlink']).toEqual([['Edit Relationships', 'Delete Relationships']]);
    for (const id of ['medicine.add', 'order.new', 'order.sign', 'medicine.stop', 'order.stop'] as Array<ButtonId>) {
      expect(BUTTON_PRIVILEGES[id]![0]).toEqual(expect.arrayContaining(['Add Orders', 'Get Care Settings', 'Get Providers']));
    }
    for (const id of ['dispense.dispense', 'dispense.substitute', 'dispense.pause', 'dispense.close'] as Array<ButtonId>) {
      expect(BUTTON_PRIVILEGES[id]!.map((alt) => alt.filter((p) => p.endsWith(' Orders') && p !== 'Get Orders'))).toEqual([['Edit Orders'], ['Add Orders']]);
    }
  });

  it('a session without Get Beds sees no Start visit / End visit / Enter results (the bedmanagement validator refuses the save)', () => {
    const noBeds = session(E['Organizational: Registration Clerk'].filter((p) => p !== 'Get Beds'), ['Organizational: Registration Clerk']);
    expect(buttonAllowed(noBeds, 'visit.start')).toBe(false);
    expect(buttonAllowed(noBeds, 'visit.end')).toBe(false);
    expect(buttonAllowed(PERSONAS.frontdesk, 'visit.start')).toBe(true);
    const labNoBeds = session(E['Organizational: Lab Technician'].filter((p) => p !== 'Get Beds'), ['Organizational: Lab Technician']);
    expect(buttonAllowed(labNoBeds, 'lab.enterResults')).toBe(false);
  });

  it('v6 front desk (BUG-0228): Add record and photo shown, and the Records list read is held too, so the list loads', () => {
    expect(buttonAllowed(PERSONAS.frontdesk, 'record.add')).toBe(true);
    expect(buttonAllowed(PERSONAS.frontdesk, 'patient.photo')).toBe(true);
    expect(attachmentUploadAllowed(PERSONAS.frontdesk)).toBe(true);
    const list = WP.paths.ATTACHMENT_LIST.requires.filter((g) => !g.some((p) => AUTHENTICATED.has(p)));
    for (const g of list) {
      expect([g, g.some((p) => E['Organizational: Registration Clerk'].includes(p))]).toEqual([g, true]);
    }
  });

  it('a session without Get Observations: no upload, photo, note or order (the reply read fails); the list then says "Not available for your role." (task-0064.test.tsx)', () => {
    const noObs = session(E['Organizational: Registration Clerk'].filter((p) => p !== 'Get Observations'), ['Organizational: Registration Clerk']);
    expect(attachmentUploadAllowed(noObs)).toBe(false);
    for (const id of ['record.add', 'patient.photo', 'note.save', 'vitals.save', 'result.add'] as Array<ButtonId>) {
      expect([id, buttonAllowed(noObs, id)]).toEqual([id, false]);
    }
  });

  it('v6 episodes and ward: doctor, mid-level and nurse hold the attribute type and metadata-mapping reads; the clerk does not', () => {
    for (const p of ['doctor', 'midlevel', 'nurse'] as Array<Persona>) {
      expect(shown(p)).toEqual(expect.arrayContaining(['episode.start', 'carePlan.add', 'ward.admit', 'ward.transfer', 'ward.discharge']));
    }
    expect(BUTTON_PRIVILEGES['episode.start']![0]).toEqual(expect.arrayContaining(['Get Patient Program Attribute Types', 'Get Programs', 'Get Patient Programs']));
    expect(BUTTON_PRIVILEGES['ward.discharge']![0]).toEqual(expect.arrayContaining(['View Metadata Via Mapping', 'Get Beds', 'Get Admission Locations']));
    expect(hidden('frontdesk')).toEqual(expect.arrayContaining(['episode.start', 'carePlan.add', 'ward.admit']));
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
