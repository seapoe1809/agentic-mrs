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
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, EmptyNote, Section as SummarySection, SectionError } from '../components/section.component';
import { Button, Tile, kitStyles } from '../kit/primitives.component';
import { List, Section, SkeletonList } from '../kit/collections.component';
import { httpStatus } from '../utils/errors';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type ConsultFeature, ConsultRow, useConsultFeature, useTargetLine } from '../components/consult.component';
import { type ConsultItem, type ConsultList, byUrgency, consultNews, isOpen, patientConsultsUrl, useConsultList } from '../resources/consult.resource';

// TASK-0072: the consult lists that sit on other screens (light: Today, Tasks and the summary load this, not the consult
// screen): Today tiles, Tasks sections ("Consults for me", "My consult requests") and the answered / declined alert, and
// the patient chart's Consults section. Spec: docs/design/screens/consults.md.

export const consultPath = (uuid: string) => `/consult/${encodeURIComponent(uuid)}`;
export const consultInboxPath = '/consults';
export const myConsultsPath = '/consults/mine';
export const patientConsultsPath = (patientUuid: string) => `/patient/${encodeURIComponent(patientUuid)}/consults`;
export const requestConsultPath = (patientUuid: string) => `/patient/${encodeURIComponent(patientUuid)}/consults/new`;
/** The consult note: the visit-note composer for that patient, answering this consult (ADR 0017 §5). */
export const answerConsultPath = (row: Pick<ConsultItem, 'patientUuid' | 'uuid'>) =>
  `/patient/${encodeURIComponent(row.patientUuid)}/notes/new?consult=${encodeURIComponent(row.uuid)}`;

const SHOWN = 5;

export function ConsultListBody({
  list,
  rows,
  loadingLabel,
  failedText,
  empty,
  render,
}: {
  list: TrackedResult<ConsultList>;
  rows?: Array<ConsultItem>;
  loadingLabel: string;
  failedText: string;
  empty: React.ReactNode;
  render: (rows: Array<ConsultItem>) => React.ReactNode;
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

// ---------------- Tasks ----------------

/** Tasks: "Consults for me" (emergency first, then urgent, then oldest) for a consultant. Nothing when the side is off. */
export function ConsultsForMeSection({ feature, now }: { feature: ConsultFeature; now?: Date }) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  if (!feature.canRespond) {
    return null;
  }
  const total = feature.inbox.data?.total;
  const rows = feature.inbox.data ? byUrgency(feature.inbox.data.rows) : undefined;
  return (
    <div id="amrs-consults">
      <Section title={t('consultsForMe', 'Consults for me')} meta={none.count(total)}>
        <ConsultListBody
          list={feature.inbox}
          rows={rows}
          loadingLabel={t('consultsLoading', 'Loading consults')}
          failedText={t('consultsForMeFailed', "Consults for you didn't load. Try again.")}
          empty={<EmptyLine>{t('consultsForMeEmpty', 'No consults are waiting for you.')}</EmptyLine>}
          render={(r) => (
            <>
              <List label={t('consultsForMe', 'Consults for me')}>
                {r.slice(0, SHOWN).map((x) => (
                  <ConsultRow key={x.uuid} row={x} mode="inbox" now={now} onOpen={() => navigate(consultPath(x.uuid))} />
                ))}
              </List>
              {(total ?? r.length) > SHOWN ? (
                <Button variant="ghost" onClick={() => navigate(consultInboxPath)}>
                  {t('consultOpenAll', 'Open all {{count}}', { count: total ?? r.length })}
                </Button>
              ) : null}
            </>
          )}
        />
      </Section>
    </div>
  );
}

/** My consult requests, news first (answered / declined), then open ones. */
export function mineOrder(rows: Array<ConsultItem>, now?: Date): Array<ConsultItem> {
  const news = consultNews(rows, now);
  const ids = new Set(news.map((r) => r.uuid));
  return [...news, ...rows.filter((r) => !ids.has(r.uuid) && isOpen(r))];
}

/** Tasks: "My consult requests" for a requester: answers and declines first, then the open ones. */
export function MyConsultRequestsSection({ feature, now }: { feature: ConsultFeature; now?: Date }) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  if (!feature.canRequest) {
    return null;
  }
  const rows = feature.mine.data ? mineOrder(feature.mine.data.rows, now) : undefined;
  return (
    <div id="amrs-consults-mine">
      <Section title={t('myConsultRequests', 'My consult requests')} meta={none.count(rows?.length)}>
        <ConsultListBody
          list={feature.mine}
          rows={rows}
          loadingLabel={t('consultsLoadingMine', 'Loading your consult requests')}
          failedText={t('myConsultsFailed', "Your consult requests didn't load. Try again.")}
          empty={<EmptyLine>{t('myConsultsEmpty', 'Nothing open. Consults you request show here until they are answered.')}</EmptyLine>}
          render={(r) => (
            <>
              <List label={t('myConsultRequests', 'My consult requests')}>
                {r.slice(0, SHOWN).map((x) => (
                  <ConsultRow key={x.uuid} row={x} mode="mine" now={now} onOpen={() => navigate(consultPath(x.uuid))} />
                ))}
              </List>
              <Button variant="ghost" onClick={() => navigate(myConsultsPath)}>
                {t('consultSeeAllMine', 'All my consult requests')}
              </Button>
            </>
          )}
        />
      </Section>
    </div>
  );
}

/** Top of Tasks while a consult I asked for was answered or declined (the requester's notification, ADR 0017 §8). */
export function ConsultNewsAlert({ feature, now }: { feature: ConsultFeature; now?: Date }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const target = useTargetLine();
  const news = feature.canRequest && feature.mine.data ? consultNews(feature.mine.data.rows, now) : [];
  if (!news.length) {
    return null;
  }
  const one = news.length === 1 ? news[0] : undefined;
  const declined = one?.status === 'DECLINED';
  return (
    <Alert
      level={declined ? 'warning' : 'info'}
      role="status"
      title={
        one
          ? declined
            ? t('consultNewsDeclined', '{{target}} declined your consult for {{patient}}.', { target: target(one), patient: one.patientName, interpolation: { escapeValue: false } })
            : t('consultNewsAnswered', '{{target}} answered your consult for {{patient}}.', { target: target(one), patient: one.patientName, interpolation: { escapeValue: false } })
          : t('consultNewsN', '{{count}} of your consults were answered or declined.', { defaultValue_one: '{{count}} of your consults was answered or declined.', count: news.length })
      }
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => (one ? navigate(consultPath(one.uuid)) : document.getElementById('amrs-consults-mine')?.scrollIntoView({ block: 'start' }))}
        >
          {one ? (declined ? t('consultSeeWhy', 'See why') : t('consultReadAnswer', 'Read the answer')) : t('consultSeeThem', 'See them')}
        </Button>
      }
    >
      {one && declined && one.declineReason ? t('consultReasonLine', 'Reason: {{reason}}', { reason: one.declineReason, interpolation: { escapeValue: false } }) : undefined}
    </Alert>
  );
}

// ---------------- Today ----------------

export function ConsultTiles({ feature, now }: { feature: ConsultFeature; now?: Date }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dash = '–';
  const tiles: Array<React.ReactNode> = [];
  if (feature.canRespond) {
    const rows = feature.inbox.data?.rows ?? [];
    const n = currentCount(feature.inbox, feature.inbox.data?.total);
    const emergency = rows.filter((r) => r.urgency === 'EMERGENCY').length;
    const urgent = rows.filter((r) => r.urgency === 'URGENT').length;
    tiles.push(
      <Tile
        key="for-me"
        label={t('consultsForMe', 'Consults for me')}
        value={n ?? dash}
        tone="var(--olive)"
        critical={emergency > 0}
        aside={
          emergency ? (
            <AlertBadge level="critical">{t('consultNEmergency', '{{count}} emergency', { count: emergency })}</AlertBadge>
          ) : urgent ? (
            <AlertBadge level="warning">{t('consultNUrgent', '{{count}} urgent', { count: urgent })}</AlertBadge>
          ) : n === 0 ? (
            <AlertBadge level="success">{t('none', 'None')}</AlertBadge>
          ) : undefined
        }
        onClick={() => navigate(consultInboxPath)}
        ariaLabel={
          n === undefined
            ? t('consultTileLoading', 'Consults for me. Open the list.')
            : t('consultTileN', '{{count}} consults waiting for you, {{emergency}} emergency, {{urgent}} urgent. Open the list.', {
                defaultValue_one: '{{count}} consult waiting for you, {{emergency}} emergency, {{urgent}} urgent. Open the list.',
                count: n,
                emergency,
                urgent,
              })
        }
      >
        <span className={kitStyles.small}>{t('consultTileSub', 'Colleagues asking for your opinion')}</span>
      </Tile>,
    );
  }
  if (feature.canRequest) {
    const rows = feature.mine.data?.rows ?? [];
    const news = consultNews(rows, now).length;
    const open = currentCount(feature.mine, feature.mine.data ? rows.filter(isOpen).length : undefined) ?? dash;
    tiles.push(
      <Tile
        key="mine"
        label={t('myConsultRequests', 'My consult requests')}
        value={open}
        tone="var(--sage)"
        aside={news ? <AlertBadge level="info">{t('consultNNews', '{{count}} answered or declined', { count: news })}</AlertBadge> : undefined}
        onClick={() => navigate('/tasks#consults-mine')}
        ariaLabel={t('consultMineTile', 'My consult requests: {{open}} open, {{news}} answered or declined. Open tasks.', { open, news })}
      >
        <span className={kitStyles.small}>{t('consultMineTileSub', 'Open, waiting for an answer')}</span>
      </Tile>,
    );
  }
  return tiles.length ? <div className={kitStyles.grid2}>{tiles}</div> : null;
}

// ---------------- the patient chart ----------------

/**
 * Summary › Consults: this patient's open consults and recent outcomes (first 3), "All consults" and "Request a
 * consult". Nothing at all when the feature is off (older module, no privilege), so nobody reads an absent section as
 * "no consults".
 */
export function PatientConsultsSection({
  patientUuid,
  feature,
  enabled = true,
  deceased,
  now,
}: {
  patientUuid: string;
  feature: ConsultFeature;
  /** Below-the-fold reads start when the section is near (summary load phases). */
  enabled?: boolean;
  deceased?: boolean;
  now?: Date;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useConsultList(feature.on && enabled && patientUuid ? patientConsultsUrl(feature.path, patientUuid) : null);
  if (!feature.on || httpStatus(list.error) === 404 || httpStatus(list.error) === 403) {
    return null;
  }
  const rows = list.data?.rows ?? [];
  const shown = [...rows.filter(isOpen), ...rows.filter((r) => !isOpen(r))].slice(0, 3);
  const open = rows.filter(isOpen).length;
  const request =
    feature.canRequest && !deceased ? (
      <Button size="sm" variant="secondary" onClick={() => navigate(requestConsultPath(patientUuid))}>
        {t('consultRequestShort', 'Request')}
      </Button>
    ) : undefined;
  return (
    <SummarySection id="amrs-consults-chart" title={t('consults', 'Consults')} count={list.data ? open : undefined} action={request}>
      {list.error && !list.data ? (
        <SectionError message={t('consultsChartFailed', "This patient's consults didn't load. Try again.")} onRetry={list.retry} error={list.error} />
      ) : !list.data ? (
        <SkeletonList rows={1} label={t('consultsLoadingPatient', "Loading this patient's consults")} />
      ) : !rows.length ? (
        <EmptyNote>{t('consultsChartEmpty', 'No consults for this patient.')}</EmptyNote>
      ) : (
        <>
          <List label={t('consults', 'Consults')}>
            {shown.map((r) => (
              <ConsultRow key={r.uuid} row={r} mode="patient" now={now} onOpen={() => navigate(consultPath(r.uuid))} />
            ))}
          </List>
          {rows.length > shown.length ? (
            <Button variant="ghost" onClick={() => navigate(patientConsultsPath(patientUuid))}>
              {t('consultsAllN', 'All consults ({{count}})', { count: list.data.total })}
            </Button>
          ) : null}
        </>
      )}
    </SummarySection>
  );
}

/**
 * The summary's own mount point: the feature (the services probe) is asked only once this is rendered, i.e. when the
 * summary's below-the-fold phase reaches it, so the first summary reads are unchanged.
 */
export function SummaryConsults({ patientUuid, deceased }: { patientUuid: string; deceased?: boolean }) {
  const feature = useConsultFeature({ lists: false });
  return <PatientConsultsSection patientUuid={patientUuid} feature={feature} deceased={deceased} />;
}
