/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Vitals history (parity #3, desktop "Vitals & biometrics" table): summary → HR tile or menu → one vital at a time,
// newest first, the server's value/unit/flag; the normal range is the server's. Read only.
import { FHIR, expect, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const PULSE = '5087AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

test.describe('vitals history @vitals-history', () => {
  test('menu → Vitals history: newest pulse matches the server; chips switch vitals; nothing written', async ({ app, page, api }) => {
    let target: { uuid: string; latest: number; count: number } | undefined;
    for (const p of (await patientsWithActiveVisit(api)).slice(0, 10)) {
      const r = await api.get(`${FHIR}/Observation?patient=${p.uuid}&code=${PULSE}&_sort=-date&_count=100&_summary=data`);
      const b = await r.json();
      const v = b.entry?.[0]?.resource?.valueQuantity?.value;
      if (typeof v === 'number') {
        target = { uuid: p.uuid, latest: v, count: b.entry.length };
        break;
      }
    }
    test.skip(!target, 'no seeded patient with a pulse reading: make seed-workflow');
    await app.goto(`/patient/${target!.uuid}/summary`);
    const menu = await app.openMenu();
    await app.tap(menu.getByRole('link', { name: /^Vitals history/ }));
    await expect(page).toHaveURL(/\/vitals\/history/);
    await expect(page.getByRole('heading', { level: 1, name: 'Vitals history' })).toBeVisible();
    await app.tap(page.getByRole('button', { name: /^HR/ }));
    await expect(page).toHaveURL(/vital=pulse/);
    const list = page.getByRole('list', { name: 'Heart rate' });
    const rows = list.getByRole('listitem');
    await expect(rows.first()).toHaveAccessibleName(new RegExp(`^${target!.latest} bpm`));
    expect(await rows.count()).toBe(target!.count);
    // range line is always present: the server's normal range, or a plain "none set"
    await expect(page.getByText(/^Normal |No normal range is set for this patient\./).first()).toBeVisible();
    await app.tap(page.getByRole('button', { name: /^BP/ }));
    await expect(page.getByRole('heading', { name: 'Blood pressure' })).toBeVisible();
    expect(app.writes).toHaveLength(0);
  });

  test('summary HR tile opens the history on that vital', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/summary`);
    const tile = page.getByRole('button', { name: /^HR, .*Show history$/ });
    test.skip((await tile.count()) === 0, 'this patient has no pulse reading');
    await app.tap(tile);
    await expect(page).toHaveURL(/\/vitals\/history\?vital=pulse$/);
    await expect(page.getByRole('list', { name: 'Heart rate' })).toBeVisible();
    expect(app.writes).toHaveLength(0);
  });
});
