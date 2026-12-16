/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Vitals+ (TASK-0024, vitals-capture.md "TASK-0024"): configured groups, steppers, score totals + bands, min/max,
// location preset, one POST with obs groups, summary tiles, assistant review draft. Field set comes from the
// knowledgebase (agenticmrs-config.json); the labels used here are the draft knowledgebase wording.
import * as path from "path";
import { ARTIFACTS, AxeBuilder, expect, test } from "../fixtures";
import {
  VITALS_ENCOUNTER_TYPE,
  newestEncounter,
  patientsWithActiveVisit,
  voidEncounter,
} from "../data";

const SHOT = path.join(ARTIFACTS, "vitals-plus");
const WARD = "ba685651-ed3b-4e63-9b35-78893060758a"; // Inpatient Ward: no preset -> all groups

test.describe("Vitals+ @vitals-plus ward (all groups)", () => {
  test.use({ sessionLocation: WARD });

  test("groups collapsed; I/O steppers + balance; GCS total + band; glucose unit; one POST with obs groups; summary tiles", async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no active visit");
    let body: any;
    page.on("request", (r) => {
      if (r.method() === "POST" && /\/ws\/rest\/v1\/encounter$/.test(r.url()))
        body = r.postDataJSON();
    });
    await app.goto(`/patient/${p.uuid}/vitals`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Record vitals" }),
    ).toBeVisible();
    for (const g of [
      "Glucose",
      "Intake & output",
      "Glasgow Coma Scale", // TASK-0030: its own section
      "Mental status",
      "CIWA-Ar (alcohol withdrawal)",
    ]) {
      await expect(
        page.getByRole("button", {
          name: new RegExp("^" + g.replace(/[()&]/g, ".")),
        }),
      ).toHaveAttribute("aria-expanded", "false");
    }
    await page.screenshot({ path: SHOT + "/1-closed.png", fullPage: true });

    // I/O
    await page.getByRole("button", { name: /^Intake & output/ }).click();
    const plus = page.getByRole("button", { name: "More Oral, plus 50" });
    await plus.click();
    await plus.click();
    await expect(page.getByLabel("Oral, mL")).toHaveValue("100");
    await page.getByLabel("Urine, mL").fill("300");
    await expect(
      page.getByText(/In [\d,]+ · Out [\d,]+ · Balance/),
    ).toBeVisible();
    const box = await plus.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);

    // GCS (TASK-0030: its own section, split from Mental status)
    await page.getByRole("button", { name: /^Glasgow Coma Scale/ }).click();
    await page.getByRole("radio", { name: "4, Spontaneous" }).click();
    await page.getByRole("radio", { name: "5, Oriented" }).click();
    await page.getByRole("radio", { name: "6, Obeys commands" }).click();
    // TASK-0027: components with the total ("GCS 15 (E4 V5 M6)"); NT on any item = no total, no band
    await expect(page.getByText("GCS 15 (E4 V5 M6)")).toBeVisible();
    const verbal = page.getByRole("group", { name: "Verbal response (V)" });
    await verbal.getByRole("radio", { name: "Not testable (NT)" }).click();
    await expect(page.getByText("GCS E4 V NT M6")).toBeVisible();
    await expect(page.getByText("No total: an item is not testable (NT).")).toBeVisible();
    await verbal.getByRole("radio", { name: "5, Oriented" }).click();
    await expect(page.getByText("GCS 15 (E4 V5 M6)")).toBeVisible();
    // no word choice overflows the screen (AVPU "Unresponsive" at 390 px)
    await page.getByRole("button", { name: /^Mental status/ }).click();
    const vw = page.viewportSize()!.width;
    for (const name of ["Alert", "Voice", "Pain", "Unresponsive"]) {
      const b = page.getByRole("radio", { name });
      const box = await b.boundingBox();
      expect(
        box!.x + box!.width,
        name + " inside the screen",
      ).toBeLessThanOrEqual(vw - 16);
      const fits = await b.evaluate((el) => el.scrollWidth <= el.clientWidth);
      expect(fits, name + " text fits its button").toBe(true);
    }
    await expect(
      page.getByRole("button", { name: /^Glasgow Coma Scale/ }),
    ).toContainText("15 · Mild");
    const rb = await page
      .getByRole("radio", { name: "1, None" })
      .first()
      .boundingBox();
    expect(rb!.width).toBeGreaterThanOrEqual(44);
    expect(rb!.height).toBeGreaterThanOrEqual(44);

    // Glucose
    await page.getByRole("button", { name: /^Glucose/ }).click();
    await page.getByRole("radio", { name: "mmol/L" }).click();
    await page.getByLabel("Point-of-care glucose, mmol/L").fill("5.8");
    await page.getByRole("radio", { name: "Random" }).click();
    await page.screenshot({ path: SHOT + "/2-filled.png", fullPage: true });

    const axe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);

    expect(app.writes).toHaveLength(0);
    await page.getByRole("button", { name: "Save vitals" }).click();
    await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible();
    await expect(page).toHaveURL(/\/summary$|\/vitals$/); // TASK-0041 #6: a queued patient gets the 'Vitals saved at HH:mm.' screen (hand-off), others the toast + summary
    expect(app.writesTo(/\/ws\/rest\/v1\/encounter$/)).toHaveLength(1);
    // TASK-0041 #6: queued patient -> saved screen; its Back goes to the summary in-app (no reload)
    if (/\/vitals$/.test(page.url())) await page.getByRole("button", { name: "Back to summary" }).or(page.getByRole("link", { name: "Back to summary" })).first().click();
    const groups = body.obs.filter((o: any) => o.groupMembers).length;
    expect(groups).toBe(2); // glucose panel + GCS panel
    const enc = await newestEncounter(api, p.uuid, VITALS_ENCOUNTER_TYPE);
    if (enc) cleanup.push(() => voidEncounter(api, enc));

    // summary refresh (BUG-0001) + tiles
    const tiles = page.getByTestId("flowsheet-tiles");
    await expect(tiles).toBeVisible();
    await expect(tiles.getByText("5.8")).toBeVisible();
    await expect(tiles.getByText("15", { exact: true })).toBeVisible();
    await expect(tiles.getByText("E4 V5 M6")).toBeVisible();
    await expect(tiles.getByText("Mild")).toBeVisible();
    await expect(tiles.getByText("I/O 24 h")).toBeVisible();
    await page.screenshot({ path: SHOT + "/3-summary.png", fullPage: true });
  });

  test("min/max blocks Save; error group opens; nothing written", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no active visit");
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByRole("button", { name: /^Intake & output/ }).click();
    await page.getByLabel("Urine, mL").fill("99999");
    await expect(
      page.getByText(/can't be right\. Enter a value from 0 to 5000 mL/),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Intake & output/ }).click(); // close it
    await page.getByRole("button", { name: "Save vitals" }).click();
    await expect(
      page.getByText("Correct the values marked in red."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Intake & output/ }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(app.writes).toHaveLength(0);
  });

  test("CIWA-Ar: partial shows n of 10; complete shows total + band", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no active visit");
    await app.goto(`/patient/${p.uuid}/vitals`);
    await page.getByRole("button", { name: /^CIWA-Ar/ }).click();
    await page
      .getByRole("group", { name: "Tremor" })
      .getByRole("radio", { name: /^4/ })
      .click();
    await expect(
      page.getByText("1 of 10 scored. The total shows when all are scored."),
    ).toBeVisible();
    for (const item of [
      "Nausea and vomiting",
      "Paroxysmal sweats",
      "Anxiety",
      "Agitation",
      "Tactile disturbances",
      "Auditory disturbances",
      "Visual disturbances",
      "Headache, fullness in head",
      "Orientation and clouding of sensorium",
    ]) {
      await page
        .getByRole("group", { name: item })
        .getByRole("radio", { name: /^1/ })
        .click();
    }
    await expect(page.getByText("CIWA-Ar total: 13")).toBeVisible();
    await expect(page.getByText("Moderate").first()).toBeVisible();
    await page.screenshot({ path: SHOT + "/4-ciwa.png", fullPage: true });
    expect(app.writes).toHaveLength(0);
  });
});

test.describe("Vitals+ @vitals-plus outpatient preset", () => {
  test("Outpatient Clinic: vitals, biometrics, glucose only", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no active visit");
    await app.goto(`/patient/${p.uuid}/vitals`);
    await expect(page.getByRole("button", { name: /^Glucose/ })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Intake & output/ }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^CIWA-Ar/ })).toHaveCount(0);
  });
});

test.describe("Vitals+ @vitals-plus assistant", () => {
  test.use({ sessionLocation: WARD });

  test("assistant glucose + I/O draft opens the groups prefilled; one POST on Save", async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no active visit");
    await app.goto(`/patient/${p.uuid}/summary`);
    await app.openAssistant("patient");
    const resp = page.waitForResponse(
      (r) =>
        r.url().includes("/agenticmrs-ai/v1/assist") &&
        r.request().method() === "POST",
      { timeout: 90_000 },
    );
    await page
      .getByLabel("Ask the assistant")
      .fill("GRBS 182, urine output 450 and IV fluids 1000");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const res = await (await resp).json();
    expect(res.actions[0]).toMatchObject({
      tool: "record_vitals",
      confirm: "review",
    });
    const card = page.locator("[data-tier]").last();
    await card.getByRole("button").click();
    await page.waitForURL(/\/vitals$/);
    await expect(
      page.getByText("Draft from Assistant: review before saving"),
    ).toBeVisible();
    await expect(page.getByLabel("Point-of-care glucose, mg/dL")).toHaveValue(
      "182",
    );
    await expect(page.getByLabel("Urine, mL")).toHaveValue("450");
    await expect(page.getByLabel("IV fluids, mL")).toHaveValue("1000");
    await expect(
      page.getByRole("button", { name: /^Glucose/ }),
    ).toHaveAttribute("aria-expanded", "true");
    await page.screenshot({
      path: SHOT + "/5-assistant-draft.png",
      fullPage: true,
    });
    expect(app.writes).toHaveLength(0);
    await page.getByRole("button", { name: "Save vitals" }).click();
    await expect(page.getByText(/^Vitals saved( at \d{1,2}:\d{2})?\.$/).first()).toBeVisible();
    expect(app.writesTo(/\/ws\/rest\/v1\/encounter$/)).toHaveLength(1);
    const enc = await newestEncounter(api, p.uuid, VITALS_ENCOUNTER_TYPE);
    if (enc) cleanup.push(() => voidEncounter(api, enc));
  });
});

// TASK-0027 (research doc): BP order, BMI with the active standard, glucometer LO / HI. Nothing is saved.
test.describe("Vitals+ @vitals-plus clinical standards", () => {
  test("systolic must be higher than diastolic; BMI + standard; LO needs a confirm; nothing written", async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no active visit");
    await app.goto(`/patient/${p.uuid}/vitals`);
    await expect(page.getByRole("heading", { level: 1, name: "Record vitals" })).toBeVisible();
    await page.getByLabel(/^Systolic/).fill("80");
    await page.getByLabel(/^Diastolic/).fill("90");
    await expect(page.getByText("Systolic must be higher than diastolic. Check the order.")).toBeVisible();
    await page.getByLabel(/^Systolic/).fill("120");
    await expect(page.getByText(/Systolic must be higher/)).toHaveCount(0);
    await page.getByLabel(/^Weight/).fill("70");
    await page.getByLabel(/^Height/).fill("170");
    const bmi = page.getByTestId("bmi-line");
    await expect(bmi).toContainText("BMI 24.2 kg/m²");
    await expect(bmi).toContainText(/(Asian-Indian|WHO) cut-offs|No adult BMI category|Age unknown/);
    const glucose = page.getByRole("button", { name: /^Glucose/ });
    if (await glucose.count()) {
      await glucose.click();
      await page.getByRole("button", { name: "LO: below the meter range" }).click();
      await expect(page.getByText(/LO, below the meter range \(under 20 mg\/dL\)\./)).toBeVisible();
    }
    await app.shot("27-vitals-standards");
    expect(app.writes).toHaveLength(0);
  });
});

