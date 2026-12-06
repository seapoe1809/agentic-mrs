/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Dispensing (TASK-0026 P7, desktop "Dispensing"): two synthetic drug orders are placed over REST for a Synthea patient
// with a visit today; on the phone: menu → Dispensing → To dispense → Dispense with a substitution (double tap = one
// write) → Dispensed; the other order is paused with a reason, dispensed (resumes) and closed with a reason. Checked over
// FHIR (dispense quantity in the order's units, substitution, fulfiller status). Dispenses deleted, encounter voided after.
import { FHIR, LOCATION, REST, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
// two drugs seed-workflow never orders (core refuses a second active order for the same drug)
const ALLEGRA_180 = { drug: '14af1c0c-decd-41c0-ba07-95059f167ed2', concept: '8f446491-b746-43ae-bb22-1511aa0c5e29' }; // "Allegra 60mg" = same concept (substitute)
const ALLEGRA_60 = '247b17b0-8fe9-48de-a0f6-4b9a6f1caee8';
const ALBENDAZOLE = { drug: '37302e59-9824-4ec3-a8f7-6b491a5ee183', concept: '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }; // "Albendazole Co 400mg"
const CIEL = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`; // CIEL concept uuid
const FULFILLER = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus';

test.describe('dispensing @dispensing', () => {
  test('dispense with substitution; pause → dispense (resumes) → close; one write per confirm tap', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes orders and dispenses: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
    const freq = (await (await api.get(`${REST}/orderfrequency?v=custom:(uuid,display)`)).json()).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
    const order = (drug: { drug: string; concept: string }, dose: number) => ({
      type: 'drugorder', patient: p.uuid, careSetting: OUTPATIENT, orderer: provider, ...drug,
      dosingType: 'org.openmrs.SimpleDosingInstructions', dose, doseUnits: CIEL(161553), route: CIEL(160240), frequency: freq,
      duration: 30, durationUnits: CIEL(1072), quantity: 30, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false,
      dosingInstructions: 'Synthetic e2e order',
    });
    const enc = await api.post(`${REST}/encounter`, {
      data: {
        patient: p.uuid, encounterType: ORDER_ENCOUNTER_TYPE, location: LOCATION, visit: p.visitUuid,
        encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }], orders: [order(ALLEGRA_180, 1), order(ALBENDAZOLE, 1)],
      },
    });
    expect(enc.ok(), `order encounter ${enc.status()}`).toBeTruthy();
    const e = await enc.json();
    const placed: Array<{ uuid: string; drug: { uuid: string } }> = (await (await api.get(`${REST}/encounter/${e.uuid}?v=custom:(orders:(uuid,drug:(uuid)))`)).json()).orders;
    const orderA = placed.find((o) => o.drug.uuid === ALLEGRA_180.drug)!.uuid;
    const orderB = placed.find((o) => o.drug.uuid === ALBENDAZOLE.drug)!.uuid;
    cleanup.push(async () => {
      for (const o of [orderA, orderB]) {
        const md = await (await api.get(`${FHIR}/MedicationDispense?prescription=${o}`)).json();
        for (const x of md.entry ?? []) {
          await api.delete(`${FHIR}/MedicationDispense/${x.resource.id}`);
        }
      }
      await api.delete(`${REST}/encounter/${e.uuid}`); // voids the orders
    });

    await app.goto('/today');
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Dispensing.*Prescriptions to dispense/ }));
    await expect(page).toHaveURL(/\/dispensing$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeVisible();
    await app.settle();
    const chip = (name: string) => page.getByRole('group', { name: 'Prescription status' }).getByRole('button', { name: new RegExp(`^${name}`) });
    const shape = (from: number) => app.writes.slice(from).map((w) => `${w.method} ${w.url.replace(/\?.*$/, '').replace(/[0-9a-f-]{36}/g, ':id')}`);
    const mr = async (uuid: string) => (await (await api.get(`${FHIR}/MedicationRequest/${uuid}`)).json());
    const dispensesOf = async (uuid: string) => ((await (await api.get(`${FHIR}/MedicationDispense?prescription=${uuid}`)).json()).entry ?? []).map((x: { resource: unknown }) => x.resource);

    const open = (drug: string) => page.getByRole('button', { name: `Open ${drug} for ${p.name}` });
    const status = async (uuid: string) => (await mr(uuid)).extension?.find((x: { url: string }) => x.url === FULFILLER)?.valueCode;

    // A: dispense 20 with a substitution; the sheet shows allergies first
    await app.tap(open('Allegra 180mg'));
    let sheet = page.getByRole('dialog', { name: 'Allegra 180mg' });
    await expect(sheet.getByText(/^(Allergies|No allergies recorded\.)$/)).toBeVisible();
    await expect(sheet.getByText(/^1(\.0)? Milligram — Oral — Once daily — for 30/)).toBeVisible();
    await app.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }));
    await expect(sheet.getByLabel('Quantity to dispense')).toHaveValue(/^30(\.0)?$/);
    await expect(sheet.getByText('Tablet', { exact: true })).toBeVisible(); // the order's units
    await sheet.getByLabel('Quantity to dispense').fill('20');
    await app.tap(sheet.getByRole('switch', { name: 'Give a different formulation' }));
    await app.tap(sheet.getByRole('radio', { name: 'Allegra 60mg' }));
    await app.tap(sheet.getByRole('radio', { name: 'Generic composition substitution' }).first());
    await app.tap(sheet.getByRole('radio', { name: 'Supplies not available' }).first());
    let w0 = app.writes.length;
    await sheet.getByRole('button', { name: 'Dispense', exact: true }).dblclick();
    await expect(page.getByText('Dispensed. It is under Dispensed.')).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/fhir2/R4/MedicationDispense']);
    const [dA] = await dispensesOf(orderA);
    expect(dA).toMatchObject({ status: 'completed', quantity: { value: 20, unit: 'Tablet' }, substitution: { wasSubstituted: true } });
    expect(dA.medicationReference.reference).toBe(`Medication/${ALLEGRA_60}`);
    await app.tap(chip('Dispensed'));
    await expect(open('Allegra 180mg')).toBeVisible();

    // B: pause with a reason (dispense event + fulfiller status, one tap; no reason → nothing sent)
    await app.tap(chip('To dispense'));
    await app.tap(open('Albendazole Co 400mg'));
    sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
    await app.tap(sheet.getByRole('button', { name: 'Pause' }));
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Confirm pause' }));
    await expect(sheet.getByText('Choose one.')).toBeVisible();
    expect(app.writes.length).toBe(w0);
    await app.tap(sheet.getByRole('radio', { name: 'Medications unavailable' }).first());
    await app.tap(sheet.getByRole('button', { name: 'Confirm pause' }));
    await expect(page.getByText('Prescription paused.')).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/fhir2/R4/MedicationDispense', 'PATCH /ws/fhir2/R4/MedicationRequest/:id']);
    expect(await status(orderB)).toBe('ON_HOLD');

    // B: dispensing a paused order resumes it (hold cleared)
    await app.tap(chip('Paused'));
    await app.tap(open('Albendazole Co 400mg'));
    sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
    await expect(sheet.getByText(/Medications unavailable/)).toBeVisible(); // history
    await app.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }));
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Dispense', exact: true }));
    await expect(page.getByText('Dispensed. It is under Dispensed.')).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/fhir2/R4/MedicationDispense', 'PATCH /ws/fhir2/R4/MedicationRequest/:id']);
    expect(await status(orderB)).toBeUndefined();

    // B: close with a reason
    await app.tap(chip('Dispensed'));
    await app.tap(open('Albendazole Co 400mg'));
    sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
    await app.tap(sheet.getByRole('button', { name: 'Close prescription' }));
    await app.tap(sheet.getByRole('radio', { name: 'Duplicate therapy' }).first());
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Confirm close' }));
    await expect(page.getByText('Prescription closed.')).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/fhir2/R4/MedicationDispense', 'PATCH /ws/fhir2/R4/MedicationRequest/:id']);
    expect(await status(orderB)).toBe('DECLINED');
    expect((await dispensesOf(orderB)).map((d: { status: string }) => d.status).sort()).toEqual(['completed', 'declined', 'on-hold']);
    await app.tap(chip('Closed'));
    await expect(open('Albendazole Co 400mg')).toBeVisible();
    expect(app.pageErrors).toEqual([]);
  });
});
