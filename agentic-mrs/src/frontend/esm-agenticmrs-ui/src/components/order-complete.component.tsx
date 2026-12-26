/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSWRConfig } from 'swr';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from './alert.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { showToast } from '../kit/overlays.component';
import { isOrderListKey, keyMentions, useRevalidate } from '../resources/revalidate';
import { formatClinicalDateTime } from '../utils/format';
import { ClientUuidError, newClientUuid } from '../utils/client-uuid';
import {
  type CompleteAvailability,
  type CompleteCode,
  type CompleteOutcome,
  type Completion,
  type CompletionEvent,
  completionUrl,
  doneEvent,
  markOrderDone,
  undoOrderDone,
  useOrderCompleteAvailability,
  useOrderCompletion,
} from '../resources/order-complete.resource';

// TASK-0073 (PERSONAS.md §8) + BUG-0330: "Mark done" on an order row. ONE tap, no sheet: marking done carries no
// clinical data the nurse must type (findings go in a nursing note or vitals, as today), and Undo sits in the toast
// (copy guide §3.12) and, while the server allows it (`canUndo`: own Mark done, 24 h), next to the Done-by line.
// Writes go to the episodes module 1.7.1 (order-complete.resource), which records who / when in an append-only event;
// the Done-by line is that event, never text the phone wrote. Shown when the caller says the row is eligible
// (completeEligible) AND useShowButton('order.complete') (Edit Orders + Get Orders) AND the module endpoint answers.
// Display only: the server checks the privileges, the order type (no drug orders) and the order state on every write.
// SEC[P2|AUTHZ|SEC-1521]: the phone now uses the module's audited Mark done path (drug orders, inactive orders and voided patients refused server-side), but the stock POST /order/{uuid}/fulfillerdetails is still open to every Edit Orders holder (roles v10 gives it to Organizational: Nurse) for any order type and writes no event, so a nurse login can set fulfiller status / comment on drug and lab orders over REST (bypassing Dispense and the lab bench); before production deny that stock path for non-lab / non-pharmacy roles (gateway or OrderService AOP) (owner: setup + security; roles = human approval)

/** The Mark done feature for one screen: on when the 1.7.1 endpoint answered. */
export interface OrderCompleteFeature {
  on: boolean;
  availability: CompleteAvailability;
  path?: string;
  /** Signed-in user uuid (keys the remembered 404). */
  me?: string;
}

/**
 * Probe the module once per session with /completion of `probeOrderUuid` (a real order on the list that could show
 * Mark done or a Done-by line; undefined = nothing to ask). Live 1.6.1 answers 404: the feature stays off.
 */
export function useOrderCompleteFeature(probeOrderUuid: string | undefined): OrderCompleteFeature {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const path = config?.criticalAck?.path;
  const me = session?.user?.uuid;
  const availability = useOrderCompleteAvailability(path, probeOrderUuid, me);
  return { on: availability === 'available', availability, path, me };
}

type Note = { kind: 'forbidden' | 'refused' | 'unknown' | 'offline'; code?: CompleteCode };

/** "Done by Asha Rao · Today 10:42" from the server's event (user display + server time). */
export function useDoneLine() {
  const { t } = useTranslation();
  return (e: CompletionEvent, now?: Date) => {
    const when = formatClinicalDateTime(e.at, t, now);
    const who = t('doneByName', 'Done by {{name}}', { name: e.byName, interpolation: { escapeValue: false } });
    return when ? `${who} · ${when}` : who;
  };
}

export interface OrderCompleteControlProps {
  feature: OrderCompleteFeature;
  orderUuid: string;
  /** Spoken order name ("Mark Dressing change done"). */
  name: string;
  /** The row as loaded: COMPLETED rows read the latest step for the Done-by line. */
  fulfillerStatus?: string;
  /** Show the Mark done button (switch + privilege + eligible row); the Done line shows for everyone. */
  canMark: boolean;
  online: boolean;
  now?: Date;
}

/**
 * Mark done (1 tap; Undo in the toast) and "Done by {name} · {time}". Renders nothing when there is neither a button
 * nor a line to show, and nothing at all until the module endpoint is known to be there.
 */
export function OrderCompleteControl({ feature, orderUuid, name, fulfillerStatus, canMark, online, now }: OrderCompleteControlProps) {
  const { t } = useTranslation();
  const revalidate = useRevalidate();
  const { mutate } = useSWRConfig();
  const doneLine = useDoneLine();
  const completedRow = fulfillerStatus === 'COMPLETED';
  const loaded = useOrderCompletion(feature.path, orderUuid, feature.on && completedRow, feature.me);
  const inFlight = useRef(false);
  const atSpot = useSaveSpot();
  /** The client uuid of a tap whose outcome is unknown: Try again sends the SAME uuid (the server dedupes). */
  const pendingUuid = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [undoing, setUndoing] = useState(false);
  /** The server's answer to my last Mark done / Undo (until the list reloads). */
  const [mine, setMine] = useState<Completion | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  // the list reloaded (after a save, an undo or someone else's change): the row is the truth again
  useEffect(() => {
    setMine(null);
  }, [fulfillerStatus]);
  const named = { name, interpolation: { escapeValue: false } };

  const refresh = useCallback(() => {
    void revalidate((key) => isOrderListKey(key) || keyMentions(key, '/order/'));
  }, [revalidate, orderUuid]);
  /** Keep the server's answer as the row's latest step, so the reloaded row shows it at once. */
  const remember = useCallback(
    (c: Completion) => {
      setMine(c);
      void mutate(completionUrl(feature.path, orderUuid), c, { revalidate: false });
    },
    [mutate, feature.path, orderUuid],
  );

  const undoRef = useRef<(eventUuid: string) => Promise<void>>(async () => undefined);
  const undo = useCallback(
    async (eventUuid: string) => {
      if (inFlight.current) {
        return;
      }
      if (!online) {
        showToast(t('orderDoneUndoOffline', 'Offline. Connect to undo, then tap Undo on the order.'), 'warning', 6000);
        return;
      }
      inFlight.current = true;
      setUndoing(true);
      try {
        const back: CompleteOutcome = await undoOrderDone(feature.path, orderUuid, eventUuid);
        if (back.kind === 'saved') {
          remember(back.completion);
          showToast(t('orderDoneUndone', 'Undone. {{name}} is not marked done.', named), 'info');
        } else if (back.kind === 'unknown') {
          showToast(t('orderDoneUndoUnknown', 'Undo not confirmed. The server did not answer. Tap Undo on the order to try again.'), 'warning', 6000);
        } else {
          setMine(null); // the row's latest step is read again
          showToast(
            back.kind === 'forbidden'
              ? t('orderDoneUndoForbidden', 'Not undone. Only the person who marked it done can undo it, within 24 hours.')
              : back.code === 'changedSince'
                ? t('orderDoneUndoChanged', 'Changed since, not undone. Someone updated this order after it was marked done. Check the order.')
                : back.code === 'nothingToUndo'
                  ? t('orderDoneNothingToUndo', 'Nothing to undo. This order is no longer marked done.')
                  : t('orderDoneUndoFailed', "Couldn't undo, so the order is still marked done. The list was reloaded: check the order."),
            'warning',
            6000,
          );
        }
        refresh();
      } finally {
        inFlight.current = false;
        setUndoing(false);
      }
    },
    [online, feature.path, orderUuid, remember, refresh, t, named],
  );
  undoRef.current = undo;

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
    let clientUuid: string;
    try {
      clientUuid = pendingUuid.current ?? newClientUuid();
    } catch {
      inFlight.current = false;
      setBusy(false);
      setNote({ kind: 'refused' });
      return;
    }
    pendingUuid.current = clientUuid;
    try {
      await atSpot({ item: `done:${orderUuid}`, what: t('markDoneNamed', 'Mark {{name}} done', named) }, async (spot) => {
      const res: CompleteOutcome = await markOrderDone(feature.path, orderUuid, clientUuid);
      if (res.kind === 'saved') {
        pendingUuid.current = null;
        remember(res.completion);
        refresh();
        const ev = doneEvent(res.completion);
        spot.toast(
          t('orderDoneSaved', 'Marked done. Saved with your name and the time.'),
          'success',
          undefined,
          res.completion.canUndo && ev
            ? {
                label: t('undo', 'Undo'),
                ariaLabel: t('undoOrderDone', 'Undo mark done for {{name}}', named),
                onAction: () => void undoRef.current(ev.uuid),
              }
            : undefined,
        );
      } else {
        if (res.kind !== 'unknown') {
          pendingUuid.current = null; // refused / forbidden: nothing landed, a later tap is a new tap
        }
        if (res.kind === 'refused') {
          refresh(); // the row is probably stale (stopped, changed, done by someone else): reload it
        }
        setNote(res.kind === 'refused' ? { kind: 'refused', ...(res.code ? { code: res.code } : {}) } : { kind: res.kind });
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
  }, [online, feature.path, orderUuid, remember, refresh, t, named, atSpot]);

  if (!feature.on) {
    return null;
  }
  // what the row shows: my own answer at once; else the row's latest step (COMPLETED rows only)
  const current: Completion | undefined = mine ?? (completedRow ? loaded.data : undefined);
  const ev = doneEvent(current);
  const doneHere = mine ? mine.done : completedRow;
  const showButton = canMark && !doneHere && note?.kind !== 'forbidden';
  const showUndo = Boolean(ev && current?.canUndo);
  if (!showButton && !ev && !note) {
    return null;
  }
  const unknown = note?.kind === 'unknown';
  const noteText =
    note?.kind === 'unknown'
      ? t('orderDoneUnknown', 'Not confirmed. The server did not answer. Tap Try again. It is sent once, so it will not be recorded twice.')
      : note?.kind === 'forbidden'
        ? t('notForRole', 'Not available for your role.')
        : note?.kind === 'offline'
          ? t('orderDoneOffline', 'Offline. Connect to mark this done.')
          : note?.code === 'drugOrder'
            ? t('orderDoneDrug', 'Not marked done. Medicines are completed by Dispense or the medicine round, not here.')
            : note?.code === 'notActive'
              ? t('orderDoneNotActive', 'Not marked done. This order is stopped or expired. The list was reloaded.')
              : note?.code === 'alreadyDone'
                ? t('orderDoneAlready', 'Already marked done by someone else. The list was reloaded.')
                : note?.code === 'invalid'
                  ? t('orderDoneInvalid', 'Not marked done. The server could not accept the request. Tap Mark done to try again.')
                  : note?.kind === 'refused'
                    ? t('orderDoneRefused', 'Not marked done. This order may have been stopped or changed. The list was reloaded: check the order.')
                    : '';
  return (
    <span className={kitStyles.small} style={{ display: 'grid', gap: 6, width: '100%' }} data-testid="order-complete">
      {showButton ? (
        <span>
          <Button
            variant={unknown ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => void run()}
            disabled={busy}
            aria-label={unknown ? t('tryAgainDoneNamed', 'Try again: mark {{name}} done', named) : t('markDoneNamed', 'Mark {{name}} done', named)}
          >
            {busy ? t('saving', 'Saving…') : unknown ? t('tryAgain', 'Try again') : t('markDone', 'Mark done')}
          </Button>
        </span>
      ) : null}
      {ev ? (
        <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span data-testid="order-done-line">{doneLine(ev, now)}</span>
          {showUndo ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void undo(ev.uuid)}
              disabled={undoing}
              aria-label={t('undoOrderDone', 'Undo mark done for {{name}}', named)}
            >
              {undoing ? t('undoing', 'Undoing…') : t('undo', 'Undo')}
            </Button>
          ) : null}
        </span>
      ) : null}
      {note ? <Alert level={note.kind === 'forbidden' || note.kind === 'offline' ? 'warning' : 'critical'} role="alert" title={noteText} /> : null}
    </span>
  );
}
