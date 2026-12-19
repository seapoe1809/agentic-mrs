/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// ui-tester VERIFY26 (bundle ed2b9ecfefe4, v6 roles): copy of the VERIFY25 file, prefix Zzwa, output artifacts/ut-verify26.
// Adds: V26_VP / V26_THEME (writes, routes, didntload), program.complete on a REST enrolment with a time (BUG-0221),
// family.link by search when Add as a person is not offered (BUG-0223), nurse / pharmacist order-entry scan + order
// routes (BUG-0225), Today bill / critical requests counted (BUG-0227).
/**
 * ui-tester VERIFY25 (bundle 13cb720079a1, narrow v5 roles, TASK-0064 runbook step 9): every `show: 1` write button
 * WORKS when used, per persona login (username = persona id).
 *  @writes  signs in AS each login (real browser, writes allowed), on fresh generated patients ("Ivo Zzwa<b36><n>8",
 *           admin REST: one with an open visit + a drug order + 2 lab orders, one without a visit), and for every write
 *           switch with show = 1 in knowledgebase/ui/<persona>.json taps the real button and saves. Verdict per button:
 *             WORKS    success copy seen, no refused write (403 / 4xx / 5xx), no error alert;
 *             REFUSED  a write came back 403 or wrapped "Privileges required" (the mismatch this run looks for);
 *             FAILED   an error alert / non-privilege 4xx-5xx;
 *             HIDDEN   the entry button is not on screen (show = 1 but hidden: a matrix mismatch);
 *             STEP     the test could not drive the screen (inconclusive, look at the shot).
 *           Midlevel: every text seen during order sign + note save is scanned for a supervisor / cosign step.
 *  @routes  gated routes a persona must not open show "Not available for your role." (no crash, no page error).
 * Everything created is voided / deleted at the end (admin REST) and a search for the prefix must come back empty.
 * Env: V25_LOGINS=login-doctor,... (default all 7), V25_ONLY=id,id (only these buttons).
 * Run: npx playwright test specs/ui-tester-verify25-writes.spec.ts --project=phone-390x844-light --output artifacts/ut-verify26/pw-writes
 * Results: tests/e2e/artifacts/ut-verify26/results/writes.jsonl, routes.jsonl, cleanup.jsonl, screens/writes-*.png.
 */
import * as fs from 'fs';
import * as path from 'path';
import { request as pwRequest } from '@playwright/test';
import { BASE, FHIR, LOCATION, REST, SPA, expect, test, type APIRequestContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';
import { LOGINS, append, newCtx, personaFile, shot } from './ui-tester-verify26-lib';

const PREFIX = 'Zzwa';
// admin REST that also accepts the :8443 dev certificate (fixtures.adminApi does not)
// SEC[P2|SECRETS|SEC-0185]: dev default admin credentials for test data setup/cleanup (dev server only, same as fixtures.ts); CI must inject them from a secret store
const adminApi = () =>
  pwRequest.newContext({ ignoreHTTPSErrors: true, extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from(`${process.env.AGENTICMRS_USER ?? 'admin'}:${process.env.AGENTICMRS_PASSWORD ?? 'Admin123'}`).toString('base64'), Accept: 'application/json' } });
const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HB = '21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const CIEL = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`;
const ALBENDAZOLE = { drug: '37302e59-9824-4ec3-a8f7-6b491a5ee183', concept: '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ERR =
  /^(Not (saved|signed|uploaded|admitted|recorded\. Try|linked|booked|started\. Try|stopped|dispensed|paused|closed|deleted|added|updated|enrolled|changed|discharged|transferred|checked in)\b|.*\b(wasn't (added|moved|booked|saved)|didn't (save|update|work)|not linked yet|not (saved|uploaded|admitted)\. Try)\b|You don't have access|Not available for your role|Something went wrong|Couldn't |Could not |Privileges required)/i;
const SUPERVISOR = /supervis|co-?sign|countersign|needs (a )?(doctor|review)|sign-?off by/i;

const ONLY_LOGINS = (process.env.V25_LOGINS ?? '').split(',').filter(Boolean);
const RUN_LOGINS = ONLY_LOGINS.length ? LOGINS.filter((l) => ONLY_LOGINS.includes(l.key)) : LOGINS;
const ONLY = (process.env.V25_ONLY ?? '').split(',').filter(Boolean);
const VP26 = (process.env.V26_VP ?? '390x844').split('x').map(Number);
const THEME26 = (process.env.V26_THEME ?? 'light') as 'light' | 'dark';
const CFG26 = `${VP26[0]}x${VP26[1]}-${THEME26}`;
const RUN = `${new Date().toISOString().slice(0, 19)} ${CFG26}`;

async function j(api: APIRequestContext, u: string) {
  const r = await api.get(u);
  try {
    return JSON.parse(await r.text());
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------- data (admin REST)
interface Pt {
  uuid: string;
  name: string;
  family: string;
  visit?: string;
  orders: Record<string, string>;
}
let seq = 0;
const toClean = new Set<string>();
async function providerOf(api: APIRequestContext) {
  const s = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
  return (await j(api, `${REST}/provider?user=${s.user.uuid}&v=custom:(uuid)`)).results[0].uuid as string;
}
async function restPatient(api: APIRequestContext, o: { visit?: boolean; orders?: boolean } = {}): Promise<Pt> {
  const family = `${PREFIX}${Date.now().toString(36)}${seq++ % 10}8`;
  const name = `Ivo ${family}`;
  assertSynthetic({ name });
  const oid = (await (await api.post(`${REST}/idgen/identifiersource/${IDGEN_SOURCE}/identifier`, { data: {} })).json()).identifier;
  const pr = await api.post(`${REST}/patient`, {
    data: {
      person: { names: [{ givenName: 'Ivo', familyName: family }], gender: 'M', birthdate: '1981-05-04' },
      identifiers: [{ identifier: oid, identifierType: OPENMRS_ID, location: LOCATION, preferred: true }],
    },
  });
  expect(pr.ok(), `patient ${pr.status()}`).toBeTruthy();
  const uuid = (await pr.json()).uuid as string;
  toClean.add(uuid);
  const res: Pt = { uuid, name, family, orders: {} };
  if (o.visit) {
    const v = await api.post(`${REST}/visit`, { data: { patient: uuid, visitType: FACILITY_VISIT, location: LOCATION, startDatetime: new Date(Date.now() - 180_000).toISOString().replace('Z', '+0000') } });
    expect(v.ok(), `visit ${v.status()}`).toBeTruthy();
    res.visit = (await v.json()).uuid;
  }
  if (o.orders) {
    const provider = await providerOf(api);
    const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
    const e = await api.post(`${REST}/encounter`, {
      data: {
        patient: uuid, encounterType: ORDER_ET, location: LOCATION, visit: res.visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        orders: [
          { type: 'testorder', patient: uuid, concept: WBC, careSetting: OUTPATIENT, orderer: provider, urgency: 'ROUTINE' },
          { type: 'testorder', patient: uuid, concept: HB, careSetting: OUTPATIENT, orderer: provider, urgency: 'ROUTINE' },
          {
            type: 'drugorder', patient: uuid, careSetting: OUTPATIENT, orderer: provider, ...ALBENDAZOLE, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553),
            route: CIEL(160240), frequency: freq, duration: 30, durationUnits: CIEL(1072), quantity: 30, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false, dosingInstructions: 'Synthetic VERIFY25 order',
          },
        ],
      },
    });
    expect(e.ok(), `order encounter ${e.status()} ${(await e.text()).slice(0, 200)}`).toBeTruthy();
    const placed = (await j(api, `${REST}/encounter/${(await e.json()).uuid}?v=custom:(orders:(uuid,concept:(uuid)))`)).orders;
    for (const x of placed) res.orders[x.concept.uuid === WBC ? 'wbc' : x.concept.uuid === HB ? 'hb' : 'drug'] = x.uuid;
  }
  return res;
}
async function queuesHere(api: APIRequestContext) {
  return ((await j(api, `${REST}/queue?location=${LOCATION}&v=custom:(uuid,display,retired,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`)).results ?? []).filter(
    (q: any) => !q.retired && q.allowedStatuses.some((s: any) => /waiting/i.test(s.display)),
  );
}
async function putInQueue(api: APIRequestContext, p: Pt) {
  const q = (await queuesHere(api))[0];
  const r = await api.post(`${REST}/visit-queue-entry`, {
    data: {
      visit: { uuid: p.visit },
      queueEntry: { status: { uuid: q.allowedStatuses.find((s: any) => /waiting/i.test(s.display)).uuid }, priority: { uuid: q.allowedPriorities[0].uuid }, queue: { uuid: q.uuid }, patient: { uuid: p.uuid }, startedAt: new Date(Date.now() - 60_000).toISOString() },
    },
  });
  return { status: r.status(), queue: q.display as string };
}
const openEntries = async (api: APIRequestContext, p: string) =>
  ((await j(api, `${REST}/queue-entry?isEnded=false&patient=${p}&v=custom:(uuid,voided,status:(display),queue:(display))`)).results ?? []).filter((e: any) => !e.voided);

/** Voids / deletes everything on a Zzwa patient (or person), then the patient. Refuses any other name. */
async function voidPatient(api: APIRequestContext, uuid: string): Promise<Array<string>> {
  const done: Array<string> = [];
  const p = await j(api, `${REST}/person/${uuid}?v=custom:(display)`);
  const disp: string = p?.display ?? '';
  if (!/\d/.test(disp) || !disp.includes(PREFIX)) return [`refused: "${disp}" is not a ${PREFIX} test person`];
  for (const e of (await j(api, `${REST}/queue-entry?isEnded=false&patient=${uuid}&v=custom:(uuid)`)).results ?? []) {
    done.push(`end queue ${(await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } })).status()}`);
  }
  for (const e of (await j(api, `${REST}/queue-entry?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    if (!e.voided) done.push(`void queue ${(await api.delete(`${REST}/queue-entry/${e.uuid}`)).status()}`);
  }
  const appts = await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: uuid, startDate: new Date(Date.now() - 2 * 86400_000).toISOString() } })).json().catch(() => []);
  for (const a of Array.isArray(appts) ? appts : []) {
    if (a.status !== 'Cancelled') done.push(`cancel appt ${(await api.post(`${REST}/appointments/${a.uuid}/status-change`, { data: { toStatus: 'Cancelled', onDate: new Date().toISOString() } })).status()}`);
  }
  for (const a of (await j(api, `${REST}/attachment?patient=${uuid}&includeEncounterless=true&v=custom:(uuid)`)).results ?? []) {
    // purge = obs + its stored file (ComplexObsHandler.purgeComplexData); void if purge is refused
    const pr = await api.delete(`${REST}/attachment/${a.uuid}?purge=true`);
    done.push(`purge attachment ${pr.status()}`);
    if (!pr.ok()) done.push(`delete attachment ${(await api.delete(`${REST}/attachment/${a.uuid}`)).status()}`);
  }
  for (const r of (await j(api, `${REST}/relationship?person=${uuid}&v=custom:(uuid,personA:(uuid,display),personB:(uuid,display))`)).results ?? []) {
    done.push(`void relationship ${(await api.delete(`${REST}/relationship/${r.uuid}`)).status()}`);
    for (const side of [r.personA, r.personB]) {
      if (side?.uuid !== uuid && new RegExp(PREFIX).test(side?.display ?? '') && !(await api.get(`${REST}/patient/${side.uuid}?v=custom:(uuid)`)).ok()) {
        done.push(`void person ${(await api.delete(`${REST}/person/${side.uuid}`)).status()}`);
      }
    }
  }
  for (const a of (await j(api, `${REST}/patient/${uuid}/allergy?v=custom:(uuid)`)).results ?? []) done.push(`void allergy ${(await api.delete(`${REST}/patient/${uuid}/allergy/${a.uuid}`)).status()}`);
  for (const c of (await j(api, `${REST}/condition?patientUuid=${uuid}&includeInactive=true&v=custom:(uuid,voided)`)).results ?? []) {
    if (!c.voided) done.push(`void condition ${(await api.delete(`${REST}/condition/${c.uuid}`)).status()}`);
  }
  for (const pp of (await j(api, `${REST}/programenrollment?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    if (!pp.voided) done.push(`void enrolment ${(await api.delete(`${REST}/programenrollment/${pp.uuid}`)).status()}`);
  }
  for (const e of (await j(api, `${FHIR}/Immunization?patient=${uuid}&_count=50`)).entry ?? []) done.push(`delete immunization ${(await api.delete(`${FHIR}/Immunization/${e.resource.id}`)).status()}`);
  for (const o of (await j(api, `${REST}/order?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    for (const md of (await j(api, `${FHIR}/MedicationDispense?prescription=${o.uuid}`)).entry ?? []) done.push(`delete dispense ${(await api.delete(`${FHIR}/MedicationDispense/${md.resource.id}`)).status()}`);
  }
  for (const o of (await j(api, `${REST}/obs?patient=${uuid}&v=custom:(uuid,voided)&limit=100`)).results ?? []) {
    if (!o.voided) done.push(`void obs ${(await api.delete(`${REST}/obs/${o.uuid}`)).status()}`);
  }
  for (const o of (await j(api, `${REST}/order?patient=${uuid}&v=custom:(uuid,voided)`)).results ?? []) {
    if (!o.voided) done.push(`void order ${(await api.delete(`${REST}/order/${o.uuid}`)).status()}`);
  }
  const visits = (await j(api, `${REST}/visit?patient=${uuid}&includeInactive=true&v=custom:(uuid,stopDatetime,encounters:(uuid))`)).results ?? [];
  for (const v of visits) {
    for (const e of v.encounters ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
    if (!v.stopDatetime) done.push(`end visit ${(await api.post(`${REST}/visit/${v.uuid}`, { data: { stopDatetime: new Date().toISOString().replace('Z', '+0000') } })).status()}`);
    done.push(`void visit ${(await api.delete(`${REST}/visit/${v.uuid}`)).status()}`);
  }
  for (const e of (await j(api, `${REST}/encounter?patient=${uuid}&v=custom:(uuid)`)).results ?? []) done.push(`void encounter ${(await api.delete(`${REST}/encounter/${e.uuid}`)).status()}`);
  const isPt = (await api.get(`${REST}/patient/${uuid}?v=custom:(uuid)`)).ok();
  done.push(isPt ? `void patient ${(await api.delete(`${REST}/patient/${uuid}`)).status()}` : `void person ${(await api.delete(`${REST}/person/${uuid}`)).status()}`);
  const tally: Record<string, number> = {};
  done.forEach((d) => (tally[d] = (tally[d] ?? 0) + 1));
  return Object.entries(tally).map(([k, n]) => `${k} x${n}`);
}
async function sweep(api: APIRequestContext, tag: string) {
  for (const u of toClean) {
    append('cleanup.jsonl', { run: RUN, tag, patient: u, done: await voidPatient(api, u) });
    toClean.delete(u);
  }
  // persons / patients the phone made (register, family link): every Zzwa left
  for (const x of (await j(api, `${REST}/person?q=${PREFIX}&v=custom:(uuid,display,voided)&limit=100`)).results ?? []) {
    if (!x.voided) append('cleanup.jsonl', { run: RUN, tag, sweep: x.display, done: await voidPatient(api, x.uuid) });
  }
  const left = ((await j(api, `${REST}/person?q=${PREFIX}&v=custom:(uuid,display,voided)&limit=100`)).results ?? []).filter((x: any) => !x.voided);
  append('cleanup.jsonl', { run: RUN, tag, leftAfterSweep: left.map((x: any) => x.display) });
  return left.length;
}

// ---------------------------------------------------------------- phone helpers
async function watchTexts(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__amrsTexts = [] as Array<string>;
    const add = (n: Node | null) => {
      const t = (n as HTMLElement | null)?.textContent ?? n?.nodeValue ?? '';
      if (t && t.trim() && t.length < 600) w.__amrsTexts.push(t.trim());
    };
    const start = () =>
      new MutationObserver((ms) => {
        for (const m of ms) {
          if (m.type === 'characterData') add(m.target);
          m.addedNodes.forEach((n) => add(n));
        }
      }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    if (document.documentElement) start();
    else document.addEventListener('DOMContentLoaded', start);
  });
}
async function textsSince(page: Page, from: number): Promise<Array<string>> {
  const all: Array<string> = await page.evaluate(() => (window as any).__amrsTexts ?? []).catch(() => []);
  return all.slice(from);
}
const textMark = async (page: Page) => (await page.evaluate(() => ((window as any).__amrsTexts ?? []).length).catch(() => 0)) as number;

async function go(page: Page, p: string) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"], [aria-busy="true"]'), undefined, { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
}

/** Clicks the first visible control (page or scope) whose accessible-ish name matches. */
async function tapNamed(page: Page, re: RegExp, scopeSel?: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ok = await page.evaluate(
      ([src, flags, scope]) => {
        const rx = new RegExp(src, flags);
        document.querySelectorAll('[data-v25]').forEach((e) => e.removeAttribute('data-v25'));
        const roots: Array<Element> = scope ? Array.from(document.querySelectorAll(scope)).slice(-1) : [document.body];
        for (const root of roots) {
          const els = Array.from(root.querySelectorAll('button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="link"], [role="radio"], [role="switch"], [role="checkbox"], label, summary'));
          for (const el of els) {
            const h = el as HTMLElement;
            const r = h.getBoundingClientRect();
            if (!r.width || !r.height || h.closest('[aria-hidden="true"], [inert]')) continue;
            const name = (h.getAttribute('aria-label') || h.innerText || '').replace(/\s+/g, ' ').trim();
            if (rx.test(name)) {
              h.setAttribute('data-v25', '1');
              return true;
            }
          }
        }
        return false;
      },
      [re.source, re.flags, scopeSel ?? ''] as const,
    );
    if (ok) {
      const l = page.locator('[data-v25="1"]').first();
      await l.scrollIntoViewIfNeeded().catch(() => undefined);
      await l.click({ timeout: 8000 });
      await page.waitForTimeout(900);
      return true;
    }
    await page.waitForTimeout(1500);
    for (let k = 0; k < 6; k++) {
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(350);
    }
    await page.waitForTimeout(1200);
  }
  return false;
}
const DIALOG = '[role="dialog"]';
const dlg = (page: Page) => page.getByRole('dialog').last();
/** Every radiogroup in the last dialog with nothing checked: pick its first option. */
async function pickDefaults(page: Page) {
  const d = dlg(page);
  const groups = d.getByRole('radiogroup');
  const n = await groups.count();
  for (let i = 0; i < n; i++) {
    const g = groups.nth(i);
    if (!(await g.isVisible().catch(() => false))) continue;
    if (await g.getByRole('radio', { checked: true }).count()) continue;
    await g.getByRole('radio').first().click({ timeout: 4000 }).catch(() => undefined);
    await page.waitForTimeout(300);
  }
}
async function controlNames(page: Page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('button, a[href], [role="button"], [role="radio"], [role="tab"]'))
      .filter((e) => (e as HTMLElement).getBoundingClientRect().height > 0)
      .map((e) => (e.getAttribute('aria-label') || (e as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 80),
  );
}

class StepError extends Error {}
const need = (ok: boolean, what: string) => {
  if (!ok) throw new StepError(what);
};

interface Ctx {
  page: Page;
  api: APIRequestContext;
  P: Pt;
  Q: Pt;
  login: string;
  state: Record<string, any>;
}
interface Flow {
  id: string;
  /** VERIFY26: switch that decides whether the flow runs (default = id). */
  gate?: string;
  /** Entry button: if it is not on screen after `open`, verdict HIDDEN. */
  run: (c: Ctx) => Promise<{ ok: RegExp; note?: string; server?: () => Promise<unknown> }>;
}

const SUMMARY = (c: Ctx, p = c.P) => go(c.page, `/patient/${p.uuid}/summary`);
const entry = async (c: Ctx, re: RegExp) => {
  if (!(await tapNamed(c.page, re))) throw new HiddenError(re.source);
};
class HiddenError extends Error {}

const FLOWS: Array<Flow> = [
  {
    id: 'visit.start',
    run: async (c) => {
      await SUMMARY(c, c.Q);
      await entry(c, /^Start visit$/);
      need(await tapNamed(c.page, /^Start visit$/, DIALOG), 'Start visit in sheet');
      return { ok: /Visit started|Finish visit/, server: async () => (await j(c.api, `${REST}/visit?patient=${c.Q.uuid}&includeInactive=false&v=custom:(uuid)`)).results?.length };
    },
  },
  {
    id: 'queue.add',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^Add to queue$/);
      await c.page.waitForTimeout(2000);
      need(await tapNamed(c.page, /^Add to queue$/, DIALOG), 'Add to queue in sheet');
      return { ok: /(added to|is in|in the) .*queue|Added to/i, server: async () => (await openEntries(c.api, c.P.uuid)).map((e: any) => `${e.queue.display}:${e.status.display}`) };
    },
  },
  {
    id: 'queue.callIn',
    run: async (c) => {
      let open = await openEntries(c.api, c.P.uuid);
      if (!open.length) {
        c.state.queuedBy = 'admin';
        await putInQueue(c.api, c.P);
        open = await openEntries(c.api, c.P.uuid);
      }
      await go(c.page, '/queue');
      await tapNamed(c.page, new RegExp(`^${open[0].queue.display}`));
      await entry(c, new RegExp(`^Call in ${c.P.name}`));
      return { ok: /called in|Called|is with you|In service|Now seeing/i, server: async () => (await openEntries(c.api, c.P.uuid)).map((e: any) => `${e.queue.display}:${e.status.display}`) };
    },
  },
  {
    id: 'queue.done',
    run: async (c) => {
      const open = await openEntries(c.api, c.P.uuid);
      if (!open.length) await putInQueue(c.api, c.P);
      await go(c.page, '/queue');
      await tapNamed(c.page, new RegExp(`^${(await openEntries(c.api, c.P.uuid))[0]?.queue.display ?? 'zzz'}`));
      await entry(c, new RegExp(`^Done with ${c.P.name}`));
      await tapNamed(c.page, /^(Done|Remove|Take out|Yes|Confirm)/, DIALOG);
      return { ok: /out of the queue|removed|Done\b|left the queue|taken out/i, server: async () => (await openEntries(c.api, c.P.uuid)).length };
    },
  },
  {
    id: 'vitals.save',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/vitals`);
      const save = c.page.getByRole('button', { name: 'Save vitals' });
      if (!(await save.isVisible().catch(() => false))) throw new HiddenError('Save vitals');
      await c.page.getByLabel(/^Systolic/).fill('121');
      await c.page.getByLabel(/^Diastolic/).fill('79');
      await c.page.getByLabel(/^Pulse/).fill('71');
      await save.click();
      return { ok: /Vitals saved/i, server: async () => (await j(c.api, `${REST}/obs?patient=${c.P.uuid}&v=custom:(uuid)&limit=20`)).results?.length };
    },
  },
  {
    id: 'allergy.add',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/allergies`);
      await entry(c, /^Add allergy$/);
      const sheet = c.page.getByRole('dialog', { name: 'Add allergy' });
      const allergen = `Zzwa peanut ${Date.now().toString(36)}`;
      c.state.allergen = allergen;
      await sheet.getByRole('searchbox', { name: 'Search allergens' }).or(sheet.getByLabel('Search allergens')).first().fill(allergen);
      await sheet.getByRole('button', { name: `Use "${allergen}" as written` }).click();
      const cat = sheet.getByRole('radiogroup', { name: 'Category' });
      if (await cat.count()) await cat.getByRole('radio', { name: 'Food' }).click();
      await sheet.getByRole('radio', { name: 'Mild' }).click();
      await sheet.getByRole('button', { name: 'Save', exact: true }).click();
      return { ok: /Allergy (saved|added|recorded)|saved/i, server: async () => (await j(c.api, `${REST}/patient/${c.P.uuid}/allergy?v=custom:(uuid,severity:(display))`)).results?.map((a: any) => a.severity?.display) };
    },
  },
  {
    id: 'allergy.edit',
    run: async (c) => {
      if (!c.state.allergen) {
        // persona may edit but not add: admin records one
        c.state.allergen = `Zzwa dust ${Date.now().toString(36)}`;
        await c.api.post(`${REST}/patient/${c.P.uuid}/allergy`, { data: { allergen: { allergenType: 'ENVIRONMENT', nonCodedAllergen: c.state.allergen, codedAllergen: { uuid: CIEL(5622) } }, severity: { uuid: CIEL(1498) }, reactions: [] } });
      }
      await go(c.page, `/patient/${c.P.uuid}/allergies`);
      need(await tapNamed(c.page, new RegExp(`^Open ${c.state.allergen}`, 'i')) || (await tapNamed(c.page, /^Open /)), 'Open allergy row');
      await entry(c, /^Edit( allergy)?/);
      await tapNamed(c.page, /^Moderate$/, DIALOG);
      need(await tapNamed(c.page, /^(Save|Save changes)$/, DIALOG), 'Save in edit sheet');
      return { ok: /saved|updated|changed/i, server: async () => (await j(c.api, `${REST}/patient/${c.P.uuid}/allergy?v=custom:(uuid,severity:(display))`)).results?.map((a: any) => a.severity?.display) };
    },
  },
  {
    id: 'allergy.delete',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/allergies`);
      need(await tapNamed(c.page, new RegExp(`^Open ${c.state.allergen ?? 'zzz'}`, 'i')) || (await tapNamed(c.page, /^Open /)), 'Open allergy row');
      await entry(c, /^Delete( allergy)?/);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^(Delete( allergy)?|Yes, delete|Confirm)/, DIALOG), 'confirm delete');
      return { ok: /deleted|removed/i, server: async () => (await j(c.api, `${REST}/patient/${c.P.uuid}/allergy?v=custom:(uuid)`)).results?.length };
    },
  },
  {
    id: 'diagnosis.add',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/problems`);
      await entry(c, /^Add diagnoses$/);
      const d = c.page.getByRole('dialog', { name: 'Add diagnoses' });
      const d1 = d.getByRole('group', { name: 'Diagnosis 1' });
      await d1.getByRole('searchbox', { name: 'Search diagnoses' }).fill('diabetes mellitus, type 2');
      await d1.getByRole('radio', { name: 'Diabetes mellitus, type 2', exact: true }).click();
      await d.getByRole('button', { name: /^Save/ }).click();
      return { ok: /saved|added/i, server: async () => (await j(c.api, `${REST}/condition?patientUuid=${c.P.uuid}&v=custom:(uuid,clinicalStatus)`)).results?.map((x: any) => x.clinicalStatus) };
    },
  },
  {
    id: 'condition.edit',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/problems`);
      // the condition sheet is the edit form (Active / Inactive, onset date, Save changes)
      need(await tapNamed(c.page, /^Open Diabetes mellitus, type 2$/), 'Open condition');
      await entry(c, /^Edit Diabetes mellitus, type 2$/);
      need(await tapNamed(c.page, /^Inactive$/), 'Inactive');
      need(await tapNamed(c.page, /^Save changes$/), 'Save changes');
      return { ok: /resolved|saved|updated/i, server: async () => (await j(c.api, `${REST}/condition?patientUuid=${c.P.uuid}&includeInactive=true&v=custom:(uuid,clinicalStatus)`)).results?.map((x: any) => x.clinicalStatus) };
    },
  },
  {
    id: 'condition.delete',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/problems`);
      await tapNamed(c.page, /^(Resolved|Show resolved|Past)/);
      need(await tapNamed(c.page, /^Open Diabetes mellitus, type 2$/), 'Open condition');
      await entry(c, /^Delete…$/);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^(Delete|Yes, delete|Confirm)/, DIALOG), 'confirm delete');
      return { ok: /deleted|removed/i, server: async () => (await j(c.api, `${REST}/condition?patientUuid=${c.P.uuid}&includeInactive=true&v=custom:(uuid,voided)`)).results?.length };
    },
  },
  {
    id: 'note.save',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/notes/new`);
      const kinds = await controlNames(c.page);
      c.state.noteKinds = kinds.filter((k) => /note|Hand-over|Pharmacy|Nursing|Admin/i.test(k)).slice(0, 8);
      const box = c.page.getByLabel(/^(Assessment|Note|A few words|What happened|Situation)/).first();
      if (!(await box.isVisible().catch(() => false))) {
        const area = c.page.locator('main textarea').first();
        need(await area.isVisible().catch(() => false), 'note text box');
        await area.fill('Zzwa VERIFY25 note text');
      } else {
        await box.fill('Zzwa VERIFY25 note text');
      }
      // fill every visible empty textarea once (some kinds need two parts)
      const areas = c.page.locator('main textarea');
      for (let i = 0; i < Math.min(await areas.count(), 6); i++) {
        const a = areas.nth(i);
        if ((await a.isVisible().catch(() => false)) && !(await a.inputValue().catch(() => 'x'))) await a.fill('Zzwa VERIFY25 part');
      }
      need(await tapNamed(c.page, /^(Save note|Start visit and save|Save)$/), 'Save note');
      return { ok: /Note saved|saved/i, server: async () => (await j(c.api, `${REST}/encounter?patient=${c.P.uuid}&v=custom:(encounterType:(display))`)).results?.map((e: any) => e.encounterType.display) };
    },
  },
  {
    id: 'immunization.add',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^Add immunization$/);
      const d = c.page.getByRole('dialog', { name: 'Add immunization' });
      await d.getByRole('radiogroup', { name: 'Vaccine' }).getByRole('radio').first().click();
      await d.getByLabel('Dose number').fill('1');
      await d.getByRole('button', { name: 'Save', exact: true }).click();
      return { ok: /saved|recorded|added/i, server: async () => ((await j(c.api, `${FHIR}/Immunization?patient=${c.P.uuid}&_count=20`)).entry ?? []).length };
    },
  },
  {
    id: 'order.new',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/orders`);
      await entry(c, /^(New order|Place an order)$/);
      await expect(c.page.getByRole('radio', { name: 'Labs' })).toBeChecked({ timeout: 20_000 });
      await c.page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
      await c.page.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
      need(await tapNamed(c.page, /^Review/), 'Review');
      const sign = c.page.getByRole('button', { name: /^Sign/ }).last();
      c.state.signShown = await sign.isVisible().catch(() => false);
      need(c.state.signShown, 'Sign button on review');
      await sign.click();
      return { ok: /signed|Order(s)? (sent|placed|saved)/i, server: async () => (await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(display,action)`)).results?.map((o: any) => `${o.action}:${o.display}`.slice(0, 40)) };
    },
  },
  {
    id: 'order.sign',
    run: async (c) => {
      // the sign step itself: Renew the drug order from Orders -> Review -> Sign (order.sign entry)
      await go(c.page, `/patient/${c.P.uuid}/orders`);
      await entry(c, /^Renew Albendazole/);
      await tapNamed(c.page, /^Review (order|\d+ orders?)$/);
      const sign = c.page.getByRole('button', { name: /^Sign (order|\d+ orders?)$/ }).last();
      need(await sign.isVisible({ timeout: 10_000 }).catch(() => false), 'Sign on review');
      await sign.click();
      return { ok: /signed|sent|placed/i, server: async () => (await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(display,action)`)).results?.map((o: any) => `${o.action}:${o.display}`.slice(0, 40)) };
    },
  },
  {
    id: 'medicine.add',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/medicines`);
      await entry(c, /^Add medicine$/);
      await c.page.waitForTimeout(1500);
      const meds = c.page.getByRole('radio', { name: 'Meds' });
      if (await meds.isVisible().catch(() => false)) await meds.click();
      await c.page.getByRole('searchbox', { name: 'Search medicines' }).fill('Paracetamol 500');
      await c.page.getByRole('radio', { name: /^Paracetamol 500mg\b/ }).first().click();
      const dose = c.page.getByLabel('Dose', { exact: true });
      if (await dose.isVisible().catch(() => false)) await dose.fill('1');
      await c.page.getByRole('radio', { name: 'Once daily' }).or(c.page.getByRole('button', { name: 'Once daily' })).first().click().catch(() => undefined);
      await c.page.getByRole('radio', { name: '3 days' }).or(c.page.getByRole('button', { name: '3 days' })).first().click().catch(() => undefined);
      const qty = c.page.getByLabel('Quantity to dispense', { exact: true });
      if ((await qty.count()) && !(await qty.first().inputValue().catch(() => ''))) await qty.first().fill('3');
      need(await tapNamed(c.page, /^Review/), 'Review');
      const sign = c.page.getByRole('button', { name: /^Sign/ }).last();
      c.state.medSignShown = await sign.isVisible({ timeout: 8000 }).catch(() => false);
      need(c.state.medSignShown, 'Sign button on review');
      await sign.click();
      return { ok: /signed|sent|placed|saved/i, server: async () => (await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(display,action)`)).results?.map((o: any) => `${o.action}:${o.display}`.slice(0, 40)) };
    },
  },
  {
    id: 'order.stop',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/orders`);
      // the CBC this persona ordered first (keeps the WBC / Hb requests for the lab flows), else a seeded lab order
      if (!(await tapNamed(c.page, /^Stop Complete blood count/i))) await entry(c, /^Stop (Haemoglobin|Hemoglobin|White blood cells)/i);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^Stop/, DIALOG), 'confirm stop');
      return { ok: /stopped|cancelled|discontinued/i, server: async () => (await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(display,action)`)).results?.filter((o: any) => o.action === 'DISCONTINUE').length };
    },
  },
  {
    id: 'medicine.stop',
    run: async (c) => {
      await SUMMARY(c);
      need(await tapNamed(c.page, /^Actions for Albendazole/), 'Actions for Albendazole');
      await entry(c, /^Stop Albendazole/);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^Stop/, DIALOG), 'confirm stop');
      return { ok: /stopped|discontinued/i, server: async () => (await j(c.api, `${REST}/order?patient=${c.P.uuid}&v=custom:(display,action)`)).results?.filter((o: any) => o.action === 'DISCONTINUE').length };
    },
  },
  {
    id: 'referral.save',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/orders/new?kind=referral`);
      if (!(await c.page.getByRole('button', { name: 'Save referral' }).isVisible().catch(() => false))) throw new HiddenError('Save referral');
      const to = c.page.getByLabel(/^(To|Refer to)$/i).first();
      if (await to.isVisible().catch(() => false)) {
        const tag = await to.evaluate((e) => e.tagName).catch(() => 'INPUT');
        if (tag !== 'SELECT') await to.fill('Cardiology');
      }
      await pickDefaults(c.page);
      for (const re of [/^Reason/, /^Why/, /^(Clinical )?question/i]) {
        const f = c.page.getByLabel(re).first();
        if (await f.isVisible().catch(() => false)) await f.fill('Zzwa VERIFY25 referral reason');
      }
      const areas = c.page.locator('main textarea');
      for (let i = 0; i < Math.min(await areas.count(), 4); i++) {
        const a = areas.nth(i);
        if ((await a.isVisible().catch(() => false)) && !(await a.inputValue().catch(() => 'x'))) await a.fill('Zzwa VERIFY25 referral');
      }
      await c.page.getByRole('button', { name: 'Save referral' }).click();
      return { ok: /Referral saved|saved/i, server: async () => (await j(c.api, `${REST}/encounter?patient=${c.P.uuid}&v=custom:(encounterType:(display))`)).results?.map((e: any) => e.encounterType.display) };
    },
  },
  {
    id: 'appointment.book',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/appointments`);
      await entry(c, /^Book appointment$/);
      const d = c.page.getByRole('dialog', { name: 'Book appointment' });
      const services = d.getByRole('radiogroup', { name: 'Service' });
      if (!(await services.getByRole('radio', { checked: true }).count())) await services.getByRole('radio').first().click();
      await d.getByRole('button', { name: 'Tomorrow' }).click();
      await d.getByLabel('Time').fill('10:30');
      await d.getByRole('button', { name: 'Book', exact: true }).click();
      return { ok: /booked|Appointment (saved|made)/i, server: async () => ((await (await c.api.post(`${REST}/appointments/search`, { data: { patientUuid: c.P.uuid, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json().catch(() => [])) as Array<any>).map((a) => a.status) };
    },
  },
  {
    id: 'appointment.checkIn',
    run: async (c) => {
      // admin books one for later today, the persona checks it in from the patient's Appointments
      const svc = (await j(c.api, `${REST}/appointmentService/all/full`))?.[0]?.uuid;
      const start = new Date(Date.now() + 20 * 60_000);
      const r = await c.api.post(`${REST}/appointment`, { data: { patientUuid: c.P.uuid, serviceUuid: svc, startDateTime: start.toISOString(), endDateTime: new Date(start.getTime() + 15 * 60_000).toISOString(), appointmentKind: 'Scheduled', locationUuid: LOCATION } });
      c.state.apptSetup = r.status();
      await go(c.page, `/patient/${c.P.uuid}/appointments`);
      if (!(await tapNamed(c.page, /^Check in/))) throw new HiddenError('Check in');
      await tapNamed(c.page, /^Check in/, DIALOG);
      return { ok: /checked in|Checked in/i, server: async () => ((await (await c.api.post(`${REST}/appointments/search`, { data: { patientUuid: c.P.uuid, startDate: new Date(Date.now() - 86400_000).toISOString() } })).json().catch(() => [])) as Array<any>).map((a) => a.status) };
    },
  },
  {
    id: 'program.enrol',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/programs`);
      await entry(c, /^Enrol in a program$/);
      const d = c.page.getByRole('dialog', { name: 'Enrol in a program' });
      await d.getByRole('radio', { name: 'NCD care (NP-NCD)' }).click().catch(async () => d.getByRole('radio').first().click());
      await pickDefaults(c.page);
      await d.getByRole('button', { name: 'Enrol', exact: true }).click();
      return { ok: /enrolled|Enrolled/i, server: async () => (await j(c.api, `${REST}/programenrollment?patient=${c.P.uuid}&v=custom:(display,dateCompleted)`)).results?.map((x: any) => x.display) };
    },
  },
  {
    id: 'program.changeState',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/programs`);
      await entry(c, /^Change status, /);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^(Save|Change status|Save status)$/, DIALOG), 'Save status');
      return { ok: /status (changed|saved|updated)|saved|changed/i };
    },
  },
  {
    id: 'program.complete',
    run: async (c) => {
      // Change status may already have moved the enrolment to a final state: then admin enrols again
      const active = ((await j(c.api, `${REST}/programenrollment?patient=${c.P.uuid}&v=custom:(uuid,dateCompleted,voided)`)).results ?? []).filter((x: any) => !x.dateCompleted && !x.voided);
      if (!active.length) {
        const prog = ((await j(c.api, `${REST}/program?v=custom:(uuid,display)`)).results ?? []).find((x: any) => /NCD/.test(x.display));
        c.state.programReEnrol = (await c.api.post(`${REST}/programenrollment`, { data: { patient: c.P.uuid, program: prog?.uuid, dateEnrolled: new Date(Date.now() - 60_000).toISOString() } })).status();
      }
      await go(c.page, `/patient/${c.P.uuid}/programs`);
      await entry(c, /^Complete, /);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^(Complete( program)?|Yes, complete|Confirm)$/, DIALOG), 'confirm complete');
      return { ok: /completed|Completed/i, server: async () => (await j(c.api, `${REST}/programenrollment?patient=${c.P.uuid}&v=custom:(display,dateCompleted)`)).results?.map((x: any) => x.dateCompleted) };
    },
  },
  {
    // VERIFY26 BUG-0221: completion on the enrolment day of a REST enrolment that carries a time (VERIFY25 fixture)
    id: 'program.complete.rest',
    gate: 'program.complete',
    run: async (c) => {
      const prog = ((await j(c.api, `${REST}/program?v=custom:(uuid,display)`)).results ?? []).find((x: any) => /NCD/.test(x.display));
      for (const x of ((await j(c.api, `${REST}/programenrollment?patient=${c.P.uuid}&v=custom:(uuid,dateCompleted,voided)`)).results ?? []).filter((x: any) => !x.dateCompleted && !x.voided)) {
        await c.api.delete(`${REST}/programenrollment/${x.uuid}`);
      }
      const r = await c.api.post(`${REST}/programenrollment`, { data: { patient: c.P.uuid, program: prog?.uuid, dateEnrolled: new Date(Date.now() - 60_000).toISOString() } });
      c.state.restEnrol = r.status();
      c.state.restEnrolDate = (await r.json().catch(() => ({})))?.dateEnrolled;
      await go(c.page, `/patient/${c.P.uuid}/programs`);
      await entry(c, /^Complete, /);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^(Complete( program)?|Yes, complete|Confirm)$/, DIALOG), 'confirm complete');
      return { ok: /completed|Completed/i, server: async () => (await j(c.api, `${REST}/programenrollment?patient=${c.P.uuid}&v=custom:(display,dateEnrolled,dateCompleted,voided)`)).results?.filter((x: any) => !x.voided).map((x: any) => `${x.dateEnrolled} -> ${x.dateCompleted}`) };
    },
  },
  {
    id: 'episode.start',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^Start episode$/);
      const d = c.page.getByRole('dialog', { name: 'Episode of care' });
      await d.getByLabel('Name (optional)').fill('Zzwa episode').catch(() => undefined);
      await pickDefaults(c.page);
      need(await tapNamed(c.page, /^(Start episode|End current and start)$/, DIALOG), 'Start episode in sheet');
      return { ok: /Episode started|started/i };
    },
  },
  {
    id: 'episode.end',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^Manage episode of care$/);
      need(await tapNamed(c.page, /^End episode$/, DIALOG), 'End episode in sheet');
      await pickDefaults(c.page);
      await tapNamed(c.page, /^(End episode|Confirm|End)$/, DIALOG);
      return { ok: /Episode ended|ended/i };
    },
  },
  {
    id: 'carePlan.add',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^Add care plan$/);
      const d = c.page.getByRole('dialog', { name: 'Add care plan' });
      await d.getByRole('radio', { name: 'General care plan' }).click();
      await d.getByLabel('Plan (what and why)').fill('Zzwa plan text');
      await d.getByLabel('Goal 1').fill('Zzwa goal');
      await d.getByRole('button', { name: 'Save care plan', exact: true }).click();
      return { ok: /Care plan (saved|added)|saved/i };
    },
  },
  ...(['pcp.edit', 'proxy.edit', 'careTeam.add'] as const).map(
    (id): Flow => ({
      id,
      run: async (c) => {
        await SUMMARY(c);
        await entry(c, id === 'pcp.edit' ? /^(Set|Change) primary care provider$/ : id === 'proxy.edit' ? /^(Set|Change) health care proxy$/ : /^Add specialist$/);
        const search = dlg(c.page).getByRole('searchbox').first();
        need(await search.isVisible({ timeout: 8000 }).catch(() => false), 'search in sheet');
        await search.fill(id === 'proxy.edit' ? 'Gigi' : 'Super');
        await c.page.waitForTimeout(2500);
        need(await tapNamed(c.page, /^Choose /, DIALOG), 'Choose a person');
        await pickDefaults(c.page);
        need(await tapNamed(c.page, /^(Save|Add|Link|Add specialist|Save care team)$/, DIALOG), 'Save');
        return { ok: /saved|added|set|linked|changed/i, server: async () => (await j(c.api, `${REST}/relationship?person=${c.P.uuid}&v=custom:(relationshipType:(display))`)).results?.map((r: any) => r.relationshipType.display) };
      },
    }),
  ),
  {
    id: 'family.link',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^Link family member$/);
      const d = c.page.getByRole('dialog', { name: /^(Link family member|Add a relative who is not a patient)$/ });
      await c.page.waitForTimeout(800);
      const addPerson = d.getByRole('button', { name: 'Not a patient here? Add as a person' });
      c.state.addPersonOffered = await addPerson.isVisible().catch(() => false);
      c.state.familyHint = (await d.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 240);
      if (!c.state.addPersonOffered) {
        // VERIFY26 BUG-0223: no Add People -> search only; link the second generated patient (Q) instead
        await d.getByLabel('Find the family member (name or ID)').fill(c.Q.family);
        await c.page.waitForTimeout(2500);
        need(await tapNamed(c.page, new RegExp(`^Choose ${c.Q.name}`), DIALOG), 'Choose Q in matches');
        await d.getByRole('radiogroup', { name: /’s…$/ }).getByRole('radio').first().click();
        await d.getByRole('button', { name: 'Link', exact: true }).click();
        return { ok: /linked as|linked/i, server: async () => (await j(c.api, `${REST}/relationship?person=${c.P.uuid}&v=custom:(relationshipType:(display))`)).results?.map((r: any) => r.relationshipType.display) };
      }
      await addPerson.click();
      await d.getByLabel('First name').fill('Ola');
      await d.getByLabel('Family name').fill(`${c.P.family.slice(0, -1)}6`);
      await d.getByRole('radio', { name: 'Female' }).click();
      await d.getByRole('radiogroup', { name: /’s…$/ }).getByRole('radio').first().click();
      await d.getByRole('button', { name: 'Add and link' }).click();
      return { ok: /linked as|linked/i, server: async () => (await j(c.api, `${REST}/relationship?person=${c.P.uuid}&v=custom:(relationshipType:(display))`)).results?.map((r: any) => r.relationshipType.display) };
    },
  },
  {
    id: 'family.unlink',
    run: async (c) => {
      await SUMMARY(c);
      for (let k = 0; k < 10; k++) {
        await c.page.mouse.wheel(0, 900);
        await c.page.waitForTimeout(400);
      }
      await c.page.waitForTimeout(2000);
      c.state.familyText = await c.page.evaluate(() => Array.from(document.querySelectorAll('section, [role="region"]')).map((x) => (x as HTMLElement).innerText.replace(/\s+/g, ' ')).filter((t) => /Family|sibling|Ola /i.test(t)).map((t) => t.slice(0, 200)));
      await c.page.screenshot({ path: path.join(__dirname, '..', 'artifacts', 'ut-verify26', 'results', 'screens', `writes-${CFG26}-${c.login}-family-full.png`), fullPage: true }).catch(() => undefined);
      await entry(c, /^Unlink /);
      need(await tapNamed(c.page, /^(Unlink|Yes|Confirm)/, DIALOG), 'confirm unlink');
      return { ok: /unlinked|removed/i };
    },
  },
  {
    id: 'patient.photo',
    run: async (c) => {
      await SUMMARY(c);
      need(await tapNamed(c.page, new RegExp(`^Photo and details of ${c.P.name}`)), 'Photo and details');
      const d = c.page.getByRole('dialog', { name: 'Photo and details' });
      if (!(await d.getByTestId('photo-file').count())) throw new HiddenError('photo-file');
      await d.getByTestId('photo-file').setInputFiles({ name: 'zzwa-photo.png', mimeType: 'image/png', buffer: PNG });
      await d.getByRole('button', { name: /^Save photo/ }).click();
      return { ok: /Photo saved|saved/i };
    },
  },
  {
    id: 'lab.decline',
    run: async (c) => {
      await go(c.page, '/lab');
      need(await tapNamed(c.page, new RegExp(`^Open (Haemoglobin|Hemoglobin|Haemoglobin \\(Hb\\)).* for ${c.P.name}`, 'i')) || (await tapNamed(c.page, new RegExp(`^Open (?!White blood cells).* for ${c.P.name}`))), 'Open Hb request');
      await entry(c, /^Decline$/);
      await pickDefaults(c.page);
      const reason = dlg(c.page).getByRole('textbox').first();
      if (await reason.isVisible().catch(() => false)) await reason.fill('Zzwa sample haemolysed');
      else if (!(await dlg(c.page).getByRole('radio', { checked: true }).count())) await dlg(c.page).getByRole('radio').first().click({ timeout: 5000 }).catch(() => undefined);
      need(await tapNamed(c.page, /^(Decline request|Confirm decline|Decline test)$/, DIALOG), 'confirm decline');
      return { ok: /declined|Declined/i, server: async () => (await j(c.api, `${REST}/order/${c.P.orders.hb}?v=custom:(fulfillerStatus)`)).fulfillerStatus };
    },
  },
  {
    id: 'lab.start',
    run: async (c) => {
      await go(c.page, '/lab');
      need(await tapNamed(c.page, new RegExp(`^Open White blood cells for ${c.P.name}`)), 'Open WBC request');
      await entry(c, /^Start test$/);
      return { ok: /started|In progress/i, server: async () => (await j(c.api, `${REST}/order/${c.P.orders.wbc}?v=custom:(fulfillerStatus)`)).fulfillerStatus };
    },
  },
  {
    id: 'lab.enterResults',
    run: async (c) => {
      await go(c.page, '/lab');
      await tapNamed(c.page, /^(In progress|Started|All)/);
      need(await tapNamed(c.page, new RegExp(`^Open White blood cells for ${c.P.name}`)), 'Open WBC request');
      await entry(c, /^Enter results$/);
      const rs = c.page.getByRole('dialog', { name: 'Results: White blood cells' });
      await rs.getByLabel('White blood cells', { exact: true }).fill('7.2');
      await rs.getByRole('button', { name: 'Save results' }).click();
      return { ok: /Results saved|saved/i, server: async () => (await j(c.api, `${REST}/order/${c.P.orders.wbc}?v=custom:(fulfillerStatus)`)).fulfillerStatus };
    },
  },
  {
    id: 'result.add',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/results`);
      await entry(c, /^Add (a )?result$/);
      await c.page.waitForTimeout(800);
      const typed = c.page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /^Type the values/ });
      if (await typed.isVisible().catch(() => false)) await typed.click();
      const pick = c.page.getByRole('dialog', { name: 'Which test?' });
      await pick.getByLabel(/^(Search tests|Another test \(outside report\))$/).fill('white blood');
      await pick.getByRole('radio', { name: /^White blood cells/ }).first().click();
      const rs = c.page.getByRole('dialog', { name: 'Results: White blood cells' });
      await rs.getByLabel('White blood cells', { exact: true }).fill('6.8');
      await rs.getByRole('button', { name: 'Save results' }).click();
      return { ok: /Results? saved|saved/i };
    },
  },
  {
    id: 'record.add',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/records`);
      await entry(c, /^Add record$/);
      const d = c.page.getByRole('dialog', { name: 'Add scanned record or photo' });
      await d.getByTestId('attach-file').setInputFiles({ name: 'zzwa-record.png', mimeType: 'image/png', buffer: PNG });
      await d.getByLabel('Description').fill('Zzwa VERIFY25 record');
      await pickDefaults(c.page);
      await d.getByRole('button', { name: 'Upload', exact: true }).click();
      return { ok: /uploaded|added|saved/i, server: async () => (await j(c.api, `${REST}/attachment?patient=${c.P.uuid}&includeEncounterless=true&v=custom:(uuid)`)).results?.length };
    },
  },
  {
    id: 'record.delete',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/records`);
      need(await tapNamed(c.page, /^Open /), 'Open record');
      await entry(c, /^Delete record/);
      need(await tapNamed(c.page, /^(Delete|Delete record|Yes, delete|Confirm)/, DIALOG), 'confirm delete');
      return { ok: /deleted|removed/i, server: async () => (await j(c.api, `${REST}/attachment?patient=${c.P.uuid}&includeEncounterless=true&v=custom:(uuid)`)).results?.length };
    },
  },
  {
    id: 'ward.admit',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/summary?open=admit`);
      const d = c.page.getByRole('dialog', { name: 'Admit to ward' });
      if (!(await d.isVisible({ timeout: 15_000 }).catch(() => false))) {
        await SUMMARY(c);
        await c.page.getByTestId('menu-button').click();
        await c.page.waitForTimeout(800);
        await entry(c, /^Admit to ward…/);
      }
      await c.page.getByRole('dialog', { name: 'Admit to ward' }).getByRole('radio', { name: 'Ward 1' }).click();
      await c.page.getByTestId('admit-now').click();
      return { ok: /Admitted|admitted/i };
    },
  },
  {
    id: 'ward.transfer',
    run: async (c) => {
      const w1 = ((await j(c.api, `${REST}/admissionLocation?v=custom:(ward:(uuid,display))`)).results ?? []).map((w: any) => w.ward).find((w: any) => w.display === 'Ward 1');
      await go(c.page, `/ward/${w1.uuid}`);
      need(await tapNamed(c.page, new RegExp(`^Open ${c.P.name}(\\.|$)`)), 'Open patient on ward');
      await entry(c, /^Transfer/);
      await c.page.getByRole('dialog').last().getByRole('radio', { name: 'Ward 2' }).click();
      need(await tapNamed(c.page, /^Request transfer$/, DIALOG), 'Request transfer');
      return { ok: /Transfer requested|requested/i };
    },
  },
  {
    id: 'ward.discharge',
    run: async (c) => {
      const w1 = ((await j(c.api, `${REST}/admissionLocation?v=custom:(ward:(uuid,display))`)).results ?? []).map((w: any) => w.ward).find((w: any) => w.display === 'Ward 1');
      await go(c.page, `/ward/${w1.uuid}`);
      need(await tapNamed(c.page, new RegExp(`^Open ${c.P.name}(\\.|$)`)), 'Open patient on ward');
      await entry(c, /^Discharge/);
      need(await tapNamed(c.page, /^Confirm discharge$/, DIALOG), 'Confirm discharge');
      return { ok: /Discharged/i };
    },
  },
  {
    id: 'checkout.takePayment',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/checkout`);
      if (!(await c.page.getByRole('button', { name: 'Take payment in Billing' }).isVisible({ timeout: 15_000 }).catch(() => false))) throw new HiddenError('Take payment in Billing');
      return { ok: /Bill items|Take payment in Billing/, note: 'hand-off to desktop Billing (no phone write; BUG-0080 / W-17)' };
    },
  },
  {
    id: 'checkout.addItem',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/checkout`);
      if (!(await c.page.getByRole('button', { name: 'Add item in Billing' }).isVisible({ timeout: 15_000 }).catch(() => false))) throw new HiddenError('Add item in Billing');
      return { ok: /Bill items|Add item in Billing/, note: 'hand-off to desktop Billing (no phone write)' };
    },
  },
  {
    id: 'patient.register',
    run: async (c) => {
      const family = `${PREFIX}${Date.now().toString(36)}r8`;
      await go(c.page, `/register?name=${encodeURIComponent(`Ivo ${family}`)}`);
      const fam = c.page.getByLabel('Family name');
      if (!(await fam.isVisible({ timeout: 15_000 }).catch(() => false))) throw new HiddenError('register form');
      await c.page.getByRole('radio', { name: 'Male', exact: true }).click();
      await c.page.getByRole('radio', { name: 'Estimated age' }).click();
      await c.page.getByLabel('Years').fill('41');
      await c.page.getByRole('button', { name: 'Register patient' }).click();
      await c.page.waitForURL(/\/patient\/[0-9a-f-]{36}\/summary/, { timeout: 30_000 }).catch(() => undefined);
      const m = c.page.url().match(/patient\/([0-9a-f-]{36})\//);
      if (m) toClean.add(m[1]);
      return { ok: /registered|Registered|ID /, server: async () => (m ? 'patient created' : 'no patient url') };
    },
  },
  {
    id: 'contact.edit',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^(Edit|Add) contact details$/);
      const phone = c.page.getByLabel(/^Phone/).first();
      need(await phone.isVisible({ timeout: 8000 }).catch(() => false), 'Phone field');
      await phone.fill('+91 90000 00025');
      need(await tapNamed(c.page, /^(Save|Save changes|Save contact details)$/), 'Save');
      return { ok: /saved|updated/i, server: async () => (await j(c.api, `${REST}/person/${c.P.uuid}?v=custom:(attributes:(display))`)).attributes?.map((a: any) => a.display) };
    },
  },
  {
    id: 'patient.edit',
    run: async (c) => {
      await go(c.page, `/patient/${c.P.uuid}/edit`);
      const given = c.page.getByLabel(/^(Given name|First name)/).first();
      if (!(await given.isVisible({ timeout: 8000 }).catch(() => false))) throw new HiddenError('edit form');
      await given.fill('Ivan');
      need(await tapNamed(c.page, /^(Save|Save changes|Save details)$/), 'Save');
      c.P.name = `Ivan ${c.P.family}`;
      return { ok: /saved|updated/i, server: async () => (await j(c.api, `${REST}/person/${c.P.uuid}?v=custom:(display)`)).display };
    },
  },
  {
    id: 'visit.end',
    run: async (c) => {
      await SUMMARY(c);
      await entry(c, /^Finish visit$/);
      await c.page.waitForTimeout(2500);
      need(await tapNamed(c.page, /^(Finish visit|End visit|Finish and end visit)$/, DIALOG), 'Finish visit in sheet');
      return { ok: /Visit (ended|finished|closed)|finished/i, server: async () => (await j(c.api, `${REST}/visit?patient=${c.P.uuid}&includeInactive=false&v=custom:(uuid)`)).results?.length };
    },
  },
];

const NOT_EXERCISED: Record<string, string> = {
  'assistant.open': 'AI read path, no write',
  'assistant.voice': 'AI read path, no write',
  'note.aiDraft': 'AI draft fills the form; the write is note.save',
  'note.dictate': 'voice into the form; the write is note.save',
  'note.write': 'opens New note (covered by note.save)',
  'vitals.record': 'opens Record vitals (covered by vitals.save)',
  'carePlan.aiSummary': 'AI read path',
  'message.new': 'Nostr relay messaging, no OpenMRS write',
  'message.send': 'Nostr relay messaging, no OpenMRS write',
  'queue.callNext': 'same write as queue.callIn (transition)',
  'form.fill': 'O3 form engine; not driven in this run',
  'order.acknowledge': 'hidden by server (episodes 1.2.1, no privilege)',
  'location.add': 'admin metadata (not exercised on the shared dev server)',
  'queue.create': 'admin metadata (TASK-0059 verified)',
  'queue.edit': 'admin metadata (TASK-0059 verified)',
  'queue.retire': 'admin metadata (TASK-0059 verified)',
  'vitals.addMetric': 'admin metadata (Manage Concepts)',
  'dispense.dispense': 'run in @dispense',
  'dispense.pause': 'run in @dispense',
  'dispense.close': 'run in @dispense',
  'dispense.substitute': 'run in @dispense',
};

interface Fail {
  m: string;
  url: string;
  status: number;
  body: string;
}
const accepted: Array<string> = [];
function watchHttp(page: Page) {
  const fails: Array<Fail> = [];
  page.on('response', (r) => {
    const m = r.request().method();
    if (m !== 'GET' && r.url().includes('/ws/') && r.status() < 300 && !/\/session|appointments\/search|conceptreferences/.test(r.url())) accepted.push(`${m} ${r.status()} ${r.url().replace(BASE, '').split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`);
  });
  page.on('response', async (r) => {
    const u = r.url();
    if (!u.includes('/ws/') || r.status() < 400) return;
    const m = r.request().method();
    if (m === 'GET' && r.status() === 404) return;
    let body = '';
    try {
      body = (await r.text()).replace(/\s+/g, ' ').slice(0, 400);
    } catch {
      /* gone */
    }
    fails.push({ m, url: u.replace(BASE, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').slice(0, 160), status: r.status(), body });
  });
  return fails;
}
const isPrivilege = (f: Fail) => f.status === 403 || /Privileges required|not authorized|Unauthorized|APIAuthentication/i.test(f.body);

for (const login of RUN_LOGINS) {
  test(`@writes ${login.key}`, async ({ browser }) => {
    test.setTimeout(3_000_000);
    const pf = personaFile(login.file);
    const api = await adminApi();
    const P = await restPatient(api, { visit: true, orders: true });
    const Q = await restPatient(api, {});
    const { ctx, page } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, false);
    await watchTexts(page);
    const fails = watchHttp(page);
    const pageErrors: Array<string> = [];
    page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 200)));
    const c: Ctx = { page, api, P, Q, login: login.key, state: {} };
    const show = pf.show;
    for (const id of Object.keys(show).filter((k) => show[k] === 1 && NOT_EXERCISED[k])) {
      append('writes.jsonl', { run: RUN, login: login.key, id, verdict: 'not exercised', why: NOT_EXERCISED[id] });
    }
    for (const f of FLOWS) {
      if (show[f.gate ?? f.id] !== 1 || (ONLY.length && !ONLY.includes(f.id) && !ONLY.includes(f.gate ?? ''))) continue;
      const f0 = fails.length;
      const a0 = accepted.length;
      const t0 = await textMark(page);
      const e0 = pageErrors.length;
      let verdict = 'STEP';
      let detail = '';
      let okSeen = '';
      let errSeen: Array<string> = [];
      let server: unknown = null;
      let note: string | undefined;
      try {
        const r = await f.run(c);
        note = r.note;
        const until = Date.now() + 15_000;
        while (Date.now() < until) {
          const tx = await textsSince(page, t0);
          const ok = tx.find((t) => t.length < 200 && r.ok.test(t));
          errSeen = [...new Set(tx.filter((t) => t.length < 300 && ERR.test(t)))].slice(0, 4);
          if (ok) okSeen = ok;
          if (ok || errSeen.length || fails.length > f0 || accepted.length > a0) break;
          await page.waitForTimeout(500);
        }
        await page.waitForTimeout(1500);
        errSeen = [...new Set((await textsSince(page, t0)).filter((t) => t.length < 300 && ERR.test(t)))].slice(0, 4);
        if (!okSeen) okSeen = (await textsSince(page, t0)).find((t) => t.length < 200 && r.ok.test(t)) ?? '';
        server = r.server ? await r.server().catch((e) => `server read failed ${e}`) : null;
        // a refused WRITE decides; reads refused by role (clerk summary sections) are listed, not counted
        const newFails = fails.slice(f0).filter((x) => x.m !== 'GET');
        const errs = errSeen.filter((t) => !/^Not available for your role\.$/.test(t));
        if (newFails.some(isPrivilege) || errs.some((t) => /don't have access|Privileges required/i.test(t))) verdict = 'REFUSED';
        else if (newFails.length || errs.length) verdict = 'FAILED';
        else if (accepted.length > a0) verdict = 'WORKS';
        else if (r.note) verdict = 'WORKS (hand-off, no write)';
        else verdict = okSeen ? 'NO-WRITE (copy seen)' : 'NO-WRITE';
      } catch (e) {
        if (e instanceof HiddenError) verdict = 'HIDDEN';
        detail = String((e as Error).message).split('\n')[0].slice(0, 200);
      }
      const newFails = fails.slice(f0);
      const row: Record<string, unknown> = {
        run: RUN, login: login.key, id: f.id, verdict, detail, okSeen: okSeen.slice(0, 120), errSeen, server, note, writes: accepted.slice(a0),
        http: newFails.filter((x) => x.m !== 'GET'), readsRefused: newFails.filter((x) => x.m === 'GET').map((x) => `${x.status} ${x.url.slice(0, 70)} ${(x.body.match(/Privileges required: [^<\]"]*/) ?? [''])[0]}`), pageErrors: pageErrors.slice(e0),
        ...(f.id.startsWith('ward.') ? { wardTexts: [...new Set((await textsSince(page, t0)).filter((t) => t.length < 200 && /admit|transfer|discharg/i.test(t)))].slice(0, 8) } : {}),
        ...(login.file === 'midlevel' && ['order.new', 'order.sign', 'medicine.add', 'note.save'].includes(f.id)
          ? { supervisorText: [...new Set((await textsSince(page, t0)).filter((t) => t.length < 300 && SUPERVISOR.test(t)))].slice(0, 4) }
          : {}),
      };
      if (verdict !== 'WORKS') {
        row.shot = await shot(page, `writes-${CFG26}-${login.key}-${f.id}`);
        row.controls = (await controlNames(page)).slice(0, 40);
        row.dialog = (await page.getByRole('dialog').last().innerText({ timeout: 1000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
      }
      append('writes.jsonl', row);
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(400);
    }
    await go(page, `/patient/${P.uuid}/summary`);
    for (let k = 0; k < 10; k++) {
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(400);
    }
    c.state.summaryTryAgain = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button'))
        .filter((b) => /^Try again$/.test((b as HTMLElement).innerText.trim()))
        .map((b) => ((b.closest('section, [role="region"]') as HTMLElement | null)?.innerText ?? (b.parentElement?.parentElement as HTMLElement | null)?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 140)),
    );
    append('writes.jsonl', { run: RUN, login: login.key, id: '_state', state: c.state, pageErrors });
    await ctx.close();
    const left = await sweep(api, login.key);
    expect(left, 'no Zzwa person left').toBe(0);
    await api.dispose();
  });
}

// ---------------------------------------------------------------- gated routes: "Not available for your role."
const ROUTES: Record<string, Array<string>> = {
  'login-doctor': ['/register', 'S:edit'],
  'login-midlevel': ['/register', 'S:edit'],
  'login-nurse': ['/register', 'S:edit'],
  'login-pharmacist': ['/register', 'S:edit'],
  'login-lab_tech': ['S:notes/new', 'S:orders/new', '/register'],
  'login-clerk': ['S:orders/new', 'S:orders/new?kind=referral'],
};
// VERIFY26 BUG-0225: sign = cosign personas get no order entry until cycle 4
ROUTES['login-nurse'].push('S:orders/new', 'S:orders/new?kind=referral');
ROUTES['login-pharmacist'].push('S:orders/new', 'S:orders/new?kind=referral');
const SHAMIKA = '04719978-b3c0-4520-ace1-7976fb167e42';
for (const login of RUN_LOGINS.filter((l) => ROUTES[l.key])) {
  test(`@routes ${login.key}`, async ({ browser }) => {
    test.setTimeout(300_000);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, true);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    for (const r of ROUTES[login.key]) {
      const want = r.replace(/^S:/, `/patient/${SHAMIKA}/`);
      const e0 = errs.length;
      await go(page, want);
      const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
      const body = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
      const notFor = /Not available for your role\./.test(body);
      const crash = /went wrong|Something went wrong|Error:|Cannot read|undefined is not/i.test(body);
      append('routes.jsonl', {
        login: login.key, route: r, at: at.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S'), notForRole: notFor, crash, pageErrors: errs.slice(e0),
        cfg: CFG26, backLink: (await page.getByRole('link', { name: /^Back to / }).or(page.getByRole('button', { name: /^Back to / })).allInnerTexts().catch(() => [])).slice(0, 3),
        verdict: notFor && !crash && errs.length === e0 ? 'PASS' : `CHECK (${notFor ? '' : 'no not-for-role copy; '}${crash ? 'crash text; ' : ''}${errs.length > e0 ? 'page error' : ''})`,
        text: body.slice(0, 200), shot: await shot(page, `routes-${CFG26}-${login.key}-${r.replace(/[/:?=]/g, '_')}`),
      });
    }
    append('routes.jsonl', { login: login.key, aborted });
    await ctx.close();
  });
}

// ---------------------------------------------------------------- R2: pharmacist dispensing (dispense + substitute, pause, close)
const ALLEGRA_180 = { drug: '14af1c0c-decd-41c0-ba07-95059f167ed2', concept: '8f446491-b746-43ae-bb22-1511aa0c5e29' };
const FULFILLER = 'http://fhir.openmrs.org/ext/medicationrequest/fulfillerstatus';
for (const login of RUN_LOGINS.filter((l) => ['login-pharmacist', 'login-super_admin'].includes(l.key))) {
  test(`@dispense ${login.key}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const api = await adminApi();
    const p = await restPatient(api, { visit: true });
    const provider = await providerOf(api);
    const freq = (await j(api, `${REST}/orderfrequency?v=custom:(uuid,display)`)).results.find((f: { display: string }) => f.display === 'Once daily').uuid;
    const order = (drug: { drug: string; concept: string }) => ({
      type: 'drugorder', patient: p.uuid, careSetting: OUTPATIENT, orderer: provider, ...drug, dosingType: 'org.openmrs.SimpleDosingInstructions', dose: 1, doseUnits: CIEL(161553), route: CIEL(160240),
      frequency: freq, duration: 30, durationUnits: CIEL(1072), quantity: 30, quantityUnits: CIEL(1513), numRefills: 0, asNeeded: false, dosingInstructions: 'Synthetic VERIFY25 order',
    });
    const enc = await api.post(`${REST}/encounter`, { data: { patient: p.uuid, encounterType: ORDER_ET, location: LOCATION, visit: p.visit, encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }], orders: [order(ALLEGRA_180), order(ALBENDAZOLE)] } });
    expect(enc.ok(), `order encounter ${enc.status()}`).toBeTruthy();
    const placed = (await j(api, `${REST}/encounter/${(await enc.json()).uuid}?v=custom:(orders:(uuid,drug:(uuid)))`)).orders;
    const orderA = placed.find((o: any) => o.drug.uuid === ALLEGRA_180.drug).uuid;
    const orderB = placed.find((o: any) => o.drug.uuid === ALBENDAZOLE.drug).uuid;
    const { ctx, page } = await newCtx(browser, login.key, { width: 390, height: 844 }, 'light', false);
    const fails = watchHttp(page);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    const session = await (await ctx.request.get(`${REST}/session?v=custom:(user:(roles:(display),privileges:(display)))`)).json();
    const privs: Array<string> = (session.user?.privileges ?? []).map((x: any) => x.display);
    const status = async (u: string) => (await j(api, `${FHIR}/MedicationRequest/${u}`)).extension?.find((x: { url: string }) => x.url === FULFILLER)?.valueCode;
    const dispensesOf = async (u: string) => ((await j(api, `${FHIR}/MedicationDispense?prescription=${u}`)).entry ?? []).map((x: any) => x.resource);
    const steps: Array<Record<string, unknown>> = [];
    const step = async (name: string, fn: () => Promise<unknown>) => {
      const f0 = fails.length;
      let ok = true;
      let detail: unknown = '';
      try {
        detail = await fn();
      } catch (e) {
        ok = false;
        detail = String((e as Error).message).split('\n')[0].slice(0, 240);
      }
      const http = fails.slice(f0);
      const row = { name, verdict: ok && !http.some((x) => x.m !== 'GET' || x.status === 403) ? 'WORKS' : http.some(isPrivilege) ? 'REFUSED' : 'FAILED', detail, http };
      steps.push(row);
      if (row.verdict !== 'WORKS') (row as any).shot = await shot(page, `dispense-${login.key}-${name.replace(/\W+/g, '_')}`);
    };
    const chip = (name: string) => page.getByRole('group', { name: 'Prescription status' }).getByRole('button', { name: new RegExp(`^${name}`) });
    const open = (drug: string) => page.getByRole('button', { name: `Open ${drug} for ${p.name}` });
    await step('dispensing mode loads', async () => {
      await go(page, '/dispensing');
      await expect(page.getByRole('heading', { level: 1, name: 'Dispensing' })).toBeVisible();
      await expect(open('Allegra 180mg')).toBeVisible({ timeout: 30_000 });
      return { at: new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, ''), denied: await page.getByText("You don't have access to prescriptions.").isVisible().catch(() => false) };
    });
    await step('dispense with a substitution (Allegra 180 -> 60)', async () => {
      await open('Allegra 180mg').click();
      const sheet = page.getByRole('dialog', { name: 'Allegra 180mg' });
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await sheet.getByLabel('Quantity to dispense').fill('20');
      await sheet.getByRole('switch', { name: 'Give a different formulation' }).click();
      await sheet.getByRole('radio', { name: 'Allegra 60mg' }).click();
      await sheet.getByRole('radio', { name: 'Generic composition substitution' }).first().click();
      await sheet.getByRole('radio', { name: 'Supplies not available' }).first().click();
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await expect(page.getByText('Dispensed. It is under Dispensed.')).toBeVisible({ timeout: 20_000 });
      const [d] = await dispensesOf(orderA);
      expect(d?.substitution?.wasSubstituted).toBe(true);
      return { dispense: `${d.status} ${d.quantity?.value} ${d.quantity?.unit} substituted=${d.substitution?.wasSubstituted}` };
    });
    await step('pause (Albendazole)', async () => {
      await page.keyboard.press('Escape');
      await go(page, '/dispensing');
      await chip('To dispense').click().catch(() => undefined);
      await open('Albendazole Co 400mg').click();
      const sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await sheet.getByRole('button', { name: 'Pause' }).click();
      await sheet.getByRole('radio', { name: 'Medications unavailable' }).first().click();
      await sheet.getByRole('button', { name: 'Confirm pause' }).click();
      await expect(page.getByText('Prescription paused.')).toBeVisible({ timeout: 20_000 });
      return { fulfillerStatus: await status(orderB) };
    });
    await step('dispense a paused order (resumes)', async () => {
      await go(page, '/dispensing');
      await chip('Paused').click();
      await open('Albendazole Co 400mg').click();
      const sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await expect(page.getByText('Dispensed. It is under Dispensed.')).toBeVisible({ timeout: 20_000 });
      return { fulfillerStatus: (await status(orderB)) ?? '(cleared)' };
    });
    await step('close prescription', async () => {
      await go(page, '/dispensing');
      await chip('Dispensed').click();
      await open('Albendazole Co 400mg').click();
      const sheet = page.getByRole('dialog', { name: 'Albendazole Co 400mg' });
      await sheet.getByRole('button', { name: 'Close prescription' }).click();
      await sheet.getByRole('radio', { name: 'Duplicate therapy' }).first().click();
      await sheet.getByRole('button', { name: 'Confirm close' }).click();
      await expect(page.getByText('Prescription closed.')).toBeVisible({ timeout: 20_000 });
      return { fulfillerStatus: await status(orderB), dispenses: (await dispensesOf(orderB)).map((d: any) => d.status).sort() };
    });
    append('dispense.jsonl', { run: RUN, login: login.key, roles: (session.user?.roles ?? []).map((r: any) => r.display), privileges: privs.length, getUsers: privs.includes('Get Users'), inventoryDispensing: (session.user?.roles ?? []).some((r: any) => /Inventory Dispensing/.test(r.display)), steps, pageErrors: errs });
    await ctx.close();
    // cleanup: dispenses, then the patient (orders, encounters, visit)
    const left = await sweep(api, `dispense ${login.key}`);
    append('cleanup.jsonl', { run: RUN, tag: `dispense ${login.key}`, dispensesLeft: [...(await dispensesOf(orderA)), ...(await dispensesOf(orderB))].length });
    expect(left).toBe(0);
    await api.dispose();
  });
}

// ---------------------------------------------------------------- BUG-0211: uploads per persona x port x file
const FX = path.join(__dirname, '..', 'artifacts', 'ut-verify26', 'fixtures');
const PORT = BASE.startsWith('https') ? ':8443' : ':80';
const fx = (name: string, mimeType: string) => ({ name, mimeType, buffer: fs.readFileSync(path.join(FX, name)) });
const SAVED_FIRST = 'Saved. It reached the server the first time.';
const COPY = {
  tooBig: /This file is larger than \d+(\.\d+)? MB/,
  bad: /Not uploaded\. The file could not be read\.|Only photos \(JPG, PNG\)( and PDF files)? can be added|Choose a PDF file\./,
  offline: 'Offline. Connect to upload.',
};
const RAW = /Exception|java\.|\bat org\.|stack ?trace|error\.detail|AttachmentResource|maximum size|Content-Type/i;
const UPL: Record<string, { results: boolean; records: boolean }> = {
  'login-doctor': { results: true, records: true },
  'login-midlevel': { results: true, records: true },
  'login-nurse': { results: true, records: true },
  'login-super_admin': { results: true, records: true },
  'login-lab_tech': { results: true, records: false },
  'login-clerk': { results: false, records: true },
};
const PHOTO_FILES = [
  { f: 'zzwu-camera.jpg', mime: 'image/jpeg', expect: 'resized 201' },
  { f: 'zzwu-small.jpg', mime: 'image/jpeg', expect: '201' },
  { f: 'zzwu-small.png', mime: 'image/png', expect: '201' },
];
const PDF_FILES = [
  { f: 'zzwu-0.3mb.pdf', mime: 'application/pdf', expect: '201' },
  { f: 'zzwu-4.5mb.pdf', mime: 'application/pdf', expect: '201' },
  { f: 'zzwu-6mb.pdf', mime: 'application/pdf', expect: 'blocked on phone' },
  { f: 'zzwu-fake.pdf', mime: 'application/pdf', expect: 'plain bad-file copy' },
];

function attachWatch(page: Page) {
  const posts: Array<{ status: number | string; bytes: number; body: string }> = [];
  page.on('requestfinished', async (r) => {
    if (r.method() !== 'POST' || !/\/ws\/rest\/v1\/attachment$/.test(r.url().split('?')[0])) return;
    const resp = await r.response();
    posts.push({ status: resp?.status() ?? 'none', bytes: r.postDataBuffer()?.length ?? 0, body: resp && resp.status() >= 400 ? (await resp.text().catch(() => '')).slice(0, 160) : '' });
  });
  page.on('requestfailed', (r) => {
    if (r.method() === 'POST' && /\/ws\/rest\/v1\/attachment$/.test(r.url().split('?')[0])) posts.push({ status: `failed ${r.failure()?.errorText}`, bytes: r.postDataBuffer()?.length ?? 0, body: '' });
  });
  return posts;
}
const attCount = async (api: APIRequestContext, p: string, caption?: string) =>
  ((await j(api, `${REST}/attachment?patient=${p}&includeEncounterless=true&v=custom:(uuid,comment)`)).results ?? []).filter((a: any) => !caption || (a.comment ?? '').includes(caption)).length;

async function openUploadSheet(page: Page, p: Pt, where: 'results-photo' | 'results-pdf' | 'records') {
  if (where === 'records') {
    await go(page, `/patient/${p.uuid}/records`);
    need(await tapNamed(page, /^Add record$/), 'Add record');
    const d = page.getByRole('dialog', { name: 'Add scanned record or photo' });
    await d.waitFor({ timeout: 10_000 });
    return { d, input: d.getByTestId('attach-file'), caption: d.getByLabel('Description') };
  }
  await go(page, `/patient/${p.uuid}/results`);
  need(await tapNamed(page, /^Add (a )?result$/), 'Add a result');
  const menu = page.getByRole('dialog', { name: 'Add a result' });
  const opt = menu.getByRole('radio', { name: where === 'results-photo' ? /^Take a photo/ : /^Upload a PDF/ });
  if (!(await opt.isVisible({ timeout: 5000 }).catch(() => false))) {
    const top = (await page.getByRole('dialog').last().innerText().catch(() => '(no sheet)')).replace(/\s+/g, ' ').slice(0, 120);
    throw new HiddenError(`${where} option not offered (sheet: ${top})`);
  }
  await opt.click();
  const d = page.getByRole('dialog', { name: where === 'results-photo' ? 'Photo of a result' : 'Upload a result PDF' });
  await d.waitFor({ timeout: 10_000 });
  return { d, input: d.getByTestId('result-file'), caption: d.getByLabel('What is it?') };
}

for (const login of RUN_LOGINS.filter((l) => UPL[l.key])) {
  test(`@uploads ${login.key} ${PORT}`, async ({ browser }) => {
    test.setTimeout(1_500_000);
    const api = await adminApi();
    const p = await restPatient(api, { visit: true });
    const { ctx, page } = await newCtx(browser, login.key, { width: 390, height: 844 }, 'light', false);
    await watchTexts(page);
    const posts = attachWatch(page);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    const rec = (row: Record<string, unknown>) => append('uploads.jsonl', { run: RUN, port: PORT, login: login.key, ...row });
    const wheres: Array<{ w: 'results-photo' | 'results-pdf' | 'records'; files: typeof PHOTO_FILES }> = [];
    if (UPL[login.key].results) wheres.push({ w: 'results-photo', files: PHOTO_FILES }, { w: 'results-pdf', files: PDF_FILES });
    if (UPL[login.key].records) wheres.push({ w: 'records', files: [...PHOTO_FILES, ...PDF_FILES] });
    let n = 0;
    for (const { w, files } of wheres) {
      for (const file of files) {
        const caption = `Zzwu ${w} ${file.f} ${PORT} ${n++}`;
        const p0 = posts.length;
        const t0 = await textMark(page);
        const before = await attCount(api, p.uuid);
        let verdict = 'STEP';
        let detail = '';
        let fileLine = '';
        let uploadEnabled: boolean | null = null;
        try {
          const s = await openUploadSheet(page, p, w);
          await s.input.setInputFiles(fx(file.f, file.mime));
          await page.waitForTimeout(800);
          await page.waitForFunction(() => !/Preparing the photo…/.test(document.body.innerText), undefined, { timeout: 30_000 }).catch(() => undefined);
          fileLine = ((await s.d.innerText().catch(() => '')).match(/[\w.-]+\.(jpe?g|png|pdf) · \d+ KB/i) ?? [''])[0];
          await s.caption.fill(caption);
          if (w === 'records') await pickDefaults(page);
          const up = s.d.getByRole('button', { name: 'Upload', exact: true });
          uploadEnabled = await up.isEnabled().catch(() => null);
          if (uploadEnabled) await up.click();
          const until = Date.now() + 25_000;
          while (Date.now() < until) {
            const tx = await textsSince(page, t0);
            if (posts.length > p0 || tx.some((t) => COPY.tooBig.test(t) || COPY.bad.test(t))) break;
            await page.waitForTimeout(400);
          }
          await page.waitForTimeout(2500);
        } catch (e) {
          if (e instanceof HiddenError) verdict = 'HIDDEN';
          detail = String((e as Error).message).split('\n')[0].slice(0, 240);
        }
        const tx = [...new Set((await textsSince(page, t0)).filter((t) => t.length < 260))];
        const toast = tx.find((t) => /^(Result added\. It is under Result files\.|Record added to the patient\.|Saved\. It reached)/.test(t)) ?? '';
        const alertTx = tx.filter((t) => /Not uploaded|This file is larger|Only photos|Choose a PDF|could not be read|don't have access/.test(t)).slice(0, 3);
        const raw = tx.filter((t) => RAW.test(t)).slice(0, 2);
        const post = posts.slice(p0);
        const after = await attCount(api, p.uuid);
        if (verdict === 'STEP' && !detail) {
          const st = post.map((x) => x.status);
          // (an identical toast still on screen is reused without a DOM change: a 201 + one more file on the server counts)
          if (file.expect === 'blocked on phone') verdict = !post.length && (alertTx.some((t) => COPY.tooBig.test(t)) || uploadEnabled === false) && !raw.length ? 'PASS' : 'FAIL';
          else if (file.expect === 'plain bad-file copy') verdict = alertTx.some((t) => COPY.bad.test(t)) && !raw.length && after === before ? 'PASS' : 'FAIL';
          else if (file.expect === 'resized 201') verdict = st.length === 1 && st[0] === 201 && Number((fileLine.match(/(\d+) KB/) ?? ['', '99999'])[1]) <= 900 && /\.jpe?g/i.test(fileLine) && after === before + 1 && !raw.length ? 'PASS' : 'FAIL';
          else verdict = st.length === 1 && st[0] === 201 && !raw.length && after === before + 1 ? 'PASS' : 'FAIL';
        }
        const row: Record<string, unknown> = { where: w, file: file.f, bytes: fs.statSync(path.join(FX, file.f)).size, expect: file.expect, verdict, fileLine, uploadEnabled, post, toast, alerts: alertTx, raw, serverAdded: after - before, detail };
        if (verdict !== 'PASS') row.shot = await shot(page, `uploads-${login.key}-${PORT.slice(1)}-${w}-${file.f}`);
        rec(row);
        await page.keyboard.press('Escape').catch(() => undefined);
      }
      // the file is listed (Results: "Result files"; Records: list, or "Not available for your role." for the clerk)
      await go(page, `/patient/${p.uuid}/${w === 'records' ? 'records' : 'results'}`);
      const body = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');
      const listItems = await page.locator(`ul[aria-label="${w === 'records' ? 'Records' : 'Result files'}"] li`).count();
      rec({ where: w, check: 'listed', listItems, notForRole: /Not available for your role\./.test(body), didntLoad: /didn't load/.test(body), server: await attCount(api, p.uuid), shot: await shot(page, `uploads-${login.key}-${PORT.slice(1)}-${w}-list`) });
    }
    // offline: Upload disabled + copy, no request
    {
      const w = UPL[login.key].results ? 'results-pdf' : 'records';
      const p0 = posts.length;
      const s = await openUploadSheet(page, p, w as any);
      await s.input.setInputFiles(fx('zzwu-0.3mb.pdf', 'application/pdf'));
      await s.caption.fill(`Zzwu offline ${PORT}`);
      if (w === 'records') await pickDefaults(page);
      await ctx.setOffline(true);
      await page.waitForTimeout(1500);
      const up = s.d.getByRole('button', { name: 'Upload', exact: true });
      const enabled = await up.isEnabled().catch(() => null);
      if (enabled) await up.click({ timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const txt = (await s.d.innerText().catch(() => '')).replace(/\s+/g, ' ');
      const sh = await shot(page, `uploads-${login.key}-${PORT.slice(1)}-offline`);
      await ctx.setOffline(false);
      rec({ where: w, check: 'offline', uploadEnabled: enabled, offlineCopy: txt.includes(COPY.offline), requests: posts.length - p0, verdict: enabled === false && txt.includes(COPY.offline) && posts.length === p0 ? 'PASS' : 'FAIL', shot: sh });
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.waitForTimeout(1000);
    }
    // lost reply: the first POST reaches the server, its reply is dropped; Upload again -> read-back finds it -> one file
    {
      const w = UPL[login.key].results ? 'results-pdf' : 'records';
      const caption = `Zzwu lost reply ${PORT} ${Date.now().toString(36)}`;
      const t0 = await textMark(page);
      const s = await openUploadSheet(page, p, w as any);
      await s.input.setInputFiles(fx('zzwu-0.3mb.pdf', 'application/pdf'));
      await s.caption.fill(caption);
      if (w === 'records') await pickDefaults(page);
      let lost = 0;
      let sent = 0;
      await page.route('**/ws/rest/v1/attachment', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        sent++;
        if (lost === 0) {
          lost++;
          await route.fetch().catch(() => undefined);
          return route.abort('failed');
        }
        return route.continue();
      });
      await s.d.getByRole('button', { name: 'Upload', exact: true }).click();
      await page.waitForTimeout(5000);
      const mid = [...new Set((await textsSince(page, t0)).filter((t) => t.length < 260 && /Not uploaded|not saved|Try again|Saved\. It reached/i.test(t)))];
      const again = s.d.getByRole('button', { name: 'Upload', exact: true });
      const sheetOpen = await s.d.isVisible().catch(() => false);
      if (sheetOpen && (await again.isEnabled().catch(() => false))) await again.click();
      await page.waitForTimeout(5000);
      const tx = [...new Set((await textsSince(page, t0)).filter((t) => t.length < 260))];
      const count = await attCount(api, p.uuid, caption);
      const sh = await shot(page, `uploads-${login.key}-${PORT.slice(1)}-lost-reply`);
      await page.unroute('**/ws/rest/v1/attachment');
      rec({ where: w, check: 'lost reply', posts: sent, afterFirst: mid, sheetOpenAfterFirst: sheetOpen, toast: tx.filter((t) => t === SAVED_FIRST || /^(Result added|Record added)/.test(t)), serverCopies: count, raw: tx.filter((t) => RAW.test(t)).slice(0, 2), verdict: count === 1 && tx.includes(SAVED_FIRST) ? 'PASS' : count === 1 ? 'PASS (one file; toast differs)' : 'FAIL', shot: sh });
      await page.keyboard.press('Escape').catch(() => undefined);
    }
    rec({ check: 'page errors', pageErrors: errs });
    await ctx.close();
    // cleanup: every attachment (DELETE), then the patient; confirm none remain
    const left = await sweep(api, `uploads ${login.key} ${PORT}`);
    rec({ check: 'cleanup', attachmentsLeft: await attCount(api, p.uuid), personsLeft: left });
    expect(left).toBe(0);
    await api.dispose();
  });
}

// ---------------------------------------------------------------- role refusals shown as failures ("didn't load" / Try again)
for (const login of RUN_LOGINS) {
  test(`@didntload ${login.key}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, true);
    const reqs: Array<string> = [];
    const console403: Array<string> = [];
    page.on('response', (x) => {
      if (/\/billing\/bill|\/criticalresult/.test(x.url())) reqs.push(`${x.status()} ${x.url().replace(BASE, '').split('?')[0]} @${new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S')}`);
    });
    page.on('console', (m) => {
      if (m.type() === 'error' && /403|Forbidden/i.test(m.text())) console403.push(m.text().slice(0, 160));
    });
    const tiles: Record<string, string> = {};
    for (const r of ['/today', '/tasks', '/queue', '/patients', '/lab', '/dispensing', '/ward', `/patient/${SHAMIKA}/summary`, `/patient/${SHAMIKA}/results`, `/patient/${SHAMIKA}/orders`, `/patient/${SHAMIKA}/records`, `/patient/${SHAMIKA}/visits`]) {
      await go(page, r);
      for (let k = 0; k < 8; k++) {
        await page.mouse.wheel(0, 900);
        await page.waitForTimeout(300);
      }
      await page.waitForTimeout(1500);
      const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S');
      const found = await page.evaluate(() => {
        const out: Array<string> = [];
        document.querySelectorAll('main *').forEach((e) => {
          const el = e as HTMLElement;
          if (el.children.length > 3) return;
          const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
          if (t.length < 160 && /didn't load|Try again|couldn't load|could not load/i.test(t)) {
            const sec = (el.closest('section, [role="region"], article') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').slice(0, 90) ?? '';
            out.push(`${t} || ${sec}`);
          }
        });
        return [...new Set(out)].slice(0, 8);
      });
      const mainTx = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');
      if (r === '/today' || r === '/tasks') tiles[r] = (mainTx.match(/(TO BILL|To bill|CRITICAL RESULTS|Critical results).{0,80}/gi) ?? []).join(' | ').slice(0, 300);
      append('didntload.jsonl', { cfg: CFG26, login: login.key, route: r.replace(SHAMIKA, 'S'), at, found, notForRole: (mainTx.match(/Not available for your role\./g) ?? []).length });
    }
    append('didntload.jsonl', { cfg: CFG26, login: login.key, tiles, billCriticalRequests: reqs, console403, aborted });
    await ctx.close();
  });
}

// ---------------------------------------------------------------- VERIFY26 BUG-0225: no order entry for sign = cosign personas
const ORDER_ENTRY = /^(New order|Place an order|Add order|Add medicine|Renew |Change dose|Order .* again|Prescribe|Review (order|\d+ orders?)$|Sign (order|\d+ orders?)$|Stop (Albendazole|Complete blood|Haemoglobin|Hemoglobin|White blood))/;
for (const login of RUN_LOGINS.filter((l) => ['login-nurse', 'login-pharmacist', 'login-doctor'].includes(l.key))) {
  test(`@noorder ${login.key}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const api = await adminApi();
    const p = await restPatient(api, { visit: true, orders: true });
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP26[0], height: VP26[1] }, THEME26, true);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
    const found: Record<string, Array<string>> = {};
    for (const r of ['orders', 'medicines', 'summary', 'results']) {
      await go(page, `/patient/${p.uuid}/${r}`);
      for (let k = 0; k < 8; k++) {
        await page.mouse.wheel(0, 900);
        await page.waitForTimeout(300);
      }
      const names = await controlNames(page);
      // Actions menus on medicine rows hold Renew / Change dose
      if (await tapNamed(page, /^Actions for Albendazole/)) names.push(...(await controlNames(page)).map((x) => `[actions] ${x}`));
      await page.keyboard.press('Escape').catch(() => undefined);
      found[r] = [...new Set(names.filter((x) => ORDER_ENTRY.test(x.replace(/^\[actions\] /, ''))))];
    }
    await go(page, `/patient/${p.uuid}/summary`);
    if (await tapNamed(page, /^Finish visit$/)) {
      await page.waitForTimeout(2500);
      found['finish visit sheet'] = [...new Set((await controlNames(page)).filter((x) => /Prescri|New order|Add medicine/.test(x)))];
      await page.keyboard.press('Escape').catch(() => undefined);
    } else found['finish visit sheet'] = ['(no Finish visit button)'];
    const any = Object.values(found).some((v) => v.length && !v[0].startsWith('(no'));
    const expectNone = login.key !== 'login-doctor';
    append('noorder.jsonl', { run: RUN, cfg: CFG26, login: login.key, found, verdict: expectNone ? (any ? 'FAIL (order entry visible)' : 'PASS (no order entry)') : any ? 'PASS (control: doctor sees order entry)' : 'CHECK (doctor sees none)', pageErrors: errs, aborted, shot: await shot(page, `noorder-${CFG26}-${login.key}`) });
    await ctx.close();
    const left = await sweep(api, `noorder ${login.key}`);
    expect(left).toBe(0);
    await api.dispose();
  });
}
