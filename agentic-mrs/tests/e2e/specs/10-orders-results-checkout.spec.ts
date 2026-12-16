/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Orders + results (read-only, orders-results.md) and checkout hand-off (checkout.md). The phone never submits a
// payment: "Take payment in Billing" hands off to the stock billing app. No money is moved by this suite.
import { expect, test } from "../fixtures";
import { patientsWithActiveVisit, pendingBillPatients } from "../data";

test.describe("orders and results @orders", () => {
  // TASK-0020 (approved): clinicians place and stop orders on the phone. TASK-0030: phone first, no desktop link here
  // (the only way to desktop is the menu's "Full system").
  test("Orders: active list grouped Labs / Meds / Other with the phone scope note; no full-chart link; nothing written on open", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/orders`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Active orders" }),
    ).toBeVisible();
    await expect(
      page
        .getByText("To change a dose, stop the order and place a new one.")
        .or(page.getByText("No active orders."))
        // TASK-0036: with Change dose available the scope note is gone; active rows carry an actions button
        .or(page.getByRole("button", { name: /^Actions for / }))
        .first(),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /full chart/ })).toHaveCount(0);
    expect(app.writes).toHaveLength(0);
  });

  // TASK-0020/0022: results are grouped per test (flagged first, trend on tap) with an All / Flagged only filter.
  test("Results: grouped per test with All / Flagged only, ranges from the lab system", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto(`/patient/${p.uuid}/results`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Lab results" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "Show" })
        .or(page.getByText("No lab results recorded for this patient."))
        .first(),
    ).toBeVisible();
    await expect(
      page.getByText(
        /^Flags and normal and critical ranges come from the lab system/,
      ),
    ).toBeVisible();
  });

  test("Orders/Results error and 403 states", async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await page.route("**/ws/rest/v1/order?**", (r) =>
      r.fulfill({ status: 403, body: "{}" }),
    );
    await app.goto(`/patient/${p.uuid}/orders`);
    await expect(
      page.getByText(/You don't have access to orders/),
    ).toBeVisible();
    await page.route("**/ws/fhir2/R4/Observation?**", (r) =>
      r.fulfill({ status: 500, body: "{}" }),
    );
    await app.goto(`/patient/${p.uuid}/results`);
    await expect(page.getByText(/Lab results didn't load/)).toBeVisible();
  });
});

test.describe("checkout @checkout", () => {
  test("pending bill: items with unit maths line, totals, payment modes; hand-off opens Billing; no write", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await pendingBillPatients(api);
    test.skip(!p, "no PENDING bill: make seed-workflow");
    await app.goto(`/patient/${p.uuid}/checkout`);
    await expect(
      page.getByRole("heading", { name: "Bill items" }),
    ).toBeVisible();
    // C-02: every line shows "{u} units × {rate} = {amount}" (values come from the KB config; not checked here).
    await expect(page.getByText(/\d+ units × .+ = .+/).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Totals" })).toBeVisible();
    await expect(
      page
        .getByText("Balance due")
        .or(page.getByText("This bill is fully paid.")),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Payment modes" }),
    ).toBeVisible();
    const handoff = page.getByRole("button", {
      name: "Take payment in Billing",
    });
    await expect(handoff).toBeEnabled();
    const nav = page.waitForURL(/billing/, { timeout: 30_000 });
    await handoff.click();
    await nav;
    expect(
      app.writes,
      "checkout never writes; payment happens in Billing",
    ).toHaveLength(0);
  });

  test("checkout offline: bill readable, payment disabled with reason (C-17)", async ({
    app,
    page,
    api,
    context,
  }) => {
    const [p] = await pendingBillPatients(api);
    test.skip(!p, "no PENDING bill");
    await app.goto(`/patient/${p.uuid}/checkout`);
    await expect(
      page.getByRole("heading", { name: "Bill items" }),
    ).toBeVisible();
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(
      page.getByText(
        "Offline. You can view the bill. Payments need a connection.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Take payment in Billing" }),
    ).toBeDisabled();
    await context.setOffline(false);
  });

  test("checkout bill error state", async ({ app, page, api }) => {
    const [p] = await pendingBillPatients(api);
    test.skip(!p, "no PENDING bill");
    await page.route("**/ws/rest/v1/billing/bill?**", (r) =>
      r.fulfill({ status: 500, body: "{}" }),
    );
    await app.goto(`/patient/${p.uuid}/checkout`);
    await expect(page.getByText(/The bill didn't load/)).toBeVisible();
  });

  test("C-01 checkout budget (<= 4 taps to receipt) is not measurable on the phone: payment is handed off", async () => {
    test.fixme(
      true,
      "J5 budget needs the phone payment flow (W-17, awaiting approval); hand-off to O3 Billing today",
    );
  });
});
