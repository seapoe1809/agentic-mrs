/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY40 (TASK-0077 credentialing; episodes 1.8.1, bundle 0d2b5d03cc36, roles v12): Settings › Credentialing as
 * super_admin on the phone, against docs/design/screens/credentialing.md. SYNTHETIC only: providers "Test Verify-Forty" (X) and
 * "Test Alerts-Forty" (A) made by tests/e2e/tools/verify40_data.py setup <tag>, documents from verify40_data.py docs (generated,
 * the eval renderer), referee at example.org. Env: V40_TAG, V33_VP, V33_THEME. Rows -> results/v33.jsonl (flow V40-*) via rec();
 * taps -> results/v40-taps.jsonl. The mailto: navigation is intercepted (Chromium reports it as a failed request; no mail app).
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { REST, RUN_OUT, SPA, test, type Page } from '../fixtures';
import { append } from './persona-lib';
import { CFG, ax, ctxFor, failed, load, rec, sh, taps, zero } from './verify33-lib';

const TAG = process.env.V40_TAG ?? 'c390';
const F = load(`v40-${TAG}.json`);
const X = F.X as { provider: string; name: string; identifier: string };
const A = F.A as { provider: string; name: string; identifier: string };
const DOCS = path.join(RUN_OUT, 'cred-docs');
const TRUTH = JSON.parse(fs.readFileSync(path.join(DOCS, 'truth.json'), 'utf8'));
const CRED = /\/ws\/rest\/v1\/agenticmrs\/credentialing\//;
const SA = 'super_admin:' + JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.personas.local'), 'utf8')).password;
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

async function rest(url: string) {
  const r = await fetch(`${REST}/agenticmrs/credentialing/${url}`, { headers: { Authorization: 'Basic ' + Buffer.from(SA).toString('base64'), Accept: 'application/json' } });
  return r.ok ? r.json() : { status: r.status };
}
const dlg = (page: Page, title: string | RegExp) => page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: title }) }).last();
const words = async (page: Page, sel = 'main') => (await page.locator(sel).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
function tapRow(journey: string, n: number, spec: string, ok: boolean, detail: unknown = '') {
  append('v40-taps.jsonl', { cfg: CFG, journey, taps: n, spec, ok, detail });
  rec('V40-T', `${journey}: ${n} taps (spec ${spec})`, ok, detail);
}

test.describe(`VERIFY40 credentialing ${CFG}`, () => {
  test.setTimeout(900_000);

  test('C credentialing as super_admin: entry, home, detail, scan, documents, references, applications', async ({ browser }) => {
    const s = await ctxFor(browser, 'login-super_admin');
    const page = s.page;
    // every credentialing write and every AI read the phone sends, in order
    const writes: Array<{ m: string; url: string; status?: number; body?: string }> = [];
    const extracts: Array<{ status?: number; ct?: string }> = [];
    const mailtos: Array<string> = [];
    page.on('request', (r) => {
      if (r.url().startsWith('mailto:')) mailtos.push(r.url());
      if (CRED.test(r.url()) && r.method() !== 'GET') writes.push({ m: r.method(), url: r.url().split('/credentialing/')[1], body: (r.postData() ?? '').slice(0, 600) });
    });
    page.on('response', (r) => {
      if (CRED.test(r.url()) && r.request().method() !== 'GET') {
        const w = [...writes].reverse().find((x) => !x.status && r.url().endsWith(x.url));
        if (w) w.status = r.status();
      }
      if (/\/credential-extract$/.test(r.url())) extracts.push({ status: r.status(), ct: r.request().headers()['content-type'] });
    });
    const saving = () => writes.filter((w) => !/credential\/check$/.test(w.url));
    const csp: Array<string> = [];
    page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text().slice(0, 300)); });

    // ---- 1. Settings entry: More › Settings › Credentialing = 3 taps; badge = alerts total
    await page.goto(`${SPA}/more`);
    await page.getByRole('button', { name: /^Settings/ }).first().waitFor({ timeout: 45_000 });
    await page.goto(`${SPA}/today`);
    await page.waitForTimeout(2500);
    await zero(page);
    await page.getByRole('link', { name: 'More', exact: true }).or(page.getByRole('button', { name: 'More', exact: true })).first().click();
    await page.getByRole('button', { name: /^Settings/ }).first().click();
    const entry = page.getByRole('button', { name: /^Credentialing/ }).first();
    await entry.waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => /due/.test(document.body.innerText), undefined, { timeout: 15_000 }).catch(() => undefined);
    const al0 = await rest('alerts');
    const aria = await entry.getAttribute('aria-label');
    const badge = (await entry.innerText()).replace(/\s+/g, ' ');
    await sh(page, 'V40-settings');
    await ax(page, 'V40-E', 'Settings with Credentialing');
    rec('V40-E', `Settings shows "Staff administration" › Credentialing with badge "${al0.counts.total} due" (critical: expired present)`,
      (await page.getByRole('heading', { name: 'Staff administration' }).count()) > 0 && badge.includes(`${al0.counts.total} due`) && aria === `Credentialing, ${al0.counts.total} due for renewal`,
      { aria, badge, counts: al0.counts });
    await entry.click();
    await page.getByRole('heading', { name: /^Due for renewal/ }).first().waitFor({ timeout: 30_000 });
    const t1 = await taps(page);
    tapRow('More › Settings › Credentialing', t1, '3 from More', t1 === 3 && /\/settings\/credentialing$/.test(page.url()), { url: page.url().replace(/^.*\/spa/, '') });

    // ---- 2. Home: alerts first, ordered expired → ≤30 → ≤60 → ≤90, plain words; then staff + search
    const alertRows = async () => page.getByRole('list', { name: 'Due for renewal' }).locator(':scope > li').allInnerTexts();
    await page.getByRole('list', { name: 'Due for renewal' }).waitFor({ timeout: 20_000 });
    let rows = (await alertRows()).map((x) => x.replace(/\s+/g, ' '));
    const home = await words(page);
    const mine0 = rows.filter((x) => x.includes(A.name));
    rec('V40-H', 'alert rows for A in order expired (24 days ago) → ≤60 (45 days) → ≤90 (80 days), plain words, chips',
      mine0.length === 3 && /Malpractice \(professional liability\) insurance for Test Alerts-Forty expired 24 days ago\./.test(mine0[0]) && /Expired/.test(mine0[0])
        && /Recredentialing · Test General Hospital for Test Alerts-Forty is due in 45 days\./.test(mine0[1]) && /Within 60 days/.test(mine0[1])
        && /BLS certification for Test Alerts-Forty expires in 80 days\./.test(mine0[2]) && /Within 90 days/.test(mine0[2]),
      { rows });
    rec('V40-H', 'count line "1 expired · 1 within 60 days · 1 within 90 days." and Due for renewal before Staff',
      home.includes('1 expired · 1 within 60 days · 1 within 90 days.') && home.indexOf('Due for renewal') < home.indexOf('Staff'), { home: home.slice(0, 400) });
    const search = page.getByRole('searchbox', { name: 'Search staff' }).or(page.getByPlaceholder('Search by name or ID')).first();
    const staffRows = async () => (await page.getByRole('list', { name: 'Staff' }).locator(':scope > li').allInnerTexts().catch(() => [])).map((x) => x.replace(/\s+/g, ' '));
    const all = await staffRows();
    await search.fill('verify-forty');
    const s1 = await staffRows();
    await search.fill('AMRS-V40A');
    const s2 = await staffRows();
    await search.fill('vérify');
    const s3 = await staffRows();
    await search.fill('zzz');
    const none = await page.getByText('No staff match “zzz”.').isVisible().catch(() => false);
    await sh(page, 'V40-home-search-nomatch');
    await search.fill('');
    rec('V40-H', 'search: name, ID, accent-insensitive, no match line',
      all.length >= 2 && s1.length === 1 && s1[0].includes(X.name) && s2.length === 1 && s2[0].includes(A.name) && s3.length === 1 && s3[0].includes(X.name) && none,
      { all: all.length, s1, s2, s3, none });
    rec('V40-H', 'staff row X: "No records yet" chip, A: worst status Expired',
      (all.find((x) => x.includes(X.name)) ?? '').includes('No records yet') && (all.find((x) => x.includes(A.name)) ?? '').includes('Expired'), { x: all.find((x) => x.includes(X.name)), a: all.find((x) => x.includes(A.name)) });
    await sh(page, 'V40-home');
    await ax(page, 'V40-H', 'Credentialing home');

    // ---- 3. Staff detail: every section
    await zero(page);
    await page.getByRole('list', { name: 'Staff' }).getByRole('button', { name: new RegExp(X.name) }).first().click();
    await page.getByRole('heading', { name: 'Licences' }).first().waitFor({ timeout: 30_000 });
    const t3 = await taps(page);
    const det = await words(page);
    const heads = ['Licences', 'DEA and controlled substances', 'Board certifications', 'Other credentials', 'Applications', 'References', 'Documents'];
    const have = [];
    for (const h of heads) have.push([h, (await page.getByRole('heading', { name: h }).count()) > 0]);
    rec('V40-D', 'staff detail: summary card (ID, Licence no., Issued by, Licence expiry, NPI, Verified on) + 7 sections + empty lines',
      have.every((x) => x[1]) && ['ID', 'Licence no.', 'Issued by', 'Licence expiry', 'NPI', 'Verified on'].every((k) => det.toLowerCase().includes(k.toLowerCase())) && det.includes(X.identifier)
        && det.includes('No licences yet.') && det.includes('No references yet.') && page.url().endsWith(`/settings/credentialing/${X.provider}`),
      { have, det: det.slice(0, 700) });
    tapRow('Home › staff member', t3, '1', t3 === 1);
    await sh(page, 'V40-detail-empty');
    await ax(page, 'V40-D', 'staff detail (empty)');

    const pick = async (button: ReturnType<Page['getByRole']>, file: string | { name: string; mimeType: string; buffer: Buffer }) => {
      const fc = page.waitForEvent('filechooser', { timeout: 10_000 });
      await button.click();
      await (await fc).setFiles(typeof file === 'string' ? path.join(DOCS, file) : file);
    };
    const readDone = async (d: ReturnType<typeof dlg>) => {
      await d.getByText('Reading the document…').waitFor({ timeout: 10_000 }).catch(() => undefined);
      await d.getByText(/Filled in from the document|Couldn't read|not available/).first().waitFor({ timeout: 95_000 });
      await page.waitForTimeout(1500); // the /credential/check after the pre-fill
    };

    // ---- 4. Add licence via Scan document (PDF with a text layer)
    await page.getByRole('button', { name: 'Add to Licences' }).click();
    let d = dlg(page, 'Add licence');
    await d.waitFor();
    const w0 = saving().length;
    await pick(d.getByRole('button', { name: 'Scan document' }), 'licence.pdf');
    await readDone(d);
    const licTxt = (await d.innerText()).replace(/\s+/g, ' ');
    const sugg = await d.getByText('Suggested — check it', { exact: true }).count();
    const num = await d.getByLabel('Number').inputValue();
    rec('V40-L', 'licence PDF: AI pre-fill marked "Suggested — check it", name on the document, number = the PDF',
      sugg >= 4 && licTxt.includes('Name on the document: Test Verify-Forty') && num === TRUTH.licence.number && extracts.length === 1 && extracts[0].ct === 'application/pdf',
      { sugg, num, extracts, txt: licTxt.slice(0, 600) });
    rec('V40-L', 'nothing saved before Save (only /credential/check)', saving().length === w0, { writes: saving().slice(w0) });
    await sh(page, 'V40-licence-prefill');
    await ax(page, 'V40-L', 'Add licence, AI pre-fill');
    await d.getByRole('button', { name: /^Save$|^Save anyway$/ }).click();
    await page.waitForTimeout(2500);
    if (await d.getByRole('button', { name: 'Save anyway' }).isVisible().catch(() => false)) await d.getByRole('button', { name: 'Save anyway' }).click();
    await page.waitForTimeout(3000);
    const licSave = saving().slice(w0);
    const licAfter = (await d.innerText().catch(() => '(sheet closed)')).replace(/\s+/g, ' ');
    const stored = (await rest(`credential?provider=${X.provider}`)).results ?? [];
    await sh(page, 'V40-licence-save');
    rec('V40-L', 'Save stores the licence (POST /credential 201, then the document)', licSave.some((w) => w.m === 'POST' && /^credential$/.test(w.url) && w.status === 201) && stored.some((c: any) => c.type === 'medical_licence'),
      { licSave: licSave.map((w) => `${w.m} ${w.url} ${w.status}`), stored: stored.map((c: any) => c.type), sheet: licAfter.slice(0, 500) });
    if (await d.isVisible().catch(() => false)) {
      await d.getByRole('button', { name: 'Cancel' }).click();
      const dg = page.getByRole('dialog').filter({ hasText: 'Discard what you entered?' });
      if (await dg.isVisible().catch(() => false)) await dg.getByRole('button', { name: 'Discard' }).click();
    }
    await page.waitForTimeout(1000);

    // ---- 5. DEA: wrong check digit refused; then the right certificate, one suggestion edited away, Save
    await zero(page);
    await page.getByRole('button', { name: 'Add to DEA and controlled substances' }).click();
    d = dlg(page, 'Add DEA or controlled-substance registration');
    await d.waitFor();
    const w1 = saving().length;
    await pick(d.getByRole('button', { name: 'Scan document' }), 'deabad.jpg');
    await readDone(d);
    const digitMsg = "This DEA number's last digit doesn't match. Check the number on the certificate.";
    await sh(page, 'V40-dea-bad-prefill');
    await ax(page, 'V40-B', 'DEA sheet, wrong check digit');
    await d.getByRole('button', { name: /^Save$|^Save anyway$/ }).click();
    await page.waitForTimeout(2500);
    const badAfter = (await d.innerText()).replace(/\s+/g, ' ');
    const inv = await d.getByLabel('DEA number').getAttribute('aria-invalid');
    await sh(page, 'V40-dea-bad-after-save');
    rec('V40-B', 'wrong DEA check digit: the plain sentence under the DEA number field (aria-invalid), Save refused, nothing stored',
      (await d.getByLabel('DEA number').inputValue()) === TRUTH.deabad.number && badAfter.includes(digitMsg) && inv === 'true' && saving().length === w1 && (await d.isVisible()),
      { inv, writes: saving().slice(w1), txt: badAfter.slice(0, 2500) });
    // spec §4.4: "Fix this before saving:" lists every check in plain words, the field ones ALSO under the field
    const summary = d.getByRole('alert').filter({ hasText: 'Fix this before saving:' });
    const sumTxt = (await summary.innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('V40-B', 'after Save: "Fix this before saving:" summary lists the check-digit sentence (spec §4.4)', sumTxt.includes(digitMsg), { sumTxt, summaries: await summary.count() });
    // the field error's colour: the number still holds the AI suggestion; compare with the State field's own required error
    const hintColour = async (label: string) => d.getByLabel(label).evaluate((el) => {
      const id = el.getAttribute('aria-describedby') ?? '';
      const h = id ? document.getElementById(id.split(' ')[0]) : null;
      return h ? { text: (h as HTMLElement).innerText.slice(0, 90), color: getComputedStyle(h).color, cls: h.className } : null;
    }).catch(() => null);
    const cNum = await hintColour('DEA number');
    const cJur = await hintColour('State or country');
    rec('V40-B', 'the check-digit error under the DEA number is in the error colour (same as the State field error), not the "Suggested" colour',
      Boolean(cNum && cJur) && cNum!.color === cJur!.color, { cNum, cJur });
    // replace the file with the right certificate (Remove, then Scan document again)
    await d.getByRole('button', { name: 'Remove', exact: true }).click();
    await zero(page);
    const tDea0 = 1; // the Add tap that opened this sheet (counted above before the bad file)
    await pick(d.getByRole('button', { name: 'Scan document' }), 'dea20.jpg');
    await readDone(d);
    const good = (await d.innerText()).replace(/\s+/g, ' ');
    const deaNum = await d.getByLabel('DEA number').inputValue();
    const exp = await d.getByLabel('Expires on').inputValue();
    const sched = await d.getByRole('group', { name: 'Schedules' }).getByRole('button').evaluateAll((els) => els.map((e) => `${(e as HTMLElement).innerText.replace(/[✓\s]/g, '')}=${e.getAttribute('aria-pressed')}`));
    rec('V40-S', 'DEA JPG pre-fill: number, expiry (today + 20), all 6 schedules pressed, "Suggested — check it" hints, nothing saved',
      deaNum === TRUTH.dea20.number && exp === TRUTH.dea20.expiresOn && sched.every((x) => x.endsWith('=true')) && sched.length === 6 && (await d.getByText('Suggested — check it', { exact: true }).count()) >= 4 && saving().length === w1,
      { deaNum, exp, sched, txt: good.slice(0, 500) });
    // the AI gave no State or country (address line): the admin types it (a real tap); a test-only edit of "Issued by" uses fill (no tap)
    const jur = d.getByLabel('State or country');
    const jurBefore = await jur.inputValue();
    await jur.click();
    await page.keyboard.type('Testland');
    await d.getByLabel('Issued by').fill('Drug Enforcement Administration (edited)');
    await sh(page, 'V40-dea-prefill');
    await ax(page, 'V40-S', 'DEA sheet, AI pre-fill');
    const toastP = page.getByText(/^Saved\./).first().waitFor({ timeout: 30_000 }).then(() => 'Saved.').catch(() => '');
    await d.getByRole('button', { name: /^Save$/ }).click();
    await page.waitForTimeout(2500);
    let anyway = 0;
    const warnTxt = (await d.innerText().catch(() => '')).replace(/\s+/g, ' ');
    if (await d.getByRole('button', { name: 'Save anyway' }).isVisible().catch(() => false)) {
      anyway = 1;
      await d.getByRole('button', { name: 'Save anyway' }).click();
    }
    const savedToast = await toastP;
    await page.waitForTimeout(2500);
    const tDea = (await taps(page)) + tDea0 + 1; // + the OS file pick (one tap in the chooser)
    const deaW = saving().slice(w1);
    const creds = ((await rest(`credential?provider=${X.provider}`)).results ?? []).filter((c: any) => c.type === 'dea');
    const docs = ((await rest(`document?provider=${X.provider}`)).results ?? []) as Array<any>;
    const deaDoc = docs.find((x) => creds[0] && x.owner?.uuid === creds[0].uuid);
    const ex = deaDoc?.extraction;
    rec('V40-S', 'Save: POST /credential 201 → POST /document 201 (owner = the credential) → POST /document/{uuid}/extraction 200, toast "Saved."',
      savedToast === 'Saved.' && deaW.map((w) => `${w.m} ${w.url.replace(/[0-9a-f-]{36}/g, '{u}')} ${w.status}`).join(' | ').includes('POST credential 201 | POST document 201 | POST document/{u}/extraction 200'),
      { deaW: deaW.map((w) => `${w.m} ${w.url} ${w.status}`), savedToast, warn: anyway ? warnTxt.slice(0, 400) : '' });
    rec('V40-S', 'stored DEA = the reviewed values (number, Testland, expiry, schedules, Issued by edited)',
      creds.length === 1 && creds[0].number === TRUTH.dea20.number && creds[0].jurisdiction === 'Testland' && creds[0].expiresOn === TRUTH.dea20.expiresOn
        && JSON.stringify(creds[0].deaSchedules) === JSON.stringify(TRUTH.dea20.deaSchedules) && creds[0].issuingAuthority === 'Drug Enforcement Administration (edited)' && creds[0].alertLevel === '30' && creds[0].daysLeft === 20,
      { cred: creds[0], jurBefore });
    const exf = ex?.fields ?? {};
    rec('V40-S', 'extraction stored accepted with ONLY the kept suggestions (no issuingAuthority: edited away; no jurisdiction: typed) + holder name',
      Boolean(ex) && ex.acceptedBy && exf.number === TRUTH.dea20.number && exf.expiresOn === TRUTH.dea20.expiresOn && exf.issuedOn === TRUTH.dea20.issuedOn && exf.type === 'dea'
        && Array.isArray(exf.deaSchedules) && !('issuingAuthority' in exf) && !('jurisdiction' in exf) && /verify-forty/i.test(String(exf.holderName ?? '')) && deaDoc.mimeType === 'image/jpeg'
        && deaDoc.sha256 === sha(fs.readFileSync(path.join(DOCS, 'dea20.jpg'))),
      { ex, doc: deaDoc && { mime: deaDoc.mimeType, size: deaDoc.sizeBytes, sha: deaDoc.sha256 } });
    tapRow('Add a DEA from a scan (Add, Scan document, pick, State field, Save' + (anyway ? ', Save anyway' : '') + ')', tDea, '4–5 plus checks', tDea <= 5 + anyway + 1,
      { note: 'spec 4–5 = Add + Scan + pick (1–2) + Save; +1 field tap: the AI returns no State for a DEA certificate (address only)', anyway });

    // the DEA row and the alert
    await page.getByRole('heading', { name: 'DEA and controlled substances' }).first().waitFor();
    const deaRow = (await page.getByRole('list', { name: 'DEA and controlled substances' }).innerText().catch(() => '')).replace(/\s+/g, ' ');
    rec('V40-X', 'DEA row: number · Testland · Schedules, "Expires in 20 days", chips Active + Within 30 days', deaRow.includes(TRUTH.dea20.number) && deaRow.includes('Expires in 20 days') && deaRow.includes('Within 30 days') && deaRow.includes('Active') && deaRow.includes('Schedules 2, 2N, 3, 3N, 4, 5'), { deaRow });
    const banner = await words(page);
    rec('V40-X', 'detail banner "1 due soon. Start the renewal."', banner.includes('1 due soon. Start the renewal.'), { banner: banner.slice(0, 200) });
    await sh(page, 'V40-detail-dea');
    await ax(page, 'V40-X', 'staff detail with DEA');

    // ---- 6. Client refusals: > 10 MB and HEIC, before anything is sent
    await page.getByRole('button', { name: 'Add to Other credentials' }).click();
    d = dlg(page, 'Add credential');
    await d.waitFor();
    const e0 = extracts.length;
    const w2 = writes.length;
    await pick(d.getByRole('button', { name: 'Scan document' }), 'big.png');
    await page.waitForTimeout(800);
    const bigMsg = await d.getByText('This file is too big. The limit is 10 MB.').isVisible().catch(() => false);
    await sh(page, 'V40-refuse-big');
    await pick(d.getByRole('button', { name: 'Scan document' }), { name: 'IMG_0001.heic', mimeType: 'image/heic', buffer: fs.readFileSync(path.join(DOCS, 'photo.heic')) });
    await page.waitForTimeout(800);
    const heicMsg = await d.getByText('Use a PDF, JPG or PNG file.').isVisible().catch(() => false);
    await pick(d.getByRole('button', { name: 'Scan document' }), { name: 'IMG_0002.HEIC', mimeType: '', buffer: fs.readFileSync(path.join(DOCS, 'photo.heic')) });
    await page.waitForTimeout(800);
    const heic2 = await d.getByText('Use a PDF, JPG or PNG file.').isVisible().catch(() => false);
    await sh(page, 'V40-refuse-heic');
    await ax(page, 'V40-F', 'Add credential, file refused');
    rec('V40-F', 'file > 10 MB: "This file is too big. The limit is 10 MB."; HEIC (image/heic and no type): "Use a PDF, JPG or PNG file."; nothing sent',
      bigMsg && heicMsg && heic2 && extracts.length === e0 && writes.length === w2 && (await d.getByRole('button', { name: 'Scan document' }).isVisible()), { bigMsg, heicMsg, heic2, sent: writes.slice(w2), ex: extracts.slice(e0) });
    await d.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(600);
    const stillOpen = await d.isVisible().catch(() => false);
    if (stillOpen) {
      const dg = page.getByRole('dialog').filter({ hasText: 'Discard what you entered?' });
      if (await dg.isVisible().catch(() => false)) await dg.getByRole('button', { name: 'Discard' }).click();
    }

    // ---- 7. References: add (bad email first), request by mailto (Not yet, then Yes), upload a letter
    await page.getByRole('button', { name: 'Add reference' }).click();
    d = dlg(page, 'Add reference');
    await d.waitFor();
    const w3 = saving().length;
    await d.getByLabel('Referee name').fill('Test Referee-Forty');
    await d.getByLabel('Role and organisation').fill('Chief of Medicine, Test General Hospital (synthetic)');
    await d.getByLabel('Email').fill('not-an-email');
    await d.getByLabel('How they know this person').fill('Supervisor during residency (synthetic)');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForTimeout(800);
    const badEmail = await d.getByText("This email address doesn't look right.").isVisible().catch(() => false);
    rec('V40-R', 'bad email refused on the phone (no request)', badEmail && saving().length === w3, { sent: saving().slice(w3) });
    await sh(page, 'V40-ref-bad-email');
    await ax(page, 'V40-R', 'Add reference, bad email');
    await d.getByLabel('Email').fill('referee-forty@example.org');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('list', { name: 'References' }).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    let refRow = (await page.getByRole('list', { name: 'References' }).innerText()).replace(/\s+/g, ' ');
    rec('V40-R', 'reference saved: row with role · relationship · email, chip Not requested, Request reference + Upload letter', refRow.includes('Test Referee-Forty') && refRow.includes('referee-forty@example.org') && refRow.includes('Not requested')
      && (await page.getByRole('button', { name: 'Request reference from Test Referee-Forty' }).isVisible()) && (await page.getByRole('button', { name: 'Upload letter from Test Referee-Forty' }).isVisible()), { refRow });
    await sh(page, 'V40-ref-row');
    await ax(page, 'V40-R', 'staff detail with a reference');
    // request: the phone opens mailto: (intercepted), then asks "Did you send it?"
    const w4 = saving().length;
    await page.getByRole('button', { name: 'Request reference from Test Referee-Forty' }).click();
    const sent = page.getByRole('dialog').filter({ hasText: 'Did you send it?' });
    await sent.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(500);
    const mt = mailtos[mailtos.length - 1] ?? '';
    const to = decodeURIComponent(mt.slice(7).split('?')[0]);
    const q = new URLSearchParams(mt.split('?')[1] ?? '');
    const subj = q.get('subject') ?? '';
    const body = q.get('body') ?? '';
    const noReply = await page.getByText('Your account has no email address. Add your own address in the email before you send it.').isVisible().catch(() => false);
    const sentWords = (await sent.innerText()).replace(/\s+/g, ' ');
    append('v40-mailto.jsonl', { cfg: CFG, href: mt, to, subj, body });
    rec('V40-M', 'Request reference builds mailto: to = the referee (@ kept), subject + body percent-encoded, CRLF line breaks, KB template words',
      mailtos.length === 1 && to === 'referee-forty@example.org' && !mt.includes(' ') && mt.includes('%0D%0A') && subj === 'Professional reference request for Test Verify-Forty'
        && body.startsWith('Dear Test Referee-Forty,\r\n\r\nTest Verify-Forty has named you as a professional reference') && /Kind regards,\r\n/.test(body) && !/[^\r]\n/.test(body),
      { href: mt.slice(0, 400), to, subj, body: body.slice(0, 300) });
    rec('V40-M', 'no reply address on super_admin: the warning toast; sheet says AgenticMRS sends nothing; nothing saved yet',
      noReply && sentWords.includes('AgenticMRS sends nothing itself') && saving().length === w4, { sentWords, writes: saving().slice(w4) });
    await sh(page, 'V40-mailto-did-you-send');
    await ax(page, 'V40-M', '"Did you send it?" sheet');
    await sent.getByRole('button', { name: 'Not yet' }).click();
    await page.waitForTimeout(1500);
    const r1 = ((await rest(`reference?provider=${X.provider}`)).results ?? [])[0];
    rec('V40-M', '"Not yet" saves nothing: still not_requested, no POST', saving().length === w4 && r1?.status === 'not_requested' && !r1?.requestedOn, { status: r1?.status, writes: saving().slice(w4) });
    await zero(page);
    await page.getByRole('button', { name: 'Request reference from Test Referee-Forty' }).click();
    await sent.waitFor({ timeout: 15_000 });
    await sent.getByRole('button', { name: 'Yes, I sent it' }).click();
    const marked = await page.getByText(/^Marked as requested on /).first().waitFor({ timeout: 15_000 }).then(() => page.getByText(/^Marked as requested on /).first().innerText()).catch(() => '');
    await page.waitForTimeout(1500);
    const tReq = await taps(page);
    const r2 = ((await rest(`reference?provider=${X.provider}`)).results ?? [])[0];
    refRow = (await page.getByRole('list', { name: 'References' }).innerText()).replace(/\s+/g, ' ');
    rec('V40-M', '"Yes, I sent it": POST /reference/{uuid}/requested, status requested today, chip Requested, button "Ask again"',
      marked === 'Marked as requested on 24 Dec 2026.' && r2?.status === 'requested' && r2?.requestedOn === F.today && saving().slice(w4).some((w) => /requested$/.test(w.url) && w.status === 200) && refRow.includes('Requested')
        && (await page.getByRole('button', { name: 'Request reference from Test Referee-Forty' }).innerText()).trim() === 'Ask again' && mailtos.length === 2,
      { marked, r2: r2 && { status: r2.status, requestedOn: r2.requestedOn }, refRow });
    tapRow('Request reference (Request, [mail app], Yes)', tReq, '2 in the app', tReq === 2);
    // letter upload
    await zero(page);
    const w5 = saving().length;
    await pick(page.getByRole('button', { name: 'Upload letter from Test Referee-Forty' }), 'letter.pdf');
    const letterToast = await page.getByText('Letter saved. Marked as received.').first().waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(2000);
    const tLet = (await taps(page)) + 1;
    const r3 = ((await rest(`reference?provider=${X.provider}`)).results ?? [])[0];
    refRow = (await page.getByRole('list', { name: 'References' }).innerText()).replace(/\s+/g, ' ');
    rec('V40-R', 'Upload letter: POST /document (owner = the reference) 201, reference received today, chips Received + Letter on file',
      letterToast && r3?.status === 'received' && r3?.receivedOn === F.today && (r3?.documents ?? []).length === 1 && refRow.includes('Received') && refRow.includes('Letter on file')
        && saving().slice(w5).some((w) => w.url === 'document' && w.status === 201),
      { r3: r3 && { status: r3.status, receivedOn: r3.receivedOn, docs: (r3.documents ?? []).length }, writes: saving().slice(w5).map((w) => `${w.m} ${w.url} ${w.status}`), refRow });
    tapRow('Upload letter (Upload letter, pick)', tLet, '2', tLet === 2);
    await sh(page, 'V40-ref-received');

    // ---- 8. Applications: add, then change the status
    await page.getByRole('button', { name: 'Add application' }).click();
    d = dlg(page, 'Add application');
    await d.waitFor();
    await d.getByLabel('For').selectOption({ label: 'Hospital privileges' });
    await d.getByLabel('Hospital or payer').fill('Test General Hospital (synthetic)');
    await d.getByLabel('Status').selectOption({ label: 'Submitted' });
    await d.getByLabel('Submitted on').fill('2026-12-20');
    await d.getByLabel('Next due on').fill('2027-06-30');
    await sh(page, 'V40-app-add');
    await ax(page, 'V40-A', 'Add application');
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('list', { name: 'Applications' }).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    let appRow = (await page.getByRole('list', { name: 'Applications' }).innerText()).replace(/\s+/g, ' ');
    const ap1 = ((await rest(`application?provider=${X.provider}`)).results ?? [])[0];
    rec('V40-A', 'application saved: Hospital privileges · Test General Hospital · Submitted 20 Dec 2026, chip Submitted', ap1?.status === 'submitted' && ap1?.kind === 'hospital_privileges' && appRow.includes('Submitted 20 Dec 2026') && appRow.includes('Hospital privileges'), { appRow, ap1: ap1 && { kind: ap1.kind, status: ap1.status } });
    await page.getByRole('list', { name: 'Applications' }).getByRole('button').first().click();
    d = dlg(page, 'Edit application');
    await d.waitFor();
    await d.getByLabel('Status').selectOption({ label: 'In review' });
    await d.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForTimeout(2500);
    appRow = (await page.getByRole('list', { name: 'Applications' }).innerText()).replace(/\s+/g, ' ');
    const ap2 = ((await rest(`application?provider=${X.provider}`)).results ?? [])[0];
    rec('V40-A', 'status changed to In review (POST /application/{uuid}), row chip In review', ap2?.status === 'in_review' && ap2?.uuid === ap1?.uuid && appRow.includes('In review'), { appRow, status: ap2?.status });
    await sh(page, 'V40-app-inreview');

    // ---- 9. Documents: view (image in the sheet; PDF in a new window), download (bytes = upload), remove with a reason
    const docList = page.getByRole('list', { name: 'Documents' });
    const docTxt = (await docList.innerText()).replace(/\s+/g, ' ');
    rec('V40-V', 'Documents list: DEA scan "JPG · … · DEA registration" with "Read by AI, checked by …"; the letter "PDF · … · Reference from Test Referee-Forty"',
      /JPG · \d+ KB · DEA registration/.test(docTxt) && /Read by AI, checked by /.test(docTxt) && /PDF · \d+ (B|KB) · Reference from Test Referee-Forty/.test(docTxt), { docTxt });
    await sh(page, 'V40-documents');
    await docList.getByRole('button', { name: /DEA registration/ }).first().click();
    d = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'View' }) }).last();
    await d.waitFor();
    const kept = (await d.innerText()).replace(/\s+/g, ' ');
    await d.getByRole('button', { name: 'View' }).click();
    const img = d.locator('img[src^="blob:"]').first();
    await img.waitFor({ timeout: 15_000 }).catch(() => undefined);
    const imgOk = await img.evaluate((e: HTMLImageElement) => e.src.startsWith('blob:') && e.naturalWidth > 100).catch(() => false);
    const dl = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
    await d.getByRole('link', { name: 'Download' }).or(d.getByText('Download', { exact: true })).first().click();
    const dlf = await dl;
    const dlBytes = dlf ? fs.readFileSync((await dlf.path())!) : Buffer.alloc(0);
    await sh(page, 'V40-doc-view');
    await ax(page, 'V40-V', 'document sheet (image shown)');
    rec('V40-V', 'View: image in the sheet from a blob: URL; Download: same bytes as the upload; "AI suggestions kept by … (model)"',
      imgOk && !csp.length && sha(dlBytes) === sha(fs.readFileSync(path.join(DOCS, 'dea20.jpg'))) && /AI suggestions kept by .+ on 24 Dec 2026/.test(kept), { imgOk, csp, dl: dlf?.suggestedFilename(), size: dlBytes.length, kept: kept.slice(0, 300) });
    // remove with a reason
    await d.getByRole('button', { name: 'Remove document' }).click();
    const vs = page.getByRole('dialog').filter({ hasText: /^Remove / }).last();
    await vs.waitFor();
    const offFirst = await vs.getByRole('button', { name: 'Remove', exact: true }).isDisabled();
    await vs.getByLabel('Reason').fill('VERIFY40 test: wrong scan (synthetic)');
    await sh(page, 'V40-doc-remove');
    await ax(page, 'V40-V', 'Remove document sheet');
    await vs.getByRole('button', { name: 'Remove', exact: true }).click();
    const rmToast = await page.getByText('Removed. It stays in the audit history.').first().waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(2000);
    const docs2 = ((await rest(`document?provider=${X.provider}`)).results ?? []) as Array<any>;
    rec('V40-V', 'Remove document: off until a reason, DELETE ?reason= 204, toast, gone from the list (voided, not deleted)',
      offFirst && rmToast && !docs2.some((x) => x.uuid === deaDoc?.uuid) && writes.some((w) => w.m === 'DELETE' && w.url.startsWith(`document/${deaDoc?.uuid}?reason=`) && w.status === 204),
      { offFirst, rmToast, left: docs2.map((x) => x.fileName) });
    // the PDF letter: View opens the phone's viewer (a new window with a blob: URL)
    await docList.getByRole('button', { name: /Reference from Test Referee-Forty/ }).first().click();
    d = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'View' }) }).last();
    await d.waitFor();
    const pop = s.ctx.waitForEvent('page', { timeout: 15_000 }).catch(() => null);
    await d.getByRole('button', { name: 'View' }).click();
    const pp = await pop;
    await pp?.waitForLoadState().catch(() => undefined);
    await page.waitForTimeout(2000);
    const popUrl = pp?.url() ?? '';
    const popInfo = pp ? await pp.evaluate(() => ({ href: location.href, type: document.contentType, title: document.title })).catch((e) => String(e).slice(0, 200)) : null;
    rec('V40-V', 'PDF View opens a new window with a blob: URL (no public link)', popUrl.startsWith('blob:'), { popUrl: popUrl.slice(0, 80), popInfo, csp });
    await pp?.close().catch(() => undefined);
    await d.getByRole('button', { name: /Close|Back/ }).first().click().catch(() => page.keyboard.press('Escape'));
    await page.waitForTimeout(800);
    await sh(page, 'V40-detail-final');
    await ax(page, 'V40-X', 'staff detail, final');

    // ---- 10. Home again: the phone's DEA (20 days) is the ≤30 row, after the expired one; badge 4
    await page.goto(`${SPA}/settings/credentialing`);
    await page.getByRole('list', { name: 'Due for renewal' }).waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    rows = (await alertRows()).map((x) => x.replace(/\s+/g, ' '));
    const lv = rows.map((x) => (/Expired/.test(x) ? 0 : /Within 30 days/.test(x) ? 30 : /Within 60 days/.test(x) ? 60 : /Within 90 days/.test(x) ? 90 : 999));
    const deaAlert = rows.find((x) => x.includes(X.name)) ?? '';
    const home2 = await words(page);
    rec('V40-X', 'DEA expiring in 20 days is in ≤30 ("DEA registration for Test Verify-Forty expires in 20 days." · Within 30 days), rows sorted expired → 30 → 60 → 90',
      /DEA registration for Test Verify-Forty expires in 20 days\./.test(deaAlert) && /Within 30 days/.test(deaAlert) && JSON.stringify(lv) === JSON.stringify([...lv].sort((a, b) => a - b))
        && home2.includes('1 expired · 1 within 30 days · 1 within 60 days · 1 within 90 days.'),
      { rows, lv });
    await sh(page, 'V40-home-4');
    await ax(page, 'V40-X', 'Credentialing home with 4 alerts');
    await page.goto(`${SPA}/settings`);
    const e2 = page.getByRole('button', { name: /^Credentialing/ }).first();
    await e2.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2000);
    rec('V40-X', 'Settings badge now "4 due"', (await e2.getAttribute('aria-label')) === 'Credentialing, 4 due for renewal', { aria: await e2.getAttribute('aria-label') });
    append('v40-writes.jsonl', { cfg: CFG, writes });
    await s.ctx.close();
  });

  test.afterAll(() => {
    console.log(`VERIFY40 credentialing failures: ${failed()}`);
  });
});
