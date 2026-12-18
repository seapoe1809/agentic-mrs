/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { appAccess, entryMatches } from './app-access';
import { getDefaultsFromConfigSchema } from '@openmrs/esm-framework';
import { configSchema, type AgenticConfig } from '../config-schema';
import { isForbidden } from '../utils/errors';

// Synthetic sessions only. Privilege names as seen live for role Inventory Dispensing (2026-12-09).
const DISPENSE = 'Task: stockmanagement.stockItems.dispense';
const entry = { key: 'dispensing', path: '/dispensing', routes: ['/dispensing'], privileges: [DISPENSE], roles: [] };
const access = { requiredPrivileges: ['Get Patients'], limitedEntries: [entry] };
const labEntry = {
  key: 'lab',
  path: '/lab',
  routes: ['/lab', '/patient/*/results', '/messages'],
  privileges: ['Edit Orders'],
  roles: ['Organizational: Lab Technician', 'Application: Enters Lab Results', 'Application: Uses Patient Summary'],
  onlyRoles: true,
  // BUG-0173: plus the screens the lab_tech persona file turns on
  personaScreens: true,
};
const user = (privileges: Array<string>, roles: Array<string> = []) => ({
  privileges: privileges.map((display) => ({ display })),
  roles: roles.map((display) => ({ display })),
});
const pharmacist = user(['Get Users', 'Get Locations', 'Get Concepts', DISPENSE], ['Inventory Dispensing']);

describe('L-12 appAccess (display routing only)', () => {
  it('full: Get Patients, or System Developer; every path allowed', () => {
    const a = appAccess(user(['Get Patients']), access);
    expect(a.mode).toBe('full');
    expect(a.allowed('/patient/x/summary')).toBe(true);
    expect(appAccess(user([], ['System Developer']), access).mode).toBe('full');
    // a full user who also holds the dispense privilege stays full (first rule wins)
    expect(appAccess(user(['Get Patients', DISPENSE]), access).mode).toBe('full');
  });

  it('limited: the pharmacist gets the entry routes plus More, Settings, Login only', () => {
    const a = appAccess(pharmacist, access);
    expect(a.mode).toBe('limited');
    expect(a.entry?.path).toBe('/dispensing');
    for (const p of ['/dispensing', '/more', '/settings', '/login']) {
      expect(a.allowed(p)).toBe(true);
    }
    for (const p of ['/today', '/patients', '/queue', '/lab', '/patient/x/summary', '/dispensingx', '/messages']) {
      expect(a.allowed(p)).toBe(false);
    }
  });

  it('none: no Get Patients and no entry match; old config (requiredPrivileges only) behaves as before', () => {
    expect(appAccess(user(['Get Users']), access).mode).toBe('none');
    expect(appAccess(pharmacist, { requiredPrivileges: ['Get Patients'] }).mode).toBe('none');
    expect(appAccess(user(['Get Patients']), { requiredPrivileges: ['Get Patients'] }).mode).toBe('full');
    expect(appAccess(user([]), { requiredPrivileges: [] }).mode).toBe('full');
    expect(appAccess(undefined, access).mode).toBe('none');
  });

  it('entry: all privileges AND any role; an entry with no condition never matches', () => {
    const both = { ...entry, roles: ['Inventory Dispensing'] };
    expect(entryMatches(pharmacist, both)).toBe(true);
    expect(entryMatches(user([DISPENSE]), both)).toBe(false);
    expect(entryMatches(user([], ['Inventory Dispensing']), both)).toBe(false);
    expect(entryMatches(user([], ['Inventory Dispensing']), { ...entry, privileges: [], roles: ['Inventory Dispensing'] })).toBe(true);
    expect(entryMatches(user(['Get Users']), { key: 'x', path: '/x', routes: ['/x'], privileges: [], roles: [] })).toBe(false);
  });

  it('config default: dispensing entry keyed on an existing privilege + lab entry (TASK-0042 #14); full rule still Get Patients', () => {
    const d = (getDefaultsFromConfigSchema(configSchema) as AgenticConfig).access;
    expect(d.requiredPrivileges).toEqual(['Get Patients']);
    expect(d.limitedEntries).toEqual([entry, labEntry]);
  });

  it('TASK-0057 lab: "Organizational: Lab Technician" (+ Edit Orders) lands on Laboratory even with Get Patients', () => {
    const d = (getDefaultsFromConfigSchema(configSchema) as AgenticConfig).access;
    const labtech = user(['Get Patients', 'Get Orders', 'Edit Orders'], ['Organizational: Lab Technician', 'Authenticated']);
    const a = appAccess(labtech, d);
    expect(a.mode).toBe('limited');
    expect(a.entry?.path).toBe('/lab');
    for (const p of ['/lab', '/patient/abc/results', '/messages', '/messages/npub1x', '/more']) {
      expect(a.allowed(p)).toBe(true);
    }
    for (const p of ['/today', '/patient/abc/summary', '/patient//results', '/patients', '/dispensing']) {
      expect(a.allowed(p)).toBe(false);
    }
    // a second job role (therapist: + Writes Clinical Notes), a clinician, or the superuser: full as before
    expect(appAccess(user(['Get Patients'], ['Application: Uses Patient Summary', 'Application: Writes Clinical Notes']), d).mode).toBe('full');
    expect(appAccess(user(['Get Patients'], ['Organizational: Doctor']), d).mode).toBe('full');
    expect(appAccess(user([], ['System Developer', 'Application: Uses Patient Summary']), d).mode).toBe('full');
    // only generic roles: not a lab tech
    expect(appAccess(user(['Get Patients'], ['Authenticated']), d).mode).toBe('full');
    // the pharmacist still gets Dispensing
    expect(appAccess(pharmacist, d).entry?.key).toBe('dispensing');
  });

  it('TASK-0057 lab: the two lab Application roles assigned directly also land on Laboratory', () => {
    const d = (getDefaultsFromConfigSchema(configSchema) as AgenticConfig).access;
    const roles = ['Application: Uses Patient Summary', 'Application: Enters Lab Results'];
    expect(appAccess(user(['Get Patients', 'Edit Orders'], roles), d).entry?.key).toBe('lab');
  });

  it('SEC-1122 retired: only "Uses Patient Summary" (read-only chart, no Edit Orders) is NOT taken for a lab tech', () => {
    const d = (getDefaultsFromConfigSchema(configSchema) as AgenticConfig).access;
    const reader = user(['Get Patients', 'Get Orders'], ['Application: Uses Patient Summary']);
    expect(appAccess(reader, d).mode).toBe('full');
    // a doctor holds Edit Orders too, but has another job role: full
    expect(appAccess(user(['Get Patients', 'Edit Orders'], ['Organizational: Doctor', 'Application: Uses Patient Summary']), d).mode).toBe('full');
  });

  it('isForbidden: REST 401/403 and the FHIR "Privileges required" 500, not other errors', () => {
    expect(isForbidden({ response: { status: 403 } })).toBe(true);
    expect(isForbidden({ response: { status: 401 } })).toBe(true);
    expect(
      isForbidden({ response: { status: 500 }, responseBody: { issue: [{ diagnostics: 'Privileges required: Get Encounters' }] } }),
    ).toBe(true);
    expect(isForbidden({ response: { status: 500 }, responseBody: { issue: [{ diagnostics: 'NullPointerException' }] } })).toBe(false);
    expect(isForbidden({ response: { status: 404 } })).toBe(false);
    expect(isForbidden(new Error('Failed to fetch'))).toBe(false);
  });
});
