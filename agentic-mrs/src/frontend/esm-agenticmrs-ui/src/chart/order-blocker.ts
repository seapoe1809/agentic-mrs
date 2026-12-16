/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useTranslation } from '../utils/i18n';

// TASK-0056 part 2: its own module, so the patient summary (which only needs this line) does not pull in the Orders
// screen, the lab screen, note attachments and patient instructions.

/** Why an order cannot be signed or stopped right now, or undefined. Shared by Orders, New order, Medicines, Summary. */
export function useOrderBlocker(visitUuid: string | null | undefined, providerUuid: string | undefined) {
  const { t } = useTranslation();
  if (visitUuid === null) {
    return t('ordersNeedVisit', 'Orders are placed in a visit. Start a visit first.');
  }
  if (!providerUuid) {
    return t(
      'ordersNeedProvider',
      'Your account has no provider record, so you cannot sign orders. Ask your clinic admin.',
    );
  }
  return undefined;
}
