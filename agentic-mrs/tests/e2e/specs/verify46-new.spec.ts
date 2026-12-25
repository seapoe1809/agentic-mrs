/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY46 (episodes 1.9.5, roles v13, bundle 6ba8057a85dc). SYNTHETIC only; fixture tools/verify46_data.py <tag>.
 *  N  BUG-0400 note author / supervising doctor: written on the phone, read by 3 logins in 5 places   W  ward "Requested by"
 *  C  BUG-0397 notice on Order for cosign (doctor, mid-level)      Q  BUG-0402 returned / waiting orders of a voided patient
 *  M  BUG-0401 account menu is solid      H  BUG-0399 dictation hint on its own line      P  BUG-0398 every refusal's own words
 * env: V46_TAG (v46-<tag>.json), V46_ONLY="N W C Q M H P"
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BASE, REST, RUN_OUT, SPA, personaPassword, test, type BrowserContext, type Locator, type Page } from '../fixtures';
import { CFG, THEME, VP, ax, ctxFor, rec, sh } from './verify33-lib';

const TAG = process.env.V46_TAG ?? 'k390';
const ONLY = (process.env.V46_ONLY ?? '').split(/\s+/).filter(Boolean);
const on = (k: string) => !ONLY.length || ONLY.includes(k);
const F = JSON.parse(fs.readFileSync(path.join(RUN_OUT, `v46-${TAG}.json`), 'utf8'));
const MID = 'Test Midlevel Login';
const DOC = 'Test Doctor Login';
const XN: string = F.X.name;
const REG_MID = 'DEV-TEST-DEV-PERSONA-LOGIN-MIDLEVEL';
const WARD3 = '2272b8cd-b690-4878-a50c-40d22235b3f3';
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const text = async (l: Locator) => flat((await l.innerText().catch(() => '')) || '');
const strong = () => 'Zz' + crypto.randomBytes(9).toString('hex') + 'A47';
async function rest(method: string, url: string, who = 'admin', data?: unknown) {
  const r = await fetch(`${REST}/${url}`, { method, headers: { Authorization: who === 'admin' ? basic('admin', 'Admin123') : basic(who, personaPassword()), Accept: 'application/json', 'Content-Type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
  const t = await r.text();
  let body: any = null;
  try { body = JSON.parse(t); } catch { /* empty */ }
  return { status: r.status, body };
}
function reg(kind: string, uuid?: string) {
  if (!uuid) return;
  const f = path.join(RUN_OUT, `created-43-v46-${TAG}.json`);
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  (d[kind] ??= []).push(uuid);
  fs.writeFileSync(f, JSON.stringify(d, null, 1));
}
async function go(page: Page, p: string, wait?: RegExp) {
  await page.goto(`${SPA}${p}`);
  await page.locator('[data-amrs-shell-root], main').first().waitFor({ timeout: 45_000 }).catch(() => undefined);
  await page.waitForFunction(() => !document.querySelector('[data-testid="skeleton-list"], [data-testid="skeleton-tiles"]'), undefined, { timeout: 25_000 }).catch(() => undefined);
  if (wait) await page.getByText(wait).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
}
async function step(page: Page, flow: string, check: string, fn: () => Promise<{ ok: boolean; detail?: unknown }>) {
  try {
    const r = await fn();
    rec(flow, check, r.ok, r.detail ?? '');
  } catch (e) {
    await sh(page, `${flow}-error-${check.slice(0, 40).replace(/[^a-z0-9]+/gi, '-')}`);
    rec(flow, check, false, { error: flat(String(e)).slice(0, 400) });
  }
}

test.describe(`VERIFY46 ${CFG}`, () => {
  test.setTimeout(1_200_000);

  // ------------------------------------------------------------------------------------------------ N BUG-0400
  test('N note author and supervising doctor', async ({ browser }) => {
    test.skip(!on('N'));
    rec('V46-N', 'precondition: doctor provider_id < mid-level < X', F.provider_id.doctor < F.provider_id.midlevel && F.provider_id.midlevel < F.provider_id.X, F.provider_id);
    if (!process.env.V46_SKIPWRITE) {
    const m = await ctxFor(browser, 'login-midlevel');
    const posts: Array<any> = [];
    m.page.on('response', async (r) => { if (r.request().method() === 'POST' && /\/ws\/rest\/v1\/encounter(\?|$)/.test(r.url())) posts.push({ status: r.status(), sent: r.request().postDataJSON()?.encounterProviders, uuid: (await r.json().catch(() => null))?.uuid }); });
    for (const [k, sup, q] of [['NL', DOC, 'Login'], ['NH', XN, 'Supervisor']] as const) {
      await step(m.page, 'V46-N', `${k}: More › Supervising doctor = ${k === 'NL' ? 'Test Doctor Login (lower id)' : 'X (higher id)'}`, async () => {
        await go(m.page, '/more', /Supervising doctor/);
        const p = m.page;
        const ch = p.getByRole('button', { name: /^Change supervising doctor, now / });
        if (await ch.isVisible().catch(() => false)) {
          if ((await ch.getAttribute('aria-label'))?.endsWith(sup)) return { ok: true, detail: 'already' };
          await ch.click();
        }
        await p.getByRole('combobox', { name: 'Supervising doctor' }).fill(q);
        await p.getByRole('option', { name: new RegExp(sup) }).first().click();
        await p.getByRole('button', { name: 'Save supervising doctor' }).click();
        await p.getByRole('button', { name: `Change supervising doctor, now ${sup}` }).waitFor({ timeout: 20_000 });
        return { ok: true };
      });
      await step(m.page, 'V46-N', `${k}: mid-level writes and saves a clinician note on the phone (201)`, async () => {
        const p = m.page;
        const n = posts.length;
        await go(p, `/patient/${F[k].uuid}/notes/new`);
        await p.getByLabel('Assessment', { exact: true }).fill(`Phone note ${k}, stable (synthetic)`);
        await p.getByLabel('Plan', { exact: true }).fill(`Plan by the mid-level ${k} (synthetic)`);
        await p.getByRole('button', { name: 'Save note', exact: true }).last().click();
        const t0 = Date.now();
        while (posts.length === n && Date.now() - t0 < 20_000) await p.waitForTimeout(300);
        await p.waitForTimeout(3000);
        const s = posts[n];
        F[k].note = s?.uuid ?? s?.sent;
        const raw = await rest('GET', `encounter?patient=${F[k].uuid}&v=custom:(uuid,encounterProviders:(voided,encounterRole:(uuid,display),provider:(uuid,display)))`);
        const order = (raw.body?.results?.[0]?.encounterProviders ?? []).map((x: any) => `${x.provider.display.split(' - ')[1]} = ${x.encounterRole.display}`);
        const first = order[0] ?? '';
        return { ok: s?.status === 201 && posts.length === n + 1 && order.length === 2 && (k === 'NL' ? first.startsWith(DOC) : first.startsWith(MID)), detail: { status: s?.status, posts: posts.length - n, serverOrder: order } };
      });
    }
    // an admission request from the phone for both patients (read in W)
    for (const [k, sup] of [['NL', DOC], ['NH', XN]] as const) {
      await step(m.page, 'V46-W', `${k}: mid-level › Admit to ward › Ward 3 › Request admission (supervisor ${sup})`, async () => {
        const p = m.page;
        const n = posts.length;
        // the supervisor saved last is X; NL's request needs the doctor
        const s = await m.ctx.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: k === 'NL' ? F.prov.doctor : F.X.provider } });
        await go(p, `/patient/${F[k].uuid}/summary?open=admit`);
        const d = p.getByRole('dialog', { name: 'Admit to ward' });
        await d.getByRole('radio', { name: /^Ward 3/ }).click({ timeout: 30_000 });
        await sh(p, `V46-W-${k}-admit`);
        await d.getByTestId('admit-request').click();
        await p.getByText(/Admission to Ward 3 requested/).first().waitFor({ timeout: 20_000 });
        return { ok: posts.length === n + 1 && posts[n].status === 201, detail: { sup: s.status(), sent: posts.slice(n) } };
      });
    }
    await m.ctx.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: null } });
    await m.ctx.close();
    }

    for (const login of ['login-doctor', 'login-nurse', 'login-midlevel']) {
      const s = await ctxFor(browser, login);
      const page = s.page;
      const raws: Array<any> = [];
      page.on('response', async (r) => { if (/\/ws\/rest\/v1\/encounter\?patient=.*encounterRole/.test(r.url())) raws.push(...((await r.json().catch(() => null))?.results ?? [])); });
      for (const [k, sup, src] of [['NL', DOC, 'phone'], ['NH', XN, 'phone'], ['RL', DOC, 'REST'], ['RH', XN, 'REST']] as const) {
        const S = `Supervising doctor: ${sup}`;
        const full = src === 'phone';
        await step(page, 'V46-N', `${login} ${k} (${src}) Notes: author mid-level, "${S}"`, async () => {
          raws.length = 0;
          await go(page, `/patient/${F[k].uuid}/notes`, /Supervising doctor|Recorded by/);
          const t = await text(page.locator('main'));
          const e = raws[0];
          await sh(page, `V46-N-${login}-${k}-notes`);
          await ax(page, 'V46-N', `${login} ${k} notes`);
          return { ok: t.includes(MID) && t.includes(S) && !new RegExp(`(note|·) · ${sup}`).test(t) && !/Recorded by/.test(t) && (e?.encounterProviders ?? []).every((x: any) => x.encounterRole?.uuid) && Boolean(e?.auditInfo?.creator), detail: { meta: t.match(/(Clinician|Visit) note · .{0,140}/)?.[0], raw: { roles: e?.encounterProviders?.length, creator: e?.auditInfo?.creator?.display } } };
        });
        await step(page, 'V46-N', `${login} ${k} summary row + reader: author mid-level, supervisor labelled`, async () => {
          await go(page, `/patient/${F[k].uuid}/summary`);
          const row = page.getByRole('button', { name: /^Read note from / }).first();
          await row.waitFor({ timeout: 30_000 });
          const rowName = (await row.getAttribute('aria-label')) ?? (await text(row));
          await row.click();
          const d = page.getByRole('dialog', { name: /^(Clinician|Visit) note$/ }).last();
          await d.getByText('Close').waitFor({ timeout: 10_000 });
          const t = await text(d);
          await sh(page, `V46-N-${login}-${k}-reader`);
          if (full) await ax(page, 'V46-N', `${login} ${k} reader`);
          return { ok: rowName.includes(MID) && !rowName.includes(sup) && t.toLowerCase().includes(`· ${MID}`.toLowerCase()) && t.includes(S), detail: { rowName, t: t.slice(0, 260) } };
        });
        if (full && login !== 'login-nurse') {
          await step(page, 'V46-N', `${login} ${k} Move note: names the mid-level`, async () => {
            await go(page, `/patient/${F[k].uuid}/notes`, /Supervising doctor/);
            await page.getByRole('button', { name: /^Move note from / }).first().click();
            const d = page.getByRole('dialog', { name: 'Move note to another episode' });
            await d.waitFor({ timeout: 10_000 });
            await page.waitForTimeout(600);
            const t = await text(d);
            await sh(page, `V46-N-${login}-${k}-move`);
            await ax(page, 'V46-N', `${login} ${k} move`);
            return { ok: t.toLowerCase().includes(MID.toLowerCase()) && !t.toLowerCase().includes(sup.toLowerCase()), detail: t.slice(0, 200) }; // the kicker is upper case by CSS
          });
        }
        for (const kind of ['visit-summary', 'discharge-summary'] as const) {
          await step(page, 'V46-N', `${login} ${k} ${kind}: clinician, reg. no. and signature = mid-level (screen + print page)`, async () => {
            if (kind === 'visit-summary') {
              await go(page, `/patient/${F[k].uuid}/visits`);
              await page.getByRole('button', { name: 'Visit summary', exact: true }).first().click();
            } else await go(page, `/patient/${F[k].uuid}/summary?open=discharge-summary`);
            const box = page.getByTestId('visit-summary').last();
            await box.getByText('Clinician:').waitFor({ timeout: 25_000 });
            const pr = page.getByRole('button', { name: 'Print or save PDF' }).last();
            await page.waitForTimeout(1500);
            const t = await text(box);
            const line = t.match(/Clinician: .*$/)?.[0] ?? '';
            await box.getByText('Clinician:').scrollIntoViewIfNeeded();
            await sh(page, `V46-N-${login}-${k}-${kind}`);
            if (full) await ax(page, 'V46-N', `${login} ${k} ${kind}`);
            await pr.click();
            const html = (await page.locator('#amrs-rx-print').getAttribute('srcdoc', { timeout: 10_000 })) ?? '';
            const sig = flat((html.match(/<p class="s">([\s\S]*?)<\/p>/)?.[1] ?? '').replace(/<[^>]+>/g, ' '));
            const head = flat((html.match(/<header>([\s\S]*?)<\/header>/)?.[1] ?? '').replace(/<[^>]+>/g, ' '));
            const foot = flat((html.match(/<footer>([\s\S]*?)<\/footer>/)?.[1] ?? '').replace(/<[^>]+>/g, ' '));
            const body = html.replace(/<footer>[\s\S]*?<\/footer>/, '');
            return { ok: line.includes(MID) && line.includes(REG_MID) && !line.includes(sup) && sig.includes(MID) && head.includes(REG_MID) && !body.includes(sup), detail: { line, head, sig, foot } };
          });
        }
      }
      await step(page, 'V46-N', `${login} NM: plain doctor note; supervisor-only and two-clinician notes say "Recorded by", no guessed author`, async () => {
        await go(page, `/patient/${F.NM.uuid}/notes`, /Plain doctor note/);
        await page.waitForTimeout(1500);
        const items = (await page.locator('main li').filter({ hasNot: page.locator('li') }).allInnerTexts()).map(flat);
        const by = (re: RegExp) => items.find((x) => re.test(x)) ?? '';
        const a = by(/Plain doctor note/), b = by(/Only a supervising/), c = by(/Two clinicians/);
        await sh(page, `V46-N-${login}-NM-notes`);
        await ax(page, 'V46-N', `${login} NM notes`);
        return { ok: a.includes(`· ${DOC}`) && !/Supervising|Recorded by/.test(a) && /Recorded by (Test Nurse Login|nurse)/.test(b) && b.includes(`Supervising doctor: ${DOC}`) && /Recorded by (Test Nurse Login|nurse)/.test(c) && !c.includes(DOC), detail: { a, b, c } };
      });
      await step(page, 'V46-V', `${login} visits history opens for NL: note, details, encounter sheet`, async () => {
        await go(page, `/patient/${F.NL.uuid}/visits`);
        await page.getByRole('button', { name: /^Details \(\d+ encounters?\)$/ }).first().click();
        await page.waitForTimeout(500);
        const t = await text(page.locator('main'));
        await sh(page, `V46-V-${login}`);
        await ax(page, 'V46-V', `${login} visits`);
        await page.getByRole('button', { name: /^Open Visit Note/ }).first().click();
        const d = page.getByRole('dialog').last();
        await d.getByText(/Phone note NL/).first().waitFor({ timeout: 15_000 });
        return { ok: /Visit Note/.test(t), detail: { row: t.match(/Visit Note.{0,120}/)?.[0], sheet: (await text(d)).slice(0, 160) } };
      });
      await s.ctx.close();
    }
  });

  test('W ward requests: Requested by', async ({ browser }) => {
    test.skip(!on('W') && !on('N'));
    // the desktop's shape: emrapi's clinician role, posted by the doctor
    const cfg = (await rest('GET', 'emrapi/configuration')).body;
    rec('V46-W', 'info: emrapi clinicianEncounterRole', Boolean(cfg?.clinicianEncounterRole?.uuid), cfg?.clinicianEncounterRole?.display);
    // the same request with a supervising doctor on it (the phone sends only the requester): copy NL's request onto RL
    const reqs = await rest('GET', `encounter?patient=${F.NL.uuid}&v=custom:(uuid,encounterType:(uuid,display),location:(uuid),obs:(concept:(uuid),groupMembers:(concept:(uuid),value:(uuid))))&limit=20`);
    const src = (reqs.body?.results ?? []).find((e: any) => e.obs?.some((o: any) => o.groupMembers?.length));
    const val = (x: any) => (typeof x.value === 'object' ? x.value?.uuid : x.value);
    const mk = await rest('POST', 'encounter', 'midlevel', {
      patient: F.RL.uuid, visit: F.RL.visit, encounterType: src?.encounterType?.uuid, location: src?.location?.uuid,
      encounterProviders: [{ provider: F.prov.doctor, encounterRole: '5c0a1f57-0071-4a10-9a05-000000000001' }, { provider: F.prov.midlevel, encounterRole: '240b26f9-dd88-4172-823d-4a8bfeb7841f' }],
      obs: (src?.obs ?? []).filter((o: any) => o.groupMembers?.length).map((o: any) => ({ concept: o.concept.uuid, groupMembers: o.groupMembers.map((g: any) => ({ concept: g.concept.uuid, value: g.concept.uuid === undefined ? undefined : val(g) === null ? undefined : val(g) })) })),
    });
    rec('V46-W', 'REST admission request with [Supervising provider, Clinician] saved', mk.status === 201, mk.status === 201 ? mk.body.uuid : mk.body?.error?.message);
    for (const login of ['login-nurse', 'login-doctor']) {
      const s = await ctxFor(browser, login);
      await step(s.page, 'V46-W', `${login}: Ward 3 › Requests › each request names the mid-level as requester`, async () => {
        const out: Record<string, string> = {};
        for (const k of ['NL', 'NH', 'RL']) {
          await go(s.page, `/ward/${WARD3}`);
          await s.page.getByRole('radio', { name: /^Requests/ }).or(s.page.getByRole('tab', { name: /^Requests/ })).or(s.page.getByRole('button', { name: /^Requests/ })).first().click();
          await s.page.getByRole('button', { name: new RegExp(`Open request for .*${F[k].name.split(' ')[1]}`) }).first().click();
          const d = s.page.getByRole('dialog').last();
          await d.getByText('Requested by').waitFor({ timeout: 10_000 });
          out[k] = (await text(d)).match(/Requested by .{0,60}/)?.[0] ?? '';
          await sh(s.page, `V46-W-${login}-${k}`);
          await ax(s.page, 'V46-W', `${login} ${k} request`);
        }
        return { ok: Object.values(out).every((x) => x.includes(MID)), detail: out };
      });
      await s.ctx.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ C BUG-0397
  test('C Order for cosign: dose notice', async ({ browser }) => {
    test.skip(!on('C'));
    for (const [login, hi, lo] of [['login-doctor', 'C500', 'C1'], ['login-midlevel', 'M500', 'M1']] as const) {
      const s = await ctxFor(browser, login);
      // a mid-level needs a supervising doctor before Cosign is on (TASK-0071)
      if (login === 'login-midlevel') await s.ctx.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: F.prov.doctor } });
      const reads: Array<string> = [];
      s.page.on('response', (r) => { if (/\/ws\/rest\/v1\/(drug\/|orderentryconfig)/.test(r.url())) reads.push(`${r.status()} ${r.url().split('/v1/')[1].slice(0, 45)}`); });
      for (const [k, want] of [[hi, true], [lo, false]] as const) {
        await step(s.page, 'V46-C', `${login}: ${want ? '500' : '1'} Tablet request: notice ${want ? 'shown' : 'not shown'}, Cosign enabled`, async () => {
          reads.length = 0;
          await go(s.page, `/cosign/${F[k].pending}`, /Amoxicillin/);
          await s.page.waitForTimeout(2500);
          const t = await text(s.page.locator('main'));
          const n = await s.page.getByText(/500 tablets per dose\?/).count();
          const cos = s.page.getByRole('button', { name: 'Cosign', exact: true });
          const vis = await cos.isVisible().catch(() => false);
          const en = vis && (await cos.isEnabled());
          const change = await s.page.getByRole('button', { name: /^Change to / }).count();
          await sh(s.page, `V46-C-${login}-${k}`);
          await ax(s.page, 'V46-C', `${login} ${k}`);
          return { ok: n === (want ? 1 : 0) && (want || !/per dose\?/.test(t)) && en && change === 0, detail: { n, cosign: vis ? en : 'absent', change, reads, t: t.slice(0, 420) } };
        });
      }
      await step(s.page, 'V46-C', `${login}: drug read fails (mocked 500): no notice, no error, Cosign enabled`, async () => {
        await s.page.route(/\/ws\/rest\/v1\/drug\//, (r) => r.fulfill({ status: 500, json: {} }));
        await go(s.page, `/cosign/${F[hi].pending}`, /Amoxicillin/);
        await s.page.waitForTimeout(2500);
        const cos = await s.page.getByRole('button', { name: 'Cosign', exact: true }).isEnabled().catch(() => null);
        return { ok: cos === true && (await s.page.getByText(/tablets per dose\?/).count()) === 0, detail: { cos } };
      });
      if (login === 'login-midlevel') await s.ctx.request.post(`${REST}/agenticmrs/me/supervisor`, { data: { supervisor: null } });
      await s.ctx.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ Q BUG-0402
  test('Q orders of a voided patient', async ({ browser }) => {
    test.skip(!on('Q'));
    const q = async () => {
      const sent = await rest('GET', 'agenticmrs/pendingorder?submitter=me&status=PENDING,RETURNED&limit=200', 'nurse');
      const ret = await rest('GET', 'agenticmrs/pendingorder?submitter=me&status=RETURNED&limit=200', 'nurse');
      const inbox = await rest('GET', 'agenticmrs/pendingorder?cosigner=me&status=PENDING&limit=200', 'doctor');
      const has = (r: any, u: string) => JSON.stringify(r.body ?? '').includes(u);
      return { st: [sent.status, ret.status, inbox.status], returned: ret.body?.totalCount, inbox: inbox.body?.totalCount, v1InInbox: has(inbox, F.V1.pending), v2InInbox: has(inbox, F.V2.pending), v1Sent: has(sent, F.V1.pending), v2Returned: has(ret, F.V2.pending) };
    };
    const n = await ctxFor(browser, 'login-nurse');
    const d = await ctxFor(browser, 'login-doctor');
    const fam = (k: string) => new RegExp(F[k].name.split(' ')[1]);
    const seen = async (label: string) => {
      await go(n.page, '/tasks', /Tasks/);
      await n.page.waitForTimeout(2000);
      const nt = await text(n.page.locator('main'));
      await sh(n.page, `V46-Q-${label}-nurse-tasks`);
      await ax(n.page, 'V46-Q', `${label} nurse Tasks`);
      await go(d.page, '/cosign', /Awaiting/);
      await d.page.waitForTimeout(2000);
      const dt = await text(d.page.locator('main'));
      await sh(d.page, `V46-Q-${label}-doctor-inbox`);
      return { alert: nt.match(/(\d+ orders? w(as|ere) returned to you|An order for .{0,60}was returned to you)[^.]*\./)?.[0] ?? '', nurseV1: fam('V1').test(nt), nurseV2: fam('V2').test(nt), docV1: fam('V1').test(dt), docV2: fam('V2').test(dt), docNoName: (dt.match(/Patient details not available/g) ?? []).length };
    };
    if (process.env.V46_Q !== 'restore') {
    const s0 = await q();
    rec('V46-Q', 'start: nurse returned count 0', s0.returned === 0, s0);
    const u0 = await seen('0-start');
    rec('V46-Q', 'start: Tasks has no returned alert; both requests in the nurse list and the doctor inbox', u0.alert === '' && u0.nurseV1 && u0.nurseV2 && u0.docV1 && u0.docV2, u0);
    const r = await rest('POST', `agenticmrs/pendingorder/${F.V2.pending}/return`, 'doctor', { reason: 'Check the dose (synthetic)' });
    const s1 = await q();
    const u1 = await seen('1-returned');
    rec('V46-Q', 'doctor returns one: count 1, Tasks alert names that patient', r.status === 200 && s1.returned === 1 && s1.v2Returned && !s1.v2InInbox && fam('V2').test(u1.alert), { r: r.status, s1, u1 });
    const dv = [];
    for (const k of ['V1', 'V2']) dv.push((await rest('DELETE', `patient/${F[k].uuid}?reason=VERIFY46%20void%20test`)).status);
    const s2 = await q();
    const u2 = await seen('2-voided');
    rec('V46-Q', 'patients voided: waiting order gone from the doctor inbox + nurse list, returned gone from the count and the alert', dv.every((x) => x === 204) && s2.returned === 0 && !s2.v1InInbox && !s2.v1Sent && !s2.v2Returned && s2.inbox === (s1.inbox ?? 0) - 1 && u2.alert === '' && !u2.docV1 && !u2.nurseV1 && !u2.nurseV2, { dv, s2, u2 });
    }
    const sb = await q();
    const un = [];
    // REST has no unvoid for a patient: the stock admin page's "Restore Patient" button (PatientService.unvoidPatient)
    const adm = await browser.newContext({ httpCredentials: undefined, extraHTTPHeaders: {} });
    await adm.request.get(`${REST}/session`, { headers: { Authorization: basic('admin', 'Admin123') } });
    const ap = await adm.newPage();
    for (const k of ['V1', 'V2']) {
      await ap.goto(`${BASE}/admin/patients/patient.form?patientId=${F[k].id}`);
      await ap.waitForTimeout(1500);
      await ap.locator('#patientFormVoided input[type="submit"][value="Restore Patient"]').click();
      await ap.waitForLoadState('load');
      await ap.waitForTimeout(1500);
      un.push([k, (await rest('GET', `patient/${F[k].uuid}?v=custom:(uuid,voided)`)).body?.voided]);
    }
    await adm.close();
    const s3 = await q();
    const u3 = await seen('3-unvoided');
    rec('V46-Q', 'patients unvoided (stock Restore Patient; it leaves the name voided): both back, same status, listed on the phone', un.every((x) => x[1] === false) && s3.returned === 1 && s3.v1InInbox && s3.v1Sent && s3.v2Returned && s3.inbox === (sb.inbox ?? 0) + 1 && (u3.docV1 || u3.docNoName === 1) && /returned to you/.test(u3.alert), { un, s3, u3 });
    await n.ctx.close();
    await d.ctx.close();
  });

  // ------------------------------------------------------------------------------------------------ M BUG-0401
  test('M account menu is solid', async ({ browser }) => {
    test.skip(!on('M'));
    for (const login of ['login-doctor', 'login-clerk', 'login-credentialer']) {
      const s = await ctxFor(browser, login);
      const page = s.page;
      await step(page, 'V46-M', `${login}: menu pixels do not change when the page behind it is hidden; fill opaque; axe`, async () => {
        await go(page, '/today', /Today/);
        await page.getByRole('button', { name: /^Account menu/ }).click();
        const menu = page.locator('[role="menu"]').first();
        await menu.waitFor({ timeout: 10_000 });
        await page.waitForTimeout(900);
        const css = await menu.evaluate((e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, op: c.opacity, bf: c.backdropFilter }; });
        const b = (await menu.boundingBox())!;
        const clip = { x: b.x + 3, y: b.y + 24, width: b.width - 6, height: b.height - 48 }; // without the rounded corners, where the page is meant to show
        await sh(page, `V46-M-${login}`);
        await ax(page, 'V46-M', `${login} menu open`);
        const one = await page.screenshot({ clip, animations: 'disabled' });
        await page.evaluate(() => document.querySelectorAll('main').forEach((e) => { (e as HTMLElement).style.visibility = 'hidden'; }));
        await page.waitForTimeout(300);
        const two = await page.screenshot({ clip, animations: 'disabled' });
        return { ok: one.equals(two) && !/rgba\(.*, 0?\.\d+\)|\/ 0?\.\d+/.test(css.bg) && css.op === '1', detail: { css, items: await text(menu), same: one.equals(two), inside: b.x >= 0 && b.x + b.width <= VP[0] } };
      });
      await s.ctx.close();
    }
  });

  // ------------------------------------------------------------------------------------------------ H BUG-0399
  test('H dictation hint on its own line', async ({ playwright }) => {
    test.skip(!on('H'));
    const browser = await playwright.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    const s = await ctxFor(browser, 'login-doctor');
    const page = s.page;
    let reply: any = {};
    await page.route('**/agenticmrs-ai/v1/transcribe', (r) => r.fulfill({ status: 200, json: { engine: 'asr', local: true, check: false, checkReasons: [], refused: false, reason: null, ...reply } }));
    const layout = (label: string) => page.evaluate((l) => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === `Dictate into ${l}` || /^Stop dictation/.test(b.getAttribute('aria-label') ?? '') && true)!;
      const st = btn.parentElement!.querySelector('[role="status"]') as HTMLElement;
      const row = btn.parentElement!.parentElement as HTMLElement;
      const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let lab: Range | null = null;
      for (let n = w.nextNode(); n; n = w.nextNode()) if (n.textContent?.trim() === l && !btn.contains(n)) { lab = document.createRange(); lab.selectNodeContents(n); break; }
      const bx = (r?: DOMRect | null) => r && { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      return { lines: lab ? new Set([...lab.getClientRects()].map((r) => Math.round(r.top))).size : -1, label: bx(lab?.getBoundingClientRect()), btn: bx(btn.getBoundingClientRect()), hint: bx(st.getBoundingClientRect()), row: bx(row.getBoundingClientRect()), hintText: st.innerText, over: document.documentElement.scrollWidth - innerWidth };
    }, label);
    for (const [box, pre] of [['A few words', null], ['Assessment', null], ['Note', 'Quick note']] as const) {
      for (const [k, r, re] of [
        ['refused', { refused: true, reason: 'too_many_words', text: 'x' }, /weren't clear enough/],
        ['check', { text: 'no chest pain', check: true, checkReasons: ['low_confidence'] }, /Some words were unclear/],
      ] as const) {
        await step(page, 'V46-H', `${box} ${k}: label on one line, hint under label and button at full width, nothing cut off`, async () => {
          reply = r;
          await go(page, `/patient/${F.C1.uuid}/notes/new`);
          if (pre) await page.getByRole('radio', { name: pre }).click();
          await page.getByRole('button', { name: `Dictate into ${box}`, exact: true }).click();
          await page.waitForTimeout(1500);
          const recL = await layout(box);
          await page.getByRole('button', { name: /^Stop dictation/ }).scrollIntoViewIfNeeded();
          if (k === 'refused') await sh(page, `V46-H-${box.replace(/ /g, '-')}-recording`);
          await page.getByRole('button', { name: /^Stop dictation/ }).click();
          await page.getByText(re).first().waitFor({ timeout: 15_000 });
          await page.waitForTimeout(500);
          const l = await layout(box);
          await sh(page, `V46-H-${box.replace(/ /g, '-')}-${k}`);
          await ax(page, 'V46-H', `${box} ${k}`);
          const good = (x: any) => x.lines === 1 && x.hint.y >= x.label.y + x.label.h - 1 && x.hint.y >= x.btn.y + x.btn.h - 1 && x.hint.w >= x.row.w * 0.9 && x.over <= 0 && x.btn.x + x.btn.w <= VP[0];
          return { ok: good(l) && good(recL), detail: { after: l, recording: recL } };
        });
      }
    }
    await s.ctx.close();
    await browser.close();
  });

  // ------------------------------------------------------------------------------------------------ P BUG-0398
  test('P first password: each refusal has its own words', async ({ browser }) => {
    test.skip(!on('P'));
    const SFX = Date.now().toString(36).slice(-4).toUpperCase();
    const add = await rest('POST', 'agenticmrs/credentialing/provider', 'persona-credentialer', { uuid: crypto.randomUUID(), givenName: 'Zzstaff', familyName: `Fortysixrefuse${SFX}`, identifier: `ZZV46-${TAG}-${SFX}`, persona: 'nurse', birthdate: '1982-02-02' });
    reg('provider', add.body?.provider?.uuid); reg('user', add.body?.account?.uuid); reg('person', add.body?.person?.uuid);
    const user: string = add.body.account.username;
    const temp: string = add.body.account.temporaryPassword;
    const ctx: BrowserContext = await browser.newContext({ viewport: { width: VP[0], height: VP[1] }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'en-US', colorScheme: THEME });
    await ctx.addInitScript((th) => { try { localStorage.setItem('agenticmrs.theme', th); } catch { /* off */ } }, THEME);
    await ctx.request.get(`${REST}/session`, { headers: { Authorization: basic(user, temp) } });
    const page = await ctx.newPage();
    await page.route('**/systemsetting?q=security*', (r) => r.fulfill({ status: 403, json: { error: { message: 'Privileges required' } } }));
    let mock: any = null;
    const live: Array<any> = [];
    await page.route(/\/ws\/rest\/v1\/password$/, async (r) => {
      if (mock === 'abort') return r.abort('failed');
      if (mock) return r.fulfill({ status: mock.status, json: mock.json });
      return r.continue();
    });
    page.on('response', async (r) => { if (/\/ws\/rest\/v1\/password$/.test(r.url())) live.push({ status: r.status(), message: (await r.json().catch(() => null))?.message }); });
    const L = (n: string) => page.getByLabel(n, { exact: true });
    const java = (message: string) => ({ status: 400, json: { message, localizedMessage: message, errors: null, suppressed: [], cause: null, stackTrace: [{ className: 'org.openmrs.api.impl.UserServiceImpl', methodName: 'changePassword' }] } });
    const seen: Record<string, string> = {};
    const good = strong();
    const cases: Array<[string, any, string, string, RegExp, string | null]> = [
      ['live: wrong temporary password', null, `${temp}x`, good, /^The temporary password is wrong\. Enter it again, exactly as you were given it\.$/, 'Temporary password'],
      ['live: too short', null, temp, 'Aa1x', /^Password not changed\. Use at least 8 characters\.$/, 'New password'],
      ['live: no upper case', null, temp, 'zzabcdefgh47', /upper- and lower-case letters\.$/, 'New password'],
      ['live: no digit', null, temp, 'ZzAbcdefghij', /Add at least one number\.$/, 'New password'],
      ['live: same as the username', null, temp, user, /Choose a stronger one that is not your username\.$/, 'New password'],
      ['mocked: same as old', java('New password is the same as old password.'), temp, good, /^The new password must be different from the temporary one\.$/, 'New password'],
      ['mocked: only digits', java('Please choose a password that contains at least one non digit'), temp, good, /Add at least one letter\.$/, 'New password'],
      ['mocked: own regex rule', java('Please choose a different password'), temp, good, /this server's own rule/, 'New password'],
      ['mocked: password is locked', java('The admin password is locked'), temp, good, /can't be changed here/, null],
      ['mocked: signed out (401)', { status: 401, json: {} }, temp, good, /^Your sign-in ended/, null],
      ['mocked: forbidden (403)', { status: 403, json: { error: { message: 'Privileges required: Edit Users' } } }, temp, good, /^Your account can't change its password here/, null],
      ['mocked: no reply', 'abort', temp, good, /^Can't reach the server/, null],
      ['mocked: unknown refusal', java('java.lang.IllegalStateException: raw server words'), temp, good, /^Password not changed\. Try again\. If it keeps failing/, null],
    ];
    for (const [i, [name, m, old, nw, re, field]] of cases.entries()) {
      await step(page, 'V46-P', `${name}: own plain line, no server text${field ? `, "${field}" focused` : ', alert focused'}`, async () => {
        mock = m;
        await page.goto(`${SPA}/today`);
        await page.getByRole('heading', { name: 'Set a new password' }).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(1200);
        await L('Temporary password').fill(old);
        await L('New password').fill(nw);
        await L('Type the new password again').fill(nw);
        const n = live.length;
        await page.getByRole('button', { name: 'Save new password' }).click();
        await page.waitForTimeout(2500);
        const al = (await page.getByRole('alert').allInnerTexts()).map((x) => flat(x).replace(/^ERROR /, '')).filter(Boolean); // the badge word
        const body = await text(page.locator('main'));
        const focus = await page.evaluate(() => { const e = document.activeElement as HTMLInputElement; return e?.labels?.[0]?.textContent?.trim() ?? e?.getAttribute('role') ?? e?.tagName; });
        const invalid = field ? await L(field).getAttribute('aria-invalid') : null;
        const cleared = /wrong temp/.test(name) ? (await L('Temporary password').inputValue()) === '' : undefined;
        seen[name] = al[0] ?? '';
        await sh(page, `V46-P-${i}`);
        await ax(page, 'V46-P', name);
        return { ok: al.length === 1 && re.test(al[0]) && !/Exception|org\.|java|Privileges|stack|non digit/i.test(body) && (field ? focus === field && invalid === 'true' : focus !== 'BODY') && cleared !== false, detail: { al, focus, invalid, cleared, server: live.slice(n) } };
      });
    }
    rec('V46-P', 'the 13 lines are all different', new Set(Object.values(seen)).size === cases.length, Object.values(seen));
    await ctx.close();
  });
});
