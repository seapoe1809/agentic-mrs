/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Independent ui-tester review of TASK-0029 (patient chart: photo + details, episodes of care, care plan, AI summary,
 * family, notes by episode) on the TASK-0031 data contracts. Complements the author's t29-chart.spec.ts:
 * - photo: wrong type, big camera photo resized (<= 1024 px JPEG, < 5 MB) before upload, double tap = one write,
 *   500/403/offline states, desktop banner shows the same photo,
 * - episode: future/before-start dates blocked, double tap, change start, note linked on save + "In this episode",
 *   start-new = end + start, the one-open-episode guard against episodes made elsewhere (stale sheet, two open),
 * - care plan: 5 goals max, double tap, duplicate type, mark completed, proxy, specialist, PCP replace = one active,
 * - AI summary: nothing sent before the tap, mocked gateway (no engine), max 4 lines, escaped, never stored, states,
 * - family: self / already linked not offered, double tap, reciprocal tag, Keep link = no write,
 * - persona buttons 1/0, axe (light + dark), 200 % text.
 * Synthea patients only (assertSynthetic); everything created is voided in cleanup. No AI engine is called.
 */
import zlib from 'node:zlib';
import { AxeBuilder, BASE, REST, expect, test, type APIRequestContext, type Page } from '../fixtures';
import { assertSynthetic, patientsWithActiveVisit, type PatientRef } from '../data';

const PHOTO_CONCEPT = '736e8771-e501-4615-bfa7-570c03f4bef5';
const EPISODE_PROGRAM = 'b6a91e34-324c-4a29-b525-438fc91530c9';
const ONCOLOGY = 'd15aba8b-07e5-41a1-a3ff-f920549481fb';
const TITLE_AT = 'aa0cc5aa-e955-44b4-b870-8d5e10073ce0';
const SINGLE_OPEN_GP = 'agenticmrsepisodes.singleOpenProgramUuids';
const PCP_TYPE = 'd0ea6fed-9e94-4015-9fdd-7a47da359253';
const PROXY_TYPE = '44bf821e-c83b-49b6-9a3f-27f08cec89b9';
const SPECIALIST_TYPE = '83ddda8a-a56f-4b5b-9a67-99d22ea79a72';
const WRITE_PROJECTS = new Set(['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light']);
const ONCE = 'phone-390x844-light';
const note = (kind: string, what: string) => console.log(`UT-NOTE ${kind} ${what}`);
const ids = (w: Array<{ method: string; url: string }>) => w.map((x) => `${x.method} ${x.url.replace(/\?.*$/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}`);
const T29_BUTTONS = ['patient.photo', 'pcp.edit', 'proxy.edit', 'careTeam.add', 'family.link', 'family.unlink', 'episode.start', 'episode.end', 'carePlan.add', 'carePlan.aiSummary'];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => iso(new Date());
const daysFromNow = (n: number) => iso(new Date(Date.now() + n * 86_400_000));

async function axe(page: Page, what: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`), `axe on ${what}`).toEqual([]);
}

/** Patients for this project: offset so parallel agents' specs (which take [0], [1]) are not disturbed. */
async function patientsFor(api: APIRequestContext, project: string, n = 1): Promise<Array<PatientRef & { visitUuid: string }>> {
  const all = await patientsWithActiveVisit(api);
  const i = ['phone-360x800-light', 'phone-360x800-dark', 'phone-390x844-light', 'phone-390x844-dark'].indexOf(project);
  const out = Array.from({ length: n }, (_, k) => all[(6 + i * 3 + k) % Math.max(all.length, 1)]).filter(Boolean);
  out.forEach(assertSynthetic);
  return out;
}

async function enrollments(api: APIRequestContext, patient: string) {
  const r = await (await api.get(`${REST}/programenrollment?patient=${patient}&v=custom:(uuid,dateEnrolled,dateCompleted,voided,program:(uuid),attributes:(attributeType:(uuid),value,voided))`)).json();
  return (r.results ?? []) as Array<{ uuid: string; dateEnrolled: string; dateCompleted: string | null; program: { uuid: string }; attributes: Array<{ attributeType: { uuid: string }; value: string; voided?: boolean }> }>;
}
const openEpisodes = async (api: APIRequestContext, p: string) => (await enrollments(api, p)).filter((e) => e.program.uuid === EPISODE_PROGRAM && !e.dateCompleted);

async function openSummary(page: Page, app: { goto: (p: string) => Promise<void>; settle: () => Promise<void> }, uuid: string) {
  await app.goto(`/patient/${uuid}/summary`);
  await app.settle();
  await expect(page.getByRole('region', { name: /^Care plan/ })).toBeVisible();
}

/** Random-noise PNG (does not compress): a "camera photo" of w x h px. Synthetic. */
function noisePng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let x = 12345;
  for (let i = 0; i < raw.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    raw[i] = i % (w * 3 + 1) === 0 ? 0 : x >> 16;
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Width/height of a JPEG (SOFn marker), or null. */
function jpegSize(b: Buffer): { w: number; h: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) {
    return null;
  }
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) {
      return null;
    }
    const m = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** The `file` part of a multipart body. */
function filePart(body: Buffer): { type: string; bytes: Buffer } | null {
  const s = body.toString('latin1');
  const hdr = s.match(/Content-Disposition: form-data; name="file"[^\r]*\r\nContent-Type: ([^\r]+)\r\n\r\n/);
  if (!hdr || hdr.index === undefined) {
    return null;
  }
  const start = hdr.index + hdr[0].length;
  const boundary = s.slice(0, s.indexOf('\r\n'));
  const end = s.indexOf(`\r\n${boundary}`, start);
  return { type: hdr[1], bytes: body.subarray(start, end) };
}

/** Serve the frontend config with every persona's t29 buttons set to `value` (UI-only visibility, ADR knowledgebase/ui/buttons.json). */
async function t29Buttons(page: Page, value: 0 | 1) {
  await page.route('**/agenticmrs-config.json*', async (route) => {
    const res = await route.fetch();
    const cfg = await res.json();
    const mod = cfg['@agenticmrs/esm-agenticmrs-ui'];
    mod.buttons = mod.buttons ?? {};
    mod.buttons.personas = (mod.buttons.personas ?? []).map((p: { show: Record<string, number> }) => ({ ...p, show: { ...p.show, ...Object.fromEntries(T29_BUTTONS.map((b) => [b, value])) } }));
    await route.fulfill({ response: res, json: cfg });
  });
}

/** Mocked AI gateway: chart-assist answers `body`; every other gateway path is aborted (no engine is ever reached). */
async function mockGateway(page: Page, body: unknown, status = 200) {
  const calls: Array<string> = [];
  await page.route('**/agenticmrs-ai/**', async (r) => {
    calls.push(r.request().url());
    if (/\/v1\/chart-assist$/.test(r.request().url())) {
      await r.fulfill({ status, json: body });
    } else {
      await r.abort();
    }
  });
  return calls;
}

// =============================================== 1. photo and details ===============================================

test.describe('ui-tester t29 photo and details @uitester @t29', () => {
  test('photo: wrong type refused, camera photo resized, double tap = 1 write, header + desktop banner show it', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const started = Date.now();
    cleanup.push(async () => {
      const r = await (await api.get(`${REST}/obs?patient=${p.uuid}&concept=${PHOTO_CONCEPT}&v=full`)).json();
      for (const o of r.results ?? []) {
        if (new Date(o.auditInfo?.dateCreated ?? 0).getTime() >= started - 10_000) {
          await api.delete(`${REST}/obs/${o.uuid}?reason=ui-tester`);
        }
      }
    });
    const bodies: Array<Buffer> = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/ws\/rest\/v1\/obs$/.test(r.url())) {
        bodies.push(r.postDataBuffer() ?? Buffer.alloc(0));
      }
    });
    await openSummary(page, app, p.uuid);
    const avatar = page.getByRole('button', { name: `Photo and details of ${p.name}` });
    await app.tap(avatar);
    const sheet = page.getByRole('dialog', { name: 'Photo and details' });
    await expect(sheet).toBeVisible();
    await axe(page, 'identity sheet');

    // wrong type (a PDF via the upload input): refused, no write
    await sheet.getByTestId('photo-file').setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') });
    await expect(sheet.getByText('Only photos (JPG or PNG) can be used.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Save photo' })).toHaveCount(0);

    // a big camera photo (2400 x 1800 noise PNG, ~13 MB): accepted for preview, resized before upload
    const big = noisePng(2400, 1800);
    note('photo-input-bytes', String(big.length));
    await sheet.getByTestId('photo-camera').setInputFiles({ name: 'camera.png', mimeType: 'image/png', buffer: big });
    await expect(sheet.getByText('Check it is the right person, then tap Save photo.')).toBeVisible();
    await expect(sheet.getByRole('img', { name: `New photo of ${p.name}` })).toBeVisible();
    expect(app.writes).toHaveLength(0);
    await axe(page, 'identity sheet with preview');
    await sheet.getByRole('button', { name: 'Save photo' }).dblclick();
    await expect(page.getByText('Photo saved.', { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Save photo').toEqual(['POST /ws/rest/v1/obs']);
    // Chromium does not expose blob request bodies: check what the server stored (complex obs bytes as uploaded)
    const obs = (await (await api.get(`${REST}/obs?patient=${p.uuid}&concept=${PHOTO_CONCEPT}&limit=1&v=custom:(uuid)`)).json()).results[0].uuid as string;
    const stored = await api.get(`${REST}/obs/${obs}/value`, { headers: { Accept: '*/*' } });
    const bytes = Buffer.from(await stored.body());
    note('photo-upload', `${stored.headers()['content-type']} ${bytes.length} bytes ${JSON.stringify(jpegSize(bytes))} posted=${bodies.length}`);
    expect(stored.headers()['content-type']).toMatch(/image\/jpeg/);
    expect(bytes.length).toBeLessThan(5 * 1048576);
    const dim = jpegSize(bytes);
    expect(dim, 'JPEG SOF').not.toBeNull();
    expect(Math.max(dim!.w, dim!.h)).toBeLessThanOrEqual(1024);
    expect(bytes.includes(Buffer.from('Exif\0\0', 'latin1'))).toBe(false);
    await expect(avatar.locator('img')).toHaveAttribute('src', new RegExp(`/obs/${obs}/value$`));

    // desktop O3 banner shows the same photo (same concept, newest obs)
    await page.goto(`${BASE}/spa/patient/${p.uuid}/chart/Patient%20Summary`);
    const desktopImg = page.locator(`img[src*="${obs}"]`);
    const shown = await desktopImg.first().waitFor({ timeout: 45_000 }).then(
      () => true,
      () => false,
    );
    if (!shown) {
      const srcs = await page.locator('img').evaluateAll((xs) => xs.map((x) => (x as HTMLImageElement).src).slice(0, 10));
      note('desktop-banner-imgs', JSON.stringify(srcs));
      await page.screenshot({ path: `artifacts/ut29/desktop-banner-${info.project.name}.png` });
    }
    expect(shown, 'desktop banner shows the photo obs').toBe(true);
  });

  test('photo states: server error keeps the photo, 403 words, offline disables Save; details rows one tap', async ({ app, page, api, context }, info) => {
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    await openSummary(page, app, p.uuid);
    let status = 500;
    await page.route('**/ws/rest/v1/obs', (r) => (r.request().method() === 'POST' ? r.fulfill({ status, json: { error: { message: null } } }) : r.fallback()));
    await app.tap(page.getByRole('button', { name: `Photo and details of ${p.name}` }));
    const sheet = page.getByRole('dialog', { name: 'Photo and details' });
    const png = noisePng(64, 64);
    await sheet.getByTestId('photo-file').setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: png });
    await app.tap(sheet.getByRole('button', { name: 'Save photo' }));
    await expect(sheet.getByText('Photo not saved. The server did not respond. Try again.')).toBeVisible();
    await expect(sheet.getByRole('img', { name: `New photo of ${p.name}` })).toBeVisible();
    await expect(sheet.getByText(/CRITICAL/)).toHaveCount(0);
    await expect(sheet.getByText('[null]')).toHaveCount(0);
    status = 403;
    await app.tap(sheet.getByRole('button', { name: 'Save photo' }));
    await expect(sheet.getByText("You don't have access to change the photo. Ask your clinic admin.")).toBeVisible();
    await axe(page, 'identity sheet error');
    await context.setOffline(true);
    await expect(sheet.getByText('Offline. Connect to save a photo.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Save photo' })).toBeDisabled();
    await context.setOffline(false);
    // details: phone/address and PCP one tap away, nothing written
    await expect(sheet.getByRole('list', { name: 'Patient details' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Change primary care provider' })).toBeVisible();
    await app.tap(sheet.getByRole('button', { name: 'Change primary care provider' }));
    await expect(page.getByRole('dialog', { name: 'Primary care provider' })).toBeVisible();
    // the routed POSTs were fulfilled locally; nothing reached the server
    const real = (await (await api.get(`${REST}/obs?patient=${p.uuid}&concept=${PHOTO_CONCEPT}&v=full`)).json()).results ?? [];
    expect(real.filter((o: { auditInfo?: { dateCreated?: string } }) => Date.now() - new Date(o.auditInfo?.dateCreated ?? 0).getTime() < 60_000)).toHaveLength(0);
  });
});

// =============================================== 2. episode of care ===============================================

test.describe('ui-tester t29 episode of care @uitester @t29', () => {
  test('episode journey: future blocked, double tap start = 1 write, change start, note linked, start-new, end', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    test.skip((await openEpisodes(api, p.uuid)).length > 0, 'patient already has an open episode');
    const tag = Date.now().toString(36);
    const t1 = `UT29 first ${tag}`;
    const t2 = `UT29 second ${tag} / O'Neil & co`;
    const noteText = `UT29 synthetic note ${tag}`;
    const started = Date.now();
    cleanup.push(async () => {
      for (const e of (await enrollments(api, p.uuid)).filter((x) => x.attributes.some((a) => a.value.includes(tag)))) {
        await api.delete(`${REST}/programenrollment/${e.uuid}?reason=ui-tester`);
      }
      const enc = (await (await api.get(`${REST}/encounter?patient=${p.uuid}&v=custom:(uuid,auditInfo:(dateCreated),obs:(value))&limit=20&order=desc`)).json()).results ?? [];
      for (const e of enc) {
        if (new Date(e.auditInfo?.dateCreated ?? 0).getTime() >= started - 5000 && JSON.stringify(e.obs ?? []).includes(tag)) {
          await api.delete(`${REST}/encounter/${e.uuid}?reason=ui-tester`);
        }
      }
    });
    await openSummary(page, app, p.uuid);
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    const sheet = page.getByRole('dialog', { name: 'Episode of care' });
    const start = sheet.getByLabel('Start date');
    await expect(start).toHaveValue(today());
    await axe(page, 'episode sheet start');
    await start.fill(daysFromNow(2));
    await expect(sheet.getByText('The start date cannot be in the future.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Start episode' })).toBeDisabled();
    await start.fill(today());
    await sheet.getByLabel('Name (optional)').fill(t1);
    await sheet.getByRole('button', { name: 'Start episode' }).dblclick();
    await expect(page.getByText('Episode of care started.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Start episode').toEqual(['POST /ws/rest/v1/programenrollment']);
    expect(await openEpisodes(api, p.uuid)).toHaveLength(1);

    // change start date (yesterday): one write
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    await expect(sheet.getByText(t1)).toBeVisible();
    await axe(page, 'episode sheet open episode');
    await sheet.getByLabel('Start date').fill(daysFromNow(-1));
    await app.tap(sheet.getByRole('button', { name: 'Save date' }));
    await expect(page.getByText('Start date saved.', { exact: true })).toBeVisible();
    expect(ids(app.writes.slice(1))).toEqual(['POST /ws/rest/v1/programenrollment/:id']);
    expect((await openEpisodes(api, p.uuid))[0].dateEnrolled.slice(0, 10)).toBe(daysFromNow(-1));
    await page.keyboard.press('Escape');

    // a note saved while the episode is open is linked to it (H2) and shows under "In this episode" and on Notes
    await app.goto(`/patient/${p.uuid}/notes/new`);
    const quick = page.getByRole('radio', { name: 'Quick note' });
    if (await quick.count()) {
      await quick.click();
    }
    await page.getByLabel('Note', { exact: true }).fill(noteText);
    await app.tap(page.getByRole('button', { name: 'Save note' }));
    await expect(page.getByText('Note saved.')).toBeVisible();
    await expect.poll(() => app.writesTo(/agenticmrs\/episodeencounter$/).length, { message: 'note linked to the open episode' }).toBe(1);
    const epUuid = (await openEpisodes(api, p.uuid))[0].uuid;
    const links = (await (await api.get(`${REST}/agenticmrs/episodeencounter?episode=${epUuid}`)).json()).results ?? [];
    expect(links.length, 'H2 link row for the new note').toBeGreaterThan(0);
    const groups = page.getByRole('list', { name: 'Notes by episode of care' });
    await expect(groups).toBeVisible();
    const first = groups.locator('button[aria-expanded]').first();
    await expect(first).toContainText(t1);
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await expect(groups.getByText(noteText).first()).toBeVisible();
    await axe(page, 'notes by episode');

    await openSummary(page, app, p.uuid);
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    await expect(sheet.getByRole('heading', { name: /^In this episode \([1-9]\d*\)$/ })).toBeVisible();

    // start a new one: a date before the open one's start is refused; today = end current + start new (2 writes, 1 tap)
    const before = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Start a new episode' }));
    await sheet.getByLabel('Start date').fill(daysFromNow(-3));
    await expect(sheet.getByText(/Choose a date on or after/)).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'End current and start' })).toBeDisabled();
    await sheet.getByLabel('Start date').fill(today());
    await sheet.getByLabel('Name (optional)').fill(t2);
    await sheet.getByRole('button', { name: 'End current and start' }).dblclick();
    await expect(page.getByText('Episode of care started.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes.slice(before)), 'end current + start new on one (double) tap').toEqual(['POST /ws/rest/v1/programenrollment/:id', 'POST /ws/rest/v1/programenrollment']);
    const open = await openEpisodes(api, p.uuid);
    expect(open).toHaveLength(1);
    note('episode-title-stored', JSON.stringify(open[0].attributes.map((a) => a.value)));
    // TASK-0031 H12 / BUG-0022 cause 2: the server (legacyui XSSFilter) stores & < > as entities by design; quotes as typed.
    const storedT2 = t2.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    expect.soft(open[0].attributes.some((a) => a.value === storedT2), 'title stored as the server encodes it (H12)').toBe(true);
    const badge = await page.getByText(/^Episode: UT29 second/).first().innerText();
    note('episode-badge-special-chars', badge);
    expect.soft(badge, 'episode title with / \' & shown as typed (decoded once, not double escaped)').toContain(t2);
    expect.soft(badge).not.toMatch(/&amp;|&#x2F;|&#39;/);

    // end: before start refused, today ends it (1 write)
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    await app.tap(sheet.getByRole('button', { name: 'End episode' }));
    await sheet.getByLabel('End date').fill(daysFromNow(-5));
    await expect(sheet.getByText('The end date is before the start date.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'End episode' })).toBeDisabled();
    await sheet.getByLabel('End date').fill(today());
    const b2 = app.writes.length;
    await sheet.getByRole('button', { name: 'End episode' }).dblclick();
    await expect(page.getByText(/^Episode: UT29 second/)).toHaveCount(0);
    await page.waitForTimeout(800);
    expect(ids(app.writes.slice(b2))).toEqual(['POST /ws/rest/v1/programenrollment/:id']);
    expect(await openEpisodes(api, p.uuid)).toHaveLength(0);
  });

  test('one-open-episode guard (BUG-0017): server 400, stale sheet writes nothing, two open (legacy) both shown with End', async ({ app, page, api, cleanup }, info) => {
    test.skip(info.project.name !== ONCE, 'writes: once');
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    test.skip((await openEpisodes(api, p.uuid)).length > 0, 'patient already has an open episode');
    const tag = `UT29g${Date.now().toString(36)}`;
    cleanup.push(async () => {
      for (const e of (await enrollments(api, p.uuid)).filter((x) => x.program.uuid === EPISODE_PROGRAM && (x.attributes.some((a) => a.value.includes(tag)) || (!x.dateCompleted && x.attributes.length === 0)))) {
        await api.delete(`${REST}/programenrollment/${e.uuid}?reason=ui-tester`);
      }
    });
    const enrol = (title: string, date = today(), dateCompleted?: string) =>
      api.post(`${REST}/programenrollment`, { data: { patient: p.uuid, program: EPISODE_PROGRAM, dateEnrolled: date, ...(dateCompleted ? { dateCompleted } : {}), attributes: [{ attributeType: TITLE_AT, value: title }] } });

    // (a) stale sheet: the phone opened the sheet with no episode; another user starts one; the phone taps Start
    await openSummary(page, app, p.uuid);
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    const sheet = page.getByRole('dialog', { name: 'Episode of care' });
    await expect(sheet.getByRole('button', { name: 'Start episode' })).toBeVisible();
    expect((await enrol(`${tag} other user`)).status()).toBe(201);
    // the server itself refuses a second open episode (TASK-0031 H1, BUG-0017 server half)
    const second = await enrol(`${tag} rest second`);
    const secondBody = await second.text();
    note('server-second-open', `${second.status()} ${secondBody.slice(0, 160)}`);
    expect(second.status(), 'server refuses a second open episode').toBe(400);
    expect(secondBody).toContain('agenticmrsepisodes.error.openEnrollmentExists');
    await page.waitForTimeout(1000);
    await sheet.getByLabel('Name (optional)').fill(`${tag} this phone`);
    const startBtn = sheet.getByRole('button', { name: /^(Start episode|End current and start)$/ });
    note('stale-button', (await startBtn.textContent()) ?? '');
    const w0 = app.writes.length;
    await app.tap(startBtn);
    await expect(page.getByText(/already has an open episode of care \(started on another device\)/).first()).toBeVisible();
    await page.waitForTimeout(1000);
    const afterStale = await openEpisodes(api, p.uuid);
    note('stale-open-count', String(afterStale.length));
    note('stale-writes', JSON.stringify(ids(app.writes.slice(w0))));
    await page.screenshot({ path: `artifacts/ut29/episode-stale-${info.project.name}.png` });
    expect(afterStale.length, 'stale sheet: still one open episode').toBe(1);
    expect(ids(app.writes.slice(w0)), 'stale sheet: nothing written (phone re-reads first)').toEqual([]);
    await page.keyboard.press('Escape');

    // (b) two open episodes (legacy / data made before the server rule).
    // BUG-0026: re-opening a closed episode by an edit while another is open is refused too (400).
    for (const e of afterStale) {
      await api.delete(`${REST}/programenrollment/${e.uuid}?reason=ui-tester`);
    }
    const ra = await enrol(`${tag} A`, daysFromNow(-3), daysFromNow(-2));
    expect(ra.status()).toBe(201);
    const aUuid = (await ra.json()).uuid as string;
    expect((await enrol(`${tag} B`)).status()).toBe(201);
    const reopen = await api.post(`${REST}/programenrollment/${aUuid}`, { data: { dateCompleted: null } });
    const reopenBody = await reopen.text();
    note('server-reopen', `${reopen.status()} ${reopenBody.slice(0, 160)}`);
    expect(reopen.status(), 'BUG-0026: re-open A while B is open is refused').toBe(400);
    expect(reopenBody).toContain('agenticmrsepisodes.error.openEnrollmentExists');
    expect(await openEpisodes(api, p.uuid), 'A stays completed after the 400').toHaveLength(1);
    // Seed legacy state: switch the rule off for the seeding write only (GP set to "," = no listed programs; since
    // BUG-0027 an empty/null value is also "no rule"), then always restore the original value.
    const gpUrl = `${REST}/systemsetting/${SINGLE_OPEN_GP}`;
    const gpOrig = ((await (await api.get(`${gpUrl}?v=full`)).json()).value ?? null) as string | null;
    expect(gpOrig, 'rule GP has a value before seeding').toBeTruthy();
    const restoreGp = async () => {
      const now = (await (await api.get(`${gpUrl}?v=full`)).json()).value ?? null;
      if (now !== gpOrig) {
        expect((await api.post(gpUrl, { data: { value: gpOrig } })).status(), 'restore rule GP').toBe(200);
      }
    };
    cleanup.push(restoreGp); // backstop if anything below throws before the finally
    try {
      expect((await api.post(gpUrl, { data: { value: ',' } })).status(), 'seed: rule off').toBe(200);
      const reopenSeed = await api.post(`${REST}/programenrollment/${aUuid}`, { data: { dateCompleted: null } });
      expect(reopenSeed.status(), 'seed: re-open A with the rule off').toBe(200);
    } finally {
      await restoreGp();
    }
    expect((await (await api.get(`${gpUrl}?v=full`)).json()).value, 'rule GP restored').toBe(gpOrig);
    expect(await openEpisodes(api, p.uuid)).toHaveLength(2);
    await openSummary(page, app, p.uuid);
    const badges = await page.getByText(new RegExp(`^Episode: ${tag} [AB] · since`)).count();
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(800);
    const shownA = await sheet.getByText(`${tag} A`, { exact: true }).count();
    const shownB = await sheet.getByText(`${tag} B`, { exact: true }).count();
    note('two-open', `badges=${badges} sheetA=${shownA} sheetB=${shownB}`);
    await page.screenshot({ path: `artifacts/ut29/episode-two-open-${info.project.name}.png` });
    expect(badges, 'one header badge per open episode').toBe(2);
    expect(shownA > 0 && shownB > 0, 'both open episodes visible in the sheet').toBe(true);
    await expect(sheet.getByText(/^Also open \(1\)$/)).toBeVisible();
    await expect(sheet.getByText(/2 episodes are open\. Only one should be/)).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Start a new episode' }), 'no new start while 2 are open').toHaveCount(0);
    await axe(page, 'episode sheet two open');
    // End the "also open" one with its own button: one write, only that one ends
    // each open episode has its own "End <name>" button
    await expect(sheet.getByRole('button', { name: new RegExp(`^End ${tag} [AB]$`) })).toHaveCount(2);
    const which = `${tag} A`;
    const endOther = sheet.getByRole('button', { name: `End ${which}`, exact: true });
    const w1 = app.writes.length;
    await app.tap(endOther);
    const confirmEnd = sheet.getByRole('button', { name: /^End episode$/ });
    await page.waitForTimeout(600);
    note('end-other-step', `writes after first tap=${app.writes.length - w1} confirm=${await confirmEnd.isVisible().catch(() => false)} text=${(await sheet.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
    await expect(confirmEnd, 'End <name> asks for an end date + confirm first').toBeVisible();
    expect(app.writes.length - w1, 'no write before the confirm').toBe(0);
    await expect(sheet.getByText(`End "${which}"?`)).toBeVisible();
    await app.tap(confirmEnd);
    await expect.poll(async () => (await openEpisodes(api, p.uuid)).length, { message: 'one episode left open' }).toBe(1);
    note('end-other-writes', JSON.stringify(ids(app.writes.slice(w1))));
    expect(ids(app.writes.slice(w1))).toEqual(['POST /ws/rest/v1/programenrollment/:id']);
    const left = await openEpisodes(api, p.uuid);
    expect(left[0].attributes.some((a) => a.value === which), `the ended one (${which}) is not the one left open`).toBe(false);
  });

  test('episode states: 400 overlap words, 500 not saved, 403, offline; load error + Try again', async ({ app, page, api, context }, info) => {
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    test.skip((await openEpisodes(api, p.uuid)).length > 0, 'patient has an open episode');
    let status = 400;
    await page.route('**/ws/rest/v1/programenrollment', (r) => (r.request().method() === 'POST' ? r.fulfill({ status, json: { error: { message: '[null]' } } }) : r.fallback()));
    await openSummary(page, app, p.uuid);
    await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    const sheet = page.getByRole('dialog', { name: 'Episode of care' });
    await app.tap(sheet.getByRole('button', { name: 'Start episode' }));
    await expect(sheet.getByText(/they overlap another episode/)).toBeVisible();
    // server guard body (TASK-0031 H1 / BUG-0017): globalErrors code -> "already has an open episode" words
    let body: unknown = { error: { message: '[null]' } };
    await page.unroute('**/ws/rest/v1/programenrollment');
    await page.route('**/ws/rest/v1/programenrollment', (r) => (r.request().method() === 'POST' ? r.fulfill({ status, json: body }) : r.fallback()));
    body = { error: { message: 'Invalid Submission', code: 'webservices.rest.error.invalid.submission', globalErrors: [{ code: 'agenticmrsepisodes.error.openEnrollmentExists', message: 'This patient already has an open Episode of care. End or complete it before starting a new one.' }], fieldErrors: {} } };
    const startAgain = sheet.getByRole('button', { name: /^(Start episode|End current and start)$/ });
    await app.tap(startAgain);
    await expect(sheet.getByText(/already has an open episode of care/i).first()).toBeVisible();
    body = { error: { message: '[null]' } };
    if (!(await sheet.getByRole('button', { name: 'Start episode' }).isVisible().catch(() => false))) {
      await page.keyboard.press('Escape');
      await app.tap(page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */);
    }
    status = 500;
    await app.tap(sheet.getByRole('button', { name: 'Start episode' }));
    await expect(sheet.getByText('Not saved. The server did not respond. Try again.')).toBeVisible();
    await expect(sheet.getByText(/CRITICAL/)).toHaveCount(0);
    status = 403;
    await app.tap(sheet.getByRole('button', { name: 'Start episode' }));
    await expect(sheet.getByText("You don't have access to change this. Ask your clinic admin.")).toBeVisible();
    await axe(page, 'episode sheet error');
    await context.setOffline(true);
    await expect(sheet.getByText('Offline. Connect to save.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Start episode' })).toBeDisabled();
    await context.setOffline(false);
    expect(await openEpisodes(api, p.uuid)).toHaveLength(0);

    // load error
    await page.unroute('**/ws/rest/v1/programenrollment');
    let fail = true;
    await page.route('**/ws/rest/v1/programenrollment?**', (r) => (fail ? r.fulfill({ status: 500, json: { error: { message: 'x' } } }) : r.fallback()));
    await openSummary(page, app, p.uuid);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `artifacts/ut29/enrollments-500-${info.project.name}.png`, fullPage: true });
    const card = page.getByRole('region', { name: /^Care plan/ });
    await expect(card.getByText("Care plans didn't load. Try again.")).toBeVisible();
    const epBtn = page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */;
    if (await epBtn.count()) {
      await app.tap(epBtn);
      await expect(sheet.getByText("Episodes didn't load. Try again.")).toBeVisible();
      fail = false;
      await app.tap(sheet.getByRole('button', { name: /Try again/ }));
      await expect(sheet.getByRole('button', { name: 'Start episode' })).toBeVisible();
    } else {
      note('episode-button-on-load-error', 'hidden');
    }
  });
});

// =============================================== 3. care plan ===============================================

test.describe('ui-tester t29 care plan @uitester @t29', () => {
  test('care plan: 5 goals max, double tap = 1 write, duplicate active type, mark completed (double tap)', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const tag = `UT29cp${Date.now().toString(36)}`;
    cleanup.push(async () => {
      for (const e of (await enrollments(api, p.uuid)).filter((x) => x.attributes.some((a) => a.value.includes(tag)))) {
        await api.delete(`${REST}/programenrollment/${e.uuid}?reason=ui-tester`);
      }
    });
    const activeOnc = async () => (await enrollments(api, p.uuid)).filter((e) => e.program.uuid === ONCOLOGY && !e.dateCompleted);
    test.skip((await activeOnc()).length > 0, 'patient already has an active oncology plan');
    await openSummary(page, app, p.uuid);
    const card = page.getByRole('region', { name: /^Care plan/ });
    await axe(page, 'summary with care plan card');
    await app.tap(card.getByRole('button', { name: 'Add care plan' }));
    const sheet = page.getByRole('dialog', { name: 'Add care plan' });
    await expect(sheet.getByRole('button', { name: 'Save care plan' })).toBeDisabled();
    await app.tap(sheet.getByRole('radio', { name: 'Oncology care plan' }));
    await expect(sheet.getByLabel('Start date')).toHaveValue(today());
    await sheet.getByLabel('Start date').fill(daysFromNow(1));
    await expect(sheet.getByText('The start date cannot be in the future.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Save care plan' })).toBeDisabled();
    await sheet.getByLabel('Start date').fill(today());
    await sheet.getByLabel('Plan (what and why)').fill(`${tag} adjuvant, synthetic`);
    for (let n = 1; n <= 5; n++) {
      await sheet.getByLabel(`Goal ${n}`).fill(`${tag} goal ${n}`);
      if (n < 5) {
        await app.tap(sheet.getByRole('button', { name: 'Add another goal' }));
      }
    }
    await expect(sheet.getByRole('button', { name: 'Add another goal' })).toHaveCount(0);
    await axe(page, 'add care plan sheet filled');
    await sheet.getByRole('button', { name: 'Save care plan' }).dblclick();
    await expect(page.getByText('Care plan saved.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Save care plan').toEqual(['POST /ws/rest/v1/programenrollment']);
    const plan = (await activeOnc())[0];
    expect(plan.attributes.filter((a) => !a.voided && a.value.includes('goal'))).toHaveLength(5);
    await expect(card.getByText(`${tag} adjuvant, synthetic`)).toBeVisible();

    // second active oncology plan (BUG-0018): the type is marked "Already active since", choosing it shows the message
    // and Save stays off; nothing written
    const w2 = app.writes.length;
    await app.tap(card.getByRole('button', { name: 'Add care plan' }));
    const oncRadio = sheet.getByRole('radio', { name: /Oncology care plan/ });
    await expect(sheet.getByText(/^Already active since /).first()).toBeVisible();
    await app.tap(oncRadio);
    await expect(sheet.getByText('This patient already has an active plan of this type. Mark it completed first, or choose another type.')).toBeVisible();
    const planBox = sheet.getByLabel('Plan (what and why)');
    if (await planBox.isVisible().catch(() => false)) {
      await planBox.fill(`${tag} duplicate`);
    }
    await expect(sheet.getByRole('button', { name: 'Save care plan' })).toBeDisabled();
    await axe(page, 'add care plan: type already active');
    await page.keyboard.press('Escape');
    expect(ids(app.writes.slice(w2)), 'no write for a duplicate active type').toEqual([]);
    expect(await activeOnc()).toHaveLength(1);

    // stale sheet: sheet opened, then another user completes nothing but the list on this phone is old -> re-check before POST.
    // Seed: complete our plan over REST, open the sheet (Oncology free), then another user adds an Oncology plan.
    await api.post(`${REST}/programenrollment/${plan.uuid}`, { data: { dateCompleted: today() } });
    await openSummary(page, app, p.uuid);
    await app.tap(card.getByRole('button', { name: 'Add care plan' }));
    await app.tap(sheet.getByRole('radio', { name: /Oncology care plan/ }));
    await sheet.getByLabel('Plan (what and why)').fill(`${tag} stale phone`);
    const other = await api.post(`${REST}/programenrollment`, { data: { patient: p.uuid, program: ONCOLOGY, dateEnrolled: today(), attributes: [] } });
    expect(other.status()).toBe(201);
    cleanup.push(async () => {
      await api.delete(`${REST}/programenrollment/${(await other.json()).uuid}?reason=ui-tester`);
    });
    const w3 = app.writes.length;
    await app.tap(sheet.getByRole('button', { name: 'Save care plan' }));
    await expect(sheet.getByText('This patient already has an active plan of this type. Mark it completed first, or choose another type.')).toBeVisible();
    note('care-plan-stale-writes', JSON.stringify(ids(app.writes.slice(w3))));
    expect(ids(app.writes.slice(w3)), 'stale sheet: nothing written').toEqual([]);
    expect(await activeOnc()).toHaveLength(1);
    await page.keyboard.press('Escape');

    // mark completed (BUG-0019): the card button opens a confirm (no write); a double tap on the confirm = 1 write
    await openSummary(page, app, p.uuid);
    const b = app.writes.length;
    await app.tap(card.getByRole('button', { name: /^Mark (Oncology care plan).* completed$/ }).first());
    const confirm = page.getByRole('dialog', { name: 'Mark completed' });
    await expect(confirm).toBeVisible();
    await page.waitForTimeout(500);
    expect(ids(app.writes.slice(b)), 'card tap alone writes nothing').toEqual([]);
    const d = new Date();
    note('mark-completed-confirm', (await confirm.innerText()).replace(/\s+/g, ' ').slice(0, 200));
    await expect(confirm.getByText(new RegExp(`^Mark Oncology care plan completed today, .*${d.getDate()}.*${d.getFullYear()}\\?$`))).toBeVisible();
    await expect(confirm.getByText('It cannot be re-opened on the phone.', { exact: false })).toBeVisible();
    await axe(page, 'mark completed confirm');
    await confirm.getByRole('button', { name: 'Mark completed' }).dblclick();
    await expect(page.getByText('Care plan marked completed.', { exact: true }).first()).toBeVisible();
    await page.waitForTimeout(1000);
    note('mark-completed-writes', JSON.stringify(ids(app.writes.slice(b))));
    expect(ids(app.writes.slice(b)), 'double tap on confirm Mark completed = 1 write').toEqual(['POST /ws/rest/v1/programenrollment/:id']);
    await expect(card.getByText(/^Completed /).first()).toBeVisible();
    expect(await activeOnc()).toHaveLength(0);
  });

  test('care team: proxy (anyone in the record), specialist, PCP replace keeps one active PCP', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const [p, other] = await patientsFor(api, info.project.name, 2);
    test.skip(!p || !other, 'needs two seeded visits today');
    const started = Date.now();
    cleanup.push(async () => {
      const rels = (await (await api.get(`${REST}/relationship?person=${p.uuid}&v=full`)).json()).results ?? [];
      for (const r of rels) {
        if ([PCP_TYPE, PROXY_TYPE, SPECIALIST_TYPE].includes(r.relationshipType.uuid) && new Date(r.auditInfo?.dateCreated ?? 0).getTime() >= started - 5000) {
          await api.delete(`${REST}/relationship/${r.uuid}`);
        }
        // a pre-existing PCP or proxy that the test ended (replace = end the old one): reopen it
        if ([PCP_TYPE, PROXY_TYPE].includes(r.relationshipType.uuid) && new Date(r.auditInfo?.dateCreated ?? 0).getTime() < started - 5000 && r.endDate && new Date(r.auditInfo?.dateChanged ?? 0).getTime() >= started - 5000) {
          await api.post(`${REST}/relationship/${r.uuid}`, { data: { endDate: null } });
        }
      }
    });
    const provs = ((await (await api.get(`${REST}/provider?v=custom:(uuid,retired,person:(uuid,display))&limit=50`)).json()).results ?? []).filter(
      (x: { retired: boolean; person?: { display?: string } }) => !x.retired && (x.person?.display ?? '').split(' ')[0].length > 2,
    );
    test.skip(provs.length < 2, 'needs two providers');
    await openSummary(page, app, p.uuid);
    const card = page.getByRole('region', { name: /^Care plan/ });

    // proxy = another (synthetic) patient
    await app.tap(page.locator('#amrs-careteam').getByRole('button', { name: 'Set health care proxy' }) /* TASK-0036 #9: Care team section */);
    const proxy = page.getByRole('dialog', { name: 'Set health care proxy' });
    await proxy.getByLabel('Search by name').fill(other.name.split(' ')[0]);
    await app.tap(proxy.getByRole('button', { name: new RegExp(`^Choose ${other.name}`) }).first());
    await axe(page, 'proxy sheet with a choice');
    await proxy.getByRole('button', { name: 'Save' }).dblclick();
    await expect(page.getByText('Saved.', { exact: true }).first()).toBeVisible();
    await page.waitForTimeout(800);
    // one new proxy; if the patient already had one, the app ends it first (one active proxy), never twice
    expect(ids(app.writes).filter((w) => w === 'POST /ws/rest/v1/relationship'), 'double tap on Save (proxy)').toEqual(['POST /ws/rest/v1/relationship']);
    expect(ids(app.writes).filter((w) => w !== 'POST /ws/rest/v1/relationship'), 'proxy: only an end of the previous one').toEqual(
      ids(app.writes).filter((w) => w === 'POST /ws/rest/v1/relationship/:id').slice(0, 1),
    );
    await expect(page.locator('#amrs-careteam').getByRole('group', { name: 'Health care proxy' }) /* TASK-0036 #9: Care team section */).toContainText(other.name);

    // specialist
    const spec = provs[0].person.display as string;
    await app.tap(page.locator('#amrs-careteam').getByRole('button', { name: 'Add specialist' }) /* TASK-0036 #9: Care team section */);
    const sp = page.getByRole('dialog', { name: 'Add specialist' });
    await sp.getByLabel('Search by name').fill(spec.split(' ')[0]);
    await app.tap(sp.getByRole('button', { name: new RegExp(`^Choose ${spec}`) }).first());
    await app.tap(sp.getByRole('button', { name: 'Save' }));
    await expect(page.locator('#amrs-careteam').getByRole('group', { name: 'Specialists and clinicians seen' }) /* TASK-0036 #9: Care team section */).toContainText(spec);

    // PCP twice -> exactly one active PCP relationship
    for (const pr of [provs[0], provs[1]]) {
      const nm = pr.person.display as string;
      await app.tap(page.locator('#amrs-careteam').getByRole('button', { name: 'Change primary care provider' }) /* TASK-0036 #9: Care team section */);
      const role = page.getByRole('dialog', { name: 'Primary care provider' });
      await role.getByLabel('Search by name').fill(nm.split(' ')[0]);
      await app.tap(role.getByRole('button', { name: new RegExp(`^Choose ${nm}`) }).first());
      await app.tap(role.getByRole('button', { name: 'Save' }));
      await expect(role).toHaveCount(0);
      await expect(page.locator('#amrs-careteam').getByRole('group', { name: 'Primary care provider' }) /* TASK-0036 #9: Care team section */).toContainText(nm);
    }
    const rels = (await (await api.get(`${REST}/relationship?person=${p.uuid}&v=custom:(uuid,endDate,relationshipType:(uuid))`)).json()).results ?? [];
    const activePcp = rels.filter((r: { endDate: string | null; relationshipType: { uuid: string } }) => r.relationshipType.uuid === PCP_TYPE && !r.endDate);
    expect(activePcp, 'one active PCP after a change').toHaveLength(1);
  });
});

// =============================================== 4. AI summary ===============================================

test.describe('ui-tester t29 AI summary @uitester @t29', () => {
  test('nothing sent before the tap; max 4 lines; escaped; labelled; no write; not stored', async ({ app, page, api }, info) => {
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    const long = 'Synthetic sentence about the chart that keeps going for a while. '.repeat(6);
    const calls = await mockGateway(page, {
      source: 'llm',
      provider: 'mock',
      model: 'ut29',
      draft: true,
      sections: { subjective: `<img src=x onerror="window.__xss=1">${long}`, objective: long, assessment: 'Line three.', plan: 'Line four.', reasoning: 'Line five must not show.' },
      suggestedDiagnoses: [],
      dropped: [],
    });
    const external: Array<string> = [];
    page.on('request', (r) => {
      if (!r.url().startsWith('http://localhost') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) {
        external.push(r.url());
      }
    });
    await openSummary(page, app, p.uuid);
    const card = page.getByRole('region', { name: /^Care plan/ });
    await expect(card.getByText('AI summary · check before use').first()).toBeVisible();
    await page.waitForTimeout(1500);
    expect(calls, 'no AI call before the tap').toHaveLength(0);
    await app.tap(card.getByRole('button', { name: 'Summarise with AI' }));
    const lines = card.getByRole('list', { name: 'AI summary · check before use' }).getByRole('listitem');
    await expect(lines).toHaveCount(4);
    await expect(card.getByText('Line five must not show.')).toHaveCount(0);
    for (const l of await lines.allInnerTexts()) {
      expect(l.length).toBeLessThanOrEqual(161);
    }
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    const from = await card.getByText(/^From mock.*not saved to the chart\.$/).innerText();
    note('ai-from-line', from);
    expect.soft(from, 'engine name shown as sent (no HTML entities)').toBe('From mock/ut29 · not saved to the chart.');
    expect(calls.filter((u) => !/\/v1\/chart-assist$/.test(u))).toEqual([]);
    expect(external, 'no request leaves the server origin').toEqual([]);
    expect(app.writes.filter((w) => !/agenticmrs-ai/.test(w.url))).toHaveLength(0);
    await axe(page, 'AI summary shown');
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    expect(stored.includes('Line three.')).toBe(false);
    // rendered height: 4 lines of max ~160 chars; screenshot for the record
    await card.getByRole('list', { name: 'AI summary · check before use' }).screenshot({ path: `artifacts/ut29/ai-lines-${info.project.name}.png` });
    await page.reload();
    await app.settle();
    await expect(page.getByRole('region', { name: /^Care plan/ }).getByText('Line three.')).toHaveCount(0);
  });

  test('AI states: off, engine unavailable, 500 failed, offline', async ({ app, page, api, context }, info) => {
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    let body: unknown = { source: 'off', draft: true, sections: {} };
    let status = 200;
    await page.route('**/agenticmrs-ai/**', (r) => (/chart-assist$/.test(r.request().url()) ? r.fulfill({ status, json: body }) : r.abort()));
    await openSummary(page, app, p.uuid);
    const card = page.getByRole('region', { name: /^Care plan/ });
    await app.tap(card.getByRole('button', { name: 'Summarise with AI' }));
    await expect(card.getByText('AI is turned off on this server.')).toBeVisible();
    body = { source: 'fallback', draft: true, sections: {} };
    await app.tap(card.getByRole('button', { name: 'Summarise with AI' }));
    await expect(card.getByText('The AI engine is not available right now. Try again in a minute.')).toBeVisible();
    status = 500;
    body = { error: 'x' };
    await app.tap(card.getByRole('button', { name: 'Summarise with AI' }));
    await expect(card.getByText(/The AI summary didn't work this time/)).toBeVisible();
    await context.setOffline(true);
    await expect(card.getByText('Offline. Connect to summarise.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Summarise with AI' })).toBeDisabled();
    await context.setOffline(false);
    expect(app.writes.filter((w) => !/agenticmrs-ai/.test(w.url))).toHaveLength(0);
  });
});

// =============================================== 5. family ===============================================

test.describe('ui-tester t29 family @uitester @t29', () => {
  test('family: self not offered, double tap Link = 1 write, reciprocal tag, counts, Keep link = no write, unlink', async ({ app, page, api, cleanup }, info) => {
    test.skip(!WRITE_PROJECTS.has(info.project.name), 'writes: 360 light/dark + 390 light');
    const [p, a, b] = await patientsFor(api, info.project.name, 3);
    test.skip(!p || !a || !b, 'needs three seeded visits today');
    cleanup.push(async () => {
      const rels = (await (await api.get(`${REST}/relationship?person=${p.uuid}&v=custom:(uuid,personA:(uuid),personB:(uuid))`)).json()).results ?? [];
      for (const r of rels.filter((x: { personA: { uuid: string }; personB: { uuid: string } }) => [a.uuid, b.uuid].some((u) => [x.personA.uuid, x.personB.uuid].includes(u)))) {
        await api.delete(`${REST}/relationship/${r.uuid}`);
      }
    });
    await openSummary(page, app, p.uuid);
    const family = page.getByRole('region', { name: /^Family/ });
    await app.tap(family.getByRole('button', { name: 'Link family member' }));
    const sheet = page.getByRole('dialog', { name: 'Link family member' });
    const find = sheet.getByLabel('Find the family member (name or ID)');
    // self is not offered
    await find.fill(p.name);
    await expect(sheet.getByText('No other patient matches. Check the spelling or the ID.').or(sheet.getByRole('list', { name: 'Matches' }))).toBeVisible();
    await expect(sheet.getByRole('button', { name: `Choose ${p.name}` })).toHaveCount(0);
    // link a as Sibling with a double tap
    await find.fill(a.name);
    await app.tap(sheet.getByRole('button', { name: `Choose ${a.name}` }).first());
    await axe(page, 'link sheet relation choice');
    await expect(sheet.getByRole('button', { name: 'Link', exact: true })).toBeDisabled();
    await app.tap(sheet.getByRole('radio', { name: 'Sibling', exact: true }));
    await sheet.getByRole('button', { name: 'Link', exact: true }).dblclick();
    await expect(page.getByText(`${a.name} linked as sibling.`)).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes), 'double tap on Link').toEqual(['POST /ws/rest/v1/relationship']);
    // b as Spouse
    await app.tap(family.getByRole('button', { name: 'Link family member' }));
    await find.fill(a.name);
    await page.waitForTimeout(1200);
    await expect(sheet.getByRole('button', { name: `Choose ${a.name}` }), 'already-linked person not offered again').toHaveCount(0);
    await find.fill(b.name);
    await app.tap(sheet.getByRole('button', { name: `Choose ${b.name}` }).first());
    await app.tap(sheet.getByRole('radio', { name: 'Spouse', exact: true }));
    await app.tap(sheet.getByRole('button', { name: 'Link', exact: true }));
    await expect(page.getByText(`${b.name} linked as spouse.`)).toBeVisible();
    await expect(family.getByRole('button', { name: `Open chart of ${a.name}, Sibling` })).toBeVisible();
    await expect(family.getByRole('button', { name: `Open chart of ${b.name}, Spouse` })).toBeVisible();
    const tags = family.locator('[aria-label="Family by relation"]');
    await expect(tags).toBeVisible();
    note('family-tags', (await tags.innerText()).replace(/\s+/g, ' '));
    note('family-tags-role', String(await tags.evaluate((e) => `${e.tagName} role=${e.getAttribute('role')}`)));
    await axe(page, 'family section with members');

    // keep link = no write
    const w = app.writes.length;
    await app.tap(family.getByRole('button', { name: `Unlink ${b.name}` }));
    const dlg = page.getByRole('dialog', { name: `Unlink ${b.name}?` });
    await axe(page, 'unlink confirm');
    await app.tap(dlg.getByRole('button', { name: 'Keep link' }));
    expect(app.writes.length).toBe(w);

    // reciprocal on a's chart: Sibling
    await app.tap(family.getByRole('button', { name: `Open chart of ${a.name}, Sibling` }));
    await expect(page).toHaveURL(new RegExp(`/patient/${a.uuid}/summary$`));
    const theirs = page.getByRole('region', { name: /^Family/ });
    await expect(theirs.getByRole('button', { name: `Open chart of ${p.name}, Sibling` })).toBeVisible();
    await app.tap(theirs.getByRole('button', { name: `Unlink ${p.name}` }));
    await page.getByRole('dialog', { name: `Unlink ${p.name}?` }).getByRole('button', { name: 'Unlink' }).dblclick();
    await expect(page.getByText('Link removed.', { exact: true })).toBeVisible();
    await page.waitForTimeout(800);
    expect(ids(app.writes.slice(w)), 'double tap on Unlink').toEqual(['DELETE /ws/rest/v1/relationship/:id']);
  });
});

// =============================================== 6. personas, axe, 200 % text, errors ===============================================

test.describe('ui-tester t29 personas / a11y / text size @uitester @t29', () => {
  for (const value of [0, 1] as const) {
    test(`persona buttons = ${value}: t29 actions ${value ? 'shown' : 'hidden'}`, async ({ app, page, api }, info) => {
      const [p] = await patientsFor(api, info.project.name);
      test.skip(!p, 'no seeded visit today');
      await t29Buttons(page, value);
      await mockGateway(page, { source: 'off', sections: {} });
      await openSummary(page, app, p.uuid);
      const card = page.getByRole('region', { name: /^Care plan/ });
      const family = page.getByRole('region', { name: /^Family/ });
      const n = value ? 1 : 0;
      const hasOpen = (await openEpisodes(api, p.uuid)).length > 0;
      const checks: Array<[string, () => Promise<number>]> = [
        ['carePlan.add', () => card.getByRole('button', { name: 'Add care plan' }).count()],
        ['carePlan.aiSummary', () => card.getByRole('button', { name: 'Summarise with AI' }).count()],
        ['proxy.edit', () => page.locator('#amrs-careteam').getByRole('button', { name: 'Set health care proxy' }) /* TASK-0036 #9: Care team section */.count()],
        ['pcp.edit', () => page.locator('#amrs-careteam').getByRole('button', { name: 'Change primary care provider' }) /* TASK-0036 #9: Care team section */.count()],
        ['careTeam.add', () => page.locator('#amrs-careteam').getByRole('button', { name: 'Add specialist' }) /* TASK-0036 #9: Care team section */.count()],
        ['family.link', () => family.getByRole('button', { name: 'Link family member' }).count()],
      ];
      if (!hasOpen) {
        checks.push(['episode.start', () => page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */.count()]);
      }
      const got: Record<string, number> = {};
      for (const [id, f] of checks) {
        got[id] = Math.min(await f(), 1);
      }
      await app.tap(page.getByRole('button', { name: `Photo and details of ${p.name}` }));
      const sheet = page.getByRole('dialog', { name: 'Photo and details' });
      await expect(sheet).toBeVisible();
      got['patient.photo'] = Math.min(await sheet.getByRole('button', { name: /^(Take (new )?photo|Upload photo)$/ }).count(), 1);
      got['pcp.edit (sheet)'] = Math.min(await sheet.getByRole('button', { name: 'Change primary care provider' }).count(), 1);
      note(`buttons-${value}`, JSON.stringify(got));
      if (!value && got['pcp.edit']) {
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        await page.locator('#amrs-careteam').getByRole('button', { name: 'Change primary care provider' }) /* TASK-0036 #9: Care team section */.click();
        await page.waitForTimeout(800);
        note('persona0-pcp-tap-opens-sheet', String(await page.getByRole('dialog', { name: 'Primary care provider' }).count()));
      }
      expect(got).toEqual(Object.fromEntries(Object.keys(got).map((k) => [k, n])));
      expect(app.writes).toHaveLength(0);
    });
  }

  test('200 % text: summary, care plan, family and t29 sheets have no sideways scroll; axe on summary', async ({ app, page, api }, info) => {
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    await mockGateway(page, { source: 'off', sections: {} });
    await openSummary(page, app, p.uuid);
    await axe(page, 'summary (t29 sections)');
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await page.waitForTimeout(400);
    const overflow = async (what: string) => {
      const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
      expect.soft(r.sw, `${what}: page scrolls sideways at 200 % text`).toBeLessThanOrEqual(r.w + 1);
    };
    await overflow('summary');
    await page.screenshot({ path: `artifacts/ut29/text200-summary-${info.project.name}.png`, fullPage: true });
    const sheets: Array<[string, () => Promise<void>, string]> = [
      ['identity', () => page.getByRole('button', { name: `Photo and details of ${p.name}` }).click(), 'Photo and details'],
      ['care plan add', () => page.getByRole('button', { name: 'Add care plan' }).click(), 'Add care plan'],
      ['family link', () => page.getByRole('region', { name: /^Family/ }).getByRole('button', { name: 'Link family member' }).click(), 'Link family member'],
      ['episode', () => page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */.click(), 'Episode of care'],
    ];
    for (const [what, open, title] of sheets) {
      await open();
      const dlg = page.getByRole('dialog', { name: title });
      await expect(dlg).toBeVisible();
      await page.waitForTimeout(400);
      await overflow(what);
      const clipped = await dlg.evaluate((el) => {
        const out: Array<string> = [];
        el.querySelectorAll('button, label, h2, p').forEach((n) => {
          const e = n as HTMLElement;
          if (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX !== 'visible') {
            out.push(`${e.tagName} "${e.innerText.slice(0, 30)}"`);
          }
        });
        return out;
      });
      expect.soft(clipped, `${what}: clipped text at 200 %`).toEqual([]);
      await page.screenshot({ path: `artifacts/ut29/text200-${what.replace(/ /g, '-')}-${info.project.name}.png` });
      await page.keyboard.press('Escape');
      await expect(dlg).toHaveCount(0);
    }
    expect(app.writes).toHaveLength(0);
  });

  test('care plan card groups: load errors show Try again, the rest of the summary stays', async ({ app, page, api }, info) => {
    const [p] = await patientsFor(api, info.project.name);
    test.skip(!p, 'no seeded visit today');
    await mockGateway(page, { source: 'off', sections: {} });
    await page.route('**/ws/rest/v1/relationship?**', (r) => r.fulfill({ status: 500, json: { error: { message: 'x' } } }));
    await page.route('**/appointments/search', (r) => r.fulfill({ status: 500, json: { error: { message: 'x' } } }));
    await page.route('**/ws/rest/v1/order?**', (r) => r.fulfill({ status: 500, json: { error: { message: 'x' } } }));
    await openSummary(page, app, p.uuid);
    await page.waitForTimeout(1500);
    const card = page.getByRole('region', { name: /^Care plan/ });
    // TASK-0036 #9: relationships (proxy, PCP, specialists) moved to the Care team section
    const retry = (await card.getByRole('button', { name: /Try again/ }).count()) + (await page.locator('#amrs-careteam').getByRole('button', { name: /Try again/ }).count());
    note('careplan-retry-buttons', String(retry));
    await page.screenshot({ path: `artifacts/ut29/careplan-errors-${info.project.name}.png`, fullPage: true });
    expect(retry).toBeGreaterThanOrEqual(3);
    await expect(page.getByRole('region', { name: /^Family/ }).getByRole('button', { name: /Try again/ })).toBeVisible();
    await expect(page.getByText(/CRITICAL/)).toHaveCount(0);
    await axe(page, 'summary with group errors');
  });
});
