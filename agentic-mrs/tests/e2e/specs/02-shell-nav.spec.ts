/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Both bottom bars, top-left menu, account menu, More (navigation.md, more.md).
import { expect, test } from "../fixtures";
import { patientsWithActiveVisit } from "../data";

test.describe("app bottom bar @nav", () => {
  test("Today · Patients · Assistant · Tasks · More: each tab routes and marks itself current", async ({
    app,
    page,
  }) => {
    await app.goto("/today");
    const nav = app.mainNav();
    await expect(nav.getByRole("link")).toHaveText([
      "Today",
      "Patients",
      "Tasks",
      "More",
    ]);
    await expect(
      nav.getByRole("button", { name: "Assistant" }),
    ).toHaveAttribute("aria-haspopup", "dialog");
    for (const [tab, url, heading] of [
      ["Patients", /\/patients/, "Patients"],
      ["Tasks", /\/tasks/, "Tasks"],
      ["More", /\/more/, "More"],
      ["Today", /\/today/, "Today"],
    ] as const) {
      await app.tap(nav.getByRole("link", { name: tab }));
      await expect(page).toHaveURL(url);
      await expect(
        page.getByRole("heading", { level: 1, name: heading }),
      ).toBeVisible();
      await expect(nav.getByRole("link", { name: tab })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }
    await app.tap(nav.getByRole("button", { name: "Assistant" }));
    await expect(page.getByLabel("Ask the assistant")).toBeVisible();
    await expect(
      nav.getByRole("button", { name: "Assistant" }),
    ).toHaveAttribute("aria-expanded", "true");
  });
});

test.describe("patient bottom bar @nav", () => {
  // TASK-0022 (approved 2026-12-04): Summary · Vitals · Results · [Assistant] · Orders · Notes; Bill moved to the menu.
  test("Summary · Vitals · Results · Assistant · Orders · Notes route within the patient", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today: make seed-workflow");
    await app.goto(`/patient/${p.uuid}/summary`);
    const nav = app.patientNav();
    await expect(nav.getByRole("link")).toHaveText([
      "Summary",
      "Vitals",
      "Results",
      "Orders",
      "Notes",
    ]);
    await expect(nav.getByRole("button", { name: /Assistant/ })).toBeVisible();
    for (const [tab, url] of [
      ["Results", /\/results$/],
      ["Orders", /\/orders$/],
      ["Notes", /\/notes$/],
      ["Summary", /\/summary$/],
    ] as const) {
      await app.tap(nav.getByRole("link", { name: tab }));
      await expect(page).toHaveURL(url);
      await expect(app.patientNav()).toBeVisible();
    }
    // Vitals is a form: its Save bar replaces the tab bar (vitals-capture.md), so it goes last.
    await app.tap(nav.getByRole("link", { name: "Vitals" }));
    await expect(page).toHaveURL(/\/vitals$/);
    await expect(
      page.getByRole("button", { name: "Save vitals" }),
    ).toBeVisible();
  });
});

test.describe("top-left menu @nav", () => {
  test("This app links: Today, Patients, Tasks, Queue, Assistant, More", async ({
    app,
    page,
  }) => {
    await app.goto("/more");
    for (const [label, url] of [
      ["Today", /\/today$/],
      ["Patients", /\/patients/],
      ["Tasks", /\/tasks/],
      ["Queue", /\/queue$/],
      ["More", /\/more$/],
    ] as const) {
      const menu = await app.openMenu();
      await app.tap(menu.getByRole("link", { name: new RegExp(`^${label}`) }));
      await expect(page).toHaveURL(url);
    }
    const menu = await app.openMenu();
    await app.tap(menu.getByRole("link", { name: "Assistant", exact: true }));
    await expect(page.getByLabel("Ask the assistant")).toBeVisible();
  });

  test("menu header shows who and where; no desktop links in the menu (TASK-0028: only the top-right \"Full system\")", async ({
    app,
    page,
  }) => {
    await app.goto("/today");
    const menu = await app.openMenu();
    // The header (who / where) sits above the "Menu" navigation landmark; the stock O3 header has a hidden copy.
    await expect(
      page.locator("text=Outpatient Clinic >> visible=true").first(),
    ).toBeVisible();
    await expect(menu.getByRole("heading", { name: "This app" })).toBeVisible();
    // TASK-0028 phone first: no ↗ items here; on app screens the one desktop item is in the top-right account menu.
    await expect(menu.getByRole("link", { name: /\(full desktop view\)/ })).toHaveCount(0);
  });

  // TASK-0022: Orders and Results moved to the bottom bar; the menu's "This patient" group has Appointments and Bill.
  test("This patient group: Appointments, Bill and checkout open phone screens", async ({
    app,
    page,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    for (const [label, url, heading] of [
      ["Appointments", /\/appointments$/, "Appointments"],
      ["Bill and checkout", /\/checkout$/, p.name], // checkout's title is the patient name
    ] as const) {
      await app.goto(`/patient/${p.uuid}/summary`);
      const menu = await app.openMenu();
      await expect(
        // TASK-0036 #13: the group is "This patient · Admin" (Clinical / Admin split)
        menu.getByRole("heading", { name: "This patient · Admin" }),
      ).toBeVisible();
      await app.tap(menu.getByRole("link", { name: label, exact: true }));
      await expect(page).toHaveURL(url);
      await expect(
        page.getByRole("heading", { level: 1, name: heading }),
      ).toBeVisible();
    }
  });

  test("Recent patients lists a patient opened this session", async ({
    app,
    api,
  }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, "no seeded visit today");
    await app.goto("/today");
    await app.page
      .getByRole("button", { name: new RegExp(`^${p.name}`) })
      .first()
      .click();
    await expect(app.page).toHaveURL(/\/summary$/);
    // Recent patients live in memory for the session: open the menu in-app (a page reload would start a new session).
    const menu = await app.openMenu();
    await expect(
      menu.getByRole("heading", { name: "Recent patients" }),
    ).toBeVisible();
    await expect(
      menu.getByRole("link", { name: new RegExp(p.name) }),
    ).toBeVisible();
  });
});

test.describe("account menu and More @nav", () => {
  test("dark mode switch toggles the theme and persists", async ({
    app,
    page,
    theme,
  }) => {
    await app.goto("/today");
    await page.getByRole("button", { name: /^Account menu/ }).click();
    const sw = page.getByRole("switch", { name: "Dark mode" });
    await expect(sw).toHaveAttribute(
      "aria-checked",
      theme === "dark" ? "true" : "false",
    );
    await sw.click();
    await expect(sw).toHaveAttribute(
      "aria-checked",
      theme === "dark" ? "false" : "true",
    );
    expect(
      await page.evaluate(() => localStorage.getItem("agenticmrs.theme")),
    ).toBe(theme === "dark" ? "light" : "dark");
  });

  test("More: work location dropdown lists locations, theme radio group", async ({
    app,
    page,
  }) => {
    await app.goto("/more");
    await expect(page.getByText("Work location").first()).toBeVisible();
    // TASK-0028: dropdown (scrollable list, search when long) instead of a sheet
    await page.getByRole("button", { name: /^Location / }).click();
    await expect(
      page.getByRole("button", { name: /Outpatient Clinic/ }).last(),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /Open full desktop view/ })).toHaveCount(0);
    const themes = page.getByRole("radiogroup", { name: "Theme" });
    await expect(themes.getByRole("radio")).toHaveText([
      "System",
      "Light",
      "Dark",
    ]);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  });
});
