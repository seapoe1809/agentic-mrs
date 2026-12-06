/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Wards (TASK-0026 P8, desktop "Wards"): a synthetic admission request to Ward 1 is created over REST (the same
// disposition obs desktop's visit note writes) for a Synthea patient with a visit today. On the phone: menu → Wards →
// Ward 1 (1 waiting) → Requests → Admit (double tap = one write) → Patients → Transfer to Ward 2 (request, one write)
// → Ward 2 → Requests → Admit (accepts the transfer) → Discharge (asks first, one write). Each step checked over the
// emrapi REST the desktop ward app reads. Every encounter made here is voided after.
import { LOCATION, REST, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';

test.describe('wards @ward', () => {
  test('admit from request → transfer request → accept at the other ward → discharge; one write per confirm tap', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes admission encounters: runs once (390x844 light)');
    const pts = await patientsWithActiveVisit(api);
    const admitted = new Set(((await (await api.get(`${REST}/emrapi/inpatient/admission?v=custom:(patient:(uuid))`)).json()).results ?? []).map((a: { patient: { uuid: string } }) => a.patient.uuid));
    const p = pts.find((x) => !admitted.has(x.uuid));
    test.skip(!p, 'no seeded visit today');
    const wards = (await (await api.get(`${REST}/admissionLocation?v=custom:(ward:(uuid,display))`)).json()).results.map((w: { ward: { uuid: string; display: string } }) => w.ward);
    const w1 = wards.find((w: { display: string }) => w.display === 'Ward 1');
    const w2 = wards.find((w: { display: string }) => w.display === 'Ward 2');
    test.skip(!w1 || !w2, 'distro wards missing');
    const cfg = await (
      await api.get(
        `${REST}/emrapi/configuration?v=custom:(transferRequestEncounterType:ref,admissionEncounterType:ref,transferWithinHospitalEncounterType:ref,exitFromInpatientEncounterType:ref,dispositions,dispositionDescriptor:(dispositionSetConcept:ref,dispositionConcept:ref,admissionLocationConcept:ref))`,
      )
    ).json();
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid;
    const started = Date.now() - 5000;
    const types = [cfg.transferRequestEncounterType, cfg.admissionEncounterType, cfg.transferWithinHospitalEncounterType, cfg.exitFromInpatientEncounterType].map((t: { uuid: string }) => t.uuid);
    cleanup.push(async () => {
      for (const t of types) {
        const list = (await (await api.get(`${REST}/encounter?patient=${p!.uuid}&encounterType=${t}&v=custom:(uuid,encounterDatetime)`)).json()).results ?? [];
        for (const x of list) {
          if (new Date(x.encounterDatetime).getTime() >= started - 60_000) {
            await api.delete(`${REST}/encounter/${x.uuid}`);
          }
        }
      }
    });
    const admitCode = cfg.dispositions.find((d: { type: string }) => d.type === 'ADMIT').conceptCode;
    const req = await api.post(`${REST}/encounter`, {
      data: {
        patient: p!.uuid, encounterType: cfg.transferRequestEncounterType.uuid, location: LOCATION, visit: p!.visitUuid,
        encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        obs: [{
          concept: cfg.dispositionDescriptor.dispositionSetConcept.uuid,
          groupMembers: [
            { concept: cfg.dispositionDescriptor.admissionLocationConcept.uuid, value: w1.uuid },
            { concept: cfg.dispositionDescriptor.dispositionConcept.uuid, value: admitCode },
          ],
        }],
      },
    });
    expect(req.ok(), `admission request ${req.status()}`).toBeTruthy();
    const inpatientAt = async (ward: string) =>
      ((await (await api.get(`${REST}/emrapi/inpatient/admission?currentInpatientLocation=${ward}&v=custom:(patient:(uuid))`)).json()).results ?? []).some(
        (a: { patient: { uuid: string } }) => a.patient.uuid === p!.uuid,
      );
    const shape = (from: number) => app.writes.slice(from).map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`);
    const chip = (name: string) => page.getByRole('group', { name: 'Ward view' }).getByRole('button', { name: new RegExp(`^${name}`) });

    await app.goto('/today');
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Wards.*Inpatients/ }));
    await expect(page).toHaveURL(/\/ward$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Wards' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Ward 1' })).toContainText('waiting');

    // admit from the request
    await app.tap(page.getByRole('button', { name: 'Open Ward 1' }));
    await expect(page.getByRole('heading', { level: 1, name: 'Ward 1' })).toBeVisible();
    await app.tap(chip('Requests'));
    await app.tap(page.getByRole('button', { name: `Open request for ${p!.name}` }));
    let sheet = page.getByRole('dialog', { name: 'Admission request' });
    let w0 = app.writes.length;
    await sheet.getByRole('button', { name: 'Admit to Ward 1' }).dblclick();
    await expect(page.getByText(`${p!.name} admitted to Ward 1.`)).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/rest/v1/encounter']);
    expect(await inpatientAt(w1.uuid)).toBe(true);

    // transfer request to Ward 2 (the server keeps seconds: the request must be later than the admission)
    await app.tap(chip('Patients'));
    await app.tap(page.getByRole('button', { name: `Open ${p!.name}` }));
    sheet = page.getByRole('dialog', { name: p!.name });
    await app.tap(sheet.getByRole('button', { name: 'Transfer' }));
    await app.tap(sheet.getByRole('radio', { name: 'Ward 2' }));
    await page.waitForTimeout(1100);
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Request transfer' }));
    await expect(page.getByText('Transfer to Ward 2 requested.')).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/rest/v1/encounter']);
    await expect(page.getByRole('button', { name: `Open ${p!.name}` })).toContainText('Transfer requested');
    expect(await inpatientAt(w1.uuid)).toBe(true); // stays until Ward 2 accepts

    // Ward 2 accepts
    await app.goto(`/ward/${w2.uuid}`);
    await app.tap(chip('Requests'));
    await app.tap(page.getByRole('button', { name: `Open request for ${p!.name}` }));
    sheet = page.getByRole('dialog', { name: 'Transfer request' });
    await expect(sheet.getByText('Ward 1', { exact: true })).toBeVisible(); // from
    await page.waitForTimeout(1100);
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Admit to Ward 2' }));
    await expect(page.getByText(`${p!.name} admitted to Ward 2.`)).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/rest/v1/encounter']);
    expect(await inpatientAt(w2.uuid)).toBe(true);
    expect(await inpatientAt(w1.uuid)).toBe(false);

    // discharge (asks first)
    await app.tap(chip('Patients'));
    await app.tap(page.getByRole('button', { name: `Open ${p!.name}` }));
    sheet = page.getByRole('dialog', { name: p!.name });
    await page.waitForTimeout(1100);
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Discharge' }));
    expect(app.writes.length).toBe(w0);
    await expect(sheet.getByText(/The visit stays open/)).toBeVisible();
    await sheet.getByRole('button', { name: 'Confirm discharge' }).dblclick();
    await expect(page.getByText(`${p!.name} discharged.`)).toBeVisible();
    expect(shape(w0)).toEqual(['POST /ws/rest/v1/encounter']);
    expect(await inpatientAt(w2.uuid)).toBe(false);
    await expect(page.getByText('No patients on this ward.')).toBeVisible();
    expect(app.pageErrors).toEqual([]);
  });
});
