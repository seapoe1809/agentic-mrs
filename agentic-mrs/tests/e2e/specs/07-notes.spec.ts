/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Notes list + compose (notes.md). Synthetic note text only.
import { expect, test } from "../fixtures";
import {
  VISIT_NOTE_ENCOUNTER_TYPE,
  newestEncounter,
  patientWithoutVisit,
  patientsWithActiveVisit,
  voidEncounter,
} from "../data";

const TEXT =
  "Synthetic e2e note (TASK-0017): fictitious content for app testing.";

/** TASK-0020: the compose opens on the structured clinician note; these cases use the one-box Quick note. */
async function quickNote(page: import("@playwright/test").Page) {
  const quick = page.getByRole("radio", { name: "Quick note" });
  if (await quick.count()) {
    await quick.click();
  }
  return page.getByLabel("Note", { exact: true });
}

test.describe("notes @notes", () => {
  test("list shows recent notes; Write note -> compose -> Save note writes one encounter", async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/notes`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Visit notes" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("heading", { name: "Recent notes" })
        .or(page.getByText("No visit notes yet for this patient."))
        .first(),
    ).toBeVisible();
    await app.tap(
      page.getByRole("button", { name: /Write (the first )?note/ }).first(),
    );
    await expect(page).toHaveURL(/\/notes\/new$/);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: /New (visit|clinician) note/,
      }),
    ).toBeVisible();
    await (await quickNote(page)).fill(TEXT);
    expect(app.writes).toHaveLength(0);
    await app.tap(page.getByRole("button", { name: "Save note" }));
    await expect(page.getByText("Note saved.")).toBeVisible();
    await expect(page).toHaveURL(/\/notes$/);
    expect(app.writesTo(/\/ws\/rest\/v1\/encounter$/)).toHaveLength(1);
    await expect(page.getByText(TEXT).first()).toBeVisible();
    const enc = await newestEncounter(api, p.uuid, VISIT_NOTE_ENCOUNTER_TYPE);
    if (enc) {
      cleanup.push(() => voidEncounter(api, enc));
    }
  });

  test("empty note cannot be saved", async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/notes/new`);
    const save = page.getByRole("button", { name: "Save note" });
    if (await save.isEnabled()) {
      await save.click();
    }
    expect(app.writes).toHaveLength(0);
  });

  test('cancel with text: discard confirm keeps the text on "Keep editing"', async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await (await quickNote(page)).fill(TEXT);
    await page.getByRole("button", { name: "Cancel" }).click();
    const sheet = page
      .getByRole("dialog")
      .filter({ hasText: "Discard this note?" });
    await sheet.getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByLabel("Note", { exact: true })).toHaveValue(TEXT);
  });

  test("server error: text kept + message; 403: access message", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    let status = 500;
    await page.route("**/ws/rest/v1/encounter", (r) =>
      r.request().method() === "POST"
        ? r.fulfill({ status, body: "{}" })
        : r.continue(),
    );
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await (await quickNote(page)).fill(TEXT);
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(
      page.getByText(
        /Note not saved\. The server did not respond\. Your text is kept/,
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Note", { exact: true })).toHaveValue(TEXT);
    status = 403;
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(
      page.getByText(/You don't have access to write notes/),
    ).toBeVisible();
  });

  test("offline: save disabled with reason", async ({
    app,
    page,
    api,
    context,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await (await quickNote(page)).fill(TEXT);
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(
      page.getByText("Offline. Connect to save the note."),
    ).toBeVisible();
    expect(app.writes).toHaveLength(0);
    await context.setOffline(false);
  });

  test("no active visit: start-visit prompt", async ({ app, page, api }) => {
    const p = await patientWithoutVisit(api);
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await expect(
      page
        .getByText(/No active visit|Notes are saved to (the current|a) visit/)
        .first(),
    ).toBeVisible();
  });

  test("double tap on Save note writes exactly one encounter", async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/notes/new`);
    await (await quickNote(page)).fill(TEXT + " (double tap)");
    await page.getByRole("button", { name: "Save note" }).dblclick();
    await expect(page.getByText("Note saved.")).toBeVisible();
    expect(app.writesTo(/\/ws\/rest\/v1\/encounter$/)).toHaveLength(1);
    const enc = await newestEncounter(api, p.uuid, VISIT_NOTE_ENCOUNTER_TYPE);
    if (enc) {
      cleanup.push(() => voidEncounter(api, enc));
    }
  });
});
