/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { discontinueOrderOnce } from '../resources/orders.resource';
import { useRevalidatePatient } from '../resources/revalidate';

/**
 * BUG-0260: the ONE stop flow for an active order (Summary medicines, Medicines, Orders). The confirm sheet's Stop tap
 * calls it: one DISCONTINUE encounter (TASK-0022) whose encounter + order uuids stay the same on every retry of this
 * stop (TASK-0052), then the patient's lists reload (BUG-0001) and the toast says what happened (copy guide §3.1: a
 * retry whose first try had reached the server says so). Who may stop which row is the caller's switch + order_types
 * check; this hook never decides that.
 */
export function useStopOrder(patientUuid: string, visitUuid: string | undefined) {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const revalidate = useRevalidatePatient();
  const stopIds = useKeyedClientUuids(patientUuid);
  const outcome = useSaveOutcomeCopy();
  const providerUuid = session?.currentProvider?.uuid;
  const locationUuid = session?.sessionLocation?.uuid;
  return useCallback(
    async (orderUuid: string, reason: string, savedText: string) => {
      const res = await discontinueOrderOnce(
        { patientUuid, visitUuid: visitUuid!, providerUuid: providerUuid!, locationUuid, cfg: config.orders },
        orderUuid,
        reason,
        { encounterUuid: stopIds.get(orderUuid, 'enc'), orderUuid: stopIds.get(orderUuid, 'order'), renew: () => stopIds.renew(orderUuid) },
      );
      await revalidate(patientUuid);
      outcome.announce(res?.outcome ?? 'saved', false, savedText);
    },
    [patientUuid, visitUuid, providerUuid, locationUuid, config.orders, stopIds, revalidate, outcome],
  );
}
