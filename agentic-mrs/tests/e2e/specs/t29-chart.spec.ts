/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0029: patient chart header photo/details, episode of care, care plan (+ AI summary, mocked gateway), family,
// notes by episode, no desktop links. Synthea patients only; each write is one explicit tap, checked over REST, and
// everything created is voided (cleanup voids again if a step failed). The AI gateway is mocked: no engine is called.
import zlib from 'node:zlib';
import { type Page } from '@playwright/test';
import { REST, expect, test } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit } from '../data';

const PHOTO_CONCEPT = '736e8771-e501-4615-bfa7-570c03f4bef5';
const EPISODE_PROGRAM = 'b6a91e34-324c-4a29-b525-438fc91530c9';
const ids = (w: Array<{ method: string; url: string }>) => w.map((x) => `${x.method} ${x.url.replace(/\?.*$/, '').replace(/[0-9a-f-]{36}/g, ':id')}`);
const ONCE = 'phone-390x844-light';

// 8x8 PNG (synthetic, generated)
function png(size = 8): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, 0x80)]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = png();
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function openSummary(app: { goto: (p: string) => Promise<void>; settle: () => Promise<void> }, page: Page, uuid: string) {
  await app.goto(`/patient/${uuid}/summary`);
  await app.settle();
  await expect(page.getByRole('region', { name: /^Care plan/ })).toBeVisible();
}

test.describe('patient chart TASK-0029 @t29', () => {
  test('avatar: photo (upload, ONE write) and details; name / phone one tap away', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'writes chart data: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    assertSynthetic(p);
    cleanup.push(async () => {
      const r = await (await api.get(`${REST}/obs?patient=${p.uuid}&concept=${PHOTO_CONCEPT}&v=custom:(uuid,obsDatetime)`)).json();
      for (const o of r.results ?? []) {
        if (Date.now() - new Date(o.obsDatetime).getTime() < 30 * 60_000) {
          await api.delete(`${REST}/obs/${o.uuid}?reason=e2e`);
        }
      }
    });
    await openSummary(app, page, p.uuid);
    await app.tap(page.getByRole('button', { name: `Photo and details of ${p.name}` }));
    const sheet = page.getByRole('dialog', { name: 'Photo and details' });
    await expect(sheet.getByRole('button', { name: /Take (new )?photo/ })).toBeVisible();
    await sheet.getByTestId('photo-file').setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: PNG });
    await expect(sheet.getByText('Check it is the right person, then tap Save photo.')).toBeVisible();
    expect(app.writes).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Save photo' }));
    await expect(page.getByText('Photo saved.', { exact: true })).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/obs']);
    const obs = await (await api.get(`${REST}/obs?patient=${p.uuid}&concept=${PHOTO_CONCEPT}&v=custom:(uuid)`)).json();
    expect(obs.results.length).toBeGreaterThan(0);
    // the header now shows the photo (newest photo obs bytes)
    const img = page.getByRole('button', { name: `Photo and details of ${p.name}` }).locator('img');
    await expect(img).toHaveAttribute('src', new RegExp(`/ws/rest/v1/obs/${obs.results[0].uuid}/value$`));
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

    await app.tap(page.getByRole('button', { name: `Photo and details of ${p.name}` }));
    await app.tap(sheet.getByRole('button', { name: 'Edit phone and address' }));
    await expect(page.getByRole('dialog', { name: 'Edit contact details' })).toBeVisible();
    await app.tap(page.getByRole('dialog', { name: 'Edit contact details' }).getByRole('button', { name: 'Cancel' }));
    await app.tap(page.getByRole('button', { name: `Photo and details of ${p.name}` }));
    await app.tap(sheet.getByRole('button', { name: 'Edit name, sex and birth' }));
    await expect(page).toHaveURL(new RegExp(`/patient/${p.uuid}/edit$`));
    expect(app.writes).toHaveLength(1);
  });

  test('episode of care: start (date defaults to today), header badge, notes grouped, end; one write per tap', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'writes chart data: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const title = `Zztest episode ${Date.now().toString(36)}`;
    const mine = async () =>
      ((await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid,dateCompleted,program:(uuid),attributes:(value))`)).json()).results ?? []).filter(
        (e: { program: { uuid: string }; attributes: Array<{ value: string }> }) => e.program.uuid === EPISODE_PROGRAM && e.attributes.some((a) => a.value === title),
      );
    cleanup.push(async () => {
      for (const e of await mine()) {
        await api.delete(`${REST}/programenrollment/${e.uuid}?reason=e2e`);
      }
    });
    // an episode left open by an earlier run would change the flow: end it the way the sheet does would be a write; skip instead
    const open = ((await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(dateCompleted,program:(uuid))`)).json()).results ?? []).filter(
      (e: { program: { uuid: string }; dateCompleted: string | null }) => e.program.uuid === EPISODE_PROGRAM && !e.dateCompleted,
    );
    test.skip(open.length > 0, 'patient already has an open episode');

    await openSummary(app, page, p.uuid);
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    const sheet = page.getByRole('dialog', { name: 'Episode of care' });
    await expect(sheet.getByLabel('Start date')).toHaveValue(today());
    await sheet.getByLabel('Name (optional)').fill(title);
    expect(app.writes).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Start episode' }));
    await expect(page.getByText('Episode of care started.', { exact: true })).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/programenrollment']);
    expect((await mine())[0].dateCompleted).toBeNull();
    await expect(page.getByText(`Episode: ${title} · since`)).toBeVisible();

    // notes: grouped by episode, most recent (this open one) first and expanded
    await app.goto(`/patient/${p.uuid}/notes`);
    await app.settle();
    const groups = page.getByRole('list', { name: 'Notes by episode of care' });
    await expect(groups).toBeVisible();
    const first = groups.locator('button[aria-expanded]').first();
    await expect(first).toContainText(title);
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await app.tap(first);
    await expect(first).toHaveAttribute('aria-expanded', 'false');

    await openSummary(app, page, p.uuid);
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    await expect(sheet.getByText(title)).toBeVisible();
    await app.tap(sheet.getByRole('button', { name: 'End episode' }));
    await app.tap(sheet.getByRole('button', { name: 'End episode' }));
    await expect(page.getByText(`Episode: ${title} · since`)).toHaveCount(0);
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/programenrollment', 'POST /ws/rest/v1/programenrollment/:id']);
    expect((await mine())[0].dateCompleted).toBeTruthy();
  });

  test('care plan: add an oncology plan, set PCP; AI summary from a mocked gateway writes nothing', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'writes chart data: runs once (390x844 light)');
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    const plan = `Zztest plan ${Date.now().toString(36)}`;
    const startedAt = Date.now();
    cleanup.push(async () => {
      const enr = (await (await api.get(`${REST}/programenrollment?patient=${p.uuid}&v=custom:(uuid,attributes:(value))`)).json()).results ?? [];
      for (const e of enr.filter((x: { attributes: Array<{ value: string }> }) => x.attributes.some((a) => a.value === plan))) {
        await api.delete(`${REST}/programenrollment/${e.uuid}?reason=e2e`);
      }
      const rels = (await (await api.get(`${REST}/relationship?person=${p.uuid}&v=full`)).json()).results ?? [];
      for (const r of rels) {
        if (r.relationshipType.uuid === 'd0ea6fed-9e94-4015-9fdd-7a47da359253' && new Date(r.auditInfo?.dateCreated ?? 0).getTime() >= startedAt - 5000) {
          await api.delete(`${REST}/relationship/${r.uuid}`);
        }
      }
    });
    const prov = ((await (await api.get(`${REST}/provider?v=custom:(uuid,retired,person:(uuid,display))&limit=50`)).json()).results ?? []).find(
      (x: { retired: boolean; person?: { display?: string } }) => !x.retired && (x.person?.display ?? '').length > 3,
    );
    // AI gateway mocked: the summary is built from this canned draft, nothing reaches an engine
    let aiCalls = 0;
    await page.route('**/agenticmrs-ai/v1/chart-assist', async (r) => {
      aiCalls++;
      await r.fulfill({
        json: {
          source: 'llm',
          provider: 'mock',
          model: 'e2e',
          draft: true,
          sections: { subjective: 'Test line one.', objective: 'Test line two.', assessment: 'Test line three.', plan: 'Test line four.', reasoning: 'Test line five.' },
          suggestedDiagnoses: [],
          dropped: [],
        },
      });
    });

    await openSummary(app, page, p.uuid);
    const card = page.getByRole('region', { name: /^Care plan/ });
    await expect(card.getByText('AI summary · check before use')).toBeVisible();
    await app.tap(card.getByRole('button', { name: 'Summarise with AI' }));
    const lines = card.getByRole('list', { name: 'AI summary · check before use' }).getByRole('listitem');
    await expect(lines).toHaveCount(4);
    expect(aiCalls).toBe(1);
    expect(app.writes).toHaveLength(0);

    await app.tap(card.getByRole('button', { name: 'Add care plan' }));
    const sheet = page.getByRole('dialog', { name: 'Add care plan' });
    await app.tap(sheet.getByRole('radio', { name: 'Oncology care plan' }));
    await expect(sheet.getByLabel('Start date')).toHaveValue(today());
    await sheet.getByLabel('Plan (what and why)').fill(plan);
    await sheet.getByLabel('Goal 1').fill('Zztest goal');
    await app.tap(sheet.getByRole('button', { name: 'Save care plan' }));
    await expect(page.getByText('Care plan saved.', { exact: true })).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/programenrollment']);
    await expect(card.getByText(plan)).toBeVisible();
    await expect(card.getByText('Goals: Zztest goal')).toBeVisible();

    test.skip(!prov, 'no provider to set as PCP');
    const pcpName: string = prov.person.display;
    await app.tap(page.locator('#amrs-careteam').getByRole('button', { name: 'Change primary care provider' }) /* TASK-0036 #9: Care team section */);
    const role = page.getByRole('dialog', { name: 'Primary care provider' });
    await role.getByLabel('Search by name').fill(pcpName.split(' ')[0]);
    await app.tap(role.getByRole('button', { name: new RegExp(`^Choose ${pcpName}`) }).first());
    await app.tap(role.getByRole('button', { name: 'Save' }));
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    const relWrites = ids(app.writes.slice(1));
    expect(relWrites[relWrites.length - 1]).toBe('POST /ws/rest/v1/relationship');
    await expect(page.locator('#amrs-careteam').getByRole('group', { name: 'Primary care provider' }) /* TASK-0036 #9: Care team section */).toContainText(pcpName);
  });

  test('family: link another patient as child, open their chart (shows parent), unlink with a confirm', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'writes chart data: runs once (390x844 light)');
    const [p, other] = await patientsWithActiveVisit(api);
    test.skip(!p || !other, 'needs two seeded visits today');
    assertSynthetic(other);
    cleanup.push(async () => {
      const rels = (await (await api.get(`${REST}/relationship?person=${p.uuid}&v=custom:(uuid,personA:(uuid),personB:(uuid))`)).json()).results ?? [];
      for (const r of rels.filter((x: { personA: { uuid: string }; personB: { uuid: string } }) => [x.personA.uuid, x.personB.uuid].includes(other.uuid))) {
        await api.delete(`${REST}/relationship/${r.uuid}`);
      }
    });
    await openSummary(app, page, p.uuid);
    const family = page.getByRole('region', { name: /^Family/ });
    await app.tap(family.getByRole('button', { name: 'Link family member' }));
    const sheet = page.getByRole('dialog', { name: 'Link family member' });
    await sheet.getByLabel('Find the family member (name or ID)').fill(other.identifier ?? other.name.split(' ')[0]);
    await app.tap(sheet.getByRole('button', { name: `Choose ${other.name}` }).first());
    await app.tap(sheet.getByRole('radio', { name: 'Child', exact: true }));
    expect(app.writes).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Link', exact: true }));
    await expect(page.getByText(`${other.name} linked as child.`)).toBeVisible();
    expect(ids(app.writes)).toEqual(['POST /ws/rest/v1/relationship']);

    await app.tap(family.getByRole('button', { name: `Open chart of ${other.name}, Child` }));
    await expect(page).toHaveURL(new RegExp(`/patient/${other.uuid}/summary$`));
    const theirs = page.getByRole('region', { name: /^Family/ });
    await expect(theirs.getByRole('button', { name: `Open chart of ${p.name}, Parent` })).toBeVisible();
    await app.tap(theirs.getByRole('button', { name: `Unlink ${p.name}` }));
    expect(app.writes).toHaveLength(1);
    await app.tap(page.getByRole('dialog', { name: `Unlink ${p.name}?` }).getByRole('button', { name: 'Unlink' }));
    await expect(page.getByText('Link removed.', { exact: true })).toBeVisible();
    expect(ids(app.writes.slice(1))).toEqual(['DELETE /ws/rest/v1/relationship/:id']);
    await expect(theirs.getByRole('button', { name: `Open chart of ${p.name}, Parent` })).toHaveCount(0);
  });

  test('summary and notes have no desktop chart links (only the top-right "Full system")', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    for (const screen of ['summary', 'notes']) {
      await app.goto(`/patient/${p.uuid}/${screen}`);
      await app.settle();
      await expect(page.getByRole('link', { name: /Open full chart/ })).toHaveCount(0);
      const hrefs = await page.locator('main a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
      expect(hrefs.filter((h) => /\/patient\/[^/]+\/chart/.test(h))).toEqual([]);
    }
    expect(app.writes).toHaveLength(0);
  });
});
