/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { ChipFilter, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import AppShell from '../shell/app-shell.component';
import { ChevronIcon } from '../shell/icons.component';
import { useOnline } from '../hooks/useOnline';
import { rememberPatient } from '../resources/patients.resource';
import {
  SUPERVISED_DAYS,
  type SupervisedDays,
  type SupervisedList,
  type SupervisedRow,
  orderSummary,
  supervisedChartPath,
  supervisedSince,
  useSupervisedList,
  useSupervisedListFeature,
} from '../resources/supervised.resource';
import { httpStatus } from '../utils/errors';

// TASK-0083 (cycle 8c, PERSONAS.md §6, docs/design/screens/supervisor.md "Signed under my supervision"): a doctor's
// read-only list of the orders and notes mid-levels signed with them as supervising provider. More -> this list (2 taps
// from Today), a row opens the patient's chart (1 more). Grouped by day, newest first, 25 a page. No approve step.

function useDayTitle(now: Date) {
  const { t } = useTranslation();
  return (iso: string | undefined) => {
    if (!iso) {
      return t('supervisedNoDate', 'No date');
    }
    const d = dayjs(iso);
    const today = dayjs(now).startOf('day');
    if (d.isSame(today, 'day')) {
      return t('today', 'Today');
    }
    if (d.isSame(today.subtract(1, 'day'), 'day')) {
      return t('yesterday', 'Yesterday');
    }
    return d.format(d.year() === today.year() ? 'ddd D MMM' : 'ddd D MMM YYYY');
  };
}

export interface SupervisedListViewProps {
  list: SupervisedList;
  online: boolean;
  days: SupervisedDays;
  onDays: (d: SupervisedDays) => void;
  now?: Date;
}

export function SupervisedListView({ list, online, days, onDays, now = new Date() }: SupervisedListViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dayTitle = useDayTitle(now);
  const periodLabel = (d: SupervisedDays) => t('supervisedDays', '{{n}} days', { n: d });
  const next = SUPERVISED_DAYS.find((d) => d > days);

  const groups = useMemo(() => {
    const out: Array<{ key: string; when?: string; rows: Array<SupervisedRow> }> = [];
    for (const r of list.data ?? []) {
      const key = r.when ? dayjs(r.when).format('YYYY-MM-DD') : 'none';
      const g = out[out.length - 1];
      if (g && g.key === key) {
        g.rows.push(r);
      } else {
        out.push({ key, when: r.when, rows: [r] });
      }
    }
    return out;
  }, [list.data]);

  const open = (r: SupervisedRow) => {
    rememberPatient({ uuid: r.patientUuid, name: r.patientName });
    navigate(supervisedChartPath(r));
  };

  let body: React.ReactNode;
  if (list.error && !list.data) {
    body =
      !online && httpStatus(list.error) === undefined ? (
        <EmptyLine always>{t('supervisedOffline', 'Offline. Connect to see what was signed under your supervision.')}</EmptyLine>
      ) : (
        <SectionError message={t('supervisedFailed', "The list didn't load. Try again.")} onRetry={list.retry} error={list.error} />
      );
  } else if (!list.data) {
    body = !online ? (
      <EmptyLine always>{t('supervisedOffline', 'Offline. Connect to see what was signed under your supervision.')}</EmptyLine>
    ) : (
      <SkeletonList rows={3} label={t('supervisedLoading', 'Loading orders and notes you supervised')} />
    );
  } else if (!list.data.length) {
    body = !list.configured ? (
      <EmptyLine always>
        {t('supervisedNotSetUp', 'Supervising doctors are not set up on this server yet, so nothing is listed here. Ask your clinic admin.')}
      </EmptyLine>
    ) : (
      <EmptyLine
        action={
          next ? (
            <Button variant="moss" onClick={() => onDays(next)} disabled={!online}>
              {t('supervisedShowLonger', 'Show the last {{n}} days', { n: next })}
            </Button>
          ) : undefined
        }
      >
        {t('supervisedEmpty', 'No orders or notes signed under your supervision in the last {{n}} days.', { n: days })}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        {!online ? (
          <Alert level="neutral" role="status" title={t('supervisedOfflineKept', 'Offline. Showing what loaded last. It updates when you are back online.')} />
        ) : null}
        {groups.map((g) => (
          <Section key={g.key} title={dayTitle(g.when)} meta={String(g.rows.length)}>
            <List label={dayTitle(g.when)}>
              {g.rows.map((r) => {
                const what =
                  r.kind === 'note'
                    ? r.typeName || t('supervisedNote', 'Note')
                    : r.kind === 'orderAndNote'
                      ? [r.typeName, orderSummary(r.orders, t)].filter(Boolean).join(' · ')
                      : r.orders.length
                        ? orderSummary(r.orders, t)
                        : r.typeName || t('supervisedEncounter', 'Encounter');
                const by = r.signers.length
                  ? t('supervisedSignedBy', 'Signed by {{names}}', { names: r.signers.join(', '), interpolation: { escapeValue: false } })
                  : '';
                const time = r.when ? dayjs(r.when).format('HH:mm') : '';
                const name = r.patientName || t('patientUnknown', 'Patient details not available');
                return (
                  <ListRow
                    key={r.uuid}
                    lead={<Avatar name={r.patientName || '?'} toneKey={r.patientUuid} />}
                    title={name}
                    subtitle={
                      <>
                        {what}
                        {by ? (
                          <>
                            <br />
                            {by}
                          </>
                        ) : null}
                      </>
                    }
                    end={time || undefined}
                    endSub={r.patientId}
                    onClick={r.patientUuid ? () => open(r) : undefined}
                    ariaLabel={[name, r.patientId, what, by, dayTitle(r.when), time, r.kind === 'note' ? t('supervisedOpenNotes', 'open visit notes') : t('supervisedOpenChart', 'open the chart')]
                      .filter(Boolean)
                      .join(', ')}
                  />
                );
              })}
            </List>
          </Section>
        ))}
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

  return (
    <AppShell title={t('supervisedTitle', 'Signed under my supervision')} back={{ label: t('tabMore', 'More'), to: -1, fallback: '/more' }}>
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {t('supervisedHint', 'Orders and notes that mid-level providers signed with you as their supervising doctor, newest first. Read only: tap one to open the chart.')}
      </p>
      <ChipFilter<string>
        label={t('supervisedPeriod', 'How far back')}
        value={String(days)}
        onChange={(k) => onDays((SUPERVISED_DAYS.find((d) => String(d) === k) ?? 7) as SupervisedDays)}
        wrap
        options={SUPERVISED_DAYS.map((d) => ({ key: String(d), label: periodLabel(d) }))}
      />
      {body}
    </AppShell>
  );
}

/** /supervised. Direct opens by someone without the feature get a plain line, never the list request. */
export default function SupervisedListScreen() {
  const { t } = useTranslation();
  const online = useOnline();
  const feature = useSupervisedListFeature();
  const [days, setDays] = useState<SupervisedDays>(7);
  // fixed per choice, so the SWR key does not move while the screen is open
  const since = useMemo(() => supervisedSince(days), [days]);
  const list = useSupervisedList(feature.path, since, feature.on);
  if (feature.on) {
    return <SupervisedListView list={list} online={online} days={days} onDays={setDays} />;
  }
  const title = t('supervisedTitle', 'Signed under my supervision');
  const back = { label: t('tabMore', 'More'), to: -1 as const, fallback: '/more' };
  let content: React.ReactNode;
  if (feature.availability === 'checking') {
    content = <SkeletonList rows={3} label={t('supervisedLoading', 'Loading orders and notes you supervised')} />;
  } else if (feature.availability === 'missing') {
    content = <EmptyLine always>{t('supervisedMissing', "This list isn't on this server yet. Ask your clinic admin.")}</EmptyLine>;
  } else if (feature.availability === 'unknown') {
    content = online ? (
      <SectionError message={t('supervisedFailed', "The list didn't load. Try again.")} onRetry={feature.retry} />
    ) : (
      <EmptyLine always>{t('supervisedOffline', 'Offline. Connect to see what was signed under your supervision.')}</EmptyLine>
    );
  } else {
    content = <Alert level="warning" role="status" title={t('notForRole', 'Not available for your role.')} />;
  }
  return (
    <AppShell title={title} back={back}>
      {content}
    </AppShell>
  );
}

/** More › More tools row. Nothing at all unless the list is available for this user (switch, privilege, module 1.9.2). */
export function SupervisedMoreRow() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const feature = useSupervisedListFeature();
  if (!feature.on) {
    return null;
  }
  return (
    <ListRow
      title={t('supervisedTitle', 'Signed under my supervision')}
      subtitle={t('supervisedMoreHint', 'Orders and notes mid-level providers signed with you as supervisor.')}
      end={<ChevronIcon />}
      onClick={() => navigate('/supervised')}
    />
  );
}
