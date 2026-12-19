/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ChipFilter, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import { type OrderAckFeature, OrderAckControl } from '../components/order-ack.component';
import { type AckScopeKey } from '../shell/persona-policy';
import { type PendingOrders, usePendingOrderAcks } from '../resources/order-ack.resource';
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

export function OrdersToAcknowledgeView({ feature, scope, onScope, list, online, locationName, needsLocation, referralOrdersSetUp, now }: OrdersToAcknowledgeViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const scopeTitle = useScopeTitle();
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
  } else if (!list.data) {
    body = <SkeletonList rows={2} label={t('loadingAckList', 'Loading orders to acknowledge')} />;
  } else if (!list.data.length) {
    body = <EmptyLine>{empty}</EmptyLine>;
  } else {
    body = (
      <>
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {hint}
        </p>
        <List label={t('ordersToAcknowledge', 'Orders to acknowledge')}>
          {list.data.map((o) => {
            const when = formatClinicalDateTime(o.activated, t, now);
            const what = [o.name, o.orderType].filter(Boolean).join(' · ');
            const stat = o.urgency === 'STAT';
            return (
              <ListRow
                key={o.uuid}
                lead={<Avatar name={o.patientName || '?'} toneKey={o.patientUuid} />}
                title={o.patientName || t('patientUnknown', 'Patient details not available')}
                subtitle={what}
                end={when || undefined}
                endSub={o.patientId}
                extra={stat ? <AlertBadge level="warning">{t('stat', 'STAT')}</AlertBadge> : undefined}
                onClick={
                  o.patientUuid
                    ? () => {
                        rememberPatient({ uuid: o.patientUuid, name: o.patientName });
                        navigate(`/patient/${encodeURIComponent(o.patientUuid)}/orders`);
                      }
                    : undefined
                }
                ariaLabel={[o.patientName, o.patientId, what, stat ? t('stat', 'STAT') : '', when, t('ackOpenOrders', 'open orders')].filter(Boolean).join(', ')}
                trailing={
                  <OrderAckControl feature={feature} orderUuid={o.uuid} name={o.name || what} scope={scope} online={online} mode="pending" pending />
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
    <Section title={t('ordersToAcknowledge', 'Orders to acknowledge')} meta={!needsLocation && total !== undefined ? String(total) : undefined}>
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
