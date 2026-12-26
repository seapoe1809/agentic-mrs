/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Shared fixtures for the TASK-0017 phone suite. Every bare import of the suite lives here (tests/a11y and
 * tests/visual import this file relatively, so node_modules resolve from tests/e2e).
 *
 * - `persona`: who is signed in. 'admin' = the built-in dev admin; any key of personas/personas.json = a seeded
 *   test user (`make seed-personas`). Password: env AGENTICMRS_DEV_PERSONA_PASSWORD or the untracked .personas.local.
 * - `app`: page helpers: goto, counted taps (tap budgets), chart-write recorder (no write before confirm),
 *   console capture (PHI-1).
 * - `api`: admin REST for test data lookups and cleanup (never used to assert what a persona may do).
 */
import { test as base, expect, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page, type Request, request as pwRequest } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import * as fs from 'fs';
import * as path from 'path';

export { expect, AxeBuilder };
export type { Page, Locator, BrowserContext, APIRequestContext };

export const BASE = (process.env.AGENTICMRS_URL ?? 'http://localhost/openmrs').replace(/\/$/, '');
export const SPA = `${BASE}/spa/agenticmrs`;
export const REST = `${BASE}/ws/rest/v1`;
export const FHIR = `${BASE}/ws/fhir2/R4`;
/** Reference-distro Outpatient Clinic (same default as docker/seed/seed_workflow.py SEED_LOCATION). */
export const LOCATION = process.env.SEED_LOCATION ?? '44c3efb0-2583-4c80-a79e-1f756a03c0a1';
export const ARTIFACTS = path.join(__dirname, 'artifacts');
/** Run folder of the maintained specs (persona-*, perf-cls, sheets-nav, load-order, retries-*, signin-again, writes,
 * uploads): artifacts/$E2E_RUN, default `latest`. Set E2E_RUN=ut-verify27 (etc.) to keep a round's evidence apart. */
export const RUN_OUT = path.join(ARTIFACTS, process.env.E2E_RUN || 'latest');

// SEC[P2|SECRETS|SEC-0185]: dev default admin credentials for test data lookups/cleanup (dev server only); CI must inject them from a secret store
const ADMIN_USER = process.env.AGENTICMRS_USER ?? 'admin';
const ADMIN_PASS = process.env.AGENTICMRS_PASSWORD ?? 'Admin123';

export interface PersonaDef {
  key: string;
  label: string;
  username: string;
  roles: Array<string>;
  provider: boolean;
  roleFit: 'exact' | 'closest';
  gap?: string;
}

export const PERSONAS: Array<PersonaDef> = JSON.parse(fs.readFileSync(path.join(__dirname, 'personas', 'personas.json'), 'utf8')).personas;

export function personaPassword(): string {
  // SEC[P3|SECRETS|SEC-0186]: test reads the dev persona password from env or an untracked local file (plain text, dev box only)
  const env = process.env.AGENTICMRS_DEV_PERSONA_PASSWORD;
  if (env) {
    return env;
  }
  const local = path.join(__dirname, '.personas.local');
  if (fs.existsSync(local)) {
    return JSON.parse(fs.readFileSync(local, 'utf8')).password;
  }
  throw new Error('No persona password: run `make seed-personas` (writes tests/e2e/.personas.local) or set AGENTICMRS_DEV_PERSONA_PASSWORD');
}

export function credentials(persona: string): { user: string; pass: string } {
  if (persona === 'admin') {
    return { user: ADMIN_USER, pass: ADMIN_PASS };
  }
  const p = PERSONAS.find((x) => x.key === persona);
  if (!p) {
    throw new Error(`unknown persona ${persona}`);
  }
  return { user: p.username, pass: personaPassword() };
}

const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

/** Signs the browser context in as `persona` through the O3 session API (same cookie the phone login sets). */
export async function signIn(context: BrowserContext, persona: string, location: string | null = LOCATION) {
  const { user, pass } = credentials(persona);
  const r = await context.request.get(`${REST}/session`, { headers: { Authorization: basic(user, pass) } });
  expect(r.ok(), `session for ${persona}`).toBeTruthy();
  const body = await r.json();
  expect(body.authenticated, `${persona} authenticated`).toBe(true);
  if (location) {
    await context.request.post(`${REST}/session`, { data: { sessionLocation: location } });
  }
  return body;
}

/**
 * True for requests that change server data. POST /appointments/search and POST /session are reads/session only;
 * POST /conceptreferences is the O3 form engine's concept lookup (a read, TASK-0026 P6).
 */
export function isChartWrite(req: Request): boolean {
  const m = req.method();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) {
    return false;
  }
  const u = req.url();
  if (!u.includes('/ws/')) {
    return false;
  }
  return !/\/appointments\/search|\/ws\/rest\/v1\/session(\?|$)|\/ws\/rest\/v1\/conceptreferences(\?|$)/.test(u);
}

export interface WriteRecord {
  method: string;
  url: string;
  at: number;
}

export class App {
  taps = 0;
  writes: Array<WriteRecord> = [];
  console: Array<string> = [];
  pageErrors: Array<string> = [];
  constructor(public page: Page) {
    page.on('request', (r) => {
      if (isChartWrite(r)) {
        this.writes.push({ method: r.method(), url: r.url().replace(BASE, ''), at: Date.now() });
      }
    });
    page.on('console', (m) => this.console.push(`${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => this.pageErrors.push(e.message));
  }

  async goto(p: string) {
    await this.page.goto(`${SPA}${p.startsWith('/') ? p : `/${p}`}`);
    await this.settle();
  }

  /** Waits for the shell and for skeletons to go (best effort; screens keep polling). */
  async settle(ms = 20_000) {
    await this.page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: ms });
    await this.page
      .waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: ms })
      .catch(() => undefined);
  }

  /** A counted tap (tap budgets, docs/journeys/tap-budgets.md). Typing is never counted. */
  async tap(l: Locator) {
    this.taps += 1;
    await l.click();
  }

  resetTaps() {
    this.taps = 0;
  }

  writesTo(re: RegExp) {
    return this.writes.filter((w) => re.test(w.url));
  }

  mainNav() {
    return this.page.getByRole('navigation', { name: 'Main navigation' });
  }

  patientNav() {
    return this.page.getByRole('navigation', { name: 'Patient navigation' });
  }

  async openMenu() {
    await this.tap(this.page.getByTestId('menu-button'));
    return this.page.getByRole('navigation', { name: 'Menu' });
  }

  async openAssistant(from: 'main' | 'patient' = 'main') {
    const nav = from === 'main' ? this.mainNav() : this.patientNav();
    await this.tap(nav.getByRole('button', { name: 'Assistant' }));
    await expect(this.page.getByRole('textbox', { name: 'Ask the assistant' })).toBeVisible();
  }

  /** Sends one assistant message; retries once when the gateway restarts (TASK-0018 work in parallel). */
  async ask(text: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = await this.page.getByRole('log', { name: 'Conversation' }).locator(':scope > div').count();
      await this.page.getByRole('textbox', { name: 'Ask the assistant' }).fill(text);
      await this.tap(this.page.getByRole('button', { name: 'Send', exact: true }));
      await this.page.getByRole('status', { name: 'Thinking…' }).waitFor({ state: 'detached', timeout: 60_000 });
      const failed = await this.page.getByText("The assistant service isn't answering.").isVisible().catch(() => false);
      const after = await this.page.getByRole('log', { name: 'Conversation' }).locator(':scope > div').count();
      if (!failed && after > before + 1) {
        return;
      }
      if (attempt === 0) {
        await this.page.waitForTimeout(5_000);
      }
    }
  }

  async shot(name: string) {
    const file = path.join(ARTIFACTS, 'screens', `${name}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await this.page.screenshot({ path: file, fullPage: false });
    return path.relative(path.join(__dirname, '..', '..'), file);
  }
}

export async function adminApi(): Promise<APIRequestContext> {
  return pwRequest.newContext({ extraHTTPHeaders: { Authorization: basic(ADMIN_USER, ADMIN_PASS), Accept: 'application/json' } });
}

type Fixtures = {
  persona: string;
  sessionLocation: string | null;
  theme: 'light' | 'dark';
  app: App;
  api: APIRequestContext;
  cleanup: Array<() => Promise<unknown>>;
};

export const test = base.extend<Fixtures>({
  persona: ['admin', { option: true }],
  sessionLocation: [LOCATION, { option: true }],
  theme: async ({}, use, testInfo) => {
    await use(((testInfo.project.metadata as { theme?: string })?.theme as 'light' | 'dark') ?? 'light');
  },
  context: async ({ context, persona, sessionLocation, theme }, use) => {
    await context.addInitScript((th) => {
      try {
        window.localStorage.setItem('agenticmrs.theme', th);
      } catch {
        /* storage off */
      }
    }, theme);
    if (persona !== 'anonymous') {
      await signIn(context, persona, sessionLocation);
    }
    await use(context);
  },
  app: async ({ page }, use) => {
    await use(new App(page));
  },
  api: async ({}, use) => {
    const ctx = await adminApi();
    await use(ctx);
    await ctx.dispose();
  },
  cleanup: async ({}, use) => {
    const list: Array<() => Promise<unknown>> = [];
    await use(list);
    for (const fn of list.reverse()) {
      await fn().catch(() => undefined);
    }
  },
});

/** Personas needing the seeded users skip with a clear reason when the password isn't available. */
export function requirePersonas() {
  let ok = true;
  try {
    personaPassword();
  } catch {
    ok = false;
  }
  test.skip(!ok, 'persona users not seeded: run `make seed-personas` (TASK-0017)');
}

/** Results the persona spec writes for the report (tests/e2e/artifacts/persona-results.json). */
export function recordPersonaResult(row: Record<string, unknown>) {
  const file = path.join(ARTIFACTS, 'persona-results.jsonl');
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  fs.appendFileSync(file, JSON.stringify(row) + '\n');
}

export type { Browser };
