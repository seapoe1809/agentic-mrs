/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Patient summary (patient-summary.md S-01..S-15, J3.1 = 0 taps) + start/end visit (W-08) + add to queue (W-10).
import { LOCATION, REST, expect, test } from "../fixtures";
import {
  activeVisitOf,
  endVisitNow,
  patientWithoutVisit,
  patientsWithActiveVisit,
} from "../data";

test.describe("summary @summary", () => {
  test("J3.1 safety info (allergies, critical results, flags) above the fold with 0 taps", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/summary`);
    await expect(
      // TASK-0036 #1: bar h1 = "Patient summary", name = card h2
      page.getByRole("heading", { level: 2, name: p.name }),
    ).toBeVisible();
    const vh = page.viewportSize()!.height;
    const safety = page
      .getByText(
        /^(Allergies|Allergies not recorded|No known allergies|Severe|Critical results|No critical results in (recent labs|the last \d+ h)\.)/,
      )
      .first();
    await expect(safety).toBeVisible();
    const box = await safety.boundingBox();
    expect(
      box!.y + box!.height,
      "safety info above the fold at 100% text",
    ).toBeLessThanOrEqual(vh);
    expect(app.taps).toBe(0);
  });

  test("sections: medicines, vitals, conditions, care plan, family; no desktop chart link", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/summary`);
    for (const h of [
      /Medicines|Active medicines/,
      /Vitals|Latest vitals/,
      /Conditions|Active problems/,
    ]) {
      // TASK-0022 renamed Conditions -> Active problems
      await expect(
        page.getByRole("heading", { name: h }).first(),
      ).toBeVisible();
    }
    // TASK-0029: care plan + family on the summary; the desktop is reached only via the top-right "Full system"
    await expect(page.getByRole("heading", { name: "Care plan", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Family/ })).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open full chart" }),
    ).toHaveCount(0);
  });

  test("deceased patients: no Start visit / Record vitals (S-15) [data-dependent]", async () => {
    test.fixme(
      true,
      "needs a deceased Synthea fixture; seed-workflow does not mark one (DEFERRED: hide Vitals/Notes/Bill for deceased)",
    );
  });
});

test.describe("start / end visit @visit", () => {
  test("Start visit: nothing written until the sheet button; exactly one POST /visit", async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    const p = await patientWithoutVisit(api);
    await app.goto(`/patient/${p.uuid}/summary`);
    await app.tap(page.getByRole("button", { name: "Start visit" }).first());
    const sheet = page
      .getByRole("dialog")
      .filter({ hasText: "Start a visit?" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(/The visit starts now/)).toBeVisible();
    expect(app.writesTo(/\/visit($|\?)/)).toHaveLength(0);
    await app.tap(sheet.getByRole("button", { name: "Start visit" }));
    await expect(page.getByText("Visit started.")).toBeVisible();
    expect(app.writesTo(/\/ws\/rest\/v1\/visit$/)).toHaveLength(1);
    const v = await activeVisitOf(api, p.uuid);
    expect(v).not.toBeNull();
    cleanup.push(() => endVisitNow(api, v!));
    // TASK-0041 #7: header button "End visit" is being renamed "Finish visit" (both accepted)
    await expect(page.getByRole("button", { name: /^(End|Finish) visit$/ })).toBeVisible();
  });

  test('Finish visit: checklist sheet, "Keep visit open" writes nothing, "Finish visit" ends the visit once', async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    const p = await patientWithoutVisit(api, 1);
    const created = await api.post(`${REST}/visit`, {
      data: {
        patient: p.uuid,
        visitType: "7b0f5697-27e3-40c4-8bae-f4049abfb4ed",
        location: LOCATION,
      },
    });
    expect(created.ok()).toBeTruthy();
    const visitUuid = (await created.json()).uuid as string;
    cleanup.push(async () =>
      (await activeVisitOf(api, p.uuid))
        ? endVisitNow(api, visitUuid)
        : undefined,
    );
    await app.goto(`/patient/${p.uuid}/summary`);
    const header = page.getByRole("button", { name: /^(End|Finish) visit$/ });
    await header.click();
    // TASK-0041 #7: the sheet is "Finish visit" with a checklist that never blocks
    const sheet = page.getByRole("dialog", { name: /Finish visit/ });
    await expect(sheet.getByTestId("finish-checklist")).toBeVisible();
    await sheet.getByRole("button", { name: "Keep visit open" }).click();
    expect(app.writes).toHaveLength(0);
    await header.click();
    await sheet.getByRole("button", { name: "Finish visit", exact: true }).click();
    await expect(page.getByText(/^Visit ended/).first()).toBeVisible();
    expect(app.writesTo(/\/visit\/[0-9a-f-]{36}$/)).toHaveLength(1);
    await expect(
      page.getByRole("button", { name: "Start visit" }),
    ).toBeVisible();
  });

  test("Start visit offline: disabled with reason", async ({
    app,
    page,
    api,
    context,
  }) => {
    const p = await patientWithoutVisit(api);
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole("button", { name: "Start visit" }).first().click();
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    const sheet = page
      .getByRole("dialog")
      .filter({ hasText: "Start a visit?" });
    await expect(
      sheet.getByText("Offline. Connect to start a visit."),
    ).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: "Start visit" }),
    ).toBeDisabled();
    await context.setOffline(false);
  });

  test("Start visit refused by server (403) shows the access message", async ({
    app,
    page,
    api,
  }) => {
    const p = await patientWithoutVisit(api);
    await page.route("**/ws/rest/v1/visit", (r) =>
      r.request().method() === "POST"
        ? r.fulfill({ status: 403, body: '{"error":{"message":"forbidden"}}' })
        : r.continue(),
    );
    await app.goto(`/patient/${p.uuid}/summary`);
    await page.getByRole("button", { name: "Start visit" }).first().click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Start visit" })
      .click();
    await expect(
      page.getByText("You don't have access to start visits.", {
        exact: false,
      }),
    ).toBeVisible();
  });
});

test.describe("add to queue @queue", () => {
  test("Add to queue sheet: queue + priority, exactly one POST /visit-queue-entry", async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    // A patient with a visit but no open queue entry.
    const withVisit = await patientsWithActiveVisit(api);
    let target: (typeof withVisit)[number] | undefined;
    for (const p of withVisit) {
      const r = await api.get(
        `${REST}/queue-entry?isEnded=false&patient=${p.uuid}&v=custom:(uuid)`,
      );
      if (((await r.json()).results ?? []).length === 0) {
        target = p;
        break;
      }
    }
    test.skip(!target, "every seeded visit patient is already queued");
    await app.goto(`/patient/${target!.uuid}/summary`);
    await app.tap(page.getByRole("button", { name: "Add to queue" }).first());
    const sheet = page.getByRole("dialog").filter({ hasText: "Add to queue" });
    await expect(
      sheet.getByRole("radiogroup", { name: "Queue" }),
    ).toBeVisible();
    const prio = sheet.getByRole("radiogroup", { name: "Priority" });
    if (!(await prio.getByRole("radio", { checked: true }).count())) {
      await prio.getByRole("radio").first().click();
    }
    expect(app.writes).toHaveLength(0);
    await sheet.getByRole("button", { name: "Add to queue" }).click();
    await expect(page.getByText(/^Added to /)).toBeVisible();
    expect(app.writesTo(/\/visit-queue-entry$/)).toHaveLength(1);
    cleanup.push(async () => {
      const r = await api.get(
        `${REST}/queue-entry?isEnded=false&patient=${target!.uuid}&v=custom:(uuid)`,
      );
      for (const e of (await r.json()).results ?? []) {
        await api.post(`${REST}/queue-entry/${e.uuid}`, {
          data: { endedAt: new Date().toISOString() },
        });
      }
    });
  });
});
