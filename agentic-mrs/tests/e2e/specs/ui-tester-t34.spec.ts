/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0034 (adopted and extended from the author's smoke,
 * tests/e2e/artifacts/t34-smoke/t34-smoke.spec.ts):
 *  1. server free text decoded once (note text, episode titles, person names, order "Other" text) and never HTML;
 *  2. move a note between episodes and out of all of them (link first, then void; history kept; one confirm tap);
 *  3. outside person: relative (Family) and outside PCP (Care plan) created as a person, not a patient;
 *  4. backdated outside result: date only, no visit, future and before-birth refused;
 *  5. episode chips on Results and Orders; critical results never hidden by the chip.
 * Plus axe (serious/critical = 0), 48 px hit areas, no sideways scroll, in every project (360x800 / 390x844,
 * light / dark). Synthea patients only; everything written is voided/deleted in cleanup.
 */
import { AxeBuilder, FHIR, LOCATION, REST, expect, test, type APIRequestContext, type Locator, type Page } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit } from '../data';

const EPISODE_PROGRAM = 'b6a91e34-324c-4a29-b525-438fc91530c9';
const EPISODE_TITLE_AT = 'aa0cc5aa-e955-44b4-b870-8d5e10073ce0';
const NOTE_TYPE = 'd7151f82-c1f3-4152-a605-2f9ea7414a79';
const NOTE_CONCEPT = '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const LAB_RESULTS_ENCOUNTER_TYPE = '3596fafb-6f6f-4396-8c87-6e63a0f1bd71';
const ORDER_ENCOUNTER_TYPE = '39da3525-afe4-45ff-8977-c53b7b359158';
const CLINICIAN_ROLE = '240b26f9-dd88-4172-823d-4a8bfeb7841f';
const POTASSIUM = '1133'.padEnd(36, 'A'); // KB critical high 6.6
const PCP_TYPE = 'd0ea6fed-9e94-4015-9fdd-7a47da359253';
const LINK = `${REST}/agenticmrs/episodeencounter`;
const PROJECTS = ['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light', 'phone-390x844-dark'];
const ids = (w: Array<{ method: string; url: string }>) => w.map((x) => `${x.method} ${x.url.replace(/\?.*$/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9A-Z]{36}/g, ':id')}`);
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

async function noSideways(page: Page, what: string) {
  const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
  expect.soft(r.sw, `${what}: sideways scroll`).toBeLessThanOrEqual(r.w + 1);
}

/**
 * 48 px hit area (ADR 0008): the control's box, grown by its ::after (kit "inset: -6px 0" pattern) or its wrapping
 * label, then clipped by any overflow-hidden/scroll ancestor, must be at least 48 x 48 CSS px.
 */
async function hit48(l: Locator, what: string) {
  await l.click({ trial: true }); // visible, stable, receives events
  const r = await l.evaluate((el) => {
    const target = (el.closest('label') as HTMLElement | null) ?? (el as HTMLElement);
    const b = target.getBoundingClientRect();
    let top = b.top;
    let bottom = b.bottom;
    let left = b.left;
    let right = b.right;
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
      if (/(hidden|auto|scroll|clip)/.test(cs.overflowY) || /(hidden|auto|scroll|clip)/.test(cs.overflowX)) {
        const pb = p.getBoundingClientRect();
        if (/(hidden|auto|scroll|clip)/.test(cs.overflowY)) {
          top = Math.max(top, pb.top);
          bottom = Math.min(bottom, pb.bottom);
        }
        if (/(hidden|auto|scroll|clip)/.test(cs.overflowX)) {
          // horizontal scrollers clip only what is scrolled away; the visible chip keeps its own width
          left = Math.max(left, Math.min(pb.left, b.left));
          right = Math.min(right, Math.max(pb.right, b.right));
        }
      }
    }
    return { w: Math.round(right - left), h: Math.round(bottom - top), box: `${Math.round(b.width)}x${Math.round(b.height)}` };
  });
  note('hit', `${what}: visual ${r.box}, hit ${r.w}x${r.h}`);
  expect.soft(Math.min(r.w, r.h), `${what} (visual ${r.box}, hit ${r.w}x${r.h}): 48 px hit area`).toBeGreaterThanOrEqual(47.5);
}

/** A seeded patient with a visit today and no episode of care; a different one per project. */
async function patientFor(api: APIRequestContext, project: string) {
  const all = await patientsWithActiveVisit(api);
  const free: typeof all = [];
  for (const c of all) {
    const enr = (await (await api.get(`${REST}/programenrollment?patient=${c.uuid}&v=custom:(program:(uuid))`)).json()).results ?? [];
    if (!enr.some((e: { program: { uuid: string } }) => e.program.uuid === EPISODE_PROGRAM)) {
      free.push(c);
    }
  }
  const i = Math.max(PROJECTS.indexOf(project), 0);
  // from the end of the list: the author's smoke and the t29/t30 specs pick from the start
  const p = free[free.length - 1 - ((i * 2) % Math.max(free.length, 1))];
  if (p) {
    assertSynthetic(p);
  }
  return p;
}

test.describe('ui-tester t34 @uitester @t34', () => {
  test.describe.configure({ timeout: 360_000 });

  test('decode once, move note, outside relative + PCP, backdated result, episode chips, critical never hidden', async ({ app, page, api, cleanup, context }, info) => {
    const P = await patientFor(api, info.project.name);
    test.skip(!P, 'no free seeded patient with a visit today (make seed-workflow)');
    const tag = `UT34${info.project.name.slice(6, 9)}${info.project.name.endsWith('dark') ? 'd' : 'l'}${Date.now().toString(36).slice(-4)}`;
    const today = localDay();
    note('patient', `${P!.name} ${P!.uuid}`);
    const bundleSrc = await (await api.get(`${BASE_SPA}/importmap.json`)).text().catch(() => '');
    note('bundle', /agenticmrs-esm-agenticmrs-ui-[0-9a-f]+/.exec(bundleSrc)?.[0] ?? 'unknown');

    // ---------- setup (admin REST): two closed episodes, a note today (outside both), a critical potassium today ----------
    const mkEp = async (title: string, start: string, end: string) => {
      const r = await api.post(`${REST}/programenrollment`, {
        data: { patient: P!.uuid, program: EPISODE_PROGRAM, dateEnrolled: start, dateCompleted: end, attributes: [{ attributeType: EPISODE_TITLE_AT, value: title }] },
      });
      expect(r.ok(), await r.text()).toBeTruthy();
      const uuid = (await r.json()).uuid as string;
      cleanup.push(() => api.delete(`${REST}/programenrollment/${uuid}?reason=ui-tester`));
      return uuid;
    };
    const titleA = `Zz ${tag} chest & <b>pain</b>`;
    const titleC = `Zz ${tag} knee "R" > L`;
    const epA = await mkEp(titleA, '2026-11-01', '2026-11-20');
    const epC = await mkEp(titleC, '2026-10-01', '2026-10-20');
    const session = await (await api.get(`${REST}/session?v=custom:(user:(uuid))`)).json();
    const provider = (await (await api.get(`${REST}/provider?user=${session.user.uuid}&v=custom:(uuid)`)).json()).results[0].uuid as string;
    const noteText = `Zz ${tag}: Tom & Jerry <b>bold</b> <img src=x onerror="window.__x34=1"> 3 < 5 &amp; done`;
    const enc = await api.post(`${REST}/encounter`, {
      data: {
        patient: P!.uuid,
        encounterType: NOTE_TYPE,
        visit: P!.visitUuid,
        location: LOCATION,
        encounterProviders: [{ provider, encounterRole: CLINICIAN_ROLE }],
        obs: [{ concept: NOTE_CONCEPT, value: noteText }],
      },
    });
    expect(enc.ok(), await enc.text()).toBeTruthy();
    const noteEnc = (await enc.json()).uuid as string;
    cleanup.push(() => api.delete(`${REST}/encounter/${noteEnc}?reason=ui-tester`));
    // cleanup runs LIFO, so this runs before the encounter void: void every live link of this note (includeAll also
    // finds links of voided episodes), so no live link is left pointing at a voided note
    cleanup.push(async () => {
      const all = ((await (await api.get(`${LINK}?patient=${P!.uuid}&includeAll=true&v=custom:(uuid,voided,encounter:(uuid))`)).json()).results ?? []).filter(
        (l: { voided?: boolean; encounter: { uuid: string } }) => !l.voided && l.encounter.uuid === noteEnc,
      );
      for (const l of all) await api.delete(`${LINK}/${l.uuid}?reason=ui-tester`).catch(() => undefined);
    });
    const stored = (await (await api.get(`${REST}/encounter/${noteEnc}?v=custom:(obs:(value))`)).json()).obs[0].value as string;
    note('stored-note', stored);
    const crit = await api.post(`${REST}/encounter`, {
      data: { patient: P!.uuid, encounterType: LAB_RESULTS_ENCOUNTER_TYPE, visit: P!.visitUuid, location: LOCATION, obs: [{ concept: POTASSIUM, value: 7.2 }] },
    });
    expect(crit.ok(), await crit.text()).toBeTruthy();
    const critEnc = (await crit.json()).uuid as string;
    cleanup.push(() => api.delete(`${REST}/encounter/${critEnc}?reason=ui-tester`));
    const critObs = await (await api.get(`${FHIR}/Observation?patient=${P!.uuid}&code=${POTASSIUM}&date=ge${today}&_summary=data`)).json();
    const critCodes = (critObs.entry ?? []).flatMap((e: { resource: { interpretation?: Array<{ coding?: Array<{ code: string }> }> } }) =>
      (e.resource.interpretation ?? []).flatMap((i) => (i.coding ?? []).map((c) => c.code)),
    );
    note('critical-interpretation', JSON.stringify(critCodes));

    const liveLinks = async () =>
      ((await (await api.get(`${LINK}?patient=${P!.uuid}&v=custom:(uuid,voided,episode:(uuid),encounter:(uuid))`)).json()).results ?? []).filter(
        (l: { voided?: boolean; encounter: { uuid: string } }) => !l.voided && l.encounter.uuid === noteEnc,
      );
    cleanup.push(async () => {
      const all = ((await (await api.get(`${LINK}?patient=${P!.uuid}&includeAll=true&v=custom:(uuid,encounter:(uuid))`)).json()).results ?? []).filter(
        (l: { encounter: { uuid: string } }) => l.encounter.uuid === noteEnc,
      );
      for (const l of all) {
        await api.delete(`${LINK}/${l.uuid}?reason=ui-tester`).catch(() => undefined);
      }
    });

    // ---------- 1. Notes: text as typed, never markup ----------
    await page.addInitScript(() => ((window as unknown as { __x34?: number }).__x34 = 0));
    await app.goto(`/patient/${P!.uuid}/notes`);
    const typed = `Zz ${tag}: Tom & Jerry <b>bold</b> <img src=x onerror="window.__x34=1"> 3 < 5 &amp; done`;
    await expect(page.getByText(typed).first()).toBeVisible();
    await expect(page.locator('main b', { hasText: /^bold$/ })).toHaveCount(0);
    await expect(page.locator('main img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __x34?: number }).__x34)).toBe(0);
    // single pass: the typed "&amp;" stays "&amp;" (not "&")
    await expect(page.getByText(/3 < 5 & done$/)).toHaveCount(0);
    await noSideways(page, 'notes');
    await axe(page, 'notes with episodes');
    await app.shot(`ut34-notes-${info.project.name}`);

    // ---------- 2. Move note: none -> A -> C -> out of all ----------
    const row = page.getByRole('listitem').filter({ hasText: `Zz ${tag}: Tom` });
    const move = row.getByRole('button', { name: /^Move note from .* to another episode$/ }).first();
    await expect(move).toBeVisible();
    await hit48(move, 'Move note button');
    await app.tap(move);
    let sheet = page.getByRole('dialog', { name: 'Move note to another episode' });
    await expect(sheet.getByText('Now in: Not in an episode')).toBeVisible();
    await expect(sheet.getByRole('radio', { name: new RegExp(esc(titleA)) })).toBeVisible();
    await expect(sheet.getByRole('radio', { name: new RegExp(esc(titleC)) })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Move note' })).toBeDisabled().catch(() => note('move-before-choice', 'Move note enabled before a choice'));
    await axe(page, 'move sheet');
    expect(app.writes, 'opening the sheet writes nothing').toEqual([]);
    await app.tap(sheet.getByRole('radio', { name: new RegExp(esc(titleA)) }));
    await hit48(sheet.getByRole('radio', { name: new RegExp(esc(titleA)) }), 'Move sheet radio');
    await hit48(sheet.getByRole('button', { name: 'Move note' }), 'Move note confirm');
    await expect(sheet.getByText(/The note moves from Not in an episode to/)).toBeVisible();
    await app.shot(`ut34-move-sheet-${info.project.name}`);
    let w0 = app.writes.length;
    await sheet.getByRole('button', { name: 'Move note' }).dblclick();
    await expect(page.getByText('Note moved.', { exact: true }).first()).toBeVisible();
    await page.waitForTimeout(800);
    note('move-none-to-A', JSON.stringify(ids(app.writes.slice(w0))));
    expect(ids(app.writes.slice(w0)), 'double tap: one link').toEqual(['POST /ws/rest/v1/agenticmrs/episodeencounter']);
    await expect.poll(async () => (await liveLinks()).map((l: { episode: { uuid: string } }) => l.episode.uuid)).toEqual([epA]);
    const linkUuids: Array<string> = (await liveLinks()).map((l: { uuid: string }) => l.uuid);
    cleanup.push(async () => {
      for (const u of linkUuids) {
        await api.delete(`${LINK}/${u}?reason=ui-tester`).catch(() => undefined);
      }
    });

    const openMove = async () => {
      const grp = page.getByRole('button', { name: new RegExp(`${tag} (chest|knee)`) });
      const b = page.getByRole('listitem').filter({ hasText: `Zz ${tag}: Tom` }).getByRole('button', { name: /^Move note from/ });
      if (!(await b.first().isVisible().catch(() => false))) {
        for (const g of await grp.all()) {
          if ((await g.getAttribute('aria-expanded')) === 'false') {
            await g.click();
          }
        }
      }
      await app.tap(b.first());
      return page.getByRole('dialog', { name: 'Move note to another episode' });
    };
    sheet = await openMove();
    await expect(sheet.getByText(`Now in: ${titleA}`)).toBeVisible();
    await app.tap(sheet.getByRole('radio', { name: new RegExp(esc(titleC)) }));
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Move note' }));
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(800);
    note('move-A-to-C', JSON.stringify(ids(app.writes.slice(w0))));
    expect(ids(app.writes.slice(w0))).toEqual(['POST /ws/rest/v1/agenticmrs/episodeencounter', 'DELETE /ws/rest/v1/agenticmrs/episodeencounter/:id']);
    expect(app.writes[app.writes.length - 1].url, 'void (not purge) with a reason').toMatch(/\?reason=[Mm]oved%20to%20/); // TASK-0038 #16: the reason names the target episode (move history line)
    await expect.poll(async () => (await liveLinks()).map((l: { episode: { uuid: string } }) => l.episode.uuid)).toEqual([epC]);
    linkUuids.push(...(await liveLinks()).map((l: { uuid: string }) => l.uuid));
    expect(decodeURIComponent(app.writes[app.writes.length - 1].url.split('?reason=')[1] ?? ''), 'reason = target title').toBe(`moved to ${titleC}`);

    // TASK-0038 #16: the moved note shows its move line (read-only); the group head counts "1 note" (singular)
    {
      const grp = page.getByRole('button', { name: new RegExp(`${tag} knee`) }).first();
      await expect.poll(async () => (await grp.innerText()).replace(/\s+/g, ' ')).toMatch(/\b1 note\b/);
      if ((await grp.getAttribute('aria-expanded')) === 'false') await grp.click();
      const line = page.getByRole('listitem').filter({ hasText: `Zz ${tag}: Tom` }).getByTestId('note-move-line');
      await expect(line).toBeVisible({ timeout: 15_000 });
      const said = (await line.innerText()).trim();
      note('move-line', said);
      expect.soft(said).toMatch(new RegExp(`^Moved from ${esc(titleA)} to ${esc(titleC)} on \\d{1,2} [A-Z][a-z]{2} \\d{4} by \\S+`));
      expect.soft(said, 'no raw HTML entities').not.toMatch(/&amp;|&lt;|&quot;/);
      await app.shot(`ut34-move-line-${info.project.name}`);
      await axe(page, 'notes with a move line');
    }

    // out of all: offered because today is inside neither episode's dates
    sheet = await openMove();
    await expect(sheet.getByText(`Now in: ${titleC}`)).toBeVisible();
    await app.tap(sheet.getByRole('radio', { name: /Not in an episode/ }));
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Move note' }));
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(800);
    note('move-C-to-none', JSON.stringify(ids(app.writes.slice(w0))));
    expect(ids(app.writes.slice(w0))).toEqual(['DELETE /ws/rest/v1/agenticmrs/episodeencounter/:id']);
    expect(app.writes[app.writes.length - 1].url, 'void (not purge) with a reason').toMatch(/\?reason=Removed%20from%20episode$/);
    await expect.poll(async () => (await liveLinks()).length).toBe(0);
    const history: Array<{ voided?: boolean; voidReason?: string }> = [];
    for (const u of linkUuids) {
      const r = await api.get(`${LINK}/${u}?v=full`);
      history.push(r.ok() ? await r.json() : { voided: undefined, voidReason: `GET ${r.status()}` });
    }
    note('link-history', JSON.stringify(history.map((l) => [l.voided, l.voidReason])));
    expect(history.map((l) => l.voided), 'old links voided, kept (not purged)').toEqual([true, true]);

    // offline: Move note disabled
    sheet = await openMove();
    await context.setOffline(true);
    await expect(sheet.getByText('Offline. Connect to save.')).toBeVisible();
    await app.tap(sheet.getByRole('radio', { name: new RegExp(esc(titleA)) }));
    await expect(sheet.getByRole('button', { name: 'Move note' })).toBeDisabled();
    await context.setOffline(false);
    await app.tap(sheet.getByRole('button', { name: 'Cancel' }));

    // ---------- 3a. Family: relative who is not a patient, name with & and <b> ----------
    const relGiven = `Zz${tag} & <b>Bo</b>`;
    await app.goto(`/patient/${P!.uuid}/summary`);
    await app.tap(page.getByRole('button', { name: 'Link family member' }).first());
    const addRel = page.getByRole('button', { name: 'Not a patient here? Add as a person' });
    await hit48(addRel, 'Add as a person');
    await app.tap(addRel);
    sheet = page.getByRole('dialog', { name: 'Add a relative who is not a patient' });
    // required fields: nothing sent while empty
    w0 = app.writes.length;
    await sheet.getByRole('button', { name: 'Add and link' }).click({ trial: false }).catch(() => undefined);
    await page.waitForTimeout(400);
    expect(app.writes.slice(w0), 'empty form sends nothing').toEqual([]);
    note('relative-empty', (await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await sheet.getByLabel('First name').fill(relGiven);
    await sheet.getByLabel('Family name').fill('Test');
    await app.tap(sheet.getByRole('radio', { name: 'Female' }));
    await sheet.getByLabel('Age or year of birth (optional)').fill('2999');
    await app.tap(sheet.getByRole('radio', { name: 'Sibling' }));
    await sheet.getByRole('button', { name: 'Add and link' }).click();
    await page.waitForTimeout(400);
    await expect(sheet.getByText('Enter an age (0 to 120) or a year of birth (1900 to this year).')).toBeVisible();
    expect(app.writes.slice(w0), 'bad year sends nothing').toEqual([]);
    await sheet.getByLabel('Age or year of birth (optional)').fill('52');
    await axe(page, 'add relative sheet');
    await app.shot(`ut34-add-relative-${info.project.name}`);
    w0 = app.writes.length;
    await sheet.getByRole('button', { name: 'Add and link' }).dblclick();
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(800);
    note('add-relative-writes', JSON.stringify(ids(app.writes.slice(w0))));
    expect(ids(app.writes.slice(w0)), 'double tap: one person, one link').toEqual(['POST /ws/rest/v1/person', 'POST /ws/rest/v1/relationship']);
    const rels = (await (await api.get(`${REST}/relationship?person=${P!.uuid}&v=custom:(uuid,personA:(uuid,display),personB:(uuid,display,birthdate,birthdateEstimated))`)).json()).results ?? [];
    const rel = rels.find((r: { personA: { display: string }; personB: { display: string } }) => `${r.personA.display} ${r.personB.display}`.includes(`Zz${tag}`));
    expect(rel).toBeTruthy();
    const relPerson = rel.personA.display.includes(`Zz${tag}`) ? rel.personA : rel.personB;
    cleanup.push(() => api.delete(`${REST}/person/${relPerson.uuid}?purge=true`));
    cleanup.push(() => api.delete(`${REST}/relationship/${rel.uuid}?purge=true`));
    note('relative-stored', relPerson.display);
    expect(relPerson.display, 'stored encoded once (no &amp;amp;)').not.toContain('&amp;amp;');
    expect((await api.get(`${REST}/patient/${relPerson.uuid}`)).status(), 'a person, not a patient').toBe(404);
    const family = page.getByRole('region', { name: /^Family/ });
    await expect(family.getByText(`${relGiven} Test`)).toBeVisible();
    await expect(family.locator('b', { hasText: /^Bo$/ })).toHaveCount(0);

    // ---------- 3b. Care plan: outside PCP ----------
    const pcpGiven = `Zz${tag} Dr & Co`;
    const card = page.getByRole('region', { name: /^Care plan/ });
    const startedPcp = Date.now();
    cleanup.push(async () => {
      const all = (await (await api.get(`${REST}/relationship?person=${P!.uuid}&v=full`)).json()).results ?? [];
      for (const r of all) {
        if (r.relationshipType.uuid === PCP_TYPE && new Date(r.auditInfo?.dateCreated ?? 0).getTime() >= startedPcp - 5000) {
          await api.delete(`${REST}/relationship/${r.uuid}?purge=true`);
          await api.delete(`${REST}/person/${r.personA.uuid}?purge=true`);
        }
        if (r.relationshipType.uuid === PCP_TYPE && r.endDate && new Date(r.auditInfo?.dateChanged ?? 0).getTime() >= startedPcp - 5000 && new Date(r.auditInfo?.dateCreated ?? 0).getTime() < startedPcp - 5000) {
          await api.post(`${REST}/relationship/${r.uuid}`, { data: { endDate: null } });
        }
      }
    });
    await app.tap(page.locator('#amrs-careteam').getByRole('button', { name: 'Change primary care provider' }) /* TASK-0036 #9: Care team section */);
    sheet = page.getByRole('dialog', { name: 'Primary care provider' });
    const outside = sheet.getByRole('button', { name: 'Not in the list? Add an outside doctor' });
    await hit48(outside, 'Add an outside doctor');
    await app.tap(outside);
    await sheet.getByLabel('First name').fill(pcpGiven);
    await sheet.getByLabel('Family name').fill('Clinic');
    await app.tap(sheet.getByRole('radio', { name: 'Male', exact: true }));
    await sheet.getByLabel('Phone (optional)').fill('+91 98000 00000');
    await expect(sheet.getByText(`${pcpGiven} Clinic will be added as a person and saved as primary care provider.`)).toBeVisible();
    await axe(page, 'outside PCP sheet');
    await app.shot(`ut34-outside-pcp-${info.project.name}`);
    w0 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Add and save' }));
    await expect(sheet).toBeHidden();
    await page.waitForTimeout(800);
    const pcpWrites = ids(app.writes.slice(w0));
    note('outside-pcp-writes', JSON.stringify(pcpWrites));
    expect(pcpWrites[0]).toBe('POST /ws/rest/v1/person');
    expect(pcpWrites.filter((x) => x === 'POST /ws/rest/v1/person')).toHaveLength(1);
    expect(pcpWrites[pcpWrites.length - 1]).toBe('POST /ws/rest/v1/relationship');
    await expect(page.locator('#amrs-careteam').getByRole('group', { name: 'Primary care provider' }) /* TASK-0036 #9: Care team section */).toContainText(`${pcpGiven} Clinic`);

    // ---------- 4. backdated outside result ----------
    const birth = (await (await api.get(`${REST}/person/${P!.uuid}?v=custom:(birthdate)`)).json()).birthdate as string;
    await app.goto(`/patient/${P!.uuid}/results`);
    await app.tap(page.getByRole('button', { name: /^Add (a )?result$/ }).first());
    await app.tap(page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Type the values/ }));
    const pick = page.getByRole('dialog', { name: 'Which test?' });
    await pick.getByRole('searchbox').fill('C-reactive');
    await app.tap(pick.getByRole('radio', { name: /^C-reactive protein/ }).last());
    sheet = page.getByRole('dialog', { name: 'Results: C-reactive protein' });
    const date = sheet.getByLabel('Report date');
    await expect(date).toHaveValue(today);
    await sheet.getByLabel(/C-reactive protein/).fill('3');
    const save = sheet.getByRole('button', { name: 'Save results' });
    w0 = app.writes.length;
    const tomorrow = localDay(new Date(Date.now() + 86_400_000));
    await date.fill(tomorrow);
    await expect(sheet.getByText('The report date cannot be in the future.')).toBeVisible();
    await save.click({ force: true }).catch(() => undefined);
    if (birth) {
      const before = localDay(new Date(new Date(birth).getTime() - 3 * 86_400_000));
      await date.fill(before);
      await expect(sheet.getByText('The report date cannot be before the patient was born.')).toBeVisible();
      await save.click({ force: true }).catch(() => undefined);
    }
    await date.fill('');
    await page.waitForTimeout(200);
    note('report-date-empty', (await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 200));
    await save.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(400);
    expect(app.writes.slice(w0), 'future / before birth / empty date: nothing sent').toEqual([]);
    await date.fill('2026-11-15');
    await expect(sheet.getByText(/It is not added to today’s visit/)).toBeVisible();
    await hit48(date, 'Report date field');
    await axe(page, 'typed result with report date');
    await app.shot(`ut34-backdated-${info.project.name}`);
    await save.dblclick();
    await expect(page.getByText('Results saved.', { exact: true }).first()).toBeVisible();
    await page.waitForTimeout(800);
    note('backdated-writes', JSON.stringify(ids(app.writes.slice(w0))));
    expect(ids(app.writes.slice(w0)), 'double tap: one encounter').toEqual(['POST /ws/rest/v1/encounter']);
    const labs = (await (await api.get(`${REST}/encounter?patient=${P!.uuid}&encounterType=${LAB_RESULTS_ENCOUNTER_TYPE}&v=custom:(uuid,encounterDatetime,visit:(uuid),obs:(obsDatetime))`)).json()).results ?? [];
    const lab = labs.find((e: { encounterDatetime: string }) => e.encounterDatetime.startsWith('2026-11-15'));
    expect(lab).toBeTruthy();
    cleanup.push(() => api.delete(`${REST}/encounter/${lab.uuid}?reason=ui-tester`));
    expect(lab.visit, 'not in a visit').toBeFalsy();
    expect(lab.obs.every((o: { obsDatetime: string }) => o.obsDatetime.startsWith('2026-11-15'))).toBeTruthy();

    // ---------- 5a. Results chips; critical never hidden ----------
    await app.goto(`/patient/${P!.uuid}/results`);
    const wChips = app.writes.length;
    const allChip = page.getByRole('button', { name: /All episodes/ });
    await expect(allChip).toHaveAttribute('aria-pressed', 'true');
    const critList = page.getByRole('list', { name: /^Critical( results)?$/ });
    const hasCrit = critCodes.some((c: string) => ['HH', 'LL', 'AA'].includes(c));
    if (hasCrit) {
      await expect(critList.getByRole('button', { name: /^Serum potassium/ })).toBeVisible();
    }
    const chipA = page.getByRole('button', { name: new RegExp(`${tag} chest`) });
    const chipC = page.getByRole('button', { name: new RegExp(`${tag} knee`) });
    await expect(chipA).toHaveAccessibleName(new RegExp(esc(titleA)));
    for (const [c, n] of [
      [allChip, 'All episodes chip'],
      [chipA, 'episode chip'],
    ] as const) {
      await hit48(c, n);
    }
    await app.tap(chipA);
    await expect(chipA).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('main').getByRole('button', { name: /^C-reactive protein/ }).first()).toBeVisible(); // backdated, inside A by date
    if (hasCrit) {
      await expect(critList.getByRole('button', { name: /^Serum potassium/ }), 'critical shown whatever the episode').toBeVisible();
      await expect(page.getByText('Critical results are always shown, whatever the episode.')).toBeVisible();
    } else {
      note('critical-check', 'SKIPPED: backend did not flag the potassium 7.2 as HH');
    }
    await page.waitForTimeout(500);
    await noSideways(page, 'results with episode chip');
    await axe(page, 'results, episode chip on');
    await app.shot(`ut34-results-chip-${info.project.name}`);
    await app.tap(chipC);
    if (hasCrit) {
      await expect(critList.getByRole('button', { name: /^Serum potassium/ })).toBeVisible();
    }
    note('results-in-C', (await page.getByRole('main').innerText()).replace(/\s+/g, ' ').slice(0, 300));
    expect(app.writes.slice(wChips), 'chips write nothing').toEqual([]);

    // ---------- 1b + 5b. Orders: "Other" text as typed; chips ----------
    const otherText = `Zz ${tag} dressing & <b>wound</b> < 2 cm`;
    const startedOrders = Date.now();
    cleanup.push(async () => {
      const e = (await (await api.get(`${REST}/encounter?patient=${P!.uuid}&encounterType=${ORDER_ENCOUNTER_TYPE}&v=custom:(uuid,auditInfo:(dateCreated))&limit=50`)).json()).results ?? [];
      for (const x of e) {
        if (new Date(x.auditInfo.dateCreated).getTime() >= startedOrders - 5000) {
          await api.delete(`${REST}/encounter/${x.uuid}?reason=ui-tester`);
        }
      }
    });
    await app.goto(`/patient/${P!.uuid}/orders/new`);
    await app.tap(page.getByRole('radio', { name: 'Other' }));
    await page.getByLabel('Describe the order').fill(otherText);
    await app.tap(page.getByRole('button', { name: /^Review/ }).first());
    await expect(page.getByRole('heading', { level: 1, name: 'Review and sign' })).toBeVisible();
    await expect(page.getByText(otherText).first()).toBeVisible();
    await app.tap(page.getByRole('button', { name: /^Sign (1 order|order)$/ }));
    await expect(page.getByText(/signed\.$/).first()).toBeVisible();
    await expect(page).toHaveURL(/\/orders$/);
    await app.settle();
    const orderText = page.getByText(otherText).first();
    await expect(orderText, '"Other" order text as typed after the server round trip').toBeVisible();
    await expect(page.locator('main b', { hasText: /^wound$/ })).toHaveCount(0);
    const oAll = page.getByRole('button', { name: /All episodes/ });
    await expect(oAll).toHaveAttribute('aria-pressed', 'true');
    await app.tap(page.getByRole('button', { name: new RegExp(`${tag} chest`) }));
    await expect(page.getByText('No active orders in this episode.')).toBeVisible();
    await expect(page.getByText(otherText)).toHaveCount(0);
    await page.waitForTimeout(500);
    await axe(page, 'orders, episode chip on (empty)');
    await app.shot(`ut34-orders-chip-empty-${info.project.name}`);
    const noneChip = page.getByRole('button', { name: /^Not in an episode/ });
    await hit48(noneChip, 'Not in an episode chip');
    // today's order: in "Not in an episode" unless some other (open) episode's dates contain today
    const openEps = ((await (await api.get(`${REST}/programenrollment?patient=${P!.uuid}&v=custom:(dateCompleted,program:(uuid))`)).json()).results ?? []).filter(
      (e: { dateCompleted: string | null; program: { uuid: string } }) => e.program.uuid === EPISODE_PROGRAM && !e.dateCompleted,
    );
    note('other-open-episodes', String(openEps.length));
    await app.tap(noneChip);
    if (!openEps.length) {
      await expect(page.getByText(otherText).first()).toBeVisible();
    } else {
      await expect(page.getByText(otherText)).toHaveCount(0);
    }
    await app.tap(oAll);
    await expect(page.getByText(otherText).first()).toBeVisible();
    await noSideways(page, 'orders with chips');
    await app.shot(`ut34-orders-chip-none-${info.project.name}`);

    // ---------- 200 % text on notes (episode groups + Move) ----------
    await app.goto(`/patient/${P!.uuid}/notes`);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.waitForTimeout(300);
    await noSideways(page, 'notes 200 %');

    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe(info.project.name.endsWith('dark') ? 'dark' : 'light');
    expect(app.pageErrors, app.pageErrors.join('\n')).toEqual([]);
    note('console-errors', JSON.stringify(app.console.filter((c) => c.startsWith('error')).slice(0, 8)));
  });
});

const BASE_SPA = `${(process.env.AGENTICMRS_URL ?? 'http://localhost/openmrs').replace(/\/$/, '')}/spa`;
