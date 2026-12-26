/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Maintained spec (TASK-0068): was ui-tester-verify26-personas.spec.ts. Output: tests/e2e/artifacts/$E2E_RUN (default latest), see fixtures RUN_OUT.
// ui-tester VERIFY26 (bundle ed2b9ecfefe4, v6 roles): copy of the VERIFY25 file; expectations now apply the persona order
// policy (sign = cosign -> order entry hidden, BUG-0225) and catalogue `privileges` vs the live session (BUG-0226).
// ui-tester VERIFY25 (bundle 13cb720079a1, narrow v5 roles): copy of the VERIFY24 file, lib ui-tester-verify26-lib, output artifacts/ut-verify26.
// ui-tester VERIFY24 (bundle 520fbee8b1bd): copy of the VERIFY23 file, output artifacts/ut-verify24.
// ui-tester VERIFY23 (bundle 8c66a8652e95): copy of ui-tester-verify22-personas.spec.ts, output artifacts/ut-verify24.
/**
 * ui-tester VERIFY21 (bundle agenticmrs-esm-agenticmrs-ui-567f3398d3d7, 2026-12-18): TASK-0061 cycle 1 per persona login.
 *  @matrix   signs in AS each persona login (username = persona id, personas.json login-*), and for EVERY switch id in
 *            knowledgebase/ui/<persona>.json -> show (and every buttons.json catalogue entry with a probe, expected =
 *            show[gated_by] or 1 when ungated) checks visible (1) / hidden (0) on the live phone app. The id list comes
 *            from the JSON; PROBES only says where on screen each id lives. Ids without a probe are reported "no probe".
 *  @policy   TASK-0062: note kinds, visit diagnoses field, Refer tab + ?kind=referral deep link, clerk order entry
 *            points, Finish visit sheet links (Prescribe / Add in note), Manage queues entry points + /queue/manage.
 *  @axe      axe WCAG 2.2 AA serious/critical on the main screens per login at 390x844 light (V21_VP / V21_THEME).
 * READ-ONLY: every REST/FHIR write is aborted in the browser and listed. Synthetic patients only.
 * Run: npx playwright test specs/persona-matrix.spec.ts --project=phone-390x844-light --output artifacts/latest/pw
 * Results: tests/e2e/artifacts/$E2E_RUN/results/ (default latest)  (matrix.jsonl, policy.jsonl, axe.jsonl, screens/).
 */
import * as fs from 'fs';
import * as path from 'path';
import { REST, test, type Page } from '../fixtures';
import { GIGI, LOGINS, SHAMIKA, append, axe, controls, go, newCtx, personaFile, shot } from './persona-lib';

const RAMON = '0ceb91f9-6246-44d9-a80c-503588e65f9d'; // Synthea: allergy, family link, active visit
const DMHTN = 'cac64717-ad19-4485-a50d-519f95e886c2'; // generated scenario patient: 2 programs, records
// VERIFY32: M = the MAR fixture patient (tests/e2e/tools/verify32_data.py: drug orders due now + Other orders), else Shamika
// VERIFY43: Q = a patient with active drug orders (verify43_data.py setup fixture) for the cycle-8 Request stop probe, else Shamika
const PT: Record<string, string> = { S: SHAMIKA, G: GIGI, R: RAMON, D: DMHTN, M: process.env.V32_P || SHAMIKA, Q: process.env.V43_P || SHAMIKA };
const route = (r: string) => r.replace(/^([SGRDMQ]):/, (_, k) => `/patient/${PT[k]}/`);

const ONLY = (process.env.V21_LOGINS ?? '').split(',').filter(Boolean);
const RUN_LOGINS = ONLY.length ? LOGINS.filter((l) => ONLY.includes(l.key)) : LOGINS;
const VP = (process.env.V21_VP ?? '390x844').split('x').map(Number);
const THEME = (process.env.V21_THEME ?? 'light') as 'light' | 'dark';
const CFG = `${VP[0]}x${VP[1]}-${THEME}${process.env.V24_TAG ? `-${process.env.V24_TAG}` : ''}`;
const ONLY_IDS = (process.env.V24_ONLY_IDS ?? '').split(',').filter(Boolean); // VERIFY24: re-probe a few ids

/** Step: 'menu' = the top-right menu button; '?re' = click if present; RegExp = click the first control named so. */
type Step = 'menu' | RegExp | { optional: RegExp };
interface Probe {
  route: string;
  steps?: Array<Step>;
  find: RegExp;
}

// VERIFY32: recorders open Medicines on the Due view (TASK-0074); the list probes switch to "All medicines" first (no-op for others)
const ALL_MEDS = { optional: /^All medicines$/ };
const MENU_ITEM = (label: string) => new RegExp(`^${label}( |$)`);

/** Where each button id is on screen. Ids come from the persona JSON; this only says where to look. */
const PROBES: Record<string, Array<Probe>> = {
  'patient.register': [{ route: '/today', steps: ['menu'], find: MENU_ITEM('Register patient') }],
  'patient.edit': [
    { route: 'S:summary', steps: ['menu'], find: MENU_ITEM('Edit patient details') },
    { route: 'S:summary', steps: [/^Photo and details of/], find: /^Edit name, sex and birth$/ },
  ],
  'visit.start': [{ route: 'G:summary', find: /^Start visit$/ }],
  'visit.end': [{ route: 'S:summary', find: /^Finish visit$/ }],
  'queue.add': [
    { route: 'G:summary', find: /^Add to queue$/ },
    { route: 'S:summary', steps: ['menu'], find: /^Add to queue Queue at this location/ },
  ],
  'queue.callIn': [{ route: '/queue', find: /^Call in / }],
  'queue.callNext': [{ route: '/queue', find: /^Call next$/ }],
  // the screen opens on the first queue; the patients being seen may all be in Consultation (regression run 2026-12-25)
  'queue.done': [
    { route: '/queue', find: /^Done with / },
    { route: '/queue', steps: [/^Outpatient Consultation/], find: /^Done with / },
  ],
  'allergy.add': [
    { route: 'S:summary', find: /^(Record|Record allergies)$/ },
    { route: 'R:allergies', find: /^Add allergy$/ },
  ],
  'diagnosis.add': [
    { route: 'S:summary', find: /^Add diagnoses$/ },
    { route: 'S:problems', find: /^Add diagnoses$/ },
  ],
  'immunization.add': [
    { route: 'S:summary', find: /^Add immunization$/ },
    { route: 'S:immunizations', find: /^Give vaccines$/ },
  ],
  'medicine.add': [
    { route: 'S:summary', find: /^Add medicine$/ },
    { route: 'S:medicines', steps: [ALL_MEDS], find: /^Add medicine$/ },
  ],
  'medicine.stop': [
    { route: 'S:summary', steps: [/^Actions for Lasix/], find: /^Stop Lasix/ },
    { route: 'S:medicines', steps: [ALL_MEDS, /^Actions for Lasix/], find: /^Stop Lasix/ },
  ],
  'contact.edit': [
    { route: 'S:summary', find: /^Edit contact details$/ },
    { route: 'S:summary', steps: [/^Photo and details of/], find: /^Edit phone and address$/ },
  ],
  'record.add': [
    { route: 'S:summary', find: /^Add record$/ },
    { route: 'S:records', find: /^Add record$/ },
  ],
  'record.delete': [{ route: 'D:records', steps: [/^Open /], find: /^Delete record/ }],
  'vitals.record': [{ route: 'S:summary', find: /^Record vitals$/ }],
  'vitals.save': [{ route: 'S:vitals', find: /^Save vitals$/ }],
  'note.write': [
    { route: 'S:notes', find: /^Write note$/ },
    { route: 'S:summary', find: /^Write note$/ },
  ],
  'note.save': [{ route: 'S:notes/new', find: /^(Save note|Start visit and save)$/ }],
  'note.aiDraft': [{ route: 'S:notes/new', steps: [{ optional: /^Clinician note$/ }], find: /^Draft with AI$/ }],
  'note.dictate': [{ route: 'S:notes/new', find: /^Dictate( into |$)/ }],
  'order.new': [
    { route: 'S:orders', find: /^(New order|Place an order)$/ },
    { route: 'S:summary', find: /^Add order$/ },
  ],
  'order.sign': [{ route: 'S:orders', steps: [/^Renew Atenolol/, { optional: /^Review (order|\d+ orders?)$/ }], find: /^Sign (order|\d+ orders?)$/ }],
  // VERIFY43 (cycle 8, episodes 1.9.2, bundle a05eec76249b): Request stop (TASK-0079), Signed under my supervision (TASK-0083),
  // Settings > Order templates (TASK-0084)
  'order.requestStop': [{ route: 'Q:orders', find: /^Request stop for / }],
  'supervisor.signedList': [{ route: '/more', find: /^Signed under my supervision/ }],
  'settings.orderTemplates': [{ route: '/settings', find: /^Order templates/ }],
  // VERIFY28 (BUG-0260 fix): Stop sits on every row the persona may act on (drug rows too)
  'order.stop': [
    { route: 'S:orders', find: /^Stop (Basic metabolic panel|Other|Atenolol|Amlodipine|Lasix)/ },
  ],
  // VERIFY28 (TASK-0070): the cosign inbox (Today tile, menu item); order.cosign / order.submitForCosign are driven in cosign.spec.ts
  'nav.cosignInbox': [
    { route: '/today', find: /(orders? awaiting your cosign\. Open the list\.|^Awaiting your cosign)/ },
    { route: '/today', steps: ['menu'], find: /^Awaiting cosign/ },
  ],
  // VERIFY31 (TASK-0072 cycle 6, episodes 1.6.1 + roles v9): request = chart Consults docked action + menu "My consult
  // requests"; respond = Today tile + menu "Consults for me". The flows themselves are driven in verify31-consults.spec.ts
  'consult.request': [
    { route: 'S:consults', find: /^Request a consult$/ },
    { route: '/today', steps: ['menu'], find: MENU_ITEM('My consult requests') },
  ],
  'consult.respond': [
    { route: '/today', find: /(^Consults for me\. Open the list\.$|consults? waiting for you, .* Open the list\.$)/ },
    { route: '/today', steps: ['menu'], find: MENU_ITEM('Consults for me') },
  ],
  'appointment.book': [
    { route: 'S:appointments', find: /^Book appointment$/ },
    { route: 'S:summary', find: /^Book appointment$/ },
  ],
  'appointment.checkIn': [{ route: '/today', find: /^Check in / }],
  'checkout.takePayment': [
    { route: 'S:checkout', find: /^Take payment in Billing$/ },
    { route: 'G:summary', find: /^Checkout$/ },
  ],
  'checkout.addItem': [{ route: 'G:checkout', find: /^Add item in Billing$/ }],
  'message.new': [{ route: '/messages', find: /^(New message|Message a colleague)$/ }],
  'assistant.open': [
    { route: '/today', find: /^Ask the assistant$/ },
    { route: '/today', steps: ['menu'], find: /^Assistant$/ },
  ],
  // VERIFY43 (TASK-0081): the mic is live now ("Speak instead of typing", shown when the gateway reports transcribe)
  'assistant.voice': [{ route: '/today', steps: [/^Ask the assistant$/], find: /^(Voice input|Speak instead of typing)$/ }],
  'program.enrol': [{ route: 'D:programs', find: /^Enrol in a program$/ }],
  'program.complete': [{ route: 'D:programs', find: /^Complete, / }],
  'program.changeState': [{ route: 'D:programs', find: /^Change status, / }],
  'lab.start': [{ route: '/lab', steps: [/^Open (Serum potassium|Basic metabolic panel) for /], find: /^Start test$/ }],
  'lab.decline': [{ route: '/lab', steps: [/^Open (Serum potassium|Basic metabolic panel) for /], find: /^Decline$/ }],
  'lab.enterResults': [
    { route: '/lab', steps: [/^Open (Serum potassium|Basic metabolic panel) for /], find: /^Enter results$/ },
    { route: 'S:results', find: /^Enter result for / },
  ],
  'allergy.edit': [{ route: 'R:allergies', steps: [/^Open Grass pollen/], find: /^Edit/ }],
  'allergy.delete': [{ route: 'R:allergies', steps: [/^Open Grass pollen/], find: /^Delete/ }],
  'condition.edit': [{ route: 'S:problems', steps: [/^Open Hyperglycaemia$/], find: /^(Edit Hyperglycaemia|Mark resolved…)$/ }],
  'condition.delete': [{ route: 'S:problems', steps: [/^Open Hyperglycaemia$/], find: /^Delete…$/ }],
  'form.fill': [{ route: 'S:forms', find: /^Fill / }],
  'dispense.dispense': [{ route: '/dispensing', steps: [/^Open Acetaminophen 325 mg for (Nick779|Dennis979)/], find: /^Dispense$/ }],
  'dispense.pause': [{ route: '/dispensing', steps: [/^Open Acetaminophen 325 mg for (Nick779|Dennis979)/], find: /^Pause$/ }],
  'dispense.close': [{ route: '/dispensing', steps: [/^Open Acetaminophen 325 mg for (Nick779|Dennis979)/], find: /^Close prescription$/ }],
  'dispense.substitute': [{ route: '/dispensing', steps: [/^Open Acetaminophen 325 mg for (Nick779|Dennis979)/, /^Dispense$/], find: /^Give a different formulation/ }],
  'ward.admit': [
    { route: 'S:summary', steps: ['menu'], find: /^Admit to ward…/ },
    { route: '/ward', steps: [/^Open Ward 1/, /^Requests \d/, /^Open /], find: /^Admit to / },
  ],
  'ward.transfer': [{ route: '/ward', steps: [/^Open Ward 1/, /^Open Test Scenario-Ward\./], find: /^Transfer/ }],
  'ward.discharge': [{ route: '/ward', steps: [/^Open Ward 1/, /^Open Test Scenario-Ward\./], find: /^Discharge/ }],
  'patient.photo': [{ route: 'S:summary', steps: [/^Photo and details of/], find: /^(Take photo|Upload photo)$/ }],
  'pcp.edit': [{ route: 'S:summary', find: /^(Set|Change) primary care provider$/ }],
  'proxy.edit': [{ route: 'S:summary', find: /^(Set|Change) health care proxy$/ }],
  'careTeam.add': [{ route: 'S:summary', find: /^Add specialist$/ }],
  'family.link': [{ route: 'S:summary', find: /^Link (family member|guardian)$/ }],
  'family.unlink': [{ route: 'R:summary', find: /^Unlink / }],
  'episode.start': [{ route: 'S:summary', find: /^Start episode$/ }],
  'carePlan.add': [{ route: 'S:summary', find: /^Add care plan$/ }],
  'carePlan.aiSummary': [{ route: 'S:summary', find: /^Summarise with AI$/ }],
  'vitals.addMetric': [{ route: 'S:vitals', steps: [/Custom$/], find: /^New metric$/ }],
  'result.add': [{ route: 'S:results', find: /^Add result$/ }],
  'location.add': [{ route: '/more', steps: [/^Outpatient Clinic$/], find: /^Add location$/ }],
  'queue.create': [
    { route: '/queue/manage', find: /^(Add queue|Add the first queue)$/ },
    { route: '/queue', find: /^(Manage queues|Set up queues)$/ },
    { route: '/today', steps: ['menu'], find: MENU_ITEM('Manage queues') },
  ],
  'queue.edit': [{ route: '/queue/manage', find: /^Edit / }],
  'queue.retire': [{ route: '/queue/manage', steps: [/^Edit Test$/], find: /^Retire queue…$/ }],
  'referral.save': [
    { route: 'S:orders/new', find: /^Refer$/ },
    { route: 'S:orders/new', steps: [/^Refer$/], find: /^Save referral$/ },
  ],
  // catalogue entries (expected = show[gated_by], or 1 when not gated)
  'medicine.renew': [
    { route: 'S:summary', steps: [/^Actions for Lasix/], find: /^Renew Lasix/ },
    { route: 'S:orders', find: /^Renew / },
  ],
  'medicine.changeDose': [{ route: 'S:medicines', steps: [ALL_MEDS, /^Actions for Lasix/], find: /^Change dose of Lasix/ }],
  'medicine.review': [{ route: 'S:medicines', steps: [ALL_MEDS], find: /^Review medicines$/ }],
  'order.again': [{ route: 'S:medicines', steps: [ALL_MEDS], find: /^Order .* again$/ }],
  'order.review': [{ route: 'S:orders/new', find: /^Review (order|\d+ orders?)$/ }],
  // referral.print: only after a referral is saved (a chart write), so no read-only probe
  'queue.sendTo': [
    { route: '/queue', steps: [/^Outpatient Consultation/], find: /^Send .+ to another queue$/ },
    { route: '/queue', find: /^Send .* to another queue$/ },
    { route: 'S:summary', find: /^Send to…$/ },
  ],
  'instructions.open': [{ route: 'S:orders', find: /^For the patient/ }],
  'patients.scanId': [{ route: '/patients', find: /^Scan ID card$/ }],
  'visit.summary': [{ route: 'S:visits', find: /^Visit summary$/ }],
  'shell.signOut': [{ route: '/more', find: /^Sign out$/ }],
  'shell.messageAboutPatient': [{ route: 'S:summary', steps: ['menu'], find: /^Message about this patient/ }],
  'shell.fullSystem': [{ route: 'G:summary', steps: ['menu'], find: /^Full system/ }],
  'more.theme': [{ route: '/more', find: /^Dark$/ }],
  // VERIFY32 (TASK-0074 MAR, TASK-0073 Mark done; episodes 1.7.3 + roles v11): recording buttons on Medicines › Due, Mark done on Orders
  'medicine.administer': [{ route: 'M:medicines', find: /^(Given|Give|Not given): / }],
  'order.complete': [{ route: 'M:orders', find: /^Mark .+ done$/ }],
};

const KB = path.join(__dirname, '..', '..', '..', 'knowledgebase', 'ui');
// VERIFY28: cycle 3 (order ack) + cycle 4 (cosign) live: module 1.4.1 + roles v8 (set V27_COSIGN_LIVE=1)
const LIVE = process.env.V27_COSIGN_LIVE === '1';
const DIRECT_ORDER_WRITE_IDS = ['order.sign', 'order.stop', 'medicine.stop', 'referral.save'];
const COVERED_ELSEWHERE: Record<string, string> = {
  'order.submitForCosign': 'driven in cosign.spec.ts (nurse Send for cosign)',
  'order.cosign': 'driven in cosign.spec.ts (doctor / midlevel / admin Cosign, Return, Edit and cosign)',
};
// VERIFY27: the 68 en.json keys TASK-0068 removed (humanizer lane F): none may show up as raw text
const REMOVED_KEYS = 'addSectionNamed addToBasket allergenKind bmiChild byTest changeLocation checkedNResults_one checkedNResults_other checkedNofM checkedOneResult chooseLocation clinicHint confirmCritical couldntCheckAll criticalAnnounce criticalResultsToday endVisitBody endVisitQ isThisCorrect labTests labsToday largeVolumeQ locationHint locations minShort needVisit needVisitBody needVisitNote needVisitNoteBody newestFirst noAllergiesRecorded noCriticalResults noCriticalToday noFamily offScaleConfirm offlineKeepWorking openDesktop openDesktopHint openFullChart openFullChartToStart openOrdersInChart openResultsInChart ordersPhoneScope ordersReadOnly otherDay resultsReadOnly resultsSource setItems showMoreResults sugVitals tabBill thisPatient thisPatientHint thisPatientHintMixed tierReview tierTap tileCritical_one tileCritical_other tileCriticalIncomplete_one tileCriticalIncomplete_other valueIsCorrect vitalsLastRecorded agoAndDate ordersPastSeg timesN timesSpoken rxAllergiesUnknown headerGuardianAria'.split(' ').filter((k) => k !== 'locations');
const CATALOGUE: Array<{ id: string; gated_by?: string | null; privileges?: Array<Array<string>> }> = JSON.parse(fs.readFileSync(path.join(KB, 'buttons.json'), 'utf8')).catalogue;

/** Marks and clicks the first visible control whose name matches. */
async function clickNamed(page: Page, re: RegExp): Promise<boolean> {
  const ok = await page.evaluate(
    ([src, flags]) => {
      const rx = new RegExp(src, flags);
      document.querySelectorAll('[data-v21]').forEach((e) => e.removeAttribute('data-v21'));
      const els = Array.from(document.querySelectorAll('button, a[href], [role="button"], [role="tab"], [role="menuitem"], [role="link"], [role="radio"], label, summary'));
      for (const el of els) {
        const h = el as HTMLElement;
        const r = h.getBoundingClientRect();
        if (!r.width || !r.height) {
          continue;
        }
        const name = (h.getAttribute('aria-label') || h.innerText || '').replace(/\s+/g, ' ').trim();
        if (rx.test(name)) {
          h.setAttribute('data-v21', '1');
          return true;
        }
      }
      return false;
    },
    [re.source, re.flags] as const,
  );
  if (!ok) {
    return false;
  }
  await page.locator('[data-v21="1"]').first().scrollIntoViewIfNeeded().catch(() => undefined);
  await page.locator('[data-v21="1"]').first().click({ timeout: 8000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
  return true;
}

async function runProbe(page: Page, pr: Probe): Promise<{ state: 'visible' | 'hidden' | 'route-blocked' | 'step-missing'; detail: string; disabled?: boolean }> {
  const want = route(pr.route);
  await go(page, want);
  const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
  if (at.replace(/\/$/, '') !== want.replace(/\/$/, '')) {
    return { state: 'route-blocked', detail: `-> ${at}` };
  }
  for (const s of pr.steps ?? []) {
    if (s === 'menu') {
      const m = page.getByTestId('menu-button');
      if (!(await m.isVisible().catch(() => false))) {
        return { state: 'step-missing', detail: 'menu' };
      }
      await m.click();
      await page.waitForTimeout(900);
    } else if (s instanceof RegExp) {
      if (!(await clickNamed(page, s))) {
        return { state: 'step-missing', detail: s.source };
      }
    } else {
      await clickNamed(page, s.optional);
    }
  }
  let c = await controls(page);
  let hit = c.find((x) => pr.find.test(x.name));
  if (!hit) {
    await page.waitForTimeout(3000); // late reads (care team, family): look once more
    c = await controls(page);
    hit = c.find((x) => pr.find.test(x.name));
  }
  if (!hit && c.some((x) => x.name === 'Try again')) {
    return { state: 'error-state' as any, detail: (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160) };
  }
  return hit ? { state: 'visible', detail: hit.name, disabled: hit.disabled } : { state: 'hidden', detail: '' };
}

/** VERIFY24: every request to /agenticmrs/orderack (status) and console errors / page errors mentioning it. */
function watchAck(ctx: any, page: Page) {
  const out = { requests: [] as Array<string>, consoleErrors: [] as Array<string>, allConsoleErrors: 0 };
  ctx.on('response', (r: any) => {
    if (/\/orderack/.test(r.url())) out.requests.push(`${r.request().method()} ${r.status()} ${r.url().replace(/^.*\/ws\//, '')}`);
  });
  ctx.on('requestfailed', (r: any) => {
    if (/\/orderack/.test(r.url())) out.requests.push(`${r.request().method()} FAILED ${r.url().replace(/^.*\/ws\//, '')}`);
  });
  const onConsole = (m: any) => {
    if (m.type() !== 'error') return;
    out.allConsoleErrors++;
    const t = `${m.text()} @${m.location()?.url ?? ''}`;
    if (/orderack|acknowledg/i.test(t)) out.consoleErrors.push(t.slice(0, 240));
  };
  page.on('console', onConsole);
  page.on('pageerror', (e: any) => {
    if (/orderack|acknowledg/i.test(String(e))) out.consoleErrors.push(`pageerror ${String(e).slice(0, 200)}`);
  });
  return out;
}

const ACK_SCREENS: Array<{ screen: string; route: string; steps?: Array<RegExp> }> = [
  { screen: 'chart Orders', route: 'S:orders' },
  { screen: 'chart Orders (Ramon)', route: 'R:orders' },
  { screen: 'Laboratory', route: '/lab' },
  { screen: 'Laboratory request sheet', route: '/lab', steps: [/^Open (Serum potassium|Basic metabolic panel) for /] },
  { screen: 'Dispensing', route: '/dispensing' },
  { screen: 'Dispensing sheet', route: '/dispensing', steps: [/^Open Acetaminophen 325 mg for (Nick779|Dennis979)/] },
  { screen: 'Tasks', route: '/tasks' },
];

/** VERIFY24: order.acknowledge markers on chart Orders, Laboratory, Dispensing, Tasks (DOM test ids + copy). */
async function ackScan(page: Page, inApp = false) {
  const out: Array<{ screen: string; at: string; blocked: boolean; step: string; markers: Array<string>; ackButtons: Array<string> }> = [];
  let first = true;
  for (const sc of ACK_SCREENS) {
    const want = route(sc.route);
    if (inApp && !first) {
      // in-app navigation (one app load = one session for the probe count)
      await page.keyboard.press('Escape').catch(() => undefined);
      await page.evaluate((u) => {
        const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
        window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      }, `/openmrs/spa/agenticmrs${want}`);
      await page.waitForTimeout(3500);
    } else {
      await go(page, want);
    }
    first = false;
    const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
    const blocked = at.replace(/\/$/, '') !== want.replace(/\/$/, '');
    let step = 'none';
    for (const st of sc.steps ?? []) step = (await clickNamed(page, st)) ? 'opened' : 'step-missing';
    await page.waitForTimeout(1500);
    const r = await page.evaluate(() => {
      const markers: Array<string> = [];
      const q = (sel: string, label: string) => document.querySelectorAll(sel).forEach((e) => (e as HTMLElement).getBoundingClientRect().height > 0 && markers.push(`${label}: ${(e.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)}`));
      q('[data-testid="order-ack"]', 'order-ack');
      q('[data-testid="order-ack-line"]', 'order-ack-line');
      q('[data-testid="dispense-verified"]', 'dispense-verified');
      q('#amrs-orderack', '#amrs-orderack');
      const txt = document.body.innerText;
      for (const re of [/Orders to acknowledge/, /Not verified by a pharmacist/, /Acknowledged by .* \((nurse|pharmacist|lab|front desk)\)/i, /Whose orders to acknowledge/]) if (re.test(txt)) markers.push(`text: ${re.source}`);
      const ackButtons = [...document.querySelectorAll('button, [role="button"]')]
        .filter((b) => (b as HTMLElement).getBoundingClientRect().height > 0)
        .map((b) => (b.getAttribute('aria-label') || (b as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
        .filter((n) => /^(Acknowledge|Try again: acknowledge|Undo acknowledgement)/i.test(n));
      return { markers, ackButtons };
    });
    out.push({ screen: sc.screen, at: at.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'P'), blocked, step, ...r });
  }
  return out;
}

for (const login of RUN_LOGINS) {
  test(`@ack ${login.key}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const pf = personaFile(login.file);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP[0], height: VP[1] }, THEME);
    const w = watchAck(ctx, page);
    let loads = 0;
    page.on('load', () => loads++);
    const scan = await ackScan(page, true);
    const inAppRequests = [...w.requests];
    const inAppLoads = loads;
    const ax: Record<string, unknown> = {};
    for (const sc of ['/tasks', 'S:orders', '/lab', '/dispensing']) {
      await go(page, route(sc));
      ax[sc] = await axe(page).catch((e) => [{ id: 'axe-error', impact: 'critical', n: 0, targets: [String(e).slice(0, 120)] }]);
    }
    const shots = [await shot(page, `ack-${CFG}-${login.key}-dispensing`)];
    await go(page, '/tasks');
    shots.push(await shot(page, `ack-${CFG}-${login.key}-tasks`));
    const shown = scan.filter((x) => x.markers.length);
    const probes = w.requests.filter((x) => /orderack\?order=/.test(x));
    append('ack.jsonl', {
      cfg: CFG,
      login: login.key,
      switch: pf.show['order.acknowledge'],
      scopeKeys: (pf as any).acknowledge_scope_keys ?? null,
      verdict: LIVE
        ? pf.show['order.acknowledge'] === 1
          ? shown.length ? `shown (expected) on ${shown.length} screens` : 'MISMATCH hidden'
          : shown.length ? 'MISMATCH shown' : 'hidden (expected: switch 0)'
        : shown.length ? 'MISMATCH shown' : 'hidden (expected: server 1.2.1 + no privilege)',
      shownOn: shown.map((x) => x.screen),
      ackRequests: w.requests,
      inAppLoads,
      inAppRequests,
      inAppProbeCount: inAppRequests.filter((x) => /orderack\?order=/.test(x)).length,
      probeOk: inAppRequests.filter((x) => /orderack\?order=/.test(x)).length <= 1 && probes.every((x) => / 404 /.test(x)),
      probeCount: probes.length,
      pageLoads: loads,
      otherAckRequests: w.requests.filter((x) => !/orderack\?order=/.test(x)),
      ackConsoleErrors: w.consoleErrors,
      allConsoleErrors: w.allConsoleErrors,
      scan,
      axe: ax,
      shots,
      aborted,
    });
    await ctx.close();
  });

  test(`@matrix ${login.key}`, async ({ browser }) => {
    test.setTimeout(1_800_000);
    const pf = personaFile(login.file);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP[0], height: VP[1] }, THEME); // VERIFY25: matrix per config too
    const ackReqs: any = watchAck(ctx, page); // VERIFY24: order.acknowledge probe requests over the whole session
    ackReqs.loads = 0;
    page.on('load', () => ackReqs.loads++);
    const session = await (await ctx.request.get(`${REST}/session?v=custom:(user:(username,roles:(display),privileges:(display)))`)).json().catch(() => ({}));
    const meta = { login: login.key, username: session?.user?.username, roles: (session?.user?.roles ?? []).map((r: any) => r.display), privileges: (session?.user?.privileges ?? []).length };
    append('session.jsonl', meta);
    // expected values: every switch from the persona file + catalogue entries that have a probe
    // VERIFY26: effective expectation = file value, minus the cosign order policy (BUG-0225), minus catalogue read privileges
    // the session does not hold (BUG-0226); `why` says which rule turned a 1 into a 0.
    const ORDER_ENTRY_IDS = ['order.new', 'order.sign', 'order.stop', 'medicine.add', 'medicine.stop', 'referral.save'];
    const cosign = pf.order_policy?.sign === 'cosign';
    const sessPrivs: Array<string> = (session?.user?.privileges ?? []).map((x: any) => x.display);
    const sysDev = (session?.user?.roles ?? []).some((r: any) => r.display === 'System Developer');
    const eff = (id: string): { v: number; why?: string } => {
      const v = pf.show[id];
      if (v === 1 && cosign && !LIVE && ORDER_ENTRY_IDS.includes(id)) return { v: 0, why: 'cosign policy (BUG-0225)' };
      // VERIFY28 (TASK-0070 live): a cosign persona keeps New order / Add medicine (Send for cosign), never the direct writes
      if (v === 1 && cosign && LIVE && DIRECT_ORDER_WRITE_IDS.includes(id)) return { v: 0, why: 'cosign persona: direct order writes hidden (DIRECT_ORDER_WRITE_IDS)' };
      // VERIFY28 (BUG-0260 fixed): the VERIFY27 rule "order_types drug only: Orders Stop is on test rows" is flipped:
      // Stop is on the drug rows for a drug-only persona, so the file value counts
      // VERIFY43 (TASK-0079): Request stop is a cosign-path control (COSIGN_ONLY_IDS): a direct signer keeps Stop and never sees it
      if (v === 1 && id === 'order.requestStop' && !cosign) return { v: 0, why: 'direct signer: Stop instead (COSIGN_ONLY_IDS, TASK-0079)' };
      const types: Array<string> | undefined = pf.order_policy?.order_types;
      if (v === 1 && id === 'referral.save' && types && !types.includes('referral')) return { v: 0, why: 'order_types: no referral' };
      return { v };
    };
    const items: Array<{ id: string; kind: 'switch' | 'catalogue'; expected: number; fileValue?: number; why?: string; gatedBy?: string | null }> = [
      ...Object.entries(pf.show).map(([id, v]) => ({ id, kind: 'switch' as const, expected: eff(id).v, fileValue: v, why: eff(id).why })),
      ...CATALOGUE.filter((c) => PROBES[c.id]).map((c) => {
        const g = c.gated_by ? eff(c.gated_by) : { v: 1 };
        const gv = c.gated_by ? (pf.show[c.gated_by] === undefined ? 1 : g.v) : 1;
        // VERIFY29 (BUG-0281 fixed): the catalogue lists the cosign alternative (Submit Orders For Cosign + Get Orders) itself,
        // so the VERIFY28 `cosignRoute` special case is gone: the alternatives decide
        const privOk = !c.privileges?.length || sysDev || c.privileges.some((alt) => alt.every((x) => sessPrivs.includes(x)));
        const expected = gv && privOk ? 1 : 0;
        const why = !gv ? g.why ?? `gated_by ${c.gated_by} = 0` : !privOk ? `read privileges not held: ${JSON.stringify(c.privileges)} (BUG-0226)` : undefined;
        return { id: c.id, kind: 'catalogue' as const, expected, why, gatedBy: c.gated_by ?? null };
      }),
    ];
    for (const it of items.filter((x) => !ONLY_IDS.length || ONLY_IDS.includes(x.id))) {
      if (it.id === 'order.acknowledge' && LIVE) {
        // VERIFY28: module 1.4.1 + roles v8: shown exactly where the persona switch is 1
        const r = await ackScan(page);
        const shown = r.some((x) => x.markers.length > 0 || x.ackButtons.length > 0);
        const verdict = it.expected ? (shown ? 'ok' : 'MISMATCH hidden') : shown ? 'MISMATCH shown' : 'ok';
        append('matrix.jsonl', { cfg: CFG, login: login.key, id: it.id, kind: it.kind, expected: it.expected, verdict, results: r.map((x) => ({ screen: x.screen, markers: x.markers.slice(0, 3), ackButtons: x.ackButtons.slice(0, 3) })) });
        continue;
      }
      if (it.id === 'supervisor.select') {
        // VERIFY30 (TASK-0071): More > Supervising doctor. Shown when the switch is 1 AND the server says this user needs a
        // supervisor (GET /me/supervisor `required`; an admin with the switch on is not a mid-level, so hidden by the server)
        const ms = await ctx.request.get(`${REST}/agenticmrs/me/supervisor`);
        const required = ms.ok() ? Boolean((await ms.json().catch(() => ({})))?.required) : false;
        const expected = it.expected && required ? 1 : 0;
        await go(page, '/more');
        const found = await page.evaluate(() => {
          const heads = Array.from(document.querySelectorAll('h1, h2, h3, h4, [role="heading"]')).map((h) => (h as HTMLElement).innerText.trim());
          const cb = Array.from(document.querySelectorAll('[role="combobox"]')).some((c) => c.id && document.querySelector(`label[for="${c.id}"]`)?.textContent?.trim() === 'Supervising doctor');
          const change = Array.from(document.querySelectorAll('button')).some((b) => /^Change supervising doctor, now /.test(b.getAttribute('aria-label') ?? ''));
          return { heading: heads.some((h) => /^Supervising doctor$/i.test(h)), combobox: cb, change };
        });
        const shown = found.heading || found.combobox || found.change;
        const verdict = expected ? (shown ? 'ok' : 'MISMATCH hidden') : shown ? 'MISMATCH shown' : 'ok';
        append('matrix.jsonl', { cfg: CFG, login: login.key, id: it.id, kind: it.kind, expected, fileValue: it.fileValue, why: it.expected && !required ? 'server: required=false (not a mid-level)' : undefined, meSupervisorStatus: ms.status(), required, verdict, results: [{ route: '/more', ...found }] });
        continue;
      }
      if (COVERED_ELSEWHERE[it.id]) {
        append('matrix.jsonl', { cfg: CFG, login: login.key, id: it.id, kind: it.kind, expected: it.expected, verdict: 'covered elsewhere', why: COVERED_ELSEWHERE[it.id] });
        continue;
      }
      if (it.id === 'order.acknowledge') {
        // VERIFY24: module 1.2.1 live (orderack 404) and no role holds "AgenticMRS: Acknowledge Orders": must stay hidden
        const r = await ackScan(page);
        const shown = r.some((x) => x.markers.length > 0);
        append('matrix.jsonl', { cfg: CFG, login: login.key, id: it.id, kind: it.kind, expected: it.expected, verdict: shown ? 'MISMATCH shown (server has no orderack)' : it.expected ? 'hidden by server (expected)' : 'ok', results: r });
        continue;
      }
      const probes = PROBES[it.id];
      if (!probes) {
        append('matrix.jsonl', { cfg: CFG, login: login.key, id: it.id, kind: it.kind, expected: it.expected, verdict: 'no probe' });
        continue;
      }
      const results = [];
      for (const pr of probes) {
        results.push({ route: pr.route, ...(await runProbe(page, pr)) });
      }
      const anyVisible = results.some((r) => r.state === 'visible');
      const reachable = results.filter((r) => r.state === 'visible' || r.state === 'hidden');
      let verdict: string;
      if (it.expected === 0) {
        verdict = anyVisible ? 'MISMATCH shown' : 'ok';
      } else if (anyVisible) {
        verdict = results.some((r) => r.state === 'hidden') ? 'ok (partly hidden)' : 'ok';
      } else {
        verdict = reachable.length ? 'MISMATCH hidden' : 'unreachable';
      }
      append('matrix.jsonl', { cfg: CFG, login: login.key, id: it.id, kind: it.kind, gatedBy: it.gatedBy, expected: it.expected, fileValue: it.fileValue, why: it.why, verdict, results });
    }
    append('ack-requests.jsonl', { cfg: CFG, login: login.key, test: 'matrix', ...ackReqs });
    append('aborted.jsonl', { login: login.key, test: 'matrix', aborted });
    await ctx.close();
  });

  test(`@policy ${login.key}`, async ({ browser }) => {
    test.setTimeout(900_000);
    const pf = personaFile(login.file);
    const { ctx, page, aborted } = await newCtx(browser, login.key);
    const rec = (check: string, data: Record<string, unknown>) => append('policy.jsonl', { cfg: CFG, login: login.key, check, ...data });
    const names = async () => (await controls(page)).map((c) => c.name);
    const at = () => new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');

    // 1. note kinds + visit diagnoses field (clinician note)
    await go(page, route('S:notes/new'));
    let n = await names();
    const kinds = ['Clinician note', 'Quick note', 'Hand-over'].filter((k) => n.includes(k));
    const dx: Record<string, boolean> = {};
    for (const k of kinds.length ? kinds : ['(none)']) {
      if (k !== '(none)') {
        await clickNamed(page, new RegExp(`^${k}$`));
      }
      const c = await names();
      const txt = await page.locator('main').innerText().catch(() => '');
      dx[k] = c.some((x) => /to this visit$/.test(x)) || /Visit diagnos|Diagnoses for this visit/i.test(txt);
    }
    rec('note kinds', { at: at(), kinds, visitDiagnosesByKind: dx, note_policy: pf.note_policy, shot: await shot(page, `${login.key}-notes-new`) });

    // 2. Refer tab, Save referral, ?kind=referral deep link
    await go(page, route('S:orders/new'));
    n = await names();
    const tabs = ['Labs', 'Sets', 'Meds', 'Other', 'Refer'].filter((k) => n.includes(k));
    await go(page, `${route('S:orders/new')}?kind=referral`);
    n = await names();
    const deep = { at: at(), refer: n.includes('Refer'), saveReferral: n.includes('Save referral'), referTo: (await page.getByLabel(/Refer to/).count()) > 0 };
    rec('refer', { tabs, deepLink: deep, referral_save: pf.show['referral.save'], shot: await shot(page, `${login.key}-orders-new-referral`) });

    // 3. order entry points on every chart screen (clerk / lab tech: none)
    const ORDER_RE = /^(New order|Place an order|Add order|Renew |Order .* again$|Change dose|Add medicine$|Prescribe$|Sign order|Save referral|Review order$|Stop (Lasix|Atenolol|Amlodipine|Basic metabolic panel|Other))/;
    const found: Record<string, Array<string>> = {};
    for (const r of ['S:summary', 'S:orders', 'S:medicines', 'S:orders/new', 'S:results', 'S:notes']) {
      await go(page, route(r));
      const hits = (await names()).filter((x) => ORDER_RE.test(x));
      const blocked = at().replace(/\/$/, '') !== route(r).replace(/\/$/, '');
      found[r] = blocked ? [`(route -> ${at()})`, ...hits] : hits;
    }
    await go(page, route('S:summary'));
    if (await clickNamed(page, /^Actions for Lasix/)) {
      found['S:summary Actions sheet'] = (await names()).filter((x) => ORDER_RE.test(x));
    }
    rec('order entry points', { sign: pf.order_policy?.sign, found });

    // 4. Finish visit sheet links (sheet only; nothing is ended)
    await go(page, route('S:summary'));
    if (await clickNamed(page, /^Finish visit$/)) {
      const c = await names();
      const txt = await page.locator('[role="dialog"]').last().innerText().catch(() => '');
      rec('finish visit', { opened: true, prescribe: c.includes('Prescribe'), addInNote: c.includes('Add in note'), writeNote: c.includes('Write note'), book: c.includes('Book'), sheet: txt.replace(/\s+/g, ' ').slice(0, 400), shot: await shot(page, `${login.key}-finish-visit`) });
      await page.keyboard.press('Escape');
    } else {
      rec('finish visit', { opened: false, at: at() });
    }

    // 5. Manage queues entry points + /queue/manage
    await go(page, '/today');
    const menu = page.getByTestId('menu-button');
    let menuHas = false;
    if (await menu.isVisible().catch(() => false)) {
      await menu.click();
      await page.waitForTimeout(800);
      menuHas = (await names()).some((x) => /^Manage queues/.test(x));
      await page.keyboard.press('Escape');
    }
    await go(page, '/queue');
    const queueAt = at();
    const queueLink = (await names()).some((x) => /^(Manage queues|Set up queues)$/.test(x));
    await go(page, '/queue/manage');
    const manageAt = at();
    const manageText = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
    const manageCtl = (await names()).filter((x) => /^(Add queue|Add the first queue|Edit |Retire)/.test(x));
    const manageShot = await shot(page, `${login.key}-queue-manage`);
    // empty state: no queues at this location (the queue list read is answered empty in the browser only)
    await page.route('**/ws/rest/v1/queue?**', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: '{"results":[]}' }) : r.continue()));
    await go(page, '/queue');
    const emptyText = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
    const emptyAction = (await names()).filter((x) => /queue/i.test(x) && !/^Queue$/.test(x));
    const emptyShot = await shot(page, `${login.key}-queue-empty`);
    await page.unroute('**/ws/rest/v1/queue?**');
    rec('manage queues', { expected: pf.show['queue.create'], menu: menuHas, queueAt, queueLink, manageAt, manageCtl, manageText, manageShot, emptyText, emptyAction, emptyShot });

    append('aborted.jsonl', { login: login.key, test: 'policy', aborted });
    await ctx.close();
  });

  test(`@assist ${login.key}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const pf = personaFile(login.file);
    const { ctx, page, aborted } = await newCtx(browser, login.key);
    const rec = (check: string, data: Record<string, unknown>) => append('policy.jsonl', { cfg: CFG, login: login.key, check, ...data });
    const at = () => new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
    await go(page, route('S:summary'));
    await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: /assistant/i }).click().catch(() => undefined);
    await page.waitForTimeout(1500);
    const box = page.getByRole('textbox', { name: 'Ask the assistant' });
    if (await box.isVisible().catch(() => false)) {
      await box.fill('I want to refer this patient to cardiology');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('status', { name: 'Thinking…' }).waitFor({ state: 'detached', timeout: 150_000 }).catch(() => undefined);
      await page.waitForTimeout(2000);
      const c = (await controls(page)).map((x) => x.name);
      const log = (await page.getByRole('log', { name: 'Conversation' }).innerText().catch(() => '')).replace(/\s+/g, ' ').slice(-500);
      rec('assistant referral chip', { expected: pf.show['referral.save'], chip: c.includes('Write referral'), chips: c.filter((x) => /referral|Refer|Open|Book|Queue|Immuni/i.test(x)).slice(0, 10), log, shot: await shot(page, `${login.key}-assistant-referral`) });
    } else {
      rec('assistant referral chip', { expected: pf.show['referral.save'], opened: false, at: at(), shot: await shot(page, `${login.key}-assistant-noopen`) });
    }
    append('aborted.jsonl', { login: login.key, test: 'assist', aborted });
    await ctx.close();
  });

  test(`@axe ${login.key}`, async ({ browser }) => {
    test.setTimeout(900_000);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP[0], height: VP[1] }, THEME);
    const screens = ['/today', '/patients', '/queue', '/lab', '/dispensing', '/ward', '/more', '/messages', 'S:summary', 'S:vitals', 'S:results', 'S:orders', 'S:notes', 'S:notes/new', 'S:orders/new'];
    if (login.key === 'login-super_admin') {
      screens.push('/queue/manage');
    }
    for (const s of screens) {
      const want = route(s);
      await go(page, want);
      const at = new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '');
      const v = await axe(page).catch((e) => [{ id: 'axe-error', impact: 'critical', n: 0, targets: [String(e).slice(0, 120)] }]);
      // VERIFY27 (TASK-0068 dead-code cleanup): raw translation keys on screen, CSS-module classes that resolved to "undefined"
      const hyg = await page.evaluate((removed) => {
        const txt = document.body.innerText;
        const words = txt.match(/\b[a-z]+(?:[A-Z][a-z0-9]+){1,}(?:_(?:one|other))?\b/g) ?? [];
        const raw = [...new Set(words.filter((w) => !/^(iPhone|iPad|eGFR|mmHg|mmol|kcal|pH|mEq|mcg|mL|dL)/.test(w)))].slice(0, 20);
        const removedSeen = removed.filter((k) => new RegExp(`\\b${k}\\b`).test(txt));
        const undefClass = [...document.querySelectorAll('[class]')].filter((e) => /(^|\s)(undefined|null)(\s|$)/.test(e.getAttribute('class') ?? '')).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class')}`.slice(0, 80)).slice(0, 10);
        return { raw, removedSeen, undefClass };
      }, REMOVED_KEYS);
      append('hygiene.jsonl', { cfg: CFG, login: login.key, screen: s, ...hyg });
      append('axe.jsonl', { cfg: CFG, login: login.key, screen: s, at: at.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S'), redirected: at.replace(/\/$/, '') !== want.replace(/\/$/, ''), violations: v, shot: await shot(page, `axe-${CFG}-${login.key}-${s.replace(/[/:]/g, '_')}`) });
    }
    append('aborted.jsonl', { login: login.key, test: `axe ${CFG}`, aborted });
    await ctx.close();
  });
}

// ---------------------------------------------------------------- VERIFY27 (TASK-0067): order_types on the phone
// Pharmacist (order_types ["drug"]): New order = Medicines only (no tab row), ?kind=lab / ?kind=referral open Medicines,
// Stop / Renew / Change dose only on drug rows, no "Order a test" on the summary. Doctor = control (every type).
// Read-only (writes aborted). Results: ordertypes.jsonl.
const TAB_NAMES = ['Labs', 'Sets', 'Meds', 'Other', 'Refer'];
for (const login of RUN_LOGINS.filter((l) => ['login-pharmacist', 'login-doctor', 'login-nurse', 'login-clerk'].includes(l.key))) {
  test(`@ordertypes ${login.key}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const pf = personaFile(login.file);
    const { ctx, page, aborted } = await newCtx(browser, login.key, { width: VP[0], height: VP[1] }, THEME);
    const errs: Array<string> = [];
    page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
    const at = () => new URL(page.url()).pathname.replace(/^\/openmrs\/spa\/agenticmrs/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'S');
    const newOrder: Record<string, unknown> = {};
    for (const q of ['', '?kind=lab', '?kind=referral', '?kind=drug']) {
      await go(page, `${route('S:orders/new')}${q}`);
      await page.waitForTimeout(1500);
      const n = (await controls(page)).map((c) => c.name);
      const body = (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');
      newOrder[q || '(none)'] = {
        at: at(),
        tabs: TAB_NAMES.filter((t) => n.includes(t)),
        searchMedicines: await page.getByRole('searchbox', { name: 'Search medicines' }).isVisible().catch(() => false),
        searchTests: await page.getByRole('searchbox', { name: 'Search tests' }).isVisible().catch(() => false),
        saveReferral: n.includes('Save referral'),
        notForRole: /Not available for your role\./.test(body),
        typeNotForRole: /This type of order is not available for your role/.test(body),
        shot: await shot(page, `ordertypes-${CFG}-${login.key}-new${q.replace(/[?=]/g, '_')}`),
      };
    }
    // Orders rows: which rows carry Stop / Renew / Change dose (Renew exists only on drug rows)
    await go(page, route('S:orders'));
    for (let k = 0; k < 6; k++) {
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(300);
    }
    const on = (await controls(page)).map((c) => c.name);
    const targets = (re: RegExp) => [...new Set(on.map((x) => x.match(re)?.[1]).filter(Boolean) as Array<string>)];
    const stopT = targets(/^Stop (.+?)(,|$)/);
    const renewT = targets(/^Renew (.+?)(,|$)/);
    const doseT = targets(/^Change dose of (.+?)(,|$)/);
    const stopOnNonDrug = stopT.filter((s) => !renewT.some((r) => r === s || r.startsWith(s) || s.startsWith(r)));
    // Medicines: Actions for Lasix
    await go(page, route('S:medicines'));
    const lasix = (await clickNamed(page, /^Actions for Lasix/)) ? (await controls(page)).map((c) => c.name).filter((x) => /^(Stop|Renew|Change dose)/.test(x)) : ['(no Actions for Lasix)'];
    await page.keyboard.press('Escape').catch(() => undefined);
    // Summary: "Order a test"
    await go(page, route('S:summary'));
    for (let k = 0; k < 8; k++) {
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(300);
    }
    const sn = (await controls(page)).map((c) => c.name);
    const orderATest = sn.filter((x) => /^Order a test/.test(x));
    const types: Array<string> = pf.order_policy?.order_types ?? [];
    const drugOnly = types.length === 1 && types[0] === 'drug';
    const nb = newOrder as Record<string, any>;
    let verdict: string;
    if (drugOnly) {
      const fails: Array<string> = [];
      for (const q of ['(none)', '?kind=lab', '?kind=referral', '?kind=drug']) {
        if (nb[q].tabs.length) fails.push(`${q}: tab row ${nb[q].tabs.join('/')}`);
        if (!nb[q].searchMedicines) fails.push(`${q}: no Medicines form`);
        if (nb[q].searchTests || nb[q].saveReferral) fails.push(`${q}: lab / referral form`);
        if (nb[q].notForRole) fails.push(`${q}: Not available for your role`);
      }
      if (stopOnNonDrug.length) fails.push(`Stop on non-drug rows: ${stopOnNonDrug.join(', ')}`);
      // VERIFY28 (BUG-0260): Stop on the drug rows
      if (LIVE && !stopT.some((s) => renewT.some((r) => r === s || r.startsWith(s) || s.startsWith(r)))) fails.push('BUG-0260: no Stop on drug rows');
      if (!renewT.length) fails.push('no Renew on drug rows');
      if (orderATest.length) fails.push('Order a test on summary');
      if (!lasix.some((x) => /^Stop Lasix/.test(x))) fails.push('no Stop in Lasix actions');
      verdict = fails.length ? `FAIL (${fails.join('; ')})` : LIVE ? 'PASS (Medicines only, drug rows only, Stop on drug rows)' : 'PASS (Medicines only, drug rows only)';
    } else if (login.key === 'login-doctor') {
      verdict = nb['(none)'].tabs.length >= 4 && stopOnNonDrug.length && (!LIVE || stopT.length > stopOnNonDrug.length) ? `PASS (control: every type${LIVE ? ', Stop on drug + test rows' : ''})` : 'CHECK (doctor control)';
    } else if (LIVE && pf.order_policy?.sign === 'cosign') {
      // VERIFY28 (TASK-0070): the nurse gets order entry back, ending in Send for cosign; no Stop (direct write)
      const n0 = nb['(none)'];
      verdict = n0.tabs.length && n0.searchTests && !n0.notForRole && !stopT.length ? `PASS (cosign entry: tabs ${n0.tabs.join('/')}, no Stop)` : 'CHECK (cosign entry)';
    } else {
      verdict = Object.values(nb).every((x: any) => x.notForRole && !x.searchMedicines && !x.searchTests) && !stopT.length && !renewT.length ? 'PASS (no order entry)' : 'CHECK';
    }
    append('ordertypes.jsonl', { cfg: CFG, login: login.key, order_types: types, sign: pf.order_policy?.sign, newOrder, orders: { stop: stopT, renew: renewT, changeDose: doseT, stopOnNonDrug }, lasixActions: lasix, orderATest, verdict, pageErrors: errs, aborted });
    await ctx.close();
  });
}
