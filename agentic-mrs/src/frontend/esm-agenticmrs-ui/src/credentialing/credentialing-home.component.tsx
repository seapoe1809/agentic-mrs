/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import { Alert } from '../components/alert.component';
import { EmptyNote, Section, SectionError } from '../components/section.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import { ChipFilter, Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import AppShell from '../shell/app-shell.component';
import { ChevronIcon, PlusIcon } from '../shell/icons.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type AddStaffReply,
  type AlertsReply,
  type ProviderRow,
  canManageCredentials,
  canViewCredentials,
  useAddStaffSupport,
  useCredAlerts,
  useCredProviders,
  useStaffAdded,
  useStaffPersonas,
} from '../resources/credentialing.resource';
import { AddStaffSheet, NewLoginSheet, addStaffApi } from './add-staff.component';
import { useOrderingSupport } from '../resources/ordering-status.resource';
import { Chip, overdueAppsWords, alertLevelChip, alertSentence, dateText, dueWords, staffStatusChip, useCredT } from './shared.component';
import styles from './credentialing.scss';

/** H11: the record a renewal alert is about (router state of the staff page). */
export interface OpenRecord {
  kind: 'credential' | 'application';
  uuid: string;
}

export interface CredentialingHomeViewProps {
  alerts: TrackedResult<AlertsReply>;
  providers: TrackedResult<Array<ProviderRow>>;
  /** `record` (H11): from a renewal alert, the record to open on that person's page. */
  onOpen: (providerUuid: string, record?: OpenRecord) => void;
  /**
   * TASK-0085 (episodes >= 1.9.1): `providers` includes deactivated staff (includeInactive). Shows the Active / Inactive
   * filter and the ordering state chips. Absent = as before.
   */
  orderingOn?: boolean;
  /** TASK-0088 (episodes >= 1.9.3, Manage Credentials): the "Add staff member" button. Absent = no button. */
  onAddStaff?: () => void;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/**
 * Credentialing home (TASK-0077, docs/design/screens/credentialing.md §2): what needs renewing comes first (expired,
 * then ≤30, ≤60, ≤90 days, in plain words), then every staff member with a status chip, with search.
 */
export function CredentialingHomeView({ alerts, providers, onOpen, orderingOn = false, onAddStaff }: CredentialingHomeViewProps) {
  const { t } = useTranslation();
  const tt = useCredT();
  const [q, setQ] = useState('');
  const [which, setWhich] = useState<'active' | 'inactive'>('active');
  const a = alerts.data;
  const shown = useMemo(() => {
    const all = providers.data ?? [];
    const needle = norm(q.trim());
    // TASK-0085: Inactive = deactivated (core retired) staff; the default list leaves them out as before.
    // BUG-0388: a typed search on Active also finds deactivated staff (row chip "Deactivated"), so Reactivate is
    // reachable without the Inactive filter tap; the Inactive filter still shows deactivated staff only.
    const list = orderingOn
      ? all.filter((p) => {
          const off = p.ordering?.state === 'deactivated';
          return which === 'inactive' ? off : !off || Boolean(needle);
        })
      : all;
    return needle ? list.filter((p) => norm(`${p.provider.display} ${p.provider.identifier ?? ''}`).includes(needle)) : list;
  }, [providers.data, q, orderingOn, which]);

  const counts = a?.counts;
  // H10: the server counts overdue applications under `expired`; said apart here (the totals and levels stay the server's)
  const overdueApps = (a?.results ?? []).filter((x) => x.kind === 'application' && x.level === 'expired').length;
  const expired = Math.max(0, (counts?.expired ?? 0) - overdueApps);
  const countLine = counts
    ? [
        expired ? t('credCountExpired', '{{n}} expired', { n: expired }) : null,
        overdueApps ? overdueAppsWords(overdueApps, tt) : null,
        counts.d30 ? t('credCount30', '{{n}} within 30 days', { n: counts.d30 }) : null,
        counts.d60 ? t('credCount60', '{{n}} within 60 days', { n: counts.d60 }) : null,
        counts.d90 ? t('credCount90', '{{n}} within 90 days', { n: counts.d90 }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <AppShell
      title={t('credentialing', 'Credentialing')}
      back={{ label: t('settings', 'Settings'), to: -1, fallback: '/settings' }}
      fab={
        onAddStaff ? (
          <Button variant="primary" size="lg" onClick={onAddStaff}>
            <PlusIcon />
            {t('staffAdd', 'Add staff member')}
          </Button>
        ) : undefined
      }
    >
      <Section id="cred-alerts" title={t('credDueForRenewal', 'Due for renewal')} count={counts?.total} bare>
        {alerts.error ? (
          <SectionError message={t('credAlertsFailed', "Renewal alerts didn't load. Try again.")} onRetry={alerts.retry} error={alerts.error} />
        ) : !a || (alerts.behind && a.results.length === 0) ? (
          <SkeletonList rows={2} label={t('credAlertsLoading', 'Loading renewal alerts')} />
        ) : a.results.length === 0 ? (
          <EmptyNote>{t('credNoAlerts', 'Nothing expires in the next 90 days.')}</EmptyNote>
        ) : (
          <>
            {countLine ? <p className={kitStyles.small}>{countLine}.</p> : null}
            <List label={t('credDueForRenewal', 'Due for renewal')}>
              {a.results.map((x) => {
                const chip = alertLevelChip(x.level, tt, x.kind);
                return (
                  <ListRow
                    key={`${x.kind}-${x.record.uuid}`}
                    title={alertSentence(x, tt)}
                    subtitle={[x.record.number, dateText(x.dueOn)].filter(Boolean).join(' · ')}
                    extra={chip ? <Chip level={chip.level} text={chip.text} /> : undefined}
                    end={<ChevronIcon />}
                    onClick={() => onOpen(x.provider.uuid, { kind: x.kind, uuid: x.record.uuid })}
                  />
                );
              })}
            </List>
          </>
        )}
      </Section>

      <Section id="cred-staff" title={t('credStaff', 'Staff')} count={providers.data ? shown.length : undefined} bare>
        <Field
          type="search"
          label={t('credSearch', 'Search staff')}
          hideLabel
          placeholder={t('credSearchPh', 'Search by name or ID')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
          enterKeyHint="search"
        />
        {orderingOn ? (
          <ChipFilter<'active' | 'inactive'>
            label={t('credStaffFilter', 'Show staff')}
            options={[
              { key: 'active', label: t('credWorkingHere', 'Working here') },
              { key: 'inactive', label: t('credOrderingDeactivated', 'Deactivated') },
            ]}
            value={which}
            onChange={setWhich}
          />
        ) : null}
        {providers.error ? (
          <SectionError message={t('credStaffFailed', "The staff list didn't load. Try again.")} onRetry={providers.retry} error={providers.error} />
        ) : !providers.data ? (
          <SkeletonList rows={4} label={t('credStaffLoading', 'Loading staff')} />
        ) : providers.data.length === 0 ? (
          <EmptyNote>
            {onAddStaff
              ? t('credNoStaffAdd', 'No staff yet. Tap Add staff member to add the first one.')
              : t('credNoStaff', 'No staff yet. Staff come from the provider list: ask your clinic admin to add them.')}
          </EmptyNote>
        ) : shown.length === 0 && providers.behind ? (
          <SkeletonList rows={2} label={t('credStaffLoading', 'Loading staff')} />
        ) : shown.length === 0 && !q.trim() && which === 'inactive' ? (
          <EmptyNote>{t('credNoInactive', 'No deactivated staff. Deactivate someone from their page when they stop working here.')}</EmptyNote>
        ) : shown.length === 0 ? (
          <EmptyNote>{t('credNoMatch', 'No staff match “{{q}}”.', { q: q.trim() })}</EmptyNote>
        ) : (
          <List label={t('credStaff', 'Staff')} className={styles.staffList}>
            {shown.map((p) => {
              const st = staffStatusChip(p.status, tt);
              const dueKind = p.nextDue?.kind === 'application' ? 'application' : 'credential';
              const due = alertLevelChip(p.alertLevel, tt, dueKind);
              const ord =
                orderingOn && p.ordering?.state === 'deactivated'
                  ? t('credOrderingDeactivated', 'Deactivated')
                  : orderingOn && p.ordering?.state === 'not_credentialed'
                    ? t('credOrderingOff', 'Ordering off')
                    : null;
              const next = p.nextDue ? `${p.nextDue.label ?? ''} · ${dueWords(p.nextDue.daysLeft, dueKind, tt)}` : null;
              return (
                <ListRow
                  key={p.provider.uuid}
                  lead={<Avatar name={p.provider.display} toneKey={p.provider.uuid} />}
                  title={p.provider.display}
                  subtitle={[p.provider.identifier, next].filter(Boolean).join(' · ')}
                  extra={
                    <span className={styles.chips}>
                      {ord ? <Chip level="critical" text={ord} /> : null}
                      <Chip level={st.level} text={st.text} />
                      {due && (p.status !== 'expired' || dueKind === 'application') ? <Chip level={due.level} text={due.text} /> : null}
                    </span>
                  }
                  end={<ChevronIcon />}
                  onClick={() => onOpen(p.provider.uuid)}
                />
              );
            })}
          </List>
        )}
      </Section>
    </AppShell>
  );
}

/** Not for this role: the screen says so and asks the server nothing (Settings hides the entry too). */
export function CredentialingNoAccess() {
  const { t } = useTranslation();
  return (
    <AppShell title={t('credentialing', 'Credentialing')} back={{ label: t('settings', 'Settings'), to: -1, fallback: '/settings' }}>
      <Alert level="neutral" title={t('notForYourRole', 'Not available for your role.')}>
        {t('credNoAccessNote', 'Credentialing is for staff administrators. Ask your clinic admin if you need it.')}
      </Alert>
    </AppShell>
  );
}

export default function CredentialingHomeScreen() {
  const session = useSession();
  const allowed = canViewCredentials(session?.user);
  const alerts = useCredAlerts(allowed);
  // TASK-0085: on episodes >= 1.9.1 the list also carries deactivated staff (Inactive filter)
  const support = useOrderingSupport(allowed);
  const orderingOn = support === 'available';
  const providers = useCredProviders(allowed && support !== 'checking', orderingOn);
  // TASK-0088: Add staff member for Manage Credentials (credentialer, super_admin) on episodes >= 1.9.3
  const manage = canManageCredentials(session?.user);
  const canAdd = useAddStaffSupport(allowed && manage) === 'available';
  const [adding, setAdding] = useState(false);
  const personas = useStaffPersonas(canAdd && adding);
  // the one-time password lives ONLY here, until Done (never in the URL, router state, storage or SWR)
  const [added, setAdded] = useState<AddStaffReply | null>(null);
  const navigate = useNavigate();
  // BUG-0462: the new person is on the list at once, also while the list is slow to reload
  const staffAdded = useStaffAdded();
  if (!allowed) {
    return <CredentialingNoAccess />;
  }
  return (
    <>
      <CredentialingHomeView
        alerts={alerts}
        providers={providers}
        onOpen={(u, record) => navigate(`/settings/credentialing/${u}`, record ? { state: { openRecord: record } } : undefined)}
        orderingOn={orderingOn}
        onAddStaff={canAdd ? () => setAdding(true) : undefined}
      />
      <AddStaffSheet
        open={adding && !added}
        onClose={() => setAdding(false)}
        personas={personas}
        api={addStaffApi}
        onAdded={(r) => {
          setAdded(r);
          staffAdded(r);
        }}
        onAddedLater={staffAdded}
        onOpenPerson={(uuid) => {
          setAdding(false);
          navigate(`/settings/credentialing/${uuid}`);
        }}
      />
      {added ? (
        <NewLoginSheet
          reply={added}
          onDone={() => {
            const uuid = added.provider.uuid;
            const persona = added.account.persona;
            setAdded(null);
            setAdding(false);
            navigate(`/settings/credentialing/${uuid}`, { state: { added: true, persona } });
          }}
        />
      ) : null}
    </>
  );
}
