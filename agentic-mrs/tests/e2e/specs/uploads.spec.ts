/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester uploads (BUG-0211; split from ui-tester-verify26-writes.spec.ts @uploads, TASK-0068): per persona login x
 * gateway port x file, photo / PDF upload on Results and Records; every attachment is deleted and the patient voided.
 * Needs the fixture files: python3 -I tests/e2e/tools/upload_fixtures.py tests/e2e/artifacts/$E2E_RUN/fixtures
 * Env: V25_LOGINS (default all 7). Run: npx playwright test specs/uploads.spec.ts --project=phone-390x844-light
 * Results: tests/e2e/artifacts/$E2E_RUN/results/uploads.jsonl (default E2E_RUN=latest).
 */
import * as fs from 'fs';
import * as path from 'path';
import { BASE, FHIR, LOCATION, REST, RUN_OUT, SPA, expect, test, type APIRequestContext, type Locator, type Page } from '../fixtures';
import { LOGINS, OUT, append, newCtx, personaFile, shot } from './persona-lib';
import {
  ALBENDAZOLE,
  CFG26,
  CIEL,
  CLINICIAN_ROLE,
  DIALOG,
  ERR,
  FACILITY_VISIT,
  FLOWS,
  Flow,
  HB,
  HiddenError,
  IDGEN_SOURCE,
  NOT_EXERCISED,
  ONLY,
  ONLY_LOGINS,
  OPENMRS_ID,
  ORDER_ET,
  OUTPATIENT,
  PNG,
  PREFIX,
  RUN,
  RUN_LOGINS,
  SUMMARY,
  SUPERVISOR,
  StepError,
  THEME26,
  VP26,
  WBC,
  accepted,
  adminApi,
  controlNames,
  dlg,
  entry,
  go,
  isPrivilege,
  j,
  need,
  openEntries,
  pickDefaults,
  providerOf,
  putInQueue,
  queuesHere,
  restPatient,
  seq,
  sweep,
  tapNamed,
  textMark,
  textsSince,
  toClean,
  voidPatient,
  watchHttp,
  watchTexts,
  type Ctx,
  type Fail,
  type Pt,
} from './writes-lib';


// ---------------------------------------------------------------- BUG-0211: uploads per persona x port x file
const FX = path.join(RUN_OUT, 'fixtures'); // make them: python3 -I tests/e2e/tools/upload_fixtures.py <that dir>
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
