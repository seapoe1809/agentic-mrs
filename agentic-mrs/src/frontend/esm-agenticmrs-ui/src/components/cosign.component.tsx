/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { SessionUserLike } from '../assistant/privileges';
import { userHasPrivileges } from '../assistant/privileges';
import { AlertBadge } from './alert.component';
import { kitStyles } from '../kit/primitives.component';
import { List, ListRow } from '../kit/collections.component';
import { useCosignSubmitAvailability, useShowButton } from '../shell/buttons';
import { COSIGN_ANY_ORDER } from '../shell/button-privileges';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type CosignAvailability,
  type Cosigner,
  type PendingLine,
  type PendingList,
  type PendingOrderItem,
  availabilityOf,
  inboxUrl,
  sentUrl,
  usePendingList,
} from '../resources/pending-order.resource';

// TASK-0070 (PERSONAS.md §5, cycle 4): the phone side of cosign. A nurse's New order ends in "Send for cosign" with a
// cosigner box; the doctor sees "Awaiting cosign" (Today tile, Tasks, menu) and cosigns, edits and cosigns, or returns
// with a reason; the nurse sees "Sent for cosign" on Tasks (returned ones first, with the reason) and can edit and
// resend or withdraw. Display gating only: the server checks the privileges, the named cosigner and "not your own" on
// every call (TASK-0070 Server enforcement).

export interface CosignFeature {
  path?: string;
  /** Send for cosign is available: switch + "Submit Orders For Cosign" + the module answers. */
  canSubmit: boolean;
  /** Cosign / Return is available: switch + "Cosign Orders" (+ order privileges) + the module answers. */
  canCosign: boolean;
  /** The Awaiting cosign inbox (tile, Tasks, menu): nav.cosignInbox switch + canCosign. */
  inboxOn: boolean;
  /** Admin override: may cosign or return an order that names another doctor (AgenticMRS: Cosign Any Order). */
  cosignAny: boolean;
  /** GET ?cosigner=me&status=PENDING (null key when the cosign side is off). */
  inbox: TrackedResult<PendingList>;
  /** GET ?submitter=me&status=PENDING,RETURNED (null key when the submit side is off). Shared with useShowButton. */
  sent: TrackedResult<PendingList>;
  inboxAvailability: CosignAvailability;
  sentAvailability: CosignAvailability;
  me: { user?: string; provider?: string };
}

/** The cosign feature for the signed-in user. At most the two list reads; none for a persona with both switches off. */
export function useCosignFeature(): CosignFeature {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const path = config?.criticalAck?.path;
  const user = session?.user as SessionUserLike | undefined;
  // The reads are sent only for a session whose privilege list is known (they answer 404 on an older server; never asked
  // on missing data). The sender side is the shell's own probe (shell/buttons.ts: same "what I sent" read, one SWR key).
  const known = Array.isArray(user?.privileges);
  const sentAvailability = useCosignSubmitAvailability();
  const submitSide = sentAvailability !== 'off';
  const cosignSide = known && show('order.cosign');
  const inbox = usePendingList(cosignSide ? inboxUrl(path) : null);
  const sent = usePendingList(submitSide ? sentUrl(path) : null);
  const inboxAvailability = availabilityOf(inbox, cosignSide);
  const canCosign = cosignSide && inboxAvailability === 'available';
  return {
    path,
    canSubmit: sentAvailability === 'available',
    canCosign,
    inboxOn: canCosign && show('nav.cosignInbox'),
    // unknown privileges (no list) = no override shown; System Developer = yes (the server decides either way)
    // SEC[P2|AUTHZ|SEC-1472]: phone side of SEC-1461: an admin with "AgenticMRS: Cosign Any Order" (or System Developer) gets Cosign / Return on any patient's pending order from chart Orders, with no reason asked and nobody told that the named cosigner was overridden. Ask for an override reason (sent to the server, audited) and notify the named cosigner before production (owner: schema + humanizer; roles = human approval)
    cosignAny: canCosign && Array.isArray(user?.privileges) && userHasPrivileges(user, [COSIGN_ANY_ORDER]),
    inbox,
    sent,
    inboxAvailability,
    sentAvailability,
    me: { user: session?.user?.uuid, provider: session?.currentProvider?.uuid },
  };
}

/** May I cosign / return this row? (named cosigner or the admin override; never my own submission; PENDING only) */
export function canDecide(f: Pick<CosignFeature, 'canCosign' | 'cosignAny' | 'me'>, row: PendingOrderItem): boolean {
  if (!f.canCosign || row.status !== 'PENDING') {
    return false;
  }
  if (f.me.user && row.submitterUser === f.me.user) {
    return false;
  }
  return Boolean(f.me.provider && row.cosignerUuid === f.me.provider) || f.cosignAny;
}
export const isMySubmission = (f: Pick<CosignFeature, 'me'>, row: PendingOrderItem) => Boolean(f.me.user && row.submitterUser === f.me.user);

/** "2 orders: Paracetamol 500 mg tablet, Complete blood count" (row subtitle). */
export function useLinesSummary() {
  const { t } = useTranslation();
  return (lines: Array<PendingLine>) => {
    if (!lines.length) {
      return t('cosignNoLines', 'No order lines');
    }
    const names = lines.map((l) => l.name).filter(Boolean);
    const shown = names.slice(0, 2).join(', ');
    return names.length > 2 ? t('cosignLinesMore', '{{list}} and {{count}} more', { list: shown, count: names.length - 2, interpolation: { escapeValue: false } }) : shown;
  };
}

/** Status words, with the badge level (icon + word: colour is never the only signal). */
export function useStatusWord() {
  const { t } = useTranslation();
  return (s: PendingOrderItem['status']): { text: string; level: 'warning' | 'info' | 'success' | 'neutral' } =>
    s === 'RETURNED'
      ? { text: t('cosignReturned', 'Returned'), level: 'warning' }
      : s === 'COSIGNED'
        ? { text: t('cosignCosigned', 'Cosigned'), level: 'success' }
        : s === 'WITHDRAWN'
          ? { text: t('cosignWithdrawn', 'Withdrawn'), level: 'neutral' }
          : { text: t('cosignWaiting', 'Waiting for cosign'), level: 'info' };
}

/** The order lines the server resolved (drug name, dose, route, frequency, duration; test name, urgency). */
export function PendingOrderLines({ lines, label }: { lines: Array<PendingLine>; label?: string }) {
  const { t } = useTranslation();
  if (!lines.length) {
    return <p className={kitStyles.small}>{t('cosignNoLinesLong', 'The server sent no order lines for this request. Return it, or ask the sender.')}</p>;
  }
  return (
    <List label={label ?? t('cosignTheOrders', 'The orders')}>
      {lines.map((l, i) => (
        <ListRow
          key={i}
          title={l.name || t('cosignUnnamed', 'Order without a name')}
          subtitle={
            // TASK-0071 (1.5.0): the server's detail ends in "· replaces …" for a REVISE; it is said once, on its own line
            l.replaces ? (
              <>
                {l.detail}
                {l.detail ? <br /> : null}
                {t('cosignReplacesWhat', 'Replaces {{what}}', { what: l.replaces, interpolation: { escapeValue: false } })}
              </>
            ) : (
              l.detail
            )
          }
          extra={
            <>
              <AlertBadge level="neutral">{l.kind === 'drug' ? t('medicine', 'Medicine') : t('cosignTest', 'Test')}</AlertBadge>
              {l.action === 'REVISE' && !l.replaces ? <AlertBadge level="info">{t('cosignReplaces', 'Replaces the current order')}</AlertBadge> : null}
            </>
          }
        />
      ))}
    </List>
  );
}

/** "Doctor · DOC-1" (the row's second line). The server has no team or location for a cosigner yet. */
export function useCosignerLine() {
  const { t } = useTranslation();
  return (c: Pick<Cosigner, 'label' | 'identifier'>) => [c.label ?? t('cosignCanCosign', 'Can cosign'), c.identifier].filter(Boolean).join(' · ');
}
