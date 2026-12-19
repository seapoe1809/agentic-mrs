/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * ui-tester VERIFY28 probe: does the patient banner on /cosign/:uuid ever load? (cosign.spec saw "Loading patient" at ~2 s)
 * A nurse-login pending order (REST) on a generated patient; the doctor opens /cosign/:uuid (deep link and in-app from
 * /cosign); the banner text + aria-busy are sampled for 20 s; patient / allergy requests are listed. Read-only for the doctor.
 * Results: results/banner-probe.jsonl. Pending rows: tools/verify28_cleanup.py.
 */
import { LOCATION, REST, test } from '../fixtures';
import { append, newCtx, shot } from './persona-lib';
import { CLINICIAN_ROLE, ORDER_ET, OUTPATIENT, adminApi, go, j, restPatient, sweep, tapNamed } from './writes-lib';

test('@probe cosign banner', async ({ browser }) => {
  test.setTimeout(400_000);
  const api = await adminApi();
  const P = await restPatient(api, { visit: true });
  const prov = async (u: string) => (await j(api, `${REST}/provider?user=${(await j(api, `${REST}/user?username=${u}&v=custom:(uuid)`)).results[0].uuid}&v=custom:(uuid)`)).results[0].uuid;
  const nurseProv = await prov('nurse');
  const docProv = await prov('doctor');
  const N = await newCtx(browser, 'login-nurse', { width: 390, height: 844 }, 'light', false);
  const r = await N.ctx.request.post(`${REST}/agenticmrs/pendingorder`, {
    data: {
      cosigner: docProv,
      note: 'VERIFY28 banner probe (synthetic)',
      basket: { patient: P.uuid, encounterType: ORDER_ET, visit: P.visit, location: LOCATION, encounterProviders: [{ provider: nurseProv, encounterRole: CLINICIAN_ROLE }], obs: [], orders: [{ type: 'testorder', action: 'NEW', patient: P.uuid, careSetting: OUTPATIENT, orderer: nurseProv, concept: '678AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', urgency: 'ROUTINE' }] },
    },
  });
  const po = await r.json();
  append('cosign-created.jsonl', { cfg: 'probe', kind: 'pending', label: 'banner probe', uuid: po.uuid });
  await N.ctx.close();
  const D = await newCtx(browser, 'login-doctor', { width: 390, height: 844 }, 'light', true);
  const reqs: Array<string> = [];
  D.page.on('response', (x) => {
    if (/\/ws\/(rest|fhir2)/.test(x.url()) && /patient|allergy|Patient|AllergyIntolerance|pendingorder/.test(x.url())) reqs.push(`${x.status()} ${x.url().replace(/^.*\/ws\//, '').slice(0, 110)}`);
  });
  const sample = async (label: string) => {
    const out: Array<unknown> = [];
    for (const t of [500, 1500, 3000, 6000, 10000, 20000]) {
      await D.page.waitForTimeout(t - (out.length ? [500, 1500, 3000, 6000, 10000, 20000][out.length - 1] : 0));
      out.push(
        await D.page.evaluate(() => {
          const b = document.querySelector('[class*="patient-banner-compact"]') as HTMLElement | null;
          return { busy: b?.getAttribute('aria-busy') ?? null, label: b?.getAttribute('aria-label') ?? null, text: (b?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 120), main: (document.querySelector('main')?.innerText ?? '').includes('Ivo ') };
        }),
      );
    }
    append('banner-probe.jsonl', { label, samples: out, shot: await shot(D.page, `banner-probe-${label}`) });
  };
  await go(D.page, `/cosign/${po.uuid}`);
  await sample('deep-link');
  await go(D.page, '/cosign');
  await tapNamed(D.page, new RegExp(`^${P.name},`));
  await sample('in-app');
  await go(D.page, `/patient/${P.uuid}/orders`);
  await D.page.waitForTimeout(2000);
  await tapNamed(D.page, /To Test Doctor Login/);
  await sample('from-orders');
  append('banner-probe.jsonl', { requests: reqs, patient: P.name });
  await D.ctx.close();
  await sweep(api, 'banner probe');
  await api.dispose();
});
