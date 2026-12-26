/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { currentCount } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Avatar, Button, Tile, kitStyles } from '../kit/primitives.component';
import { List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { formatClinicalDateTime } from '../utils/format';
import { httpStatus } from '../utils/errors';
import { rememberPatient } from '../resources/patients.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type CosignFeature, useLinesSummary, useStatusWord } from '../components/cosign.component';
import { type PendingLine, type PendingList, type PendingOrderItem, STOP_ACTION, isStopRequest, patientPendingUrl, requestMix, usePendingList, withoutResent } from '../resources/pending-order.resource';

// TASK-0070: the cosign lists that sit on other screens (light: Today and Tasks load this, not the detail screen):
// Tasks "Awaiting your cosign" and "Sent for cosign", the returned-order alert, the Today tiles, and the chart Orders
// section with this patient's orders waiting for cosign. Spec: docs/design/screens/cosign.md.

export const cosignPath = (uuid: string) => `/cosign/${encodeURIComponent(uuid)}`;
export const editAndCosignPath = (row: Pick<PendingOrderItem, 'patientUuid' | 'uuid'>) =>
  `/patient/${encodeURIComponent(row.patientUuid)}/orders/new?cosign=${encodeURIComponent(row.uuid)}`;
export const editAndResendPath = (row: Pick<PendingOrderItem, 'patientUuid' | 'uuid'>) =>
  `/patient/${encodeURIComponent(row.patientUuid)}/orders/new?resend=${encodeURIComponent(row.uuid)}`;

const named = (name: string | undefined) => ({ name: name ?? '', interpolation: { escapeValue: false } });

/** TASK-0079: a stop line is named "Stop {order}" wherever a request is listed (inbox, Sent, chart Orders, the request). */
export function useStopLineName() {
  const { t } = useTranslation();
  return (l: Pick<PendingLine, 'action' | 'name'>) =>
    l.action === STOP_ACTION ? t('stopLineName', 'Stop {{name}}', named(l.name || t('cosignUnnamed', 'Order without a name'))) : l.name;
}

// ---------------- rows ----------------

type RowMode = 'inbox' | 'sent' | 'patient';

export function PendingRow({ row, mode, now, onOpen, trailing }: { row: PendingOrderItem; mode: RowMode; now?: Date; onOpen: () => void; trailing?: React.ReactNode }) {
  const { t } = useTranslation();
  const summary = useLinesSummary();
  const stopName = useStopLineName();
  const word = useStatusWord()(row.status);
  // H2: a medicine someone asked to stop is still active (and still given) until a doctor cosigns
  const waitingStop = row.status === 'PENDING' && requestMix([row]) === 'stops';
  const status = waitingStop ? { text: t('cosignStopStillActive', 'Still active, stop requested'), level: 'warning' as const } : word;
  const when = formatClinicalDateTime(row.submitted, t, now);
  const what = summary(row.lines.map((l) => ({ ...l, name: stopName(l) })));
  const whoTo = row.cosignerName ? t('cosignToName', 'To {{name}}', named(row.cosignerName)) : undefined;
  const whoFrom = row.submitterName ? t('cosignFromName', 'From {{name}}', named(row.submitterName)) : undefined;
  const title = mode === 'patient' ? what : row.patientName || t('patientUnknown', 'Patient details not available');
  const subtitle = mode === 'patient' ? [whoFrom, whoTo].filter(Boolean).join(' · ') : what;
  const returned = row.status === 'RETURNED';
  return (
    <ListRow
      lead={mode === 'patient' ? undefined : <Avatar name={row.patientName || '?'} toneKey={row.patientUuid} />}
      title={title}
      subtitle={subtitle}
      end={when || undefined}
      endSub={mode === 'inbox' ? row.submitterName : mode === 'sent' ? row.cosignerName : undefined}
      extra={
        mode === 'inbox' && row.status === 'PENDING' && !waitingStop ? undefined : (
          <>
            <AlertBadge level={status.level}>{status.text}</AlertBadge>
            {returned && row.returnReason ? (
              <span className={kitStyles.small} data-testid="cosign-return-reason">
                {t('cosignReasonLine', 'Reason: {{reason}}', { reason: row.returnReason, interpolation: { escapeValue: false } })}
              </span>
            ) : null}
          </>
        )
      }
      onClick={onOpen}
      trailing={trailing}
      ariaLabel={[
        row.patientName || t('patientUnknown', 'Patient details not available'),
        row.patientId,
        what,
        mode === 'inbox' ? whoFrom : whoTo,
        status.text,
        returned && row.returnReason ? t('cosignReasonLine', 'Reason: {{reason}}', { reason: row.returnReason, interpolation: { escapeValue: false } }) : '',
        when,
        t('cosignOpen', 'open'),
      ]
        .filter(Boolean)
        .join(', ')}
    />
  );
}

export function ListBody({
  list,
  rows,
  loadingLabel,
  failedText,
  empty,
  render,
}: {
  list: TrackedResult<PendingList>;
  rows?: Array<PendingOrderItem>;
  loadingLabel: string;
  failedText: string;
  empty: React.ReactNode;
  render: (rows: Array<PendingOrderItem>) => React.ReactNode;
}) {
  const { t } = useTranslation();
  if (httpStatus(list.error) === 403) {
    return <Alert level="neutral" role="status" title={t('notForYourRole', 'Not available for your role.')} />;
  }
  if (list.error && !list.data) {
    return <SectionError message={failedText} onRetry={list.retry} error={list.error} />;
  }
  if (!list.data) {
    return <SkeletonList rows={2} label={loadingLabel} />;
  }
  const r = rows ?? list.data.rows;
  return r.length ? <>{render(r)}</> : <>{empty}</>;
}

// ---------------- Tasks sections ----------------

/** Tasks: "Awaiting your cosign" (first rows + Open all) for the cosigner. Nothing when the cosign side is off. */
export function CosignInboxSection({ feature, now }: { feature: CosignFeature; now?: Date }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (!feature.inboxOn) {
    return null;
  }
  const total = currentCount(feature.inbox, feature.inbox.data?.total);
  const SHOWN = 5;
  return (
    <div id="amrs-cosign">
      <Section title={t('cosignAwaitingYours', 'Awaiting your cosign')} meta={total !== undefined ? String(total) : undefined}>
        <ListBody
          list={feature.inbox}
          loadingLabel={t('cosignLoading', 'Loading orders to cosign')}
          failedText={t('cosignInboxFailed', "Orders to cosign didn't load. Try again.")}
          empty={<EmptyLine>{t('cosignInboxEmpty', 'No orders are waiting for your cosign.')}</EmptyLine>}
          render={(rows) => (
            <>
              <List label={t('cosignAwaitingYours', 'Awaiting your cosign')}>
                {rows.slice(0, SHOWN).map((r) => (
                  <PendingRow key={r.uuid} row={r} mode="inbox" now={now} onOpen={() => navigate(cosignPath(r.uuid))} />
                ))}
              </List>
              {(total ?? rows.length) > SHOWN ? (
                <Button variant="ghost" onClick={() => navigate('/cosign')}>
                  {total !== undefined ? t('cosignOpenAll', 'Open all {{count}}', { count: total }) : t('openAll', 'Open all')}
                </Button>
              ) : null}
            </>
          )}
        />
      </Section>
    </div>
  );
}

/** Returned first (newest first inside each group: the server's order), then waiting. */
export function sentOrder(rows: Array<PendingOrderItem>): Array<PendingOrderItem> {
  return [...rows.filter((r) => r.status === 'RETURNED'), ...rows.filter((r) => r.status !== 'RETURNED')];
}

/** Top-of-Tasks alert while an order I sent was returned (it is not placed: the patient may be waiting for it). */
export function ReturnedAlert({ feature }: { feature: CosignFeature }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const returned = feature.canSubmit ? withoutResent(feature.sent.data?.rows ?? []).filter((r) => r.status === 'RETURNED') : [];
  if (!returned.length) {
    return null;
  }
  const one = returned.length === 1 ? returned[0] : undefined;
  const mix = requestMix(returned);
  const patient = { patient: one?.patientName ?? '', interpolation: { escapeValue: false } };
  // BUG-0406: no usable name: a whole sentence without it, then the inbox's own fallback words
  const unnamed = Boolean(one && !one.patientName);
  const title = !one
    ? mix === 'orders'
      ? t('cosignNReturned', '{{count}} orders were returned to you. They were not placed.', { defaultValue_one: '{{count}} order was returned to you. It was not placed.', count: returned.length })
      : t('cosignNRequestsReturned', '{{count}} requests were returned to you. Nothing was ordered or stopped.', { defaultValue_one: '{{count}} request was returned to you. Nothing was ordered or stopped.', count: returned.length })
    : mix === 'stops'
      ? unnamed
        ? t('cosignStopReturnedUnnamed', 'A stop request was returned to you. Nothing was stopped.')
        : t('cosignStopReturnedOne', 'A stop request for {{patient}} was returned to you. Nothing was stopped.', patient)
      : mix === 'mixed'
        ? unnamed
          ? t('cosignMixedReturnedUnnamed', 'A request was returned to you. Nothing was ordered or stopped.')
          : t('cosignMixedReturnedOne', 'A request for {{patient}} was returned to you. Nothing was ordered or stopped.', patient)
        : unnamed
          ? t('cosignOneReturnedUnnamed', 'An order was returned to you. It was not placed.')
          : t('cosignOneReturned', 'An order for {{patient}} was returned to you. It was not placed.', patient);
  return (
    <Alert
      level="warning"
      role="status"
      title={unnamed ? `${title} ${t('patientUnknown', 'Patient details not available')}.` : title}
      actions={
        <Button variant="secondary" size="sm" onClick={() => (one ? navigate(cosignPath(one.uuid)) : document.getElementById('amrs-cosign-sent')?.scrollIntoView({ block: 'start' }))}>
          {one ? t('cosignSeeWhy', 'See why') : t('cosignSeeReturned', 'See them')}
        </Button>
      }
    >
      {one?.returnReason ? t('cosignReasonLine', 'Reason: {{reason}}', { reason: one.returnReason, interpolation: { escapeValue: false } }) : undefined}
    </Alert>
  );
}

/** Tasks: "Sent for cosign" for the submitter (returned first, with the reason and Edit and resend). */
export function SentForCosignSection({ feature, now }: { feature: CosignFeature; now?: Date }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (!feature.canSubmit) {
    return null;
  }
  const current = feature.sent.data ? withoutResent(feature.sent.data.rows) : undefined;
  const rows = current ? sentOrder(current) : undefined;
  const total = currentCount(feature.sent, feature.sent.data && current ? feature.sent.data.total - (feature.sent.data.rows.length - current.length) : undefined);
  return (
    <div id="amrs-cosign-sent">
      <Section title={t('cosignSent', 'Sent for cosign')} meta={total !== undefined ? String(total) : undefined}>
        <ListBody
          list={feature.sent}
          rows={rows}
          loadingLabel={t('cosignLoadingSent', 'Loading orders you sent')}
          failedText={t('cosignSentFailed', "Orders you sent for cosign didn't load. Try again.")}
          empty={<EmptyLine>{t('cosignSentEmpty', 'Nothing waiting. Orders you send for cosign show here until a doctor cosigns them.')}</EmptyLine>}
          render={(r) => (
            <List label={t('cosignSent', 'Sent for cosign')}>
              {r.map((x) => (
                <PendingRow
                  key={x.uuid}
                  row={x}
                  mode="sent"
                  now={now}
                  onOpen={() => navigate(cosignPath(x.uuid))}
                  trailing={
                    // TASK-0079: a returned stop request is asked again from the order row (Request stop), not edited
                    x.status === 'RETURNED' && !isStopRequest(x) ? (
                      <Button
                        size="sm"
                        variant="moss"
                        onClick={() => {
                          rememberPatient({ uuid: x.patientUuid, name: x.patientName });
                          navigate(editAndResendPath(x));
                        }}
                        aria-label={
                          x.patientName
                            ? t('cosignEditResendNamed', 'Edit and resend the order for {{name}}', named(x.patientName))
                            : `${t('cosignEditResend', 'Edit and resend')}. ${t('patientUnknown', 'Patient details not available')}`
                        }
                      >
                        {t('cosignEditResend', 'Edit and resend')}
                      </Button>
                    ) : undefined
                  }
                />
              ))}
            </List>
          )}
        />
      </Section>
    </div>
  );
}

// ---------------- Today tiles ----------------

export function CosignTiles({ feature }: { feature: CosignFeature }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dash = '–';
  const tiles: Array<React.ReactNode> = [];
  if (feature.inboxOn) {
    const n = currentCount(feature.inbox, feature.inbox.data?.total);
    const oldest = feature.inbox.data?.rows[0]?.submitted;
    const when = formatClinicalDateTime(oldest, t);
    tiles.push(
      <Tile
        key="inbox"
        label={t('cosignAwaitingYours', 'Awaiting your cosign')}
        value={n ?? dash}
        tone="var(--olive)"
        aside={n ? <AlertBadge level="warning">{t('cosignWaitingWord', 'waiting')}</AlertBadge> : n === 0 ? <AlertBadge level="success">{t('none', 'None')}</AlertBadge> : undefined}
        onClick={() => navigate('/cosign')}
        ariaLabel={
          n === undefined
            ? t('cosignTileLoading', 'Awaiting your cosign. Open the list.')
            : t('cosignTileN', '{{count}} orders awaiting your cosign. Open the list.', { defaultValue_one: '{{count}} order awaiting your cosign. Open the list.', count: n })
        }
      >
        <span className={kitStyles.small}>{n && when ? t('cosignOldest', 'Oldest {{when}}', { when }) : t('cosignTileSub', 'Nurse orders to cosign')}</span>
      </Tile>,
    );
  }
  if (feature.canSubmit) {
    const rows = withoutResent(feature.sent.data?.rows ?? []);
    const returned = rows.filter((r) => r.status === 'RETURNED').length;
    const waiting = currentCount(feature.sent, feature.sent.data ? rows.filter((r) => r.status === 'PENDING').length : undefined) ?? dash;
    tiles.push(
      <Tile
        key="sent"
        label={t('cosignSent', 'Sent for cosign')}
        value={waiting}
        tone="var(--sage)"
        aside={returned ? <AlertBadge level="warning">{t('cosignNReturnedShort', '{{count}} returned', { count: returned })}</AlertBadge> : undefined}
        onClick={() => navigate('/tasks#cosign-sent')}
        ariaLabel={t('cosignSentTile', 'Sent for cosign: {{waiting}} waiting, {{returned}} returned. Open tasks.', { waiting, returned })}
      >
        <span className={kitStyles.small}>{t('cosignWaitingForDoctor', 'Waiting for a doctor')}</span>
      </Tile>,
    );
  }
  return tiles.length ? <div className={kitStyles.grid2}>{tiles}</div> : null;
}

// ---------------- chart Orders: this patient's pending orders ----------------

/**
 * Chart Orders, above the active orders: what is waiting for cosign for this patient (so nobody orders it twice, and an
 * admin can cosign an order sent to another doctor). Nothing when the feature is off.
 */
export function PatientPendingOrders({ patientUuid, feature, now }: { patientUuid: string; feature: CosignFeature; now?: Date }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const on = feature.canCosign || feature.canSubmit;
  const list = usePendingList(on && patientUuid ? patientPendingUrl(feature.path, patientUuid) : null);
  if (!on || httpStatus(list.error) === 404 || httpStatus(list.error) === 403 || (list.data && !list.data.rows.length)) {
    return null;
  }
  return (
    <div data-testid="patient-pending-orders">
      <Section title={t('cosignInbox', 'Awaiting cosign')} meta={currentCount(list, list.data?.total)?.toString()}>
        <ListBody
          list={list}
          loadingLabel={t('cosignLoadingPatient', 'Loading orders waiting for cosign')}
          failedText={t('cosignListFailed', "Orders waiting for cosign didn't load. Try again.")}
          empty={null}
          render={(rows) => (
            <>
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {requestMix(rows) === 'stops'
                  ? t('cosignStopsList', 'Stop requests. These orders are still active until a doctor cosigns.')
                  : requestMix(rows) === 'mixed'
                    ? t('cosignMixedList', 'New orders are not active yet. Orders with a stop request are still active. Both wait for a doctor to cosign.')
                    : t('cosignNotActiveList', 'Not active yet. Nothing goes to the lab or pharmacy until a doctor cosigns.')}
              </p>
              <List label={t('cosignInbox', 'Awaiting cosign')}>
                {rows.map((r) => (
                  <PendingRow key={r.uuid} row={r} mode="patient" now={now} onOpen={() => navigate(cosignPath(r.uuid))} />
                ))}
              </List>
            </>
          )}
        />
      </Section>
    </div>
  );
}

