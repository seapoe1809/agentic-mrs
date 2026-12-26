/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useMemo, useRef } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { ending } from '../resources/list-currency';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { buildDiscontinuePayload, discontinueOrderOnce } from '../resources/orders.resource';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { type OrderItem, type OrderKindConfig, orderKind } from '../resources/chart-lists.resource';
import { fingerprint, isSaveConflict, saveOnce } from '../utils/client-uuid';
import { useShowButton } from '../shell/buttons';
import { useOrderBlocker } from './order-blocker';
import {
  type Cosigner,
  type PendingStop,
  type RawPendingOrder,
  fetchPendingOrder,
  patientPendingUrl,
  pendingStopsByOrder,
  stopRequestBasket,
  submitPendingOrder,
  usePendingList,
  usePendingOrderWritten,
  useStopRequestSupport,
} from '../resources/pending-order.resource';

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
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const stopIds = useKeyedClientUuids(patientUuid);
  const outcome = useSaveOutcomeCopy();
  const providerUuid = session?.currentProvider?.uuid;
  const locationUuid = session?.sessionLocation?.uuid;
  return useCallback(
    (orderUuid: string, reason: string, savedText: string) =>
      atSpot({ item: `stop:${orderUuid}`, what: t('leftStop', 'Stop an order'), record: `/patient/${encodeURIComponent(patientUuid)}/orders`, typed: reason }, async (spot) => {
      const res = await ending(orderUuid, discontinueOrderOnce(
        { patientUuid, visitUuid: visitUuid!, providerUuid: providerUuid!, locationUuid, cfg: config.orders },
        orderUuid,
        reason,
        { encounterUuid: stopIds.get(orderUuid, 'enc'), orderUuid: stopIds.get(orderUuid, 'order'), renew: () => stopIds.renew(orderUuid) },
      ));
      revalidate(patientUuid, ALLERGIES_STAY); // in the background (BUG-0415)
      outcome.on(spot).announce(res?.outcome ?? 'saved', false, savedText);
    }),
    [atSpot, t, patientUuid, visitUuid, providerUuid, locationUuid, config.orders, stopIds, revalidate, outcome],
  );
}

/**
 * TASK-0079 (cycle 8b): Request stop, for a persona that sends orders for cosign (the nurse). ONE POST /pendingorder with
 * one DISCONTINUE line (TASK-0078 contract), only from the sheet's Send for cosign tap. Nothing stops until a doctor
 * cosigns. The pending order's uuid is a client uuid per order (ADR 0014), the same on every retry of this request; an
 * unknown outcome is read back by that uuid before anything is sent again. No GET /order first: the server copies the
 * orderable from the order at cosign time and refuses concept / drug on a stop line.
 */
export function useRequestStop(patientUuid: string, visitUuid: string | undefined, kinds?: OrderKindConfig) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const written = usePendingOrderWritten();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const ids = useKeyedClientUuids(patientUuid);
  const firstTry = useRef(new Map<string, string>());
  const outcome = useSaveOutcomeCopy();
  const providerUuid = session?.currentProvider?.uuid;
  const locationUuid = session?.sessionLocation?.uuid;
  const path = config?.criticalAck?.path;
  // drug orders are stopped as drugorder; test and "Other" orders (TestOrder subtype in this distro) as testorder
  const drugType = kinds ? kinds.drugOrderTypeUuid : config?.orders?.drugOrderTypeUuid;
  return useCallback(
    (o: OrderItem, reason: string, cosigner: Pick<Cosigner, 'uuid' | 'name'>) =>
      atSpot({ item: `stop:${o.uuid}`, what: t('leftRequestStop', 'Stop request: {{name}}', { name: o.name, interpolation: { escapeValue: false } }), record: '/tasks', typed: reason }, async (spot) => {
      const uuid = ids.get(o.uuid, 'stopRequest');
      const type = orderKind(o, { drugOrderTypeUuid: drugType }) === 'meds' ? 'drugorder' : 'testorder';
      const basket = stopRequestBasket(
        buildDiscontinuePayload(
          { patientUuid, visitUuid: visitUuid!, providerUuid: providerUuid!, locationUuid, cfg: config.orders },
          { uuid: o.uuid, type, conceptUuid: '' },
          reason,
        ),
      );
      const body = { cosigner: cosigner.uuid, patient: patientUuid, basket };
      // a retry that finds the first try saved, after the reason or the cosigner was changed: say only the first is there
      const fp = fingerprint(body);
      const first = firstTry.current.get(uuid);
      const edited = first !== undefined && first !== fp;
      if (first === undefined) {
        firstTry.current.set(uuid, fp);
      }
      const renew = () => {
        firstTry.current.delete(uuid);
        ids.renew(o.uuid);
      };
      let result: Awaited<ReturnType<typeof saveOnce>>;
      try {
        result = await saveOnce({
          uuid,
          post: () => submitPendingOrder(path, { uuid, ...body }),
          verify: (u) => fetchPendingOrder(path, u),
          sameRecord: (r) => (r as { patient?: { uuid?: string } } | undefined)?.patient?.uuid === patientUuid,
        });
      } catch (e) {
        if (isSaveConflict(e)) {
          renew();
        }
        throw e;
      }
      renew();
      // BUG-0415: the server's answer goes into the cached lists at once (the row reads "Stop requested"), nothing waits
      const rep = (result.response ?? result.record) as RawPendingOrder | undefined;
      written({ ...rep, uuid }, { mine: true });
      const named = { name: cosigner.name, interpolation: { escapeValue: false } };
      outcome.on(spot).announce(result.outcome, edited, t('stopRequestSent', 'Stop request sent to {{name}}. The order stays active until they cosign.', named), {
        firstTryText: t('stopRequestSentFirstTry', 'Stop request sent to {{name}}. It reached the server the first time. The order stays active until they cosign.', named),
      });
    }),
    [atSpot, patientUuid, visitUuid, providerUuid, locationUuid, config.orders, path, ids, written, outcome, t, drugType],
  );
}

/** TASK-0079: what chart Orders needs for Request stop (absent = the feature is off for this user or server). */
export interface RequestStopFeature {
  /** Active orders a PENDING stop request already asks to stop (from this patient's pending orders). */
  pending: Record<string, PendingStop>;
  /** The pending-order module path and the visit (the cosigner box pre-fills the doctor on this visit). */
  path?: string;
  visitUuid?: string;
  /** Why it cannot be sent now (no visit, no provider record); shown in the sheet. */
  blocked?: string;
  /** The Send for cosign tap. Rejects with the server error (the sheet says what happened). */
  onSend: (o: OrderItem, reason: string, cosigner: Cosigner) => Promise<void>;
  /** The server says the order is no longer active (400 stopNotActive): reload the orders. */
  onStale?: () => void;
}

/**
 * TASK-0079: Request stop is on for this user and server when all hold: the `order.requestStop` switch (nurse), a cosign
 * persona (policy), Send for cosign available (privilege + the pending-order module answering), and the episodes module
 * is >= 1.9.0 (version check; asked only for such a user). The patient's pending orders read is the same SWR key as the
 * chart's "Awaiting cosign" section (one request).
 */
export function useRequestStopFeature(patientUuid: string, visitUuid: string | null | undefined): RequestStopFeature | undefined {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const path = config?.criticalAck?.path;
  const wanted = show('order.requestStop');
  const support = useStopRequestSupport(wanted);
  const on = wanted && support === 'available';
  const list = usePendingList(on && patientUuid ? patientPendingUrl(path, patientUuid) : null);
  const send = useRequestStop(patientUuid, visitUuid ?? undefined);
  const noVisitOrProvider = useOrderBlocker(visitUuid, session?.currentProvider?.uuid);
  // the visit read has not answered yet: the basket needs the visit, so Send waits for it
  const blocked = visitUuid === undefined ? t('stopRequestCheckingVisit', 'Checking the visit… Try again in a moment.') : noVisitOrProvider;
  const pending = useMemo(() => pendingStopsByOrder(list.data), [list.data]);
  return useMemo(
    () =>
      on
        ? {
            pending,
            path,
            visitUuid: visitUuid ?? undefined,
            blocked,
            onSend: send,
            onStale: () => void revalidate(patientUuid, ALLERGIES_STAY),
          }
        : undefined,
    [on, pending, path, visitUuid, blocked, send, revalidate, patientUuid],
  );
}
