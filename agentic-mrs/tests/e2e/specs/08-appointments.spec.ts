/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Appointments: book + check-in (appointments.md, W-09).
import { REST, expect, test } from '../fixtures';
import { appointmentsToday, cancelAppointment, patientsWithActiveVisit } from '../data';

test.describe('appointments @appointments', () => {
  test('patient Appointments screen lists upcoming; Book: nothing written until "Book"; exactly one POST /appointment', async ({ app, page, api, cleanup }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    await app.goto(`/patient/${p.uuid}/appointments`);
    await expect(page.getByRole('heading', { level: 1, name: 'Appointments' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Upcoming' })).toBeVisible();
    await app.tap(page.getByRole('button', { name: 'Book appointment' }));
    const sheet = page.getByRole('dialog').filter({ hasText: 'Book appointment' });
    await expect(sheet).toBeVisible();
    const services = sheet.getByRole('radiogroup', { name: 'Service' });
    await expect(services).toBeVisible();
    if (!(await services.getByRole('radio', { checked: true }).count())) {
      await app.tap(services.getByRole('radio').first());
    }
    await app.tap(sheet.getByRole('button', { name: 'Tomorrow' }));
    await sheet.getByLabel('Time').fill('10:30');
    await expect(sheet.getByText(/10:30, \d+ min, at /)).toBeVisible();
    expect(app.writesTo(/\/appointment$/)).toHaveLength(0);
    await app.tap(sheet.getByRole('button', { name: 'Book' }));
    await expect(page.getByText('Appointment booked.')).toBeVisible();
    expect(app.writesTo(/\/ws\/rest\/v1\/appointment$/)).toHaveLength(1);
    const booked = (await (await api.post(`${REST}/appointments/search`, { data: { patientUuid: p.uuid, startDate: new Date().toISOString() } })).json()) as Array<{ uuid: string; status: string; startDateTime: number }>;
    const mine = booked.filter((a) => a.status === 'Scheduled').sort((a, b) => b.startDateTime - a.startDateTime)[0];
    if (mine) {
      cleanup.push(() => cancelAppointment(api, mine.uuid));
    }
  });

  test('time in the past is refused before writing', async ({ app, page, api }) => {
    const [p] = await patientsWithActiveVisit(api);
    test.skip(!p, 'no seeded visit today');
    test.skip(new Date().getHours() < 1, 'too early in the day to pick a past time');
    test.skip(new Date().getHours() >= 17, 'after the last clinic slot (config appointments.lastSlotTime) Today is not offered (TASK-0039 #7)');
    await app.goto(`/patient/${p.uuid}/appointments`);
    await page.getByRole('button', { name: 'Book appointment' }).click();
    const sheet = page.getByRole('dialog').filter({ hasText: 'Book appointment' });
    const services = sheet.getByRole('radiogroup', { name: 'Service' });
    if (!(await services.getByRole('radio', { checked: true }).count())) {
      await services.getByRole('radio').first().click();
    }
    await sheet.getByRole('button', { name: 'Today' }).click();
    await sheet.getByLabel('Time').fill('00:05');
    await expect(sheet.getByText('That time has passed. Pick a later time.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Book' })).toBeDisabled();
  });

  test('Today: check in a scheduled appointment (1 tap) writes one status-change', async ({ app, page, api, cleanup }) => {
    const appts = (await appointmentsToday(api)).filter((a) => a.status === 'Scheduled');
    test.skip(!appts.length, 'no Scheduled appointment left today: re-run make seed-workflow tomorrow or book one');
    await app.goto('/today');
    const btn = page.getByRole('button', { name: /^Check in / }).first();
    await expect(btn).toBeVisible();
    const name = ((await btn.getAttribute('aria-label')) ?? '').replace(/^Check in /, '');
    app.resetTaps();
    await app.tap(btn);
    await expect(page.getByText(`${name} checked in.`)).toBeVisible();
    expect(app.taps).toBe(1);
    expect(app.writesTo(/\/appointments\/[0-9a-f-]{36}\/status-change$/)).toHaveLength(1);
    const a = appts.find((x) => x.name === name);
    if (a) {
      cleanup.push(() => api.post(`${REST}/appointments/${a.appointmentUuid}/status-change`, { data: { toStatus: 'Scheduled', onDate: new Date().toISOString() } }));
    }
  });

  test('check-in offline is disabled; 403 shows the access message', async ({ app, page, context }) => {
    await page.route('**/status-change', (r) => r.fulfill({ status: 403, body: '{}' }));
    await app.goto('/today');
    const btn = page.getByRole('button', { name: /^Check in / }).first();
    test.skip(!(await btn.count()), 'no scheduled appointment to check in');
    await btn.click();
    await expect(page.getByText(/You don't have access to check patients in/)).toBeVisible();
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByRole('button', { name: /^Check in / }).first()).toBeDisabled();
    await context.setOffline(false);
  });
});
