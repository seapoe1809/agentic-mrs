/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0057 setup smoke after the least-privilege roles apply. Per persona (personas.json, roles as on the server now):
 *   - signs in and the phone app shows its home (h1: Today / Laboratory / Dispensing / the no-access screen)
 *   - non-admin: GET /user/{other}, POST /provider/{p}/attribute -> refused (pharmacist: Get Users = known stock exception)
 *   - GET /provider/{other}/attribute: recorded only (Get Providers, kept for chart reads, is enough to read the npub)
 *   - admin + clinicadmin + sysadmin: unchanged (GET /user/{other} 200)
 *   - lab tech: can it POST /order (Edit Orders trade-off)? Recorded; an order created by the probe is voided at once.
 * 2026-12-17 corrective roles (CSV v2) + TASK-0058 omod:
 *   - lab tech lands on the Lab worklist (Organizational: Lab Technician)
 *   - privileges given back from Privilege Level: High: queue / appointments / beds / attachments reads = 200 for the
 *     roles that got them (EXPECT_200), session holds the write privileges (EXPECT_PRIV)
 *   - POST /agenticmrs/me/userproperty: unauthenticated 401, nurse own defaultLocation 200 (restored), key "foo" 400
 *   - POST /agenticmrs/me/npub: nurse, valid npub of another key 400 (>= 1.9.9), her own 200 and unchanged, bad 400
 * Rows -> artifacts/setup-roles/results.jsonl. Run once: --project phone-390x844-light. Synthea data only.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { request as pwRequest } from '@playwright/test';
import { ARTIFACTS, PERSONAS, REST, expect, requirePersonas, test, type APIRequestContext } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

// Reads that Privilege Level: High held and the v2 CSV gives back: must be 200 for these personas.
const EXPECT_200: Record<string, Array<string>> = {
  physician: ['GET queue-entry', 'GET queueroom', 'GET appointmentService/all', 'POST appointments/search', 'GET bed', 'GET admissionLocation', 'GET attachment'],
  nurse: ['GET queue-entry', 'GET queueroom', 'GET appointmentService/all', 'POST appointments/search', 'GET bed', 'GET admissionLocation', 'GET attachment'],
  frontdesk: ['GET queue-entry', 'GET queueroom', 'GET appointmentService/all', 'POST appointments/search'],
  therapist: ['GET queue-entry', 'GET appointmentService/all', 'POST appointments/search', 'GET attachment'],
  labtech: ['GET queue-entry', 'GET appointmentService/all', 'POST appointments/search', 'GET attachment'],
};
// Write privileges given back (not probed with a write): must be in the persona's session.
const EXPECT_PRIV: Record<string, Array<string>> = {
  physician: ['Manage Queue Entries', 'Assign Beds', 'Create Attachments'],
  nurse: ['Manage Queue Entries', 'Assign Beds', 'Create Attachments'],
  frontdesk: ['Manage Queue Entries', 'Manage Appointments'],
  therapist: ['Create Attachments'],
  labtech: ['Edit Encounters', 'Edit Orders', 'Create Attachments'],
};

// NIP-19 npub (bech32, BIP-173) of 32 random bytes: a well-formed key that belongs to nobody.
const B32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values: Array<number>): number {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= G[i];
  }
  return chk;
}
function randomNpub(): string {
  const bytes = crypto.randomBytes(32);
  const words: Array<number> = [];
  let acc = 0;
  let bits = 0;
  for (const by of bytes) {
    acc = (acc << 8) | by;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) words.push((acc << (5 - bits)) & 31);
  const hrp = 'npub';
  const expand = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const mod = polymod([...expand, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
  return hrp + '1' + [...words, ...checksum].map((w) => B32[w]).join('');
}

const OUT = path.join(ARTIFACTS, 'setup-roles');
const ADMINS = new Set(['admin', 'clinicadmin', 'sysadmin']);
const NOSTR_TYPE = 'a9e1c021-0000-4000-8000-000000000001';
const FALLBACK_PATIENT = '04719978-b3c0-4520-ace1-7976fb167e42';

function record(row: Record<string, unknown>) {
  fs.mkdirSync(OUT, { recursive: true });
  const r = { at: new Date().toISOString(), ...row };
  console.log(`ROLES ${JSON.stringify(r)}`);
  fs.appendFileSync(path.join(OUT, 'results.jsonl'), JSON.stringify(r) + '\n');
}

const refused = (s: number) => s === 401 || s === 403;

async function json(api: APIRequestContext, url: string) {
  const r = await api.get(url);
  return r.ok() ? r.json() : null;
}

for (const key of ['admin', ...PERSONAS.filter((p) => !p.key.startsWith('clinician')).map((p) => p.key)]) {
  test.describe(`setup-roles ${key} @setup-roles`, () => {
    test.use({ persona: key });

    test(`${key}: home + REST privilege checks`, async ({ app, page, api, context }, info) => {
      test.skip(info.project.name !== 'phone-390x844-light', 'runs once (390x844 light)');
      if (key !== 'admin') requirePersonas();
      const row: Record<string, unknown> = { persona: key };

      // who am I (session as the persona)
      const sess = await (await context.request.get(`${REST}/session?v=custom:(user:(uuid,roles:(display),privileges:(display)),currentProvider:(uuid))`)).json();
      const myUser = sess.user?.uuid as string;
      const myProvider = sess.currentProvider?.uuid as string | undefined;
      row.roles = (sess.user?.roles ?? []).map((r: any) => r.display);
      row.privilegeCount = (sess.user?.privileges ?? []).length;

      // home
      await app.goto('/today');
      const h1 = page.getByRole('heading', { level: 1 }).first();
      await expect(h1).toBeVisible({ timeout: 30_000 });
      row.home = (await h1.innerText()).trim();
      row.url = page.url().replace(/^https?:\/\/[^/]+/, '');
      fs.mkdirSync(OUT, { recursive: true });
      await page.screenshot({ path: path.join(OUT, `home-${key}.png`) });
      expect(row.home, 'a home screen').toMatch(/^(Today|Laboratory|Lab|Dispensing|You don't have access to this app)/);
      if (key === 'noaccess') expect(row.home).toBe("You don't have access to this app");
      if (key === 'pharmacist') expect(row.home).toBe('Dispensing');
      if (key === 'labtech') expect.soft(row.url as string, 'lab tech lands on the Lab worklist').toMatch(/\/lab(\?|$|\/)/);
      if (!['noaccess', 'pharmacist'].includes(key)) expect(row.home, 'non-limited personas land on Today or Lab').not.toBe("You don't have access to this app");

      // "other" user + provider (admin lookups only)
      const users = await json(api, `${REST}/user?q=${key === 'admin' ? 'persona-physician' : 'admin'}&v=custom:(uuid,username)`);
      const otherUser = (users?.results ?? []).find((u: any) => u.uuid !== myUser)?.uuid as string;
      const provs = await json(api, `${REST}/provider?q=Clinician&v=custom:(uuid)&limit=5`);
      const otherProvider = (provs?.results ?? []).map((p: any) => p.uuid).find((u: string) => u !== myProvider) as string;
      expect(otherUser && otherProvider, 'test data: other user + provider').toBeTruthy();

      const gU = await context.request.get(`${REST}/user/${otherUser}?v=full`);
      const gPA = await context.request.get(`${REST}/provider/${otherProvider}/attribute`);
      const target = myProvider ?? otherProvider;
      const pPA = await context.request.post(`${REST}/provider/${target}/attribute`, {
        data: { attributeType: NOSTR_TYPE, value: 'npub1setuprolessmoketestonlynotarealkey' },
      });
      row.getOtherUser = gU.status();
      row.getOtherProviderAttr = gPA.status();
      row.postProviderAttr = pPA.status();
      row.postProviderAttrTarget = myProvider ? 'own provider' : 'other provider';
      if (pPA.ok()) {
        // never leave the probe value behind
        const a = await pPA.json().catch(() => null);
        if (a?.uuid) await api.delete(`${REST}/provider/${target}/attribute/${a.uuid}?purge=true`).catch(() => undefined);
      }

      if (ADMINS.has(key)) {
        expect.soft(gU.status(), 'admin chain unchanged: GET /user/{other}').toBe(200);
      } else {
        // pharmacist: upstream stock-module roles keep Get Users (SEC-0401, not in TASK-0057 scope, parked for security)
        if (key === 'pharmacist') row.knownException = 'stock-module Get Users (SEC-0401)';
        else expect.soft(refused(gU.status()), `GET /user/{other} refused (got ${gU.status()})`).toBe(true);
        expect.soft(refused(pPA.status()), `POST /provider/{p}/attribute refused (got ${pPA.status()})`).toBe(true);
        // recorded, see TASK-0057 Progress: Get Providers alone may allow reading the (public) npub attribute
        row.getOtherProviderAttrRefused = refused(gPA.status());
      }

      // Edit Orders trade-off: can the lab tech place a NEW order?
      if (key === 'labtech') {
        const [p] = await patientsWithActiveVisit(api);
        const rep = 'v=custom:(uuid,concept:(uuid),encounter:(uuid),orderer:(uuid),careSetting:(uuid))&limit=1';
        let patient = p?.uuid ?? FALLBACK_PATIENT;
        let tpl = (await json(api, `${REST}/order?patient=${patient}&t=testorder&${rep}`))?.results?.[0];
        if (!tpl) {
          patient = FALLBACK_PATIENT;
          tpl = (await json(api, `${REST}/order?patient=${patient}&t=testorder&${rep}`))?.results?.[0];
        }
        expect(tpl, 'a test order to copy').toBeTruthy();
        const po = await context.request.post(`${REST}/order`, {
          data: {
            type: 'testorder',
            action: 'NEW',
            patient,
            encounter: tpl.encounter.uuid,
            concept: tpl.concept.uuid,
            orderer: tpl.orderer.uuid,
            careSetting: tpl.careSetting.uuid,
            urgency: 'ROUTINE',
          },
        });
        const body = await po.text();
        row.labtechPostOrder = po.status();
        row.labtechPostOrderPrivilegeError = /Privileges required|not authorized|APIAuthentication/i.test(body);
        row.labtechPostOrderMsg = body.replace(/\\n.*/s, '').slice(0, 240);
        if (po.ok()) {
          const o = JSON.parse(body);
          const del = await api.delete(`${REST}/order/${o.uuid}`);
          row.labtechProbeOrderVoided = del.status();
        }
      }

      // Recorded only (no assert): reads behind privileges that Privilege Level: High held but no TASK-0057 role grants
      // (humanizer note in TASK-0057 Progress). Read-only probes; the ui-tester decides from the journeys.
      const today = new Date().toISOString().slice(0, 10);
      const probes: Record<string, number> = {};
      probes['GET queue-entry'] = (await context.request.get(`${REST}/queue-entry?limit=1`)).status();
      probes['GET appointmentService/all'] = (await context.request.get(`${REST}/appointmentService/all/default`)).status();
      probes['POST appointments/search'] = (await context.request.post(`${REST}/appointments/search`, { data: { startDate: `${today}T00:00:00.000Z` } })).status();
      probes['GET bed'] = (await context.request.get(`${REST}/bed?limit=1`)).status();
      probes['GET attachment'] = (await context.request.get(`${REST}/attachment?patient=${FALLBACK_PATIENT}&limit=1`)).status();
      probes['GET medicationdispense'] = (await context.request.get(`${REST}/medicationdispense?patient=${FALLBACK_PATIENT}&limit=1`)).status();
      probes['GET queueroom'] = (await context.request.get(`${REST}/queueroom?limit=1`)).status();
      probes['GET admissionLocation'] = (await context.request.get(`${REST}/admissionLocation?v=default`)).status();
      row.highOnlyReads = probes;
      for (const k of EXPECT_200[key] ?? []) expect.soft(probes[k], `${key}: ${k} given back (v2)`).toBe(200);
      const privs = new Set<string>((sess.user?.privileges ?? []).map((p: any) => p.display));
      row.v2PrivilegesMissing = (EXPECT_PRIV[key] ?? []).filter((p) => !privs.has(p));
      expect.soft(row.v2PrivilegesMissing, `${key}: v2 write privileges in session`).toEqual([]);

      // TASK-0058 "my own settings" endpoints (episodes omod 1.2.1, deployed 2026-12-17)
      if (key === 'admin') {
        const anon = await pwRequest.newContext();
        const up = await anon.post(`${REST}/agenticmrs/me/userproperty`, { data: { key: 'defaultLocation', value: 'x' } });
        const np = await anon.post(`${REST}/agenticmrs/me/npub`, { data: { npub: randomNpub() } });
        row.anonUserProperty = up.status();
        row.anonNpub = np.status();
        await anon.dispose();
        expect.soft(up.status(), 'unauthenticated POST me/userproperty').toBe(401);
        expect.soft(np.status(), 'unauthenticated POST me/npub').toBe(401);
      }
      if (key === 'nurse') {
        const me = `${REST}/agenticmrs/me`;
        // own user property: read the current value first, set, then put it back
        const own = await (await context.request.get(`${REST}/session?v=custom:(user:(uuid,userProperties))`)).json();
        const before = own.user?.userProperties?.defaultLocation ?? null;
        const LOC = '44c3efb0-2583-4c80-a79e-1f756a03c0a1';
        const set = await context.request.post(`${me}/userproperty`, { data: { key: 'defaultLocation', value: before ?? LOC } });
        row.nurseSetDefaultLocation = set.status();
        row.nurseSetDefaultLocationBody = (await set.text()).slice(0, 200);
        const after = await (await api.get(`${REST}/user/${myUser}?v=custom:(userProperties)`)).json();
        row.nurseDefaultLocationStored = after.userProperties?.defaultLocation === (before ?? LOC);
        if (before === null) {
          row.nurseDefaultLocationRestore = (await context.request.post(`${me}/userproperty`, { data: { key: 'defaultLocation', value: null } })).status();
        }
        const foo = await context.request.post(`${me}/userproperty`, { data: { key: 'foo', value: 'bar' } });
        row.nurseKeyFoo = foo.status();
        expect.soft(set.status(), 'nurse sets own defaultLocation').toBe(200);
        expect.soft(row.nurseDefaultLocationStored, 'defaultLocation stored on the nurse user').toBe(true);
        expect.soft(foo.status(), 'key "foo" refused').toBe(400);
      }

      // own npub (episodes >= 1.9.9, BUG-0525): only the address of the stored key is accepted. An address of another key
      // answers 400 and changes nothing (notStoredKey; noKey when she has no key yet); her own address and the empty
      // repair form answer 200 without a new row. login-nurse has a key (make seed), persona-nurse has none.
      if (key === 'nurse' || key === 'login-nurse') {
        const url = `${REST}/agenticmrs/me/npub`;
        const provider = sess.currentProvider?.uuid as string | undefined;
        expect(provider, `${key} has a provider`).toBeTruthy();
        const attrsOf = async () =>
          ((await (await api.get(`${REST}/provider/${provider}?v=custom:(attributes:(uuid,value,voided,attributeType:(uuid)))`)).json()).attributes ?? [])
            .filter((a: any) => !a.voided && a.attributeType?.uuid === NOSTR_TYPE)
            .map((a: any) => `${a.uuid} ${a.value}`);
        const listed = await attrsOf();
        const hasKey = (await (await context.request.get(`${REST}/agenticmrs/me/messaging-key`)).json()).set === true;
        row.npubHasKey = hasKey;
        const codeOf = (b: any) => b?.error?.globalErrors?.[0]?.code;
        const fresh = randomNpub();
        const foreign = await context.request.post(url, { data: { npub: fresh } });
        row.npubForeign = [foreign.status(), codeOf(await foreign.json().catch(() => null))];
        expect.soft(row.npubForeign, 'an address of another key is refused').toEqual([400, hasKey ? 'agenticmrs.messaging.notStoredKey' : 'agenticmrs.messaging.noKey']);
        if (hasKey) {
          const ownNpub = listed[0]?.split(' ')[1];
          const mine = await context.request.post(url, { data: { npub: ownNpub } });
          const mineBody = await mine.json().catch(() => null);
          const repair = await context.request.post(url, { data: {} });
          const repairBody = await repair.json().catch(() => null);
          row.npubOwn = [mine.status(), mineBody?.listed, mineBody?.npub === ownNpub, repair.status(), repairBody?.listed, repairBody?.npub === ownNpub];
          expect.soft(row.npubOwn, 'her own address, and the empty repair form').toEqual([200, true, true, 200, true, true]);
        } else {
          expect(key, 'login-nurse must have a key (make seed)').not.toBe('login-nurse');
        }
        const bad = await context.request.post(url, { data: { npub: fresh.slice(0, -1) + (fresh.endsWith('q') ? 'p' : 'q') } });
        row.npubBad = bad.status();
        expect.soft(bad.status(), 'bad npub (checksum) refused').toBe(400);
        row.npubListedUnchanged = JSON.stringify(await attrsOf()) === JSON.stringify(listed);
        expect.soft(row.npubListedUnchanged, 'the listed address never changed').toBe(true);
      }

      record(row);
      expect(app.pageErrors, 'no page errors').toEqual([]);
    });
  });
}
