/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Programs (TASK-0026 P3, desktop "Programs"): menu → Programs → Enrol (program + first status) → one POST →
// card shows the status → Complete → one POST → moves to Past programs. Synthea patient; the enrolment is voided after.
import { REST, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

test.describe('programs @programs', () => {
  test('enrol with a first status, then complete; one write per confirm tap', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== 'phone-390x844-light', 'writes an enrolment: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    // a program the patient is not active in, with a workflow that has an initial state
    const progs = (await (await api.get(`${REST}/program?v=custom:(uuid,display,retired,allWorkflows:(uuid,retired,states:(uuid,initial,retired,concept:(display))))`)).json()).results;
    const mine = (await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(dateCompleted,program:(uuid))`)).json()).results;
    const active = new Set(mine.filter((e: { dateCompleted: string | null }) => !e.dateCompleted).map((e: { program: { uuid: string } }) => e.program.uuid));
    const prog = progs.find(
      (x: { uuid: string; retired: boolean; allWorkflows: Array<{ retired: boolean; states: Array<{ initial: boolean; retired: boolean }> }> }) =>
        !x.retired && !active.has(x.uuid) && x.allWorkflows.some((w) => !w.retired && w.states.some((s) => s.initial && !s.retired)),
    );
    test.skip(!prog, 'no free program with an initial status');
    const state = prog.allWorkflows.flatMap((w: { states: Array<{ initial: boolean; retired: boolean; concept: { display: string } }> }) => w.states).find((s: { initial: boolean; retired: boolean }) => s.initial && !s.retired);

    await app.goto(`/patient/${p.uuid}/summary`);
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Programs/ }));
    await expect(page).toHaveURL(/\/programs$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Programs' })).toBeVisible();
    await app.settle();

    await app.tap(page.getByRole('button', { name: 'Enrol in a program' }).first());
    const sheet = page.getByRole('dialog', { name: 'Enrol in a program' });
    await app.tap(sheet.getByRole('radio', { name: prog.display, exact: true }));
    await app.tap(sheet.getByRole('radio', { name: state.concept.display, exact: true }));
    expect(app.writes).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Enrol', exact: true }));
    await expect(page.getByText('Enrolled.', { exact: true })).toBeVisible();
    expect(app.writes.map((w) => `${w.method} ${w.url}`)).toEqual(['POST /ws/rest/v1/programenrollment']);
    const rec = (await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid,dateCompleted,program:(uuid),states:(endDate,state:(concept:(display))))`)).json()).results.find(
      (e: { program: { uuid: string }; dateCompleted: string | null }) => e.program.uuid === prog.uuid && !e.dateCompleted,
    );
    expect(rec).toBeTruthy();
    cleanup.push(() => api.delete(`${REST}/programenrollment/${rec.uuid}`));
    expect(rec.states.map((s: { state: { concept: { display: string } } }) => s.state.concept.display)).toEqual([state.concept.display]);

    const card = page.getByRole('heading', { name: /Active programs/ }).locator('xpath=ancestor::section[1]');
    await expect(card.getByText(prog.display)).toBeVisible();
    await expect(card.getByText(state.concept.display)).toBeVisible();

    const w0 = app.writes.length;
    await app.tap(page.getByRole('button', { name: `Complete, ${prog.display}` }));
    const done = page.getByRole('dialog', { name: `Complete ${prog.display}?` });
    await app.tap(done.getByRole('button', { name: 'Complete program' }));
    await expect(page.getByText('Program completed.', { exact: true })).toBeVisible();
    expect(app.writes.slice(w0).map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`)).toEqual(['POST /ws/rest/v1/programenrollment/:id']);
    const after = await (await api.get(`${REST}/programenrollment/${rec.uuid}?v=custom:(dateCompleted,states:(endDate))`)).json();
    expect(after.dateCompleted).toBeTruthy();
    expect(after.states.every((s: { endDate: string | null }) => s.endDate)).toBe(true);
    await expect(page.getByRole('heading', { name: /Past programs/ })).toBeVisible();
  });
});
