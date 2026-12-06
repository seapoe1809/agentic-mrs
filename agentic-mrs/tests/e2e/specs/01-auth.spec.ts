/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Sign in + location (login-biometric.md, test-plan §1 L-01..L-14, tap budget J1.3/J1.4). Biometric = manual (device).
import { SPA, credentials, expect, requirePersonas, test } from "../fixtures";
import { setDefaultLocation } from "../data";

test.describe("sign in and location @auth", () => {
  test.use({ persona: "anonymous" });

  test("L-01/J1.3 first sign-in with location pick lands on Today within 4 taps", async ({
    app,
    page,
    api,
    cleanup,
  }) => {
    const { user, pass } = credentials("admin");
    // TASK-0028: picking saves a default location (J1.4); start without one and remove it again afterwards.
    await setDefaultLocation(api, user, null);
    cleanup.push(() => setDefaultLocation(api, user, null));
    await page.goto(`${SPA}/login`);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    // Username has autoFocus: typing only (0 taps).
    await expect(page.getByLabel("Username")).toBeFocused();
    await page.getByLabel("Username").fill(user);
    await page.getByLabel("Password", { exact: true }).fill(pass);
    await app.tap(page.getByRole("button", { name: "Sign in" }));
    const where = page.getByRole("heading", { name: "Where are you working?" });
    const today = page.getByRole("heading", { name: "Today", level: 1 });
    await expect(where.or(today)).toBeVisible({ timeout: 30_000 });
    if (await where.isVisible()) {
      // TASK-0028: the location dropdown is open on arrival; one tap on the place (saved as the default).
      await app.tap(
        page.getByRole("button", { name: "Outpatient Clinic", exact: true }),
      );
    }
    await expect(today).toBeVisible({ timeout: 30_000 });
    expect(
      app.taps,
      "J1.3 budget 4 (J1.4 = 3 when the location is remembered)",
    ).toBeLessThanOrEqual(4);
  });

  test("L-05 wrong password: generic message, username kept", async ({
    page,
  }) => {
    await page.goto(`${SPA}/login`);
    await page.getByLabel("Username").fill("admin");
    await page
      .getByLabel("Password", { exact: true })
      .fill("definitely-wrong-1");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      /Username or password is wrong/,
    );
    await expect(page.getByLabel("Username")).toHaveValue("admin");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  test("L-08 offline, never signed in: Sign in disabled with the reason shown", async ({
    page,
    context,
  }) => {
    await page.goto(`${SPA}/login`);
    // Go offline only after the app's code has loaded: offline before that, the shell itself cannot start.
    await expect(page.getByLabel("Username")).toBeVisible();
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(
      page.getByText("You need a connection to sign in."),
    ).toBeVisible();
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password", { exact: true }).fill("x");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
    await context.setOffline(false);
  });

  test("L-07 server unreachable: error + retry, no endless spinner", async ({
    page,
  }) => {
    await page.goto(`${SPA}/login`);
    await expect(page.getByLabel("Username")).toBeVisible();
    // The shell needs /session to start, so the server "goes away" only once the sign-in form is up.
    await page.route("**/ws/rest/v1/session**", (r) =>
      r.abort("connectionrefused"),
    );
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password", { exact: true }).fill("x");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText(/Can't reach the server/, {
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  test("L-14 password field: autocomplete, show/hide toggle >= 48 px", async ({
    page,
  }) => {
    await page.goto(`${SPA}/login`);
    await expect(page.getByLabel("Username")).toHaveAttribute(
      "autocomplete",
      "username",
    );
    const pw = page.getByLabel("Password", { exact: true });
    await expect(pw).toHaveAttribute("autocomplete", "current-password");
    await expect(pw).toHaveAttribute("type", "password");
    const toggle = page.getByRole("button", { name: "Show password" });
    const box = await toggle.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(48);
    expect(box!.width).toBeGreaterThanOrEqual(48);
    await toggle.click();
    await expect(pw).toHaveAttribute("type", "text");
    await expect(
      page.getByRole("button", { name: "Hide password" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("no-access user @auth @persona", () => {
  test.use({ persona: "anonymous" });
  test("L-12 user without app privilege sees a permission screen with Sign out only", async ({
    page,
  }) => {
    requirePersonas();
    const { user, pass } = credentials("noaccess");
    await page.goto(`${SPA}/login`);
    await page.getByLabel("Username").fill(user);
    await page.getByLabel("Password", { exact: true }).fill(pass);
    await page.getByRole("button", { name: "Sign in" }).click();
    // Spec L-12: a permission-denied screen + Sign out only. Known gap: no such screen exists (BUG-0003).
    await expect(
      page.getByText(/don't have access to this app|no access to the app/i),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Main navigation" }),
    ).toHaveCount(0);
  });
});

test.describe("sign out @auth", () => {
  test("L-11 sign out from the menu: confirm sheet, then back to sign in; no previous data visible", async ({
    app,
    page,
  }) => {
    await app.goto("/today");
    const menu = await app.openMenu();
    await expect(menu).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    const sheet = page
      .getByRole("dialog")
      .filter({ hasText: "Sign out of AgenticMRS on this phone?" });
    await expect(sheet).toBeVisible();
    await expect(
      sheet.getByRole("button", { name: "Stay signed in" }),
    ).toBeVisible();
    await sheet.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/login/, { timeout: 30_000 });
    // No recent patients or cached chart visible after sign-out.
    await expect(page.getByText("Recent patients")).toHaveCount(0);
  });
});
