/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useTranslation } from '../utils/i18n';
import { showToast } from '../kit/overlays.component';
import { type AppointmentRow, checkInAppointment, useRefreshAppointments } from '../resources/appointments.resource';

// TASK-0056 part 2: its own module, so the Today screen (in the app's first chunk) does not carry the appointments
// screen and booking sheet; the Today section's code loads with the screen's first render (today.component).

/** Check in (status change), with a toast and a refresh. Errors are returned for the screen to show. */
export function useCheckIn() {
  const { t } = useTranslation();
  const refresh = useRefreshAppointments();
  return async (a: AppointmentRow) => {
    await checkInAppointment(a.uuid);
    await refresh();
    showToast(t('checkedInToast', '{{name}} checked in.', { name: a.patient.name }));
  };
}
