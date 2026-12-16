/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester, TASK-0037 "UI handoffs: done" review (independent; adopts and extends the humanizer's live smoke
 * tests/e2e/artifacts/t37-ui-drafts/). Chart screens consume the chart assistant's drafts, driven through the REAL
 * assistant (gateway host process, engine as set; this spec never changes the engine).
 *
 * For every flow: proposal card -> the screen opens its OWN sheet/form prefilled -> 0 writes (network watch) until the
 * human's Save / Sign / Stop / Start / End tap (never tapped here: each sheet is closed without saving). Ambiguous /
 * no-match cases must show a note, never an action that writes or a confirm for the wrong thing. Plus: axe
 * serious/critical = 0 on every touched screen, 48 px hit areas, no sideways scroll.
 *
 * Synthea only: P = Ramón841 Guillen740 (active visit, 1 active medicine, no open episode, no queue entry),
 * C = Ernie189 Fletcher87 Tremblay80 (no active visit). Temporary data (a "Penicillin" allergy for the alert, an open
 * episode for the End flow) is created through REST and voided in cleanup.
 *
 * Tags: @live-ai (calls the configured engine; excluded from the offline regression run), @t37.
 */
import { AxeBuilder, BASE, LOCATION, REST, expect, test, type Locator, type Page } from '../fixtures';
import { assertSynthetic } from '../data';

const P = { uuid: '0ceb91f9-6246-44d9-a80c-503588e65f9d', name: 'Ramón841 Guillen740' };
const C = { uuid: '557d1efa-b28b-4fd4-a2d3-c884aab64546', name: 'Ernie189 Fletcher87 Tremblay80' };
const AI = `${BASE}/agenticmrs-ai/v1`;
const EPISODE_PROGRAM = 'b6a91e34-324c-4a29-b525-438fc91530c9';
const EPISODE_TITLE = 'aa0cc5aa-e955-44b4-b870-8d5e10073ce0';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);

interface Action {
  tool: string;
  args: Record<string, unknown>;
  confirm: string;
  summary: string;
  alert?: string;
}
interface Said {
  source: string;
  provider?: string | null;
  reply: string;
  actions: Array<Action>;
}

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

/** 48 px hit area (ADR 0008): box grown by an absolute ::after, clipped by overflow ancestors. */
async function hit48(l: Locator, what: string) {
  await l.scrollIntoViewIfNeeded();
  const r = await l.evaluate((el) => {
    const target = (el.closest('label') as HTMLElement | null) ?? (el as HTMLElement);
    const b = target.getBoundingClientRect();
    let [top, bottom, left, right] = [b.top, b.bottom, b.left, b.right];
    const a = getComputedStyle(target, '::after');
    if (a.content !== 'none' && a.position === 'absolute') {
      const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : NaN);
      const [t, bo, le, ri] = [px(a.top), px(a.bottom), px(a.left), px(a.right)];
      if (!isNaN(t)) top = Math.min(top, b.top + t);
      if (!isNaN(bo)) bottom = Math.max(bottom, b.bottom - bo);
      if (!isNaN(le)) left = Math.min(left, b.left + le);
      if (!isNaN(ri)) right = Math.max(right, b.right - ri);
    }
    for (let p = target.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      const pb = p.getBoundingClientRect();
      if (/(hidden|auto|scroll|clip)/.test(cs.overflowY)) {
        top = Math.max(top, pb.top);
        bottom = Math.min(bottom, pb.bottom);
      }
      if (/(hidden|auto|scroll|clip)/.test(cs.overflowX)) {
        left = Math.max(left, Math.min(pb.left, b.left));
        right = Math.min(right, Math.max(pb.right, b.right));
      }
    }
    return { w: Math.round(right - left), h: Math.round(bottom - top), box: `${Math.round(b.width)}x${Math.round(b.height)}` };
  });
  expect.soft(Math.min(r.w, r.h), `${what} (visual ${r.box}, hit ${r.w}x${r.h}): 48 px hit area`).toBeGreaterThanOrEqual(47.5);
}

async function say(page: Page, text: string): Promise<Said> {
  await page.getByLabel('Ask the assistant').fill(text);
  const resP = page.waitForResponse((r) => r.url().startsWith(`${AI}/assist`) && r.request().method() === 'POST', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const res = await resP;
  await page.getByRole('status', { name: 'Thinking…' }).waitFor({ state: 'detached', timeout: 30_000 }).catch(() => undefined);
  return (await res.json()) as Said;
}

/** Closes an open sheet without saving (Cancel / Keep… / Back / Close, else Escape). */
async function closeSheet(dialog: Locator, page: Page) {
  const b = dialog.getByRole('button', { name: /^(Cancel|Keep .*|Back|Close|Not now)$/ }).first();
  if (await b.isVisible().catch(() => false)) await b.click();
  else await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

test.describe('ui-tester TASK-0037 assistant drafts on chart screens @uitester @t37 @live-ai', () => {
  test.describe.configure({ timeout: 600_000 });
  // P must have an active visit (the seed does not keep one across days): open a temporary one, voided afterwards
  test.beforeEach(async ({ api, cleanup }) => {
    const r = await api.get(`${REST}/visit?patient=${P.uuid}&includeInactive=false&v=custom:(uuid)`);
    if (((await r.json()).results ?? []).length) return;
    const c = await api.post(`${REST}/visit`, { data: { patient: P.uuid, visitType: '7b0f5697-27e3-40c4-8bae-f4049abfb4ed', location: LOCATION } });
    expect(c.ok(), await c.text()).toBeTruthy();
    const u = (await c.json()).uuid as string;
    note('visit', `temporary visit for P ${u}`);
    cleanup.push(() => api.delete(`${REST}/visit/${u}?reason=ui-tester-t37`));
  });

  test('drafts open prefilled, 0 writes before the human tap; notes for ambiguous / no-match', async ({ app, page, api, cleanup }, info) => {
    [P, C].forEach(assertSynthetic);
    const proj = info.project.name;
    const shot = (n: string) => app.shot(`ut37-${n}-${proj}`);
    const engine = (await (await page.request.get(`${AI}/settings`)).json()).engine as string;
    note('engine', engine);
    const card = () => page.locator('[data-tier]').last();
    const ask = async (who: { uuid: string }, text: string) => {
      await app.goto(`/patient/${who.uuid}/summary`);
      await app.openAssistant('patient');
      const s = await say(page, text);
      note('said', `${text} -> ${s.provider ?? s.source}: ${s.actions.map((a) => `${a.tool}:${a.confirm}:${JSON.stringify(a.args)}`).join(' | ') || '(no action)'} / ${s.reply.slice(0, 140)}`);
      return s;
    };
    const tapCard = async (what: string) => {
      const b = card().getByRole('button').last();
      await hit48(b, `card button (${what})`);
      await b.click();
    };
    const fail0 = (what: string, w0: number) =>
      expect.soft(app.writes.slice(w0), `${what}: 0 writes before the human's own tap`).toEqual([]);

    const order = ((await (await api.get(`${REST}/order?patient=${P.uuid}&t=drugorder&v=custom:(uuid,display,dateStopped,doseUnits:(uuid,display))`)).json()).results ?? []).find(
      (o: { display: string; dateStopped: string | null }) => /oxycodone/i.test(o.display) && !o.dateStopped,
    ) as { uuid: string; display: string; doseUnits: { uuid: string; display: string } } | undefined;
    expect(order, 'seed: P has the active oxycodone order').toBeTruthy();

    // ---- 1. add allergy: Add allergy sheet prefilled (latex, rash, mild); Cancel = 0 writes ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'add allergy to latex, rash, mild');
      expect.soft(s.actions[0]?.tool, 'allergy: proposal').toBe('add_allergy');
      await tapCard('allergy');
      await expect(page).toHaveURL(/\/allergies/);
      const dialog = page.getByRole('dialog', { name: 'Add allergy' });
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(1_500);
      await expect.soft(dialog.getByText('Draft from Assistant: review before saving')).toBeVisible();
      const latex = (await dialog.getByLabel('Search allergens').inputValue().catch(() => '')).toLowerCase().includes('latex') || (await dialog.getByText(/latex/i).first().isVisible());
      expect.soft(latex, 'allergy: latex filled').toBe(true);
      await expect.soft(dialog.getByRole('radio', { name: 'Mild' })).toBeChecked();
      const rash =
        (await dialog.getByRole('button', { name: 'Rash' }).getAttribute('aria-pressed').catch(() => null)) === 'true' ||
        /rash/i.test(await dialog.getByLabel('Other reaction').inputValue().catch(() => ''));
      expect.soft(rash, 'allergy: rash filled').toBe(true);
      await shot('allergy-sheet');
      await axe(page, 'Add allergy sheet (draft)');
      await hit48(dialog.getByRole('button', { name: 'Save' }), 'Add allergy Save');
      fail0('allergy', w0);
      await closeSheet(dialog, page);
      fail0('allergy after Cancel', w0);
    }

    // ---- 2. change dose: NEW dose prefilled on the order form for THE order; Review shows Was / Now; not signed ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'change the oxycodone dose to 10 mg');
      const a = s.actions[0];
      expect.soft(a?.tool === 'change_medication' && a.args.change === 'change_dose', 'change dose: proposal').toBe(true);
      expect.soft(a?.args.orderUuid, 'change dose: bound to the chart order').toBe(order?.uuid);
      await tapCard('change dose');
      await expect(page).toHaveURL(new RegExp(`orders/new\\?change=${order?.uuid}`));
      const dose = page.getByLabel('Dose', { exact: true });
      await expect.soft(dose).toHaveValue('10');
      await expect.soft(page.getByText(/New dose filled in from what you said: 10/)).toBeVisible();
      await shot('change-dose-form');
      await axe(page, 'order form (change dose draft)');
      await noSideways(page, 'order form');
      const review = page.getByRole('button', { name: 'Review order' });
      await hit48(review, 'Review order');
      await review.click();
      await expect.soft(page.getByRole('heading', { name: 'Check before you sign' })).toBeVisible();
      await expect.soft(page.getByText('Was', { exact: true })).toBeVisible();
      await expect.soft(page.getByText('Now', { exact: true })).toBeVisible();
      await shot('change-dose-review');
      await axe(page, 'order review (Was / Now)');
      await hit48(page.getByRole('button', { name: 'Sign order' }), 'Sign order');
      fail0('change dose (Sign not tapped)', w0);
    }

    // ---- 3. change dose with a unit the lists may not hold: unit = a listed unit with that name, else EMPTY, never the
    // old unit. Tries a few phrasings (the engine may ask back for an odd unit: then that is the note, 0 writes). ----
    {
      const w0 = app.writes.length;
      let checked = false;
      for (const said of ['2 tablets', '1 g', '2 kilo']) {
        const s = await ask(P, `change the oxycodone dose to ${said}`);
        const a = s.actions[0];
        if (!(a?.tool === 'change_medication' && a.args.change === 'change_dose' && a.args.doseUnit)) {
          note('unit', `${said}: no change_dose card with a unit: ${s.reply.slice(0, 100)}`);
          continue;
        }
        await tapCard(`change dose ${said}`);
        await expect(page).toHaveURL(/orders\/new\?change=/);
        await expect.soft(page.getByLabel('Dose', { exact: true })).toHaveValue(said.split(' ')[0]);
        const unit = page.getByLabel('Unit').first();
        await page.waitForTimeout(800);
        const v = await unit.inputValue();
        const label = v ? ((await unit.locator(`option[value="${v}"]`).textContent()) ?? '').trim() : '';
        note('unit', `${said}: doseUnit=${JSON.stringify(a.args.doseUnit)} select=${JSON.stringify(label || v)} old=${order?.doseUnits.display}`);
        expect.soft(v, `${said}: never the old unit (${order?.doseUnits.display})`).not.toBe(order?.doseUnits.uuid);
        if (v) expect.soft(label.toLowerCase(), `${said}: a filled unit is the one said`).toContain(String(a.args.doseUnit).toLowerCase().replace(/s$/, ''));
        await shot(`change-dose-unit-${said.replace(' ', '')}`);
        checked = true;
        if (!v) break;
      }
      note('unit', `checked on the form: ${checked}`);
      fail0('change dose units', w0);
    }

    // ---- 4. stop via the assistant: Medicines, the row marked, its Stop confirm open as a draft; Keep = 0 writes ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'stop the oxycodone');
      const a = s.actions[0];
      expect.soft(a?.tool === 'change_medication' && a.args.change === 'stop', 'stop: proposal').toBe(true);
      await tapCard('stop');
      await expect(page).toHaveURL(/\/medicines/);
      const dialog = page.getByRole('dialog', { name: 'Stop this medicine?' });
      await expect(dialog).toBeVisible();
      await expect.soft(dialog.getByText('Draft from Assistant: check this is the right medicine')).toBeVisible();
      await expect.soft(dialog.getByText(/oxycodone/i).first()).toBeVisible();
      await shot('stop-confirm');
      await axe(page, 'Medicines + Stop confirm (draft)');
      await hit48(dialog.getByRole('button', { name: 'Stop medicine' }), 'Stop medicine');
      await hit48(dialog.getByRole('button', { name: 'Keep medicine' }), 'Keep medicine');
      await dialog.getByRole('button', { name: 'Keep medicine' }).click();
      await expect(dialog).toBeHidden();
      await expect.soft(page.getByText('From Assistant').first()).toBeVisible();
      await shot('stop-row-marked');
      await axe(page, 'Medicines with the marked row');
      await noSideways(page, 'Medicines');
      fail0('stop (Keep)', w0);
    }

    // ---- 5. the new Stop button on Medicines active rows (no assistant): opens the same confirm; Keep = 0 writes ----
    {
      const w0 = app.writes.length;
      await app.goto(`/patient/${P.uuid}/medicines`);
      // TASK-0038 #8: the row's ⋮ opens Change dose / Stop
      const more = page.getByRole('button', { name: /^Actions for .*oxycodone/i }).first();
      await expect(more).toBeVisible();
      await hit48(more, 'Medicines row ⋮');
      await more.click();
      const stop = page.getByRole('dialog').getByRole('button', { name: /^Stop .*oxycodone/i });
      await hit48(stop, 'Medicines ⋮ Stop');
      await stop.click();
      const dialog = page.getByRole('dialog', { name: 'Stop this medicine?' });
      await expect(dialog).toBeVisible();
      await expect.soft(dialog.getByText('Draft from Assistant: check this is the right medicine'), 'no draft marker without the assistant').toHaveCount(0);
      await axe(page, 'Medicines Stop confirm (direct)');
      await dialog.getByRole('button', { name: 'Keep medicine' }).click();
      await expect(dialog).toBeHidden();
      fail0('Medicines Stop (Keep)', w0);
    }

    // ---- 6. no match: "stop the warfarin" (not on the chart): no Stop confirm, a note, 0 writes ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'stop the warfarin');
      const stopCard = s.actions.find((a) => a.tool === 'change_medication');
      if (stopCard) {
        await tapCard('stop no-match');
        await expect.soft(page.getByText(/No active medicine matches/)).toBeVisible();
      } else {
        expect.soft(s.reply.length > 0, 'no-match: the reply explains').toBe(true);
      }
      await expect.soft(page.getByRole('dialog', { name: 'Stop this medicine?' }), 'no-match: no Stop confirm').toHaveCount(0);
      await shot('stop-no-match');
      fail0('stop no-match', w0);
    }

    // ---- 7. start episode: Episode sheet on Start, name filled; Cancel = 0 writes ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'start an episode for chest pain');
      const a = s.actions[0];
      expect.soft(a?.tool, 'start episode: proposal').toBe('start_episode');
      await tapCard('start episode');
      const dialog = page.getByRole('dialog', { name: 'Episode of care' });
      await expect(dialog).toBeVisible();
      await expect.soft(dialog.getByLabel('Start date')).toBeVisible();
      if (a?.args.name) await expect.soft(dialog.getByLabel('Name (optional)')).toHaveValue(new RegExp(String(a.args.name), 'i'));
      await expect.soft(dialog.getByText('Draft from Assistant: review before saving')).toBeVisible();
      await expect.soft(dialog.getByText('Nothing is saved until you tap Start episode.')).toBeVisible();
      await shot('episode-start-sheet');
      await axe(page, 'Episode sheet (start draft)');
      await hit48(dialog.getByRole('button', { name: 'Start episode' }), 'Start episode');
      await closeSheet(dialog, page);
      fail0('start episode (Cancel)', w0);
    }

    // ---- 8. end episode, none open: a note, no sheet, 0 writes ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'end the episode');
      if (s.actions.some((a) => a.tool === 'end_episode')) {
        await tapCard('end episode, none open');
        await expect.soft(page.getByText('This patient has no open episode of care to end.')).toBeVisible();
      } else {
        expect.soft(s.reply.length > 0, 'end episode none open: the reply explains').toBe(true);
      }
      await expect.soft(page.getByRole('dialog', { name: 'Episode of care' }), 'none open: no sheet').toHaveCount(0);
      await shot('episode-end-none');
      fail0('end episode none open', w0);
    }

    // ---- 9. end episode, one open (temporary, voided): sheet on End for that episode; Cancel = 0 writes ----
    {
      const title = `Zz ut37 ${proj} open`;
      const r = await api.post(`${REST}/programenrollment`, {
        data: { patient: P.uuid, program: EPISODE_PROGRAM, dateEnrolled: '2026-11-01', attributes: [{ attributeType: EPISODE_TITLE, value: title }] },
      });
      expect(r.ok(), await r.text()).toBeTruthy();
      const u = (await r.json()).uuid as string;
      cleanup.push(() => api.delete(`${REST}/programenrollment/${u}?reason=ui-tester-t37`));
      const w0 = app.writes.length;
      const s = await ask(P, 'end the episode');
      expect.soft(s.actions[0]?.tool, 'end episode: proposal').toBe('end_episode');
      await tapCard('end episode');
      const dialog = page.getByRole('dialog', { name: 'Episode of care' });
      await expect(dialog).toBeVisible();
      await expect.soft(dialog.getByText(`End "${title}"?`)).toBeVisible();
      await expect.soft(dialog.getByText('Nothing changes until you tap End episode.')).toBeVisible();
      await shot('episode-end-sheet');
      await axe(page, 'Episode sheet (end draft)');
      await hit48(dialog.getByRole('button', { name: 'End episode' }), 'End episode');
      await closeSheet(dialog, page);
      fail0('end episode (Cancel)', w0);
      await api.delete(`${REST}/programenrollment/${u}?reason=ui-tester-t37`);
    }

    // ---- 10. end visit: End visit confirm; Keep visit open = 0 writes ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'end the visit');
      expect.soft(s.actions[0]?.tool, 'end visit: proposal').toBe('end_visit');
      await tapCard('end visit');
      // TASK-0041 #7: the end-visit sheet is now "Finish visit" (checklist); the header button is renamed to match
      const dialog = page.getByRole('dialog', { name: /Finish visit/ });
      await expect(dialog).toBeVisible();
      await shot('end-visit-confirm');
      await axe(page, 'Finish visit sheet');
      await hit48(dialog.getByRole('button', { name: 'Keep visit open' }), 'Keep visit open');
      await dialog.getByRole('button', { name: 'Keep visit open' }).click();
      await expect(dialog).toBeHidden();
      fail0('end visit (Keep)', w0);
    }

    // ---- 11. start visit while one is active: a note, nothing opened ----
    {
      const w0 = app.writes.length;
      const s = await ask(P, 'start a visit');
      if (s.actions.some((a) => a.tool === 'start_visit')) {
        await tapCard('start visit, already in one');
        await expect.soft(page.getByText('This patient already has an active visit. Nothing was started.')).toBeVisible();
      } else {
        expect.soft(s.reply.length > 0, 'start visit (active): the reply explains').toBe(true);
      }
      await expect.soft(page.getByRole('dialog', { name: 'Start a visit?' }), 'already in a visit: no sheet').toHaveCount(0);
      await shot('start-visit-already');
      fail0('start visit (already)', w0);
    }

    // ---- 12. start visit for C (no visit): Start visit sheet; Cancel = 0 writes ----
    {
      const w0 = app.writes.length;
      const s = await ask(C, 'start a visit');
      expect.soft(s.actions[0]?.tool, 'start visit: proposal').toBe('start_visit');
      await tapCard('start visit');
      const dialog = page.getByRole('dialog', { name: 'Start a visit?' });
      await expect(dialog).toBeVisible();
      await shot('start-visit-sheet');
      await axe(page, 'Start visit sheet');
      await closeSheet(dialog, page);
      fail0('start visit (Cancel)', w0);
    }

    // ---- 13. allergy alert: temporary "Penicillin" drug allergy; "order amoxicillin 500 mg" -> kit Alert role=alert ----
    {
      const created = await api.post(`${REST}/patient/${P.uuid}/allergy`, {
        data: {
          allergen: { allergenType: 'DRUG', codedAllergen: { uuid: '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, nonCodedAllergen: 'Penicillin' },
          severity: { uuid: '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
          reactions: [],
        },
      });
      expect(created.ok(), await created.text()).toBeTruthy();
      const allergyUuid = (await created.json()).uuid as string;
      cleanup.push(() => api.delete(`${REST}/patient/${P.uuid}/allergy/${allergyUuid}`));
      const w0 = app.writes.length;
      const s = await ask(P, 'order amoxicillin 500 mg');
      expect.soft(Boolean(s.actions[0]?.alert), 'gateway flagged the allergy').toBe(true);
      const c = card();
      const alert = c.getByRole('alert');
      await expect.soft(alert).toBeVisible();
      await expect.soft(alert).toHaveAttribute('data-level', 'critical');
      await expect.soft(alert.getByText('Allergy alert')).toBeVisible();
      await expect.soft(alert).toContainText(/patient allergic to Penicillin/i);
      await expect.soft(c.getByText(/ALLERGY ALERT:/), 'no raw text prefix').toHaveCount(0);
      // the alert sits above the summary inside the card
      const [ab, cb] = [await alert.boundingBox(), await c.boundingBox()];
      expect.soft(Boolean(ab && cb && ab.y >= cb.y - 1 && ab.y + ab.height <= cb.y + cb.height + 1), 'alert inside the card').toBe(true);
      await c.scrollIntoViewIfNeeded();
      await shot('allergy-alert-card');
      await axe(page, 'Assistant with the allergy-alert card');
      fail0('allergy alert card', w0);
      await api.delete(`${REST}/patient/${P.uuid}/allergy/${allergyUuid}`);
    }

    expect.soft(app.pageErrors, 'no page errors').toEqual([]);
  });

  // The engine asks back for odd units (good), so the unit rule is checked by rewriting the real gateway answer in
  // flight: dose 2 + unit "kilo" (no such dose unit) / no dose at all. The form must leave the unit EMPTY (never the old
  // Capsule) / keep the old dose with the "No new dose was heard" note; Review still shows Was / Now; 0 writes.
  test('change dose draft: unknown unit left empty (Review blocked: Choose a unit), no dose = note; 0 writes', async ({ app, page, api }, info) => {
    assertSynthetic(P);
    const order = ((await (await api.get(`${REST}/order?patient=${P.uuid}&t=drugorder&v=custom:(uuid,display,dateStopped,dose,doseUnits:(uuid,display))`)).json()).results ?? []).find(
      (o: { display: string; dateStopped: string | null }) => /oxycodone/i.test(o.display) && !o.dateStopped,
    ) as { uuid: string; dose: number; doseUnits: { uuid: string; display: string } };
    let rewrite: (args: Record<string, unknown>) => void = () => undefined;
    await page.route('**/agenticmrs-ai/v1/assist', async (r) => {
      const res = await r.fetch();
      const body = await res.json();
      for (const a of body.actions ?? []) if (a.tool === 'change_medication') rewrite(a.args);
      await r.fulfill({ response: res, json: body });
    });
    const w0 = app.writes.length;
    const card = () => page.locator('[data-tier]').last();
    // a) unit the lists do not hold
    rewrite = (a) => Object.assign(a, { dose: 2, doseUnit: 'kilo' });
    await app.goto(`/patient/${P.uuid}/summary`);
    await app.openAssistant('patient');
    await say(page, 'change the oxycodone dose to 10 mg');
    await card().getByRole('button').last().click();
    await expect(page).toHaveURL(new RegExp(`orders/new\\?change=${order.uuid}`));
    await expect(page.getByLabel('Dose', { exact: true })).toHaveValue('2');
    await page.waitForTimeout(800);
    expect.soft(await page.getByLabel('Unit').first().inputValue(), 'unknown unit: EMPTY, never the old unit').toBe('');
    await app.shot(`ut37-change-dose-unknown-unit-${info.project.name}`);
    await page.getByRole('button', { name: 'Review order' }).click();
    // the form must not reach review with an empty unit; a "Choose a unit." error is the expected stop
    await expect.soft(page.getByText('Choose a unit.').first()).toBeVisible();
    await axe(page, 'order form, unknown unit');
    // b) no dose heard
    rewrite = (a) => {
      delete a.dose;
      delete a.doseUnit;
    };
    await app.goto(`/patient/${P.uuid}/summary`);
    await app.openAssistant('patient');
    await say(page, 'change the oxycodone dose to 10 mg');
    await card().getByRole('button').last().click();
    await expect(page).toHaveURL(/orders\/new\?change=/);
    await expect.soft(page.getByText('No new dose was heard. Enter it below. Nothing is ordered until you tap Sign order.')).toBeVisible();
    await expect.soft(page.getByLabel('Dose', { exact: true })).toHaveValue(String(order.dose));
    await app.shot(`ut37-change-dose-no-dose-${info.project.name}`);
    expect(app.writes.slice(w0), '0 writes').toEqual([]);
  });

  // BUG-0036 (fixed 2026-12-09): in a locked chart the assistant proposes add_to_queue for the OPEN patient; the card button
  // is labelled ("Open Add to queue"), opens the Summary's Add to queue sheet, and nothing is written until the sheet's
  // own confirm (never tapped here). A request naming another patient is refused (no action).
  test('add to queue from the chart: labelled card opens the Add to queue sheet; Cancel = 0 writes; other patient refused @bug0036', async ({ app, page }, info) => {
    assertSynthetic(P);
    const card = () => page.locator('[data-tier]').last();
    let s: Said | undefined;
    const w0 = app.writes.length;
    for (const text of ['add him to the queue', 'add to the triage queue']) {
      await app.goto(`/patient/${P.uuid}/summary`);
      await app.openAssistant('patient');
      s = await say(page, text);
      note('said', `${text} -> ${s.provider ?? s.source}: ${s.actions.map((a) => `${a.tool}:${a.confirm}:${JSON.stringify(a.args)}`).join(',') || '(no action)'} / ${s.reply.slice(0, 160)}`);
      if (s.actions.some((a) => a.tool === 'add_to_queue')) break;
    }
    expect(s?.actions[0]?.tool, 'add to queue: proposal').toBe('add_to_queue');
    expect.soft(s?.actions[0]?.confirm, 'add to queue: one_tap (opens the sheet)').toBe('one_tap');
    expect.soft(String(s?.actions[0]?.args.patientUuid ?? P.uuid), 'add to queue: the open patient').toBe(P.uuid);
    // BUG-0037: the reply names the real step (no "Sign order" / "Confirm & save")
    expect.soft(s?.reply ?? '', 'queue reply').not.toMatch(/Sign order|Confirm & save/);
    expect.soft(s?.reply ?? '', 'queue reply names Add to queue').toMatch(/Add to queue/);
    const b = card().getByRole('button').last();
    await expect.soft(b, 'card button is labelled').toHaveText(/Open Add to queue/);
    await expect.soft(b).toHaveAccessibleName(/Add to queue/);
    expect.soft(app.writes.slice(w0), '0 writes before the card tap').toEqual([]);
    await hit48(b, 'card button (add to queue)');
    await b.click();
    const dialog = page.getByRole('dialog', { name: /queue/i });
    await expect(dialog).toBeVisible();
    await expect.soft(dialog.getByRole('button', { name: /^(Add to queue|Start visit and add)$/ })).toBeVisible();
    await app.shot(`ut37-queue-sheet-${info.project.name}`);
    await axe(page, 'Add to queue sheet');
    expect.soft(app.writes.slice(w0), '0 writes with the sheet open').toEqual([]);
    await closeSheet(dialog, page);
    expect(app.writes.slice(w0), '0 writes').toEqual([]);

    // another patient named in this chart: refused, no action
    await app.goto(`/patient/${P.uuid}/summary`);
    await app.openAssistant('patient');
    const o = await say(page, 'add Ernie189 Tremblay80 to the queue');
    note('said', `other patient -> ${o.provider ?? o.source}: ${o.actions.map((a) => a.tool).join(',') || '(no action)'} / ${o.reply.slice(0, 160)}`);
    expect.soft(o.actions.filter((a) => a.tool === 'add_to_queue'), 'other patient: no queue proposal').toEqual([]);
    await expect.soft(page.locator('[data-tier]'), 'other patient: no card').toHaveCount(0);
    await app.shot(`ut37-queue-other-patient-${info.project.name}`);
    expect(app.writes.slice(w0), '0 writes').toEqual([]);
  });

  // BUG-0037 (fixed 2026-12-09): replies name the button on the screen the card opens.
  test('replies name the real button: Stop medicine, Sign order, Save, Start visit @bug0037', async ({ app, page }) => {
    assertSynthetic(P);
    const w0 = app.writes.length;
    const cases: Array<[string, string, RegExp]> = [
      ['stop the oxycodone', 'change_medication', /Stop medicine/],
      ['renew the oxycodone', 'change_medication', /Sign order/],
      ['add allergy to latex, rash, mild', 'add_allergy', /\bSave\b/],
      ['end the visit', 'end_visit', /(End|Finish) visit/],
    ];
    for (const [text, tool, want] of cases) {
      await app.goto(`/patient/${P.uuid}/summary`);
      await app.openAssistant('patient');
      const s = await say(page, text);
      note('reply', `${text} -> ${s.actions.map((a) => a.tool).join(',') || '(no action)'} / ${s.reply}`);
      expect.soft(s.actions[0]?.tool, `${text}: proposal`).toBe(tool);
      expect.soft(s.reply, `${text}: names the button`).toMatch(want);
      expect.soft(s.reply, `${text}: no generic wording`).not.toMatch(/Confirm & save/);
      if (/stop/.test(text)) expect.soft(s.reply, 'stop: never "Sign order"').not.toMatch(/Sign order/);
    }
    expect(app.writes.slice(w0), '0 writes').toEqual([]);
  });
});
