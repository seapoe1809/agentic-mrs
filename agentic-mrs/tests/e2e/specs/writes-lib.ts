/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Shared data + drivers for writes.spec.ts and uploads.spec.ts (split from ui-tester-verify26-writes.spec.ts, TASK-0068):
 * admin REST data setup / cleanup (generated "Ivo Zzwa..." patients only), text / HTTP watchers, per-button drivers.
 */
import * as fs from 'fs';
import * as path from 'path';
import { request as pwRequest } from '@playwright/test';
import { BASE, FHIR, LOCATION, REST, RUN_OUT, SPA, expect, test, type APIRequestContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';
import { LOGINS, OUT, append, newCtx, personaFile, shot } from './persona-lib';

/** SWEEP_ALL=1: also void (and purge attachments of) every test patient on the server. Only when no other tester runs. */
const SWEEP_ALL = process.env.SWEEP_ALL === '1' && !process.env.SWEEP_OWN_ONLY;

// E2E_PREFIX: a second tester at the same time uses another family name, so a sweep by name never meets the other's patients
export const PREFIX = process.env.E2E_PREFIX || 'Zzwa';
// admin REST that also accepts the :8443 dev certificate (fixtures.adminApi does not)
// SEC[P2|SECRETS|SEC-0185]: dev default admin credentials for test data setup/cleanup (dev server only, same as fixtures.ts); CI must inject them from a secret store
export const adminApi = () =>
  pwRequest.newContext({ ignoreHTTPSErrors: true, extraHTTPHeaders: { Authorization: 'Basic ' + Buffer.from(`${process.env.AGENTICMRS_USER ?? 'admin'}:${process.env.AGENTICMRS_PASSWORD ?? 'Admin123'}`).toString('base64'), Accept: 'application/json' } });
export const IDGEN_SOURCE = '8549f706-7e85-4c1d-9424-217d50a2988b';
export const OPENMRS_ID = '05a29f94-c0ed-11e2-94be-8c13b969e334';
export const FACILITY_VISIT = '7b0f5697-27e3-40c4-8bae-f4049abfb4ed';
export const ORDER_ET = '39da3525-afe4-45ff-8977-c53b7b359158';
export const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
export const OUTPATIENT = '6f0c9a92-6f24-11e3-af88-005056821db0';
export const WBC = '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const HB = '21AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const CIEL = (n: number) => `${n}${'A'.repeat(36 - String(n).length)}`;
export const ALBENDAZOLE = { drug: '37302e59-9824-4ec3-a8f7-6b491a5ee183', concept: '70439AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
export const ERR =
  /^(Not (saved|signed|uploaded|admitted|recorded\. Try|linked|booked|started\. Try|stopped|dispensed|paused|closed|deleted|added|updated|enrolled|changed|discharged|transferred|checked in)\b|.*\b(wasn't (added|moved|booked|saved)|didn't (save|update|work)|not linked yet|not (saved|uploaded|admitted)\. Try)\b|You don't have access|Not available for your role|Something went wrong|Couldn't |Could not |Privileges required)/i;
export const SUPERVISOR = /supervis|co-?sign|countersign|needs (a )?(doctor|review)|sign-?off by/i;

export const ONLY_LOGINS = (process.env.V25_LOGINS ?? '').split(',').filter(Boolean);
export const RUN_LOGINS = ONLY_LOGINS.length ? LOGINS.filter((l) => ONLY_LOGINS.includes(l.key)) : LOGINS;
export const ONLY = (process.env.V25_ONLY ?? '').split(',').filter(Boolean);
export const VP26 = (process.env.V26_VP ?? '390x844').split('x').map(Number);
export const THEME26 = (process.env.V26_THEME ?? 'light') as 'light' | 'dark';
export const CFG26 = `${VP26[0]}x${VP26[1]}-${THEME26}`;
export const RUN = `${new Date().toISOString().slice(0, 19)} ${CFG26}`;

export async function j(api: APIRequestContext, u: string) {
  const r = await api.get(u);
  try {
    return JSON.parse(await r.text());
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------- data (admin REST)
export interface Pt {
  uuid: string;
  name: string;
  family: string;
  visit?: string;
  orders: Record<string, string>;
}
export let seq = 0;
export const toClean = new Set<string>();
export async function providerOf(api: APIRequestContext) {
  const s = await j(api, `${REST}/session?v=custom:(user:(uuid))`);
  return (await j(api, `${REST}/provider?user=${s.user.uuid}&v=custom:(uuid)`)).results[0].uuid as string;
}
export async function restPatient(api: APIRequestContext, o: { visit?: boolean; orders?: boolean } = {}): Promise<Pt> {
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
export async function queuesHere(api: APIRequestContext) {
  return ((await j(api, `${REST}/queue?location=${LOCATION}&v=custom:(uuid,display,retired,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`)).results ?? []).filter(
    (q: any) => !q.retired && q.allowedStatuses.some((s: any) => /waiting/i.test(s.display)),
  );
}
export async function putInQueue(api: APIRequestContext, p: Pt) {
  const q = (await queuesHere(api))[0];
  const r = await api.post(`${REST}/visit-queue-entry`, {
    data: {
      visit: { uuid: p.visit },
      queueEntry: { status: { uuid: q.allowedStatuses.find((s: any) => /waiting/i.test(s.display)).uuid }, priority: { uuid: q.allowedPriorities[0].uuid }, queue: { uuid: q.uuid }, patient: { uuid: p.uuid }, startedAt: new Date(Date.now() - 60_000).toISOString() },
    },
  });
  return { status: r.status(), queue: q.display as string };
}
export const openEntries = async (api: APIRequestContext, p: string) =>
  ((await j(api, `${REST}/queue-entry?isEnded=false&patient=${p}&v=custom:(uuid,voided,status:(display),queue:(display))`)).results ?? []).filter((e: any) => !e.voided);

/** Voids / deletes everything on a Zzwa patient (or person), then the patient. Refuses any other name. */
export async function voidPatient(api: APIRequestContext, uuid: string): Promise<Array<string>> {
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
    if (!SWEEP_ALL) {
      done.push(`void attachment ${(await api.delete(`${REST}/attachment/${a.uuid}`)).status()}`); // no purge in a shared run
      continue;
    }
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
export async function sweep(api: APIRequestContext, tag: string) {
  // default: only this run's own patients, another tester may be running (VERIFY49-B voided 139 of VERIFY49-A's)
  const own = [...toClean];
  for (const u of toClean) {
    append('cleanup.jsonl', { run: RUN, tag, patient: u, done: await voidPatient(api, u) });
    toClean.delete(u);
  }
  if (!SWEEP_ALL) {
    let left = 0;
    for (const u of own) if ((await j(api, `${REST}/person/${u}?v=custom:(voided)`))?.voided === false) left++;
    return left;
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
export async function watchTexts(page: Page) {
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
export async function textsSince(page: Page, from: number): Promise<Array<string>> {
  const all: Array<string> = await page.evaluate(() => (window as any).__amrsTexts ?? []).catch(() => []);
  return all.slice(from);
}
export const textMark = async (page: Page) => (await page.evaluate(() => ((window as any).__amrsTexts ?? []).length).catch(() => 0)) as number;

export async function go(page: Page, p: string) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"], [aria-busy="true"]'), undefined, { timeout: 20_000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
}

/** Clicks the first visible control (page or scope) whose accessible-ish name matches. */
export async function tapNamed(page: Page, re: RegExp, scopeSel?: string): Promise<boolean> {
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
export const DIALOG = '[role="dialog"]';
export const dlg = (page: Page) => page.getByRole('dialog').last();
/** Every radiogroup in the last dialog with nothing checked: pick its first option. */
export async function pickDefaults(page: Page) {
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
export async function controlNames(page: Page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('button, a[href], [role="button"], [role="radio"], [role="tab"]'))
      .filter((e) => (e as HTMLElement).getBoundingClientRect().height > 0)
      .map((e) => (e.getAttribute('aria-label') || (e as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 80),
  );
}

export class StepError extends Error {}
export const need = (ok: boolean, what: string) => {
  if (!ok) throw new StepError(what);
};

export interface Ctx {
  page: Page;
  api: APIRequestContext;
  P: Pt;
  Q: Pt;
  login: string;
  state: Record<string, any>;
}
export interface Flow {
  id: string;
  /** VERIFY26: switch that decides whether the flow runs (default = id). */
  gate?: string;
  /** Entry button: if it is not on screen after `open`, verdict HIDDEN. */
  run: (c: Ctx) => Promise<{ ok: RegExp; note?: string; server?: () => Promise<unknown> }>;
}

export const SUMMARY = (c: Ctx, p = c.P) => go(c.page, `/patient/${p.uuid}/summary`);
export const entry = async (c: Ctx, re: RegExp) => {
  if (!(await tapNamed(c.page, re))) throw new HiddenError(re.source);
};
export class HiddenError extends Error {}

/** VERIFY28: on a "Review and send" step, makes sure a cosigner is chosen (type-ahead "Lo" -> first doctor) and taps Send. */
export async function sendForCosign(c: Ctx, key: string): Promise<boolean> {
  const send = c.page.getByRole('button', { name: /^Send (for cosign|\d+ orders? for cosign)$/ });
  await c.page.waitForTimeout(1500);
  if (!(await send.isVisible().catch(() => false))) return false;
  const chosen = c.page.getByTestId('cosigner-chosen');
  if (!(await chosen.isVisible().catch(() => false))) {
    const cb = c.page.getByRole('combobox', { name: 'Cosigning doctor' });
    await cb.pressSequentially('Lo', { delay: 60 });
    await c.page.getByRole('option', { name: /Doctor/ }).first().click();
  }
  c.state[key] = (await chosen.innerText().catch(() => '')).replace(/\s+/g, ' ');
  await send.click();
  return true;
}

/** VERIFY27: the medicine form (search, pick, dose, frequency, duration, quantity), shared by order.new (drug-only) and medicine.add. */
export async function fillDrug(c: Ctx, query: string, pick: RegExp) {
  await c.page.getByRole('searchbox', { name: 'Search medicines' }).fill(query);
  await c.page.getByRole('radio', { name: pick }).first().click();
  const dose = c.page.getByLabel('Dose', { exact: true });
  if (await dose.isVisible().catch(() => false)) await dose.fill('1');
  await c.page.getByRole('radio', { name: 'Once daily' }).or(c.page.getByRole('button', { name: 'Once daily' })).first().click().catch(() => undefined);
  await c.page.getByRole('radio', { name: '3 days' }).or(c.page.getByRole('button', { name: '3 days' })).first().click().catch(() => undefined);
  const qty = c.page.getByLabel('Quantity to dispense', { exact: true });
  if ((await qty.count()) && !(await qty.first().inputValue().catch(() => ''))) await qty.first().fill('3');
}

export const FLOWS: Array<Flow> = [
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
      // VERIFY27 (TASK-0067): a drug-only persona (pharmacist, order_types ["drug"]) gets Medicines without a tab row
      await c.page.getByRole('searchbox', { name: /^Search (tests|medicines)$/ }).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
      c.state.orderNewTabs = (await controlNames(c.page)).filter((x) => ['Labs', 'Sets', 'Meds', 'Other', 'Refer'].includes(x));
      const drugOnly = !(await c.page.getByRole('radio', { name: 'Labs' }).isVisible().catch(() => false)) && (await c.page.getByRole('searchbox', { name: 'Search medicines' }).isVisible().catch(() => false));
      c.state.orderNewDrugOnly = drugOnly;
      if (drugOnly) {
        await fillDrug(c, 'Allegra 60', /^Allegra 60mg\b/);
      } else {
        await expect(c.page.getByRole('radio', { name: 'Labs' })).toBeChecked({ timeout: 20_000 });
        await c.page.getByRole('searchbox', { name: 'Search tests' }).fill('complete blood');
        await c.page.getByRole('radio', { name: 'Complete blood count panel', exact: true }).click();
      }
      need(await tapNamed(c.page, /^Review/), 'Review');
      // VERIFY28 (TASK-0070 live): a sign = cosign persona ends in Send for cosign (cosigner pre-filled or typed)
      if (await sendForCosign(c, 'orderNewCosign')) return { ok: /Sent to .* for cosign/, server: async () => (await j(c.api, `${REST}/agenticmrs/pendingorder?patient=${c.P.uuid}`)).results?.map((x: any) => `${x.status} -> ${x.cosigner?.display}`) };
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
      // VERIFY32: recorders land on Medicines › Due (TASK-0074); Add medicine is on the All medicines view
      const allMeds = c.page.getByRole('radio', { name: 'All medicines', exact: true }).or(c.page.getByRole('button', { name: 'All medicines', exact: true })).first();
      if (await allMeds.isVisible().catch(() => false)) await allMeds.click();
      await entry(c, /^Add medicine$/);
      await c.page.waitForTimeout(1500);
      const meds = c.page.getByRole('radio', { name: 'Meds' });
      if (await meds.isVisible().catch(() => false)) await meds.click();
      await fillDrug(c, 'Paracetamol 500', /^Paracetamol 500mg\b/);
      need(await tapNamed(c.page, /^Review/), 'Review');
      if (await sendForCosign(c, 'medicineAddCosign')) return { ok: /Sent to .* for cosign/, server: async () => (await j(c.api, `${REST}/agenticmrs/pendingorder?patient=${c.P.uuid}`)).results?.map((x: any) => `${x.status} -> ${x.cosigner?.display}`) };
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
      // VERIFY27: a drug-only persona has no Stop on test rows; it stops the medicine it ordered in order.new (Allegra 60)
      c.state.orderStopTestRows = (await controlNames(c.page)).filter((x) => /^Stop (Complete blood|Haemoglobin|Hemoglobin|White blood)/i.test(x));
      if (c.state.orderNewDrugOnly) {
        // Orders rows: Stop is on test rows only; a drug-only persona stops its medicine from the Medicines Actions menu
        await go(c.page, `/patient/${c.P.uuid}/medicines`);
        need(await tapNamed(c.page, /^Actions for Allegra/), 'Actions for Allegra');
        await entry(c, /^Stop Allegra/i);
      }
      else if (!(await tapNamed(c.page, /^Stop Complete blood count/i))) await entry(c, /^Stop (Haemoglobin|Hemoglobin|White blood cells)/i);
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
      await c.page.screenshot({ path: path.join(OUT, 'screens', `writes-${CFG26}-${c.login}-family-full.png`), fullPage: true }).catch(() => undefined);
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

export const NOT_EXERCISED: Record<string, string> = {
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
  'order.acknowledge': 'VERIFY28: driven in order-ack.spec.ts (module 1.4.1 live)',
  'order.submitForCosign': 'VERIFY28: driven in cosign.spec.ts (here via order.new / medicine.add for the nurse)',
  'order.cosign': 'VERIFY28: driven in cosign.spec.ts',
  'nav.cosignInbox': 'VERIFY28: navigation, driven in cosign.spec.ts',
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

export interface Fail {
  m: string;
  url: string;
  status: number;
  body: string;
}
export const accepted: Array<string> = [];
export function watchHttp(page: Page) {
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
export const isPrivilege = (f: Fail) => f.status === 403 || /Privileges required|not authorized|Unauthorized|APIAuthentication/i.test(f.body);

