/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY29 (BUG-0280 re-check): the `/cosign/:uuid` patient banner, as the doctor (cosigner).
 * Per config (V29_VP / V29_THEME, default 390x844 light). A generated "Ivo Zzwa…8" patient with a visit and one synthetic
 * allergy; the nurse login sends one CBC for cosign over REST. The doctor (read-only context: chart writes are aborted):
 *  1. three entry paths (deep link, in-app from /cosign, from the chart Orders "Awaiting cosign"): the banner shows the name,
 *     "M · N y · <ID>" and the allergy chip; a Patient/{uuid} read is in the network log; Cosign / Edit and cosign / Return on.
 *  2. throttled Patient read (6 s): skeleton role=status, loading note, the three actions disabled, a Cosign tap sends nothing;
 *     then the banner loads and the actions turn on.
 *  3. Patient read aborted: the error + Try again, note "Cosign is off…", actions disabled; axe; then Try again recovers.
 *  4. axe (serious / critical) on the loaded /cosign/:uuid.
 * Results: results/v29-banner.jsonl. Pending rows: tools/verify28_cleanup.py <run dir> (cosign-created.jsonl).
 */
import { LOCATION, REST, SPA, test, type Page } from '../fixtures';
import { append, axe, newCtx, shot } from './persona-lib';
import { CLINICIAN_ROLE, ORDER_ET, OUTPATIENT, adminApi, go, j, restPatient, sweep, tapNamed } from './writes-lib';

const VP = (process.env.V29_VP ?? '390x844').split('x').map(Number);
const THEME = (process.env.V29_THEME ?? 'light') as 'light' | 'dark';
const CFG = `${VP[0]}x${VP[1]}-${THEME}`;
const OTHER = '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const MILD = '1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const PATIENT_READ = /\/ws\/(fhir2\/R4\/Patient\/|rest\/v1\/patient\/)[0-9a-f-]{36}/;

test(`@v29banner ${CFG}`, async ({ browser }) => {
  test.setTimeout(900_000);
  const api = await adminApi();
  const P = await restPatient(api, { visit: true });
  const ID: string = (await j(api, `${REST}/patient/${P.uuid}?v=custom:(identifiers:(identifier,preferred))`)).identifiers.find((x: any) => x.preferred)?.identifier ?? '';
  const allergen = `Zzwa test allergen ${Date.now().toString(36)}`;
  const al = await api.post(`${REST}/patient/${P.uuid}/allergy`, { data: { allergen: { allergenType: 'FOOD', codedAllergen: { uuid: OTHER }, nonCodedAllergen: allergen }, severity: { uuid: MILD }, reactions: [] } });
  const prov = async (u: string) => (await j(api, `${REST}/provider?user=${(await j(api, `${REST}/user?username=${u}&v=custom:(uuid)`)).results[0].uuid}&v=custom:(uuid)`)).results[0].uuid;
  const nurseProv = await prov('nurse');
  const docProv = await prov('doctor');
  const N = await newCtx(browser, 'login-nurse', { width: VP[0], height: VP[1] }, THEME, false);
  const r = await N.ctx.request.post(`${REST}/agenticmrs/pendingorder`, {
    data: {
      cosigner: docProv,
      note: 'VERIFY29 banner check (synthetic)',
      basket: { patient: P.uuid, encounterType: ORDER_ET, visit: P.visit, location: LOCATION, encounterProviders: [{ provider: nurseProv, encounterRole: CLINICIAN_ROLE }], obs: [], orders: [{ type: 'testorder', action: 'NEW', patient: P.uuid, careSetting: OUTPATIENT, orderer: nurseProv, concept: '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', urgency: 'ROUTINE' }] },
    },
  });
  const po = await r.json();
  append('cosign-created.jsonl', { cfg: CFG, kind: 'pending', label: 'v29 banner', uuid: po.uuid });
  append('v29-banner.jsonl', { cfg: CFG, setup: { patient: P.name, id: ID, allergy: al.status(), pending: r.status(), uuid: po.uuid } });
  await N.ctx.close();

  const D = await newCtx(browser, 'login-doctor', { width: VP[0], height: VP[1] }, THEME, true);
  const reads: Array<string> = [];
  const posts: Array<string> = [];
  const errs: Array<string> = [];
  const hook = (page: Page) => {
    page.on('request', (x) => {
      if (PATIENT_READ.test(x.url()) && x.url().includes(P.uuid)) reads.push(`${x.method()} ${x.url().replace(/^.*\/ws\//, '').slice(0, 110)}`);
      if (x.method() !== 'GET' && /pendingorder/.test(x.url())) posts.push(`${x.method()} ${x.url().replace(/^.*\/ws\//, '')}`);
    });
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
  };
  hook(D.page);
  const metaRe = new RegExp(`\\bM · \\d+ y · ${ID.replace(/[-]/g, '\\-')}`);
  const banner = async (page: Page) =>
    page.evaluate(() => {
      const b = document.querySelector('[data-testid="patient-banner-compact"]') as HTMLElement | null;
      const sk = document.querySelector('[role="status"][aria-busy="true"]') as HTMLElement | null;
      return { loaded: (b?.innerText ?? '').replace(/\s+/g, ' ').trim(), skeleton: sk ? sk.getAttribute('aria-label') : null };
    });
  const actions = async (page: Page) => {
    const st = async (re: RegExp) => {
      const b = page.getByRole('button', { name: re }).first();
      if (!(await b.count())) return 'absent';
      return (await b.isDisabled()) ? 'disabled' : 'enabled';
    };
    return { cosign: await st(/^Cosign$/), editAndCosign: await st(/^Edit and cosign$/), return: await st(/^Return to /) };
  };
  const waitBanner = async (page: Page, ms = 20_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const b = await banner(page);
      if (b.loaded.includes(P.name)) return { ms: Date.now() - t0, ...b };
      await page.waitForTimeout(200);
    }
    return { ms: -1, ...(await banner(page)) };
  };
  const judge = async (label: string, page: Page) => {
    const r0 = reads.length;
    const b = await waitBanner(page);
    const a = await actions(page);
    const text = b.loaded;
    const ok = text.includes(P.name) && metaRe.test(text) && text.includes(`Allergies: ${allergen}`) && a.cosign === 'enabled' && a.editAndCosign === 'enabled' && a.return === 'enabled';
    const row = { cfg: CFG, part: 'path', label, verdict: ok ? 'PASS' : 'FAIL', bannerMsAfterNav: b.ms, banner: text, actions: a, patientReadsSoFar: reads.length, newReadsWhileWaiting: reads.length - r0, shot: await shot(page, `v29-banner-${CFG}-${label}`) };
    append('v29-banner.jsonl', row);
    return row;
  };

  // 1. three entry paths
  const r1 = reads.length;
  await D.page.goto(`${SPA}/cosign/${po.uuid}`);
  const p1 = await judge('deep-link', D.page);
  const readsDeep = reads.slice(r1);
  await go(D.page, '/cosign');
  const r2 = reads.length;
  await tapNamed(D.page, new RegExp(`^${P.name},`));
  await D.page.waitForURL(/\/cosign\/[0-9a-f-]{36}/, { timeout: 15_000 }).catch(() => undefined);
  const p2 = await judge('in-app', D.page);
  const readsInApp = reads.slice(r2);
  await go(D.page, `/patient/${P.uuid}/orders`);
  await D.page.waitForTimeout(1500);
  const r3 = reads.length;
  await tapNamed(D.page, /To Test Doctor Login/);
  await D.page.waitForURL(/\/cosign\/[0-9a-f-]{36}/, { timeout: 15_000 }).catch(() => undefined);
  const p3 = await judge('from-orders', D.page);
  append('v29-banner.jsonl', { cfg: CFG, part: 'network', patientReadsDeepLink: readsDeep, patientReadsInApp: readsInApp, patientReadsFromOrders: reads.slice(r3) });

  // 4. axe on the loaded screen
  const v = await axe(D.page);
  append('v29-banner.jsonl', { cfg: CFG, part: 'axe', screen: 'doctor /cosign/:uuid (loaded)', verdict: v.length ? 'FAIL' : 'PASS', violations: v });

  // 2. throttled Patient read
  {
    const page = await D.ctx.newPage();
    hook(page);
    let held = 0;
    await page.route(PATIENT_READ, async (rt) => {
      if (rt.request().url().includes(P.uuid)) {
        held++;
        await new Promise((res) => setTimeout(res, 6000));
      }
      return rt.continue().catch(() => undefined);
    });
    const p0 = posts.length;
    await page.goto(`${SPA}/cosign/${po.uuid}`);
    await page.getByRole('button', { name: /^Cosign$/ }).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    const during = { banner: await banner(page), actions: await actions(page), note: /Loading the patient's name and ID/.test(await page.locator('body').innerText()) };
    const s1 = await shot(page, `v29-banner-${CFG}-throttled-loading`);
    const vLoading = await axe(page); // the skeleton (role=status) while the Patient read is held
    await page.getByRole('button', { name: /^Cosign$/ }).first().click({ force: true, timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(500);
    const postsDuring = posts.slice(p0);
    const after = await waitBanner(page, 20_000);
    const actsAfter = await actions(page);
    const ok =
      during.banner.skeleton === 'Loading patient' && during.note && during.actions.cosign === 'disabled' && during.actions.editAndCosign === 'disabled' && during.actions.return === 'disabled' && postsDuring.length === 0 && after.ms >= 0 && actsAfter.cosign === 'enabled' && vLoading.length === 0;
    append('v29-banner.jsonl', { cfg: CFG, part: 'throttled', verdict: ok ? 'PASS' : 'FAIL', held, during, axeWhileLoading: vLoading, postsFromCosignTap: postsDuring, after: { ...after, actions: actsAfter }, shots: [s1, await shot(page, `v29-banner-${CFG}-throttled-loaded`)] });
    await page.unroute(PATIENT_READ);
    await page.close();
  }

  // 3. Patient read aborted -> error + Try again -> recovers
  {
    const page = await D.ctx.newPage();
    hook(page);
    let aborted = 0;
    let block = true;
    await page.route(PATIENT_READ, async (rt) => {
      if (block && rt.request().url().includes(P.uuid)) {
        aborted++;
        return rt.abort('failed');
      }
      return rt.continue();
    });
    await page.goto(`${SPA}/cosign/${po.uuid}`);
    const errText = page.getByText("The patient's name and ID didn't load. Try again before you cosign or return this order.");
    await page.getByText("Cosign is off until the patient's name and ID load.").first().waitFor({ timeout: 45_000 }).catch(() => undefined);
    const shown = (await errText.count()) > 0;
    // the words actually shown above Try again (BUG-0300: duplicate en.json key)
    const errorWords = await page.evaluate(() => [...document.querySelectorAll('main *')].map((e) => (e as HTMLElement).innerText ?? '').filter((t) => /didn't load/.test(t) && t.length < 200).sort((a, b) => a.length - b.length)[0] ?? null);
    const body = await page.locator('body').innerText();
    const tryAgain = await page.getByRole('button', { name: /^Try again$/ }).count();
    const acts = await actions(page);
    const note = /Cosign is off until the patient's name and ID load\./.test(body);
    const s1 = await shot(page, `v29-banner-${CFG}-read-failed`);
    const vErr = await axe(page);
    block = false;
    await page.getByRole('button', { name: /^Try again$/ }).first().click().catch(() => undefined);
    const rec = await waitBanner(page, 20_000);
    const actsRec = await actions(page);
    const ok = shown && tryAgain >= 1 && note && acts.cosign === 'disabled' && acts.editAndCosign === 'disabled' && acts.return === 'disabled' && rec.ms >= 0 && actsRec.cosign === 'enabled' && vErr.length === 0;
    append('v29-banner.jsonl', { cfg: CFG, part: 'read-failed', verdict: ok ? 'PASS' : 'FAIL', aborted, errorShown: shown, errorWords, tryAgainButtons: tryAgain, note, actions: acts, axe: vErr, recovered: { ...rec, actions: actsRec }, shots: [s1, await shot(page, `v29-banner-${CFG}-read-failed-recovered`)] });
    await page.unroute(PATIENT_READ);
    await page.close();
  }

  append('v29-banner.jsonl', { cfg: CFG, part: 'summary', paths: [p1.verdict, p2.verdict, p3.verdict], pageErrors: errs, nonGetPendingOrderRequests: posts, readOnlyAborted: D.aborted });
  await D.ctx.close();
  await sweep(api, 'v29 banner');
  await api.dispose();
});

