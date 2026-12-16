/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Queue screen: call in, done, call next (queue.md, W-10). The test queues its own Synthea patient so it can
// be re-run without consuming the seeded queue.
import { LOCATION, REST, expect, test, type APIRequestContext } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

async function queueOwnPatient(api: APIRequestContext) {
  const qs = (await (await api.get(`${REST}/queue?location=${LOCATION}&v=custom:(uuid,display,retired,allowedStatuses:(uuid,display),allowedPriorities:(uuid,display))`)).json()).results as Array<{
    uuid: string;
    display: string;
    retired?: boolean;
    allowedStatuses: Array<{ uuid: string; display: string }>;
    allowedPriorities: Array<{ uuid: string; display: string }>;
  }>;
  const queue = qs.find((q) => !q.retired && q.allowedStatuses.some((s) => /waiting/i.test(s.display)));
  if (!queue) {
    return null;
  }
  for (const p of await patientsWithActiveVisit(api)) {
    const open = (await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${p.uuid}&v=custom:(uuid)`)).json()).results ?? [];
    if (open.length) {
      continue;
    }
    const r = await api.post(`${REST}/visit-queue-entry`, {
      data: {
        visit: { uuid: p.visitUuid },
        queueEntry: {
          status: { uuid: queue.allowedStatuses.find((s) => /waiting/i.test(s.display))!.uuid },
          priority: { uuid: queue.allowedPriorities[0].uuid },
          queue: { uuid: queue.uuid },
          patient: { uuid: p.uuid },
          startedAt: new Date().toISOString(),
        },
      },
    });
    if (r.ok()) {
      return { patient: p, queue };
    }
  }
  return null;
}

async function endAllFor(api: APIRequestContext, patientUuid: string) {
  const open = (await (await api.get(`${REST}/queue-entry?isEnded=false&patient=${patientUuid}&v=custom:(uuid)`)).json()).results ?? [];
  for (const e of open) {
    await api.post(`${REST}/queue-entry/${e.uuid}`, { data: { endedAt: new Date().toISOString() } });
  }
}

test.describe('queue @queue', () => {
  test('queue chips, With staff + Waiting sections render', async ({ app, page }) => {
    await app.goto('/queue');
    await expect(page.getByRole('heading', { level: 1, name: 'Queue' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Queue' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'With staff' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Waiting' })).toBeVisible();
  });

  test('Call in (1 tap) then Done (1 tap): one transition POST + one end POST', async ({ app, page, api, cleanup }) => {
    const own = await queueOwnPatient(api);
    test.skip(!own, 'no free Synthea visit patient to queue');
    cleanup.push(() => endAllFor(api, own!.patient.uuid));
    await app.goto('/queue');
    await page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: new RegExp(`^${own!.queue.display}`) }).click();
    const call = page.getByRole('button', { name: `Call in ${own!.patient.name}` });
    await expect(call).toBeVisible();
    app.resetTaps();
    await app.tap(call);
    // TASK-0041 #6: Call in opens the patient's chart (config queue.openChartOnCallIn, default true)
    await expect(page).toHaveURL(new RegExp(`/patient/${own!.patient.uuid}/`), { timeout: 20_000 });
    expect(app.writesTo(/\/queue-entry\/transition$/)).toHaveLength(1);
    await app.goto('/queue'); // Back (navigation, not counted as a queue action tap)
    await page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: new RegExp(`^${own!.queue.display}`) }).click();
    const done = page.getByRole('button', { name: `Done with ${own!.patient.name}` });
    await app.tap(done);
    await expect(page.getByText(`${own!.patient.name} is out of the queue.`)).toBeVisible();
    expect(app.writesTo(/\/queue-entry\/[0-9a-f-]{36}$/)).toHaveLength(1);
    expect(app.taps).toBe(2);
  });

  test('Call next: confirm sheet; Cancel writes nothing', async ({ app, page }) => {
    await app.goto('/queue');
    const next = page.getByRole('button', { name: 'Call next' });
    test.skip(!(await next.count()), 'nobody waiting in the first queue');
    await next.click();
    const sheet = page.getByRole('dialog').filter({ hasText: /^.*Call .*\?/ });
    await expect(sheet.getByText('Next in the queue order (priority, then longest wait).', { exact: false })).toBeVisible();
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    expect(app.writes).toHaveLength(0);
  });

  test('transition refused (403) shows the access message', async ({ app, page, api, cleanup }) => {
    const own = await queueOwnPatient(api);
    test.skip(!own, 'no free Synthea visit patient to queue');
    cleanup.push(() => endAllFor(api, own!.patient.uuid));
    await page.route('**/queue-entry/transition', (r) => r.fulfill({ status: 403, body: '{}' }));
    await app.goto('/queue');
    await page.getByRole('group', { name: 'Queue' }).getByRole('button', { name: new RegExp(`^${own!.queue.display}`) }).click();
    await page.getByRole('button', { name: `Call in ${own!.patient.name}` }).click();
    await expect(page.getByText(/You don't have access to change the queue/)).toBeVisible();
  });
});
