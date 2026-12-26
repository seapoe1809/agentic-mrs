/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useNone } from '../hooks/useNone';
import { ACTION_TOAST_MS } from '../kit/overlays.component';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ChipFilter, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import { type OrderAckFeature, OrderAckControl } from '../components/order-ack.component';
import { type AckScopeKey } from '../shell/persona-policy';
import { type PendingOrder, type PendingOrders, usePendingOrderAcks } from '../resources/order-ack.resource';
import { rememberPatient } from '../resources/patients.resource';
import { httpStatus } from '../utils/errors';
import { formatClinicalDateTime } from '../utils/format';

// TASK-0066 (PERSONAS.md §7): Tasks -> "Orders to acknowledge", one list per acknowledgement scope (the persona file's
// acknowledge_scope_keys). Oldest first (the server's order), PENDING_PAGE at a time. Row tap = the patient's Orders
// (2 taps: Tasks -> row); the Acknowledge under the row is 1 tap from Tasks for a quick "seen". A user with several
// scopes (admin) picks one with chips. The nurse list is always for the work location (session location).
// SEC[P2|PHI-ACCESS|SEC-1381]: (phone side of SEC-1370) this list shows patients and orders across the clinic (pharmacist / lab / clerk lists are clinic-wide; the nurse list is for the session location the phone sends, which the server does not check against the user's own locations). Scope the server list to the user's locations / persona before production (owner: schema + security)

export interface OrdersToAcknowledgeViewProps {
  feature: OrderAckFeature;
  scope: AckScopeKey;
  onScope: (s: AckScopeKey) => void;
  list: PendingOrders;
  online: boolean;
  locationName?: string;
  /** Nurse scope without a work location: nothing is asked; say so. */
  needsLocation: boolean;
  /** config referral.orderTypeUuid is set (clerk list can have rows). */
  referralOrdersSetUp: boolean;
  now?: Date;
}

/**
 * BUG-0479: an order leaves this list as soon as it is acknowledged, often before "Acknowledged" was seen on its row. The
 * row stays in its place as long as the message with Undo does.
 */
function useJustAcknowledged(rows: Array<PendingOrder> | undefined, scope: AckScopeKey) {
  const [held, setHeld] = useState<Array<{ row: PendingOrder; at: number; scope: AckScopeKey }>>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach(clearTimeout);
  }, []);
  const hold = (row: PendingOrder) => {
    const at = rows?.findIndex((x) => x.uuid === row.uuid) ?? -1;
    if (at < 0) {
      return; // Undo on a row that is held already
    }
    setHeld((xs) => [...xs.filter((x) => x.row.uuid !== row.uuid), { row, at, scope }]);
    const id = setTimeout(() => {
      timers.current.delete(id);
      setHeld((xs) => xs.filter((x) => x.row.uuid !== row.uuid));
    }, ACTION_TOAST_MS);
    timers.current.add(id);
  };
  const shown = rows && [...rows];
  held
    .filter((x) => x.scope === scope && !rows?.some((r) => r.uuid === x.row.uuid))
    .sort((a, b) => a.at - b.at)
    .forEach((x) => shown?.splice(Math.min(x.at, shown.length), 0, x.row));
  return { shown, hold };
}

export function useScopeTitle() {
  const { t } = useTranslation();
  return (s: AckScopeKey) =>
    s === 'pharmacist'
      ? t('ackScopeTitlePharmacist', 'Pharmacist')
      : s === 'lab'
        ? t('ackScopeTitleLab', 'Lab')
        : s === 'clerk'
          ? t('ackScopeTitleClerk', 'Front desk')
          : t('ackScopeTitleNurse', 'Nurse');
}

/**
 * What is being acknowledged, one entry per line (TASK-0089 H7): "Amlodipine 5 mg · oral · once daily", the product when
 * it says more, extra instructions, who ordered. A dose is shown only when it is complete; otherwise the prescriber's own
 * text, else "Dose not given". A server that does not send dosing keeps the old line plus where to find the dose.
 */
export function useOrderLines() {
  const { t } = useTranslation();
  const plain = { interpolation: { escapeValue: false } };
  return (o: PendingOrder): Array<string> => {
    const d = o.dosing;
    const lines: Array<string | undefined> = [];
    if (d) {
      const s = d.structured;
      const prn = !d.asNeeded ? undefined : d.asNeededFor ? t('otAsNeededFor', 'as needed for {{reason}}', { reason: d.asNeededFor, ...plain }) : t('asNeededShort', 'as needed');
      const how = s ? [`${o.name} ${s.dose}`, s.route, s.frequency, s.duration] : [o.name, d.text ?? t('ackDoseNotGiven', 'Dose not given')];
      const more = [s ? d.text : undefined, d.note].filter(Boolean).join(' · ');
      lines.push(
        [...how, prn].filter(Boolean).join(' · '),
        d.product && t('ackProduct', 'Product: {{name}}', { name: d.product, ...plain }),
        more && t('ackInstructions', 'Instructions: {{text}}', { text: more, ...plain }),
      );
    } else {
      lines.push([o.name, o.orderType].filter(Boolean).join(' · '), o.isDrug ? t('ackDoseInChart', 'The dose is in the chart.') : undefined);
    }
    lines.push(o.orderer && t('orderedByName', 'Ordered by {{name}}', { name: o.orderer, ...plain }));
    return lines.filter((l): l is string => Boolean(l));
  };
}

export function OrdersToAcknowledgeView({ feature, scope, onScope, list, online, locationName, needsLocation, referralOrdersSetUp, now }: OrdersToAcknowledgeViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const scopeTitle = useScopeTitle();
  const linesOf = useOrderLines();
  const { shown, hold } = useJustAcknowledged(list.data, scope);
  const status = httpStatus(list.error);
  if (status === 404) {
    return null; // older module: the feature is not there (no message, nothing to do)
  }
  const at = { location: locationName ?? '', interpolation: { escapeValue: false } };
  const hint =
    scope === 'nurse'
      ? t('ackHintNurse', 'New orders for patients with a visit at {{location}}, oldest first.', at)
      : scope === 'pharmacist'
        ? t('ackHintPharmacist', 'Drug orders not verified yet, oldest first.')
        : scope === 'lab'
          ? t('ackHintLab', 'Test orders not marked received yet, oldest first.')
          : t('ackHintClerk', 'Referral and follow-up orders to book, oldest first.');
  const empty =
    scope === 'nurse'
      ? t('ackEmptyNurse', 'No orders waiting to be acknowledged at {{location}}.', at)
      : scope === 'pharmacist'
        ? t('ackEmptyPharmacist', 'No drug orders waiting to be verified.')
        : scope === 'lab'
          ? t('ackEmptyLab', 'No test orders waiting to be marked received.')
          : referralOrdersSetUp
            ? t('ackEmptyClerk', 'No referral or follow-up orders waiting to be booked.')
            : t('ackEmptyClerkNoType', 'No referral orders to book. On this server referrals are saved as letters, so this list stays empty until referral orders are set up.');

  let body: React.ReactNode;
  if (needsLocation) {
    body = (
      <EmptyLine
        action={
          <Button variant="moss" onClick={() => navigate('/more')}>
            {t('chooseWorkLocation', 'Choose work location')}
          </Button>
        }
      >
        {t('ackNeedsLocation', 'Choose where you are working to see the orders to acknowledge there.')}
      </EmptyLine>
    );
  } else if (status === 403) {
    body = <Alert level="warning" role="status" title={t('notForRole', 'Not available for your role.')} />;
  } else if (list.error && !list.data) {
    body = <SectionError message={t('ackListFailed', "Orders to acknowledge didn't load. Try again.")} onRetry={list.retry} error={list.error} />;
  } else if (!list.data || !shown) {
    body = <SkeletonList rows={2} label={t('loadingAckList', 'Loading orders to acknowledge')} />;
  } else if (!shown.length) {
    body = <EmptyLine>{empty}</EmptyLine>;
  } else {
    body = (
      <>
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {hint}
        </p>
        <List label={t('ordersToAcknowledge', 'Orders to acknowledge')}>
          {shown.map((o) => {
            const when = formatClinicalDateTime(o.activated, t, now);
            const lines = linesOf(o);
            const stat = o.urgency === 'STAT';
            return (
              <ListRow
                key={o.uuid}
                lead={<Avatar name={o.patientName || '?'} toneKey={o.patientUuid} />}
                title={o.patientName || t('patientUnknown', 'Patient details not available')}
                // BUG-0423: time and ID under the name, the order below at the full width of the row
                subtitle={[when, o.patientId].filter(Boolean).join(' · ') || undefined}
                details={lines.map((l, i) => (
                  <span key={i} style={{ display: 'block' }}>
                    {l}
                  </span>
                ))}
                extra={stat ? <AlertBadge level="warning">{t('stat', 'STAT')}</AlertBadge> : undefined}
                onClick={
                  o.patientUuid
                    ? () => {
                        rememberPatient({ uuid: o.patientUuid, name: o.patientName });
                        navigate(`/patient/${encodeURIComponent(o.patientUuid)}/orders`);
                      }
                    : undefined
                }
                ariaLabel={[o.patientName, o.patientId, ...lines, stat ? t('stat', 'STAT') : '', when, t('ackOpenOrders', 'open orders')].filter(Boolean).join(', ')}
                trailing={
                  <OrderAckControl feature={feature} orderUuid={o.uuid} name={o.name || lines[0]} scope={scope} online={online} mode="pending" pending onChanged={() => hold(o)} patient={{ uuid: o.patientUuid, name: o.patientName }} />
                }
              />
            );
          })}
        </List>
        {list.hasMore ? (
          <Button variant="ghost" block onClick={list.loadMore} disabled={list.loadingMore || !online}>
            {list.loadingMore
              ? t('loadingMore', 'Loading…')
              : t('ackShowMore', 'Show more ({{shown}} of {{total}})', { shown: list.data.length, total: list.total })}
          </Button>
        ) : null}
      </>
    );
  }
  const total = list.total;
  return (
    <Section title={t('ordersToAcknowledge', 'Orders to acknowledge')} meta={!needsLocation ? none.count(total) : undefined}>
      {feature.keys.length > 1 ? (
        <ChipFilter<AckScopeKey>
          label={t('ackScopePicker', 'Whose orders to acknowledge')}
          value={scope}
          onChange={onScope}
          wrap
          options={feature.keys.map((k) => ({ key: k, label: scopeTitle(k) }))}
        />
      ) : null}
      {body}
    </Section>
  );
}

/** Tasks section. Nothing at all when the feature is off (no switch, no privilege, no scope, older module). */
export default function OrdersToAcknowledge({
  feature,
  online,
  locationUuid,
  locationName,
  referralOrdersSetUp,
}: {
  feature: OrderAckFeature;
  online: boolean;
  locationUuid?: string;
  locationName?: string;
  referralOrdersSetUp: boolean;
}) {
  const [scope, setScope] = useState<AckScopeKey | undefined>(feature.keys[0]);
  useEffect(() => {
    if (!scope || !feature.keys.includes(scope)) {
      setScope(feature.keys[0]);
    }
  }, [feature.keys, scope]);
  const needsLocation = scope === 'nurse' && !locationUuid;
  const list = usePendingOrderAcks(feature.path, scope, locationUuid, feature.on && !needsLocation);
  if (!feature.on || !scope) {
    return null;
  }
  return (
    <OrdersToAcknowledgeView
      feature={feature}
      scope={scope}
      onScope={setScope}
      list={list}
      online={online}
      locationName={locationName}
      needsLocation={needsLocation}
      referralOrdersSetUp={referralOrdersSetUp}
    />
  );
}
