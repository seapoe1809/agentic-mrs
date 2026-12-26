/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { ClientUuidError } from '../utils/client-uuid';
import { isNotConfirmed } from '../utils/settle';
import { type SpotInfo, useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { userHasPrivileges } from '../assistant/privileges';
import { Alert, AlertBadge } from './alert.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { showToast } from '../kit/overlays.component';
import { useShowButton } from '../shell/buttons';
import { type AckScopeKey, usePersonaPolicy } from '../shell/persona-policy';
import { newClientUuid } from '../utils/client-uuid';
import { formatClinicalDateTime } from '../utils/format';
import { keyMentions, useRevalidate } from '../resources/revalidate';
import {
  type AckAvailability,
  type AckOrderTypes,
  type OrderAckRecord,
  acknowledgeOrder,
  undoOrderAck,
  useOrderAckAvailability,
  useOrderAcks,
} from '../resources/order-ack.resource';

// TASK-0066 (PERSONAS.md §7): "Acknowledge" on an order row. One tap = one acknowledgement under your name and the time
// (no sheet: it never changes the order, and Undo sits in the toast). Shown only when all of these say yes:
//   the persona switch `order.acknowledge` and its privileges (Get Orders + AgenticMRS: Acknowledge Orders, shell/buttons),
//   a scope the persona file gives (`acknowledge_scope_keys`) that covers this order, and the module answering (not 404).
// Display only: the server checks the privilege and the scope again on every write.
// SEC[P2|AUTHZ|SEC-1380]: the phone sends the scope from the persona file of the cached session's roles (SEC-1330), and the server accepts any scope from any holder of "AgenticMRS: Acknowledge Orders" (SEC-1372), so a nurse login can record a "pharmacist" verification over REST that the Dispense warning then trusts. Hiding the other scopes here is not access control; bind scope to role on the server before production (owner: schema + setup)

export interface OrderAckFeature {
  /** Show anything at all (switch + privilege + a scope + module there). */
  on: boolean;
  availability: AckAvailability;
  keys: Array<AckScopeKey>;
  path?: string;
  types: AckOrderTypes;
  /** Signed-in user uuid (is this acknowledgement mine?). */
  me?: string;
  /**
   * TASK-0080: read "Acknowledged by …" lines on rows outside the user's scopes (doctor, mid-level: no scope at all).
   * Asked for only by the chart Orders screen; Get Orders + the module answering. Absent = same as `on`.
   */
  read?: boolean;
}

/** TASK-0080: who may read one order's acknowledgements (GET ?order= needs Get Orders; every persona holds it). */
const ACK_READ_PRIVILEGES = ['Get Orders'];

/**
 * The order acknowledgement feature for the signed-in user (one probe request per session). Without `read` a doctor's
 * phone asks nothing (Tasks, Laboratory, Dispensing); with `read` (chart Orders, TASK-0080) the same shared probe is sent
 * for any user holding Get Orders, so the ordering clinician can see who acknowledged their orders.
 */
export function useOrderAckFeature(opts?: { read?: boolean }): OrderAckFeature {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const policy = usePersonaPolicy();
  const keys = policy.acknowledgeScopeKeys;
  const allowed = show('order.acknowledge') && keys.length > 0;
  const user = session?.user as Parameters<typeof userHasPrivileges>[0];
  // unknown privileges (no list in the session) = yes, as buttonAllowed: the server decides (403 = hidden, no message)
  const readAllowed = Boolean(opts?.read) && (!Array.isArray(user?.privileges) || userHasPrivileges(user, ACK_READ_PRIVILEGES));
  const path = config?.criticalAck?.path;
  const availability = useOrderAckAvailability(path, allowed || readAllowed, session?.user?.uuid);
  const types = useMemo<AckOrderTypes>(
    () => ({
      drugOrderTypeUuid: config?.orders?.drugOrderTypeUuid,
      testOrderTypeUuid: config?.orders?.testOrderTypeUuid,
      referralOrderTypeUuid: config?.referral?.orderTypeUuid,
    }),
    [config?.orders?.drugOrderTypeUuid, config?.orders?.testOrderTypeUuid, config?.referral?.orderTypeUuid],
  );
  return {
    on: allowed && availability === 'available',
    read: (allowed || readAllowed) && availability === 'available',
    availability,
    keys,
    path,
    types,
    me: session?.user?.uuid,
  };
}

/** "nurse" / "pharmacist" / "lab" / "front desk": who the acknowledgement was for (shown next to the name). */
export function useScopeWord() {
  const { t } = useTranslation();
  return (scope: string) =>
    scope === 'pharmacist'
      ? t('ackScopePharmacist', 'pharmacist')
      : scope === 'lab'
        ? t('ackScopeLab', 'lab')
        : scope === 'clerk'
          ? t('ackScopeClerk', 'front desk')
          : scope === 'nurse'
            ? t('ackScopeNurse', 'nurse')
            : scope;
}

/** "Acknowledged by Asha Rao (nurse) · 10:42 today". */
export function useAckLine() {
  const { t } = useTranslation();
  const scopeWord = useScopeWord();
  return (a: OrderAckRecord, now?: Date) => {
    const when = formatClinicalDateTime(a.at, t, now);
    const role = scopeWord(a.scope);
    const opts = { name: a.byName, role, interpolation: { escapeValue: false } };
    const who = a.byName ? t('ackByNameRole', 'Acknowledged by {{name}} ({{role}})', opts) : t('ackByRole', 'Acknowledged ({{role}})', opts);
    return when ? `${who} · ${when}` : who;
  };
}

type Note = { kind: 'unknown' | 'forbidden' | 'conflict' | 'refused' | 'offline' };

export interface AckAction {
  /** Tap: acknowledge now (one POST with this tap's client uuid). */
  run: () => Promise<void>;
  busy: boolean;
  /** Acknowledged here, this session (the row shows "Acknowledged" until the list reloads). */
  done: boolean;
  /** The module answered 404 to the write: hide the control. */
  gone: boolean;
  /** What went wrong on the last tap (shown under the button). */
  note: Note | null;
}

export interface AckPatient {
  uuid?: string;
  name?: string;
}

/**
 * One order's Acknowledge tap (ADR 0014): the client uuid is minted on the first tap and kept until the outcome is known.
 * An unknown outcome (no answer, 5xx, sign-in ended) keeps it, so the next tap re-POSTs the SAME uuid and the server
 * returns the first row (no second acknowledgement). Saved or conflict = a new uuid for any later tap (after an Undo).
 */
export function useAckAction(args: {
  feature: Pick<OrderAckFeature, 'path'>;
  orderUuid: string;
  scope: AckScopeKey;
  name: string;
  online: boolean;
  /** Whose order, on a list over all patients (BUG-0450: a message after leaving names the patient). */
  patient?: AckPatient;
  /** Called after a save or an undo (e.g. drop the row from a pending list). */
  onChanged?: () => void;
}): AckAction {
  const { feature, orderUuid, scope, name, online, patient, onChanged } = args;
  const atSpot = useSaveSpot();
  const { t } = useTranslation();
  const revalidate = useRevalidate();
  const uuid = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const refresh = useCallback(() => {
    void revalidate((key) => keyMentions(key, '/orderack'));
    onChanged?.();
  }, [revalidate, onChanged]);

  const run = useCallback(async () => {
    if (inFlight.current) {
      return; // a second tap before React re-renders with busy = true
    }
    if (!online) {
      setNote({ kind: 'offline' });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setNote(null);
    uuid.current = uuid.current ?? newClientUuid();
    const info: SpotInfo = {
      item: `ack:${orderUuid}`,
          what: t('acknowledgeNamed', 'Acknowledge {{name}}', { name, interpolation: { escapeValue: false } }),
      patientUuid: patient?.uuid,
      patientName: patient?.name,
      record: patient?.uuid ? `/patient/${encodeURIComponent(patient.uuid)}/orders` : undefined,
    };
    try {
      await atSpot(info, async (spot) => {
      const res = await acknowledgeOrder(feature.path, orderUuid, scope, uuid.current!);
      if (res.kind === 'saved') {
        uuid.current = null;
        setDone(true);
        refresh();
        const ackUuid = res.uuid;
        const undo = async () => {
          try {
            await undoOrderAck(feature.path, ackUuid);
            setDone(false);
            refresh();
            showToast(
              t('orderAckUndone', 'Acknowledgement undone. {{name}} is back on the list.', {
                name,
                interpolation: { escapeValue: false },
              }),
              'info',
            );
          } catch (e) {
            refresh();
            showToast(
              isNotConfirmed(e) ? t('undoNotConfirmed', 'Undo not confirmed. The server did not answer. Check the list, then try again.') : t('orderAckUndoFailed', "Couldn't undo, so the acknowledgement is still saved. Check the connection and try again from the order."),
              'warning',
              6000,
            );
          }
        };
        spot.toast(t('orderAckSaved', 'Acknowledged. Saved with your name and the time.'), 'success', undefined, {
          label: t('undo', 'Undo'),
          ariaLabel: t('undoOrderAck', 'Undo acknowledgement of {{name}}', {
            name,
            interpolation: { escapeValue: false },
          }),
          onAction: () => void undo(),
        });
      } else if (res.kind === 'missing') {
        setGone(true);
      } else {
        if (res.kind === 'conflict') {
          uuid.current = null; // never resend a uuid the server says is someone else's
        }
        setNote({ kind: res.kind });
        if (!spot.here()) {
          throw new ClientUuidError('not-saved', res.kind === 'unknown'); // said by the spot, with the patient's name
        }
      }
      });
    } catch {
      // the user had left: it is on screen for them (left saves)
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [feature.path, orderUuid, scope, name, online, refresh, t, atSpot, patient?.uuid, patient?.name]);

  return { run, busy, done, gone, note };
}

/** The line under the button after a failed tap (copy guide 3.1 / 3.7). */
function AckNote({ note }: { note: Note | null }) {
  const { t } = useTranslation();
  if (!note) {
    return null;
  }
  const text =
    note.kind === 'unknown'
      ? t('orderAckUnknown', 'Not confirmed. The server did not answer. Tap Try again. It is sent once, so it will not be recorded twice.')
      : note.kind === 'forbidden'
        ? t('notForRole', 'Not available for your role.')
        : note.kind === 'conflict'
          ? t(
              'orderAckConflict',
              'Not saved. The server could not confirm this, so it was not sent again. Check the order, then tap Acknowledge to try once more.',
            )
          : note.kind === 'offline'
            ? t('orderAckOffline', 'Offline. Connect to acknowledge.')
            : t('orderAckRefused', "Not acknowledged. This order can't be acknowledged here. It may have been stopped.");
  return <Alert level={note.kind === 'forbidden' || note.kind === 'offline' ? 'warning' : 'critical'} role="alert" title={text} />;
}

export interface OrderAckControlProps {
  patient?: AckPatient;
  feature: OrderAckFeature;
  orderUuid: string;
  /** Spoken name of the order ("Acknowledge Complete blood count"). */
  name: string;
  scope: AckScopeKey;
  online: boolean;
  /**
   * `lines` (chart Orders, Dispense sheet): read who acknowledged this order (GET ?order=) and show "Acknowledged by …";
   * the button shows while nobody has acknowledged it in this scope.
   * `pending` (Laboratory / Dispensing rows, Tasks): the caller knows from the pending list; no read per row.
   */
  mode: 'lines' | 'pending';
  /** mode `pending`: is the order on the scope's pending list (undefined = not known yet: nothing shown). */
  pending?: boolean;
  onChanged?: () => void;
  now?: Date;
}

/** Acknowledge button + "Acknowledged by …" lines for one order row. Renders nothing when the feature is off. */
export function OrderAckControl({ patient, feature, orderUuid, name, scope, online, mode, pending, onChanged, now }: OrderAckControlProps) {
  const { t } = useTranslation();
  const line = useAckLine();
  const acks = useOrderAcks(feature.path, orderUuid, feature.on && mode === 'lines');
  const action = useAckAction({ feature, orderUuid, scope, name, online, patient, onChanged });
  if (!feature.on || action.gone) {
    return null;
  }
  const list = acks.data ?? [];
  // the scope is done when anyone has acknowledged it there (the server's pending rule); my own tap shows at once
  const doneInScope = action.done || list.some((a) => a.scope === scope);
  const canTap = !doneInScope && action.note?.kind !== 'forbidden' && (mode === 'lines' || pending === true);
  const unknown = action.note?.kind === 'unknown';
  const named = { name, interpolation: { escapeValue: false } };
  return (
    <span className={kitStyles.small} style={{ display: 'grid', gap: 6, width: '100%' }} data-testid="order-ack">
      {canTap ? (
        <span>
          <Button
            variant={unknown ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => void action.run()}
            disabled={action.busy}
            aria-label={unknown ? t('tryAgainAckNamed', 'Try again: acknowledge {{name}}', named) : t('acknowledgeOrderNamed', 'Acknowledge {{name}}', named)}
          >
            {action.busy ? t('saving', 'Saving…') : unknown ? t('tryAgain', 'Try again') : t('acknowledge', 'Acknowledge')}
          </Button>
        </span>
      ) : null}
      {mode === 'pending' && action.done ? (
        <span>
          <AlertBadge level="success">{t('acknowledgedWord', 'Acknowledged')}</AlertBadge>
        </span>
      ) : null}
      {list.map((a) => (
        <span key={a.uuid} data-testid="order-ack-line">
          {line(a, now)}
        </span>
      ))}
      <AckNote note={action.note} />
    </span>
  );
}

/**
 * TASK-0080: read-only "Acknowledged by {name} ({role}) · {time}" lines for an order row the user cannot acknowledge
 * (doctor, mid-level, or a scope holder on a row outside their scope). No button, no Undo. One shared GET ?order= per
 * order (SWR key = the URL, so a second render of the same order asks nothing). Nothing while the module is missing, and
 * nothing when the read fails (silent; SWR asks again on the next view). Voided (undone) acknowledgements are dropped by
 * mapOrderAcks.
 */
export function OrderAckLines({ feature, orderUuid, now }: { feature: OrderAckFeature; orderUuid: string; now?: Date }) {
  const line = useAckLine();
  const enabled = feature.read ?? feature.on;
  const acks = useOrderAcks(feature.path, orderUuid, enabled);
  const list = enabled && !acks.error ? (acks.data ?? []) : [];
  if (!list.length) {
    return null;
  }
  return (
    <span className={kitStyles.small} style={{ display: 'grid', gap: 4, marginTop: 4, width: '100%', overflowWrap: 'anywhere' }} data-testid="order-ack-lines">
      {list.map((a) => (
        <span key={a.uuid} data-testid="order-ack-line">
          {line(a, now)}
        </span>
      ))}
    </span>
  );
}

/**
 * PERSONAS.md §7: Dispense warns while a drug order has no pharmacist acknowledgement (= verification). A warning, never
 * a block: the Dispense button stays. A user who acknowledges in the pharmacist scope can verify from here (1 tap).
 */
export function DispenseAckWarning({ feature, orderUuid, name, online, patient }: { feature: OrderAckFeature; orderUuid: string; name: string; online: boolean; patient?: AckPatient }) {
  const { t } = useTranslation();
  const line = useAckLine();
  const acks = useOrderAcks(feature.path, orderUuid, feature.on);
  const canVerify = feature.keys.includes('pharmacist');
  const action = useAckAction({ feature, orderUuid, scope: 'pharmacist', name, online, patient });
  if (!feature.on || action.gone || !acks.data) {
    return null; // not known yet (or the feature is off): no warning rather than a wrong one
  }
  const verified = acks.data.find((a) => a.scope === 'pharmacist');
  if (verified || action.done) {
    return verified ? (
      <p className={kitStyles.small} style={{ margin: 0 }} data-testid="dispense-verified">
        {line(verified)}
      </p>
    ) : null;
  }
  const unknown = action.note?.kind === 'unknown';
  return (
    <Alert
      level="warning"
      role="status"
      title={t('dispNotVerified', 'Not verified by a pharmacist yet.')}
      actions={
        canVerify && action.note?.kind !== 'forbidden' ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void action.run()}
            disabled={action.busy}
            aria-label={t('verifyNamed', 'Acknowledge {{name}} as verified', {
              name,
              interpolation: { escapeValue: false },
            })}
          >
            {action.busy ? t('saving', 'Saving…') : unknown ? t('tryAgain', 'Try again') : t('acknowledge', 'Acknowledge')}
          </Button>
        ) : undefined
      }
    >
      {canVerify
        ? t('dispNotVerifiedNext', 'Check the order, then tap Acknowledge to record that you verified it. You can still dispense.')
        : t('dispNotVerifiedNextOther', 'Check the order before you dispense, or ask a pharmacist to verify it. You can still dispense.')}
      <AckNote note={action.note} />
    </Alert>
  );
}
