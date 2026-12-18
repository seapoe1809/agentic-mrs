/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Persona smoke (TASK-0017): every seeded persona (make seed-personas, existing roles only) signs in. It reaches either
// the app (Today, a patient summary with its sections) or the L-12 "no access" screen, and no screen
// shows an unhandled error. Results go to artifacts/persona-results.jsonl. This checks what each persona SEES; the
// server decides what they may DO (writes are covered per journey).
import { PERSONAS, expect, recordPersonaResult, requirePersonas, test } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const NO_APP = new Set(['noaccess']); // without 'Get Patients' (config access.requiredPrivileges) and no limited entry
// TASK-0035 (L-12): limited mode (config access.limitedEntries) lands these on one screen instead of the no-access screen
// TASK-0057 (roles v2, 2026-12-17): the lab tech is on Organizational: Lab Technician -> lab-only mode (/lab)
const LIMITED: Record<string, { path: string; heading: string }> = {
  pharmacist: { path: '/dispensing', heading: 'Dispensing' },
  labtech: { path: '/lab', heading: 'Laboratory' },
};

for (const persona of PERSONAS) {
  test.describe(`persona ${persona.key} @persona`, () => {
    test.use({ persona: persona.key });

    test(`${persona.label}: lands on ${NO_APP.has(persona.key) ? 'the no-access screen' : LIMITED[persona.key] ? LIMITED[persona.key].heading : 'Today, and a summary loads'}`, async ({ app, page, api }, info) => {
      requirePersonas();
      test.skip(info.project.name !== 'phone-390x844-light', 'persona smoke runs once (390x844 light)');
      const row: Record<string, unknown> = { persona: persona.key, roles: persona.roles, at: new Date().toISOString() };
      await app.goto('/today');
      if (NO_APP.has(persona.key)) {
        await expect(page.getByRole('heading', { level: 1, name: "You don't have access to this app" })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
        await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
        row.result = 'no-access screen';
        recordPersonaResult(row);
        return;
      }
      const limited = LIMITED[persona.key];
      if (limited) {
        await expect(page).toHaveURL(new RegExp(`/agenticmrs${limited.path}$`));
        await expect(page.getByRole('heading', { level: 1, name: limited.heading })).toBeVisible();
        // the server decides: rows (status chips) or the plain access message, never "didn't load"
        if (persona.key === 'pharmacist') {
          await expect(
            page.getByText("You don't have access to prescriptions.").or(page.getByRole('group', { name: 'Prescription status' })),
          ).toBeVisible({ timeout: 20_000 });
        } else {
          await app.settle();
          await page.waitForTimeout(1500);
        }
        row.result = `limited: ${limited.path}`;
        row.accessMessages = await page.getByText(/You don't have access to/).allTextContents();
        recordPersonaResult(row);
        expect(await page.getByText(/didn't load/).allTextContents()).toEqual([]);
        expect(app.writes, 'opening screens writes nothing').toHaveLength(0);
        return;
      }
      await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();
      const [p] = await patientsWithActiveVisit(api); // admin API lookup only; the page runs as the persona
      test.skip(!p, 'no seeded visit today');
      await app.goto(`/patient/${p!.uuid}/summary`);
      await expect(page.getByRole('heading', { name: /Latest vitals/ })).toBeVisible();
      const denied = await page.getByText(/You don't have access to/).allTextContents();
      const failed = await page.getByText(/didn't load/).allTextContents();
      row.result = 'app';
      row.summaryAccessMessages = denied;
      row.summaryLoadErrors = failed;
      recordPersonaResult(row);
      expect(failed, 'no section fails to load (403s must show an access message instead)').toEqual([]);
      expect(app.writes, 'opening screens writes nothing').toHaveLength(0);
    });
  });
}
