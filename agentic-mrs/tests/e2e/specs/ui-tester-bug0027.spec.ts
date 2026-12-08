/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester verification of BUG-0027: an empty / null / blank / comma-only
 * `agenticmrsepisodes.singleOpenProgramUuids` switches the one-open-enrolment rule off; the original value switches
 * it back on (second open enrolment -> 400 openEnrollmentExists). REST only, admin, Synthea patient. The original GP
 * value is recorded and restored exactly (also on failure); every enrolment created here is voided.
 * Runs once (phone-360x800-light project); no UI.
 */
import { expect, REST, test, type APIRequestContext } from '../fixtures';

const ONLY = 'phone-360x800-light';
const GP = 'agenticmrsepisodes.singleOpenProgramUuids';
const GP_URL = `${REST}/systemsetting/${GP}`;
const EPISODE_PROGRAM = 'b6a91e34-324c-4a29-b525-438fc91530c9';
const VOID_REASON = 'ui-tester BUG-0027 verification';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);

interface Enr {
  uuid: string;
  dateCompleted: string | null;
  program: { uuid: string };
}

const openIn = async (api: APIRequestContext, patient: string, program: string): Promise<Array<Enr>> => {
  const r = await api.get(`${REST}/programenrollment?patient=${patient}&v=custom:(uuid,dateCompleted,program:(uuid))`);
  expect(r.ok()).toBe(true);
  return ((await r.json()).results as Array<Enr>).filter((e) => e.program.uuid === program && !e.dateCompleted);
};

const gpValue = async (api: APIRequestContext): Promise<string | null> => ((await (await api.get(`${GP_URL}?v=full`)).json()).value ?? null) as string | null;

test.describe('ui-tester BUG-0027 single-open GP switch @uitester @bug0027', () => {
  test('"" / null / "  " / "," -> rule off (two opens allowed); original value -> rule on (400)', async ({ api }, info) => {
    test.skip(info.project.name !== ONLY, 'REST only; run once');
    test.setTimeout(180_000);

    const gpFull = await (await api.get(`${GP_URL}?v=full`)).json();
    const original = (gpFull.value ?? null) as string | null;
    note('gp-original', JSON.stringify(original));
    note('gp-description', JSON.stringify(gpFull.description));
    expect(original, 'GP has a program list before the probe').toBeTruthy();
    const defaults = original!.split(',').map((s) => s.trim()).filter(Boolean);
    expect(defaults, 'Episode of care is in the default list').toContain(EPISODE_PROGRAM);
    expect.soft(String(gpFull.description), 'description documents the off switch').toMatch(/empty|no rule/i);

    // Synthea patient from an active visit with no open Episode of care.
    const visits = (await (await api.get(`${REST}/visit?includeInactive=false&limit=50&v=custom:(patient:(uuid))`)).json()).results as Array<{ patient: { uuid: string } }>;
    let patient: string | undefined;
    for (const v of [...visits].reverse()) {
      if ((await openIn(api, v.patient.uuid, EPISODE_PROGRAM)).length === 0) {
        patient = v.patient.uuid;
        break;
      }
    }
    expect(patient, 'a synthetic patient with no open Episode of care').toBeTruthy();
    note('patient', patient!);

    const made: Array<string> = [];
    const today = new Date().toISOString().slice(0, 10);
    const voidAll = async () => {
      for (const u of made.splice(0)) {
        const d = await api.delete(`${REST}/programenrollment/${u}?reason=${encodeURIComponent(VOID_REASON)}`);
        expect.soft(d.status(), `void ${u}`).toBe(204);
      }
    };
    const pair = async () => {
      const out: Array<{ status: number; exists: boolean }> = [];
      for (let i = 0; i < 2; i++) {
        const c = await api.post(`${REST}/programenrollment`, { data: { patient, program: EPISODE_PROGRAM, dateEnrolled: today } });
        const body = await c.text();
        if (c.status() === 201) {
          made.push(JSON.parse(body).uuid);
        }
        out.push({ status: c.status(), exists: body.includes('openEnrollmentExists') });
      }
      await voidAll();
      return out;
    };

    try {
      for (const val of ['', null, '  ', ','] as Array<string | null>) {
        const set = await api.post(GP_URL, { data: { value: val } });
        const stored = await gpValue(api);
        const r = await pair();
        note('gp-off', `value=${JSON.stringify(val)} set=${set.status()} stored=${JSON.stringify(stored)} creates=${JSON.stringify(r)}`);
        expect.soft(set.status(), `set GP ${JSON.stringify(val)}`).toBe(200);
        expect.soft(r.map((x) => x.status), `GP ${JSON.stringify(val)}: two open enrolments allowed`).toEqual([201, 201]);
      }
    } finally {
      await voidAll();
      const rr = await api.post(GP_URL, { data: { value: original } });
      expect(rr.status(), 'restore GP').toBe(200);
    }
    expect(await gpValue(api), 'GP restored exactly').toBe(original);

    const on = await pair();
    note('gp-on', JSON.stringify(on));
    expect(on[0].status, 'restored GP: first open enrolment allowed').toBe(201);
    expect(on[1].status, 'restored GP: second open enrolment refused').toBe(400);
    expect(on[1].exists, 'error is openEnrollmentExists').toBe(true);
    expect(await openIn(api, patient!, EPISODE_PROGRAM), 'no probe enrolment left open').toHaveLength(0);
    expect(await gpValue(api), 'GP still the original value').toBe(original);
  });
});
