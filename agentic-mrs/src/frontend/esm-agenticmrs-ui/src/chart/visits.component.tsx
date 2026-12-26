/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useState } from 'react';
import dayjs from 'dayjs';
import { useNone } from '../hooks/useNone';
import { useCurrentSWRInfinite } from '../resources/list-currency';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import { useNavigate } from 'react-router-dom';
import { openmrsFetch } from '../utils/server-text';
import { wsPath } from '../resources/paging';
import { NOTE_SECTIONS, SECTION_HEADINGS, notePreview, parseNoteText } from '../resources/clinical-note.resource';
import { useTranslation } from '../utils/i18n';
import { usePatient } from '../utils/server-text';
import { AlertBadge } from '../components/alert.component';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { displayName } from '../components/patient-banner-compact.component';
import { NoneText, EmptyLine, SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import PatientHeader from '../screens/patient-header.component';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type EncounterRow,
  type ObsLine,
  type VisitPages,
  type VisitRow,
  useEncounterObs,
} from '../resources/visits-history.resource';
import styles from './chart.scss';
import { VisitSummaryButton } from './visit-summary.component';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';

// ---------------- TASK-0039 #10: what happened in each visit (diagnoses, note, orders, results, vitals) ----------------

export interface VisitSummary {
  diagnoses: Array<{ name: string; primary: boolean; confirmed: boolean }>;
  notes: Array<{ encounterUuid: string; text: string }>;
  orders: Array<string>;
  results: number;
  vitals: boolean;
}

export type RichVisitRow = VisitRow & { summary: VisitSummary };

interface RestRichEncounter {
  uuid: string;
  encounterDatetime: string;
  voided?: boolean;
  encounterType?: { uuid?: string; display?: string };
  encounterProviders?: Array<{ provider?: { display?: string } }>;
  diagnoses?: Array<{ display?: string; voided?: boolean; rank?: number; certainty?: string }>;
  orders?: Array<{ uuid: string; display?: string; voided?: boolean; action?: string; concept?: { display?: string } }>;
  obs?: Array<{ uuid: string; voided?: boolean; concept?: { uuid?: string }; value?: unknown }>;
}
interface RestRichVisit {
  uuid: string;
  visitType?: { display?: string };
  startDatetime: string;
  stopDatetime?: string | null;
  location?: { display?: string } | null;
  encounters?: Array<RestRichEncounter>;
}

export const RICH_VISIT_REP =
  'custom:(uuid,visitType:(display),startDatetime,stopDatetime,location:(display),encounters:(uuid,encounterDatetime,voided,encounterType:(uuid,display),encounterProviders:(provider:(display)),diagnoses:(display,voided,rank,certainty),orders:(uuid,display,voided,action,concept:(display)),obs:(uuid,voided,concept:(uuid),value)))';

/** "(NEW) Metformin 1000mg: 1000 mg …" -> "Metformin 1000mg" (the order's own name, as the server displays it). */
export const orderName = (o: { display?: string; concept?: { display?: string } }) =>
  (o.display ?? '').replace(/^\(\w+\)\s*/, '').split(':')[0].trim() || o.concept?.display || '';

const providerName = (d?: string) => (d ?? '').replace(/^\S+\s-\s/, '').trim();

export function mapRichVisit(v: RestRichVisit, cfg: { noteEncounterTypeUuid?: string; noteConceptUuid?: string; sectionConceptUuids?: Array<string> }): RichVisitRow {
  const encs = (v.encounters ?? []).filter((e) => !e.voided);
  const isVitals = (e: RestRichEncounter) => /vital/i.test(e.encounterType?.display ?? '');
  const isNote = (e: RestRichEncounter) =>
    (cfg.noteEncounterTypeUuid && e.encounterType?.uuid === cfg.noteEncounterTypeUuid) || /note/i.test(e.encounterType?.display ?? '');
  const sectionIds = new Set(cfg.sectionConceptUuids ?? []);
  const diagnoses = encs
    .flatMap((e) => e.diagnoses ?? [])
    .filter((d) => !d.voided && d.display)
    .map((d) => ({ name: d.display!, primary: d.rank === 1, confirmed: d.certainty === 'CONFIRMED' }))
    .filter((d, i, all) => all.findIndex((x) => x.name === d.name) === i)
    .sort((a, b) => Number(b.primary) - Number(a.primary));
  const notes = encs
    .filter(isNote)
    .map((e) => {
      const ob = (e.obs ?? []).find((o) => !o.voided && o.concept?.uuid === cfg.noteConceptUuid) ?? (e.obs ?? []).find((o) => !o.voided && typeof o.value === 'string');
      return { encounterUuid: e.uuid, text: typeof ob?.value === 'string' ? ob.value : '' };
    })
    .filter((n) => n.text);
  const orders = encs
    .flatMap((e) => e.orders ?? [])
    .filter((o) => !o.voided && o.action !== 'DISCONTINUE')
    .map(orderName)
    .filter((n, i, all) => n && all.indexOf(n) === i);
  const results = encs
    .filter((e) => !isVitals(e) && !isNote(e))
    .flatMap((e) => e.obs ?? [])
    .filter((o) => !o.voided && !sectionIds.has(o.concept?.uuid ?? '') && o.concept?.uuid !== cfg.noteConceptUuid).length;
  return {
    uuid: v.uuid,
    type: v.visitType?.display ?? '',
    start: v.startDatetime,
    stop: v.stopDatetime ?? undefined,
    location: v.location?.display,
    encounters: encs
      .map((e) => ({
        uuid: e.uuid,
        datetime: e.encounterDatetime,
        type: e.encounterType?.display ?? '',
        providers: (e.encounterProviders ?? []).map((p) => providerName(p.provider?.display)).filter(Boolean),
      }))
      .sort((a, b) => b.datetime.localeCompare(a.datetime)),
    summary: { diagnoses, notes, orders, results, vitals: encs.some(isVitals) },
  };
}

/** Visits newest first (active first) with what happened in each, one REST page at a time. */
export function usePatientVisitSummaries(patientUuid: string, pageSize = 10): VisitPages & { data: Array<RichVisitRow> | undefined } {
  const config = useConfig<{ visitNote?: { encounterTypeUuid?: string; noteConceptUuid?: string; sectionConcepts?: Record<string, string> } }>();
  const cfg = {
    noteEncounterTypeUuid: config?.visitNote?.encounterTypeUuid,
    noteConceptUuid: config?.visitNote?.noteConceptUuid,
    sectionConceptUuids: Object.values(config?.visitNote?.sectionConcepts ?? {}).filter(Boolean),
  };
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const first = `${restBaseUrl}/visit?patient=${patientUuid}&includeInactive=true&limit=${pageSize}&v=${RICH_VISIT_REP}`;
  const { data, error, isLoading, isValidating, size, setSize, mutate, updating } = useCurrentSWRInfinite<{ results: Array<RestRichVisit>; links?: Array<{ rel: string; uri: string }> }, Error>(
    (index, prev) => {
      if (!patientUuid) {
        return null;
      }
      if (index === 0) {
        return first;
      }
      const next = prev?.links?.find((l) => l.rel === 'next')?.uri;
      return next ? wsPath(next) : null;
    },
    (url: string) => openmrsFetch<{ results: Array<RestRichVisit> }>(url).then((r) => r.data),
    // BUG-0077: the newest page is asked again on every revalidation (screen opened): a reading or visit saved on
    // another phone shows without a reload. Only "Show more" pages stay cached.
    { onSuccess: () => setSavedAt(new Date()), shouldRetryOnError: false, revalidateFirstPage: true },
  );
  const rows = data
    ?.flatMap((p) => p.results ?? [])
    .map((v) => mapRichVisit(v, cfg))
    .sort((a, b) => Number(Boolean(a.stop)) - Number(Boolean(b.stop)) || b.start.localeCompare(a.start));
  const last = data?.[data.length - 1];
  const loadMore = useCallback(() => setSize(size + 1), [setSize, size]);
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return {
    data: rows,
    error,
    isLoading: Boolean(patientUuid) && isLoading,
    loadingMore: isValidating && Boolean(data) && size > (data?.length ?? 0),
    hasMore: Boolean(last?.links?.some((l) => l.rel === 'next')),
    loadMore: () => {
      loadMore();
    },
    retry,
    savedAt,
    updating,
  };
}

/** A saved note with its own headings (Subjective … Plan) only: the section obs that repeat it are not shown. */
export function NoteSheet({ note, onClose, kicker }: { note: { text: string } | null; onClose: () => void; kicker?: string }) {
  const { t } = useTranslation();
  const parsed = note ? parseNoteText(note.text) : undefined;
  return (
    <Sheet open={Boolean(note)} onClose={onClose} title={t('visitNote', 'Visit note')} kicker={kicker}>
      {parsed?.structured ? (
        <dl className={styles.lbNote} data-testid="note-sections">
          {NOTE_SECTIONS.filter((k) => parsed.sections[k]).map((k) => (
            <div key={k}>
              <dt>{SECTION_HEADINGS[k]}</dt>
              <dd>{parsed.sections[k]}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className={styles.lbNoteText}>{note?.text}</p>
      )}
    </Sheet>
  );
}

export interface VisitsViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  activeVisit?: ActiveVisit | null;
  visits: VisitPages & { data: Array<VisitRow | RichVisitRow> | undefined };
  /** Observations of the opened encounter (injected for tests). */
  useObs?: (encounterUuid: string | undefined) => TrackedResult<Array<ObsLine>>;
  now?: Date;
}

/** "45 min", "2 h 5 min" from start/stop (display only). */
function duration(start: string, stop: string): string {
  const mins = Math.max(0, dayjs(stop).diff(dayjs(start), 'minute'));
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
}

function EncounterSheet({
  encounter,
  onClose,
  useObs,
}: {
  encounter: EncounterRow | null;
  onClose: () => void;
  useObs: VisitsViewProps['useObs'];
}) {
  const { t } = useTranslation();
  const obs = useObs!(encounter?.uuid);
  let body: React.ReactNode;
  if (obs.error) {
    body = (
      <SectionError message={t('encounterFailed', "This encounter didn't load. Try again.")} onRetry={obs.retry} error={obs.error} />
    );
  } else if (!obs.data) {
    body = <SkeletonList rows={4} label={t('loadingEncounter', 'Loading encounter')} />;
  } else if (obs.data.length === 0) {
    body = <EmptyLine>{t('noObsInEncounter', 'Nothing was recorded in this encounter.')}</EmptyLine>;
  } else if (obs.data.some((o) => parseNoteText(o.value).structured)) {
    // TASK-0039 #10: a structured note shows its own headings once; the section obs that repeat it are hidden
    const parsed = parseNoteText(obs.data.find((o) => parseNoteText(o.value).structured)!.value);
    body = (
      <dl className={styles.lbNote} data-testid="note-sections">
        {NOTE_SECTIONS.filter((k) => parsed.sections[k]).map((k) => (
          <div key={k}>
            <dt>{SECTION_HEADINGS[k]}</dt>
            <dd>{parsed.sections[k]}</dd>
          </div>
        ))}
      </dl>
    );
  } else {
    body = (
      <dl className={kitStyles.small} style={{ display: 'grid', gap: 10, margin: 0 }}>
        {obs.data.map((o) => (
          <div key={o.uuid}>
            <dt style={{ fontWeight: 600, color: 'var(--ink)' }}>{o.name}</dt>
            {o.members ? (
              <dd style={{ margin: '4px 0 0' }}>
                <dl style={{ display: 'grid', gap: 4, margin: 0 }}>
                  {o.members.map((m, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                      <dt>{m.name}</dt>
                      <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>{m.value}</dd>
                    </div>
                  ))}
                </dl>
              </dd>
            ) : (
              <dd style={{ margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>{o.value}</dd>
            )}
          </div>
        ))}
      </dl>
    );
  }
  return (
    <Sheet
      open={Boolean(encounter)}
      onClose={onClose}
      title={encounter?.type ?? ''}
      kicker={
        encounter ? [formatClinicalDateTime(encounter.datetime, t), ...encounter.providers].join(' · ') : undefined
      }
    >
      {body}
    </Sheet>
  );
}

/**
 * Visit history (TASK-0026 P1; desktop "Visits"). Newest first, the active visit on top; each visit lists its
 * encounters; tapping one opens its recorded values in a sheet. Read only.
 */
export function VisitsView({
  patientUuid,
  patient,
  patientLoading,
  activeVisit,
  visits,
  useObs = useEncounterObs,
  now,
}: VisitsViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const [openEnc, setOpenEnc] = useState<EncounterRow | null>(null);
  const [openNote, setOpenNote] = useState<{ text: string; when: string } | null>(null);
  const [details, setDetails] = useState<Record<string, boolean>>({});
  const name = patient ? displayName(patient) : '';
  const navigate = useNavigate();
  const go = (seg: string) => navigate(`/patient/${encodeURIComponent(patientUuid)}/${seg}`);

  const summaryBlock = (v: RichVisitRow) => {
    const s = v.summary;
    const when = formatDisplayDate(v.start);
    const links: Array<React.ReactNode> = [];
    if (s.notes.length) {
      links.push(
        <Button key="n" variant="ghost" size="sm" onClick={() => setOpenNote({ text: s.notes[0].text, when })}>
          {s.notes.length === 1 ? t('oneNote', '1 note') : t('visitNNotes', '{{n}} notes', { n: s.notes.length })}
        </Button>,
      );
    }
    if (s.orders.length) {
      links.push(
        <Button key="o" variant="ghost" size="sm" onClick={() => go('orders')}>
          {s.orders.length === 1 ? t('oneOrder', '1 order') : t('nOrders', '{{n}} orders', { n: s.orders.length })}
        </Button>,
      );
    }
    if (s.results) {
      links.push(
        <Button key="r" variant="ghost" size="sm" onClick={() => go('results')}>
          {s.results === 1 ? t('oneResult', '1 result') : t('visitNResults', '{{n}} results', { n: s.results })}
        </Button>,
      );
    }
    if (s.vitals) {
      links.push(
        <Button key="v" variant="ghost" size="sm" onClick={() => go('vitals/history')}>
          {t('vitalsWord', 'Vitals')}
        </Button>,
      );
    }
    const preview = s.notes[0] ? notePreview(s.notes[0].text, 140).preview : '';
    return (
      <>
        <p className={styles.lbLine} data-testid="visit-diagnoses">
          <span className={styles.lbLabel}>{t('diagnosesLabel', 'Diagnoses')}</span>{' '}
          {s.diagnoses.length
            ? s.diagnoses
                .map((d) => [d.name, d.primary ? t('primaryWord', 'primary') : '', d.confirmed ? '' : t('provisionalWord', 'provisional')].filter(Boolean).join(', '))
                .join(' · ')
            : none.say(t('noDiagnosesRecorded', 'None recorded'))}
        </p>
        {preview ? (
          <p className={styles.lbLine} data-testid="visit-note-preview">
            <span className={styles.lbLabel}>{t('noteLabel', 'Note')}</span> {preview}
          </p>
        ) : null}
        {s.orders.length ? (
          <p className={styles.lbLine} data-testid="visit-orders">
            <span className={styles.lbLabel}>{t('ordersLabel', 'Orders')}</span> {s.orders.slice(0, 3).join(', ')}
            {s.orders.length > 3 ? ` ${t('andNMore', '+{{n}} more', { n: s.orders.length - 3 })}` : ''}
          </p>
        ) : null}
        {links.length ? (
          <div className={styles.lbLinks} data-testid="visit-counts">
            {links}
          </div>
        ) : null}
      </>
    );
  };

  const visitCard = (v: VisitRow | RichVisitRow) => {
    const rich = 'summary' in v;
    const showEncounters = !rich || Boolean(details[v.uuid]);
    const active = !v.stop;
    const when = active
      ? t('visitStartedWhen', 'Started {{when}}', { when: formatClinicalDateTime(v.start, t, now) })
      : `${formatDisplayDate(v.start)} · ${duration(v.start, v.stop!)}`;
    return (
      <Section
        key={v.uuid}
        title={v.type || t('visit', 'Visit')}
        meta={active ? <AlertBadge level="info">{t('activeVisit', 'Active')}</AlertBadge> : undefined}
      >
        <Card style={{ display: 'grid', gap: 8 }}>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {[when, v.location].filter(Boolean).join(' · ')}
          </p>
          {rich ? summaryBlock(v as RichVisitRow) : null}
          {/* TASK-0041 #8: print / share what happened in this visit */}
          <div>
            <VisitSummaryButton patientUuid={patientUuid} patient={patient} visitUuid={v.uuid} />
          </div>
          {rich && v.encounters.length ? (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showEncounters}
              onClick={() => setDetails((x) => ({ ...x, [v.uuid]: !showEncounters }))}
            >
              {showEncounters ? t('hideDetails', 'Hide details') : t('detailsN', 'Details ({{count}} encounters)', { count: v.encounters.length, defaultValue_one: 'Details ({{count}} encounter)' })}
            </Button>
          ) : null}
          {!showEncounters ? null : v.encounters.length ? (
            <List label={t('encountersOf', 'Encounters in this visit')}>
              {v.encounters.map((e) => (
                <ListRow
                  key={e.uuid}
                  title={e.type}
                  subtitle={[formatClinicalDateTime(e.datetime, t, now), e.providers.join(', ')]
                    .filter(Boolean)
                    .join(' · ')}
                  onClick={() => setOpenEnc(e)}
                  ariaLabel={t('openEncounter', 'Open {{type}}, {{when}}', {
                    type: e.type,
                    when: formatClinicalDateTime(e.datetime, t, now),
                    interpolation: { escapeValue: false },
                  })}
                />
              ))}
            </List>
          ) : (
            <p className={kitStyles.small} style={{ margin: 0 }}>
              <NoneText>{t('noEncounters', 'Nothing recorded in this visit.')}</NoneText>
            </p>
          )}
        </Card>
      </Section>
    );
  };

  let body: React.ReactNode;
  if (visits.error) {
    body = (
      <SectionError blocking message={t('visitsFailed', "Visits didn't load. Try again.")} onRetry={visits.retry} error={visits.error} />
    );
  } else if (visits.isLoading || !visits.data) {
    body = <SkeletonList rows={4} label={t('loadingVisits', 'Loading visits')} />;
  } else if (visits.data.length === 0) {
    body = <EmptyLine>{t('noVisits', 'No visits recorded for this patient yet.')}</EmptyLine>;
  } else {
    body = (
      <>
        {visits.data.map(visitCard)}
        {visits.hasMore ? (
          <Button onClick={visits.loadMore} disabled={visits.loadingMore} style={{ justifySelf: 'center' }}>
            {visits.loadingMore ? t('loading', 'Loading…') : t('showOlderVisits', 'Show older visits')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <AppShell
      title={t('visits', 'Visits')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={activeVisit} />
      {body}
      <EncounterSheet encounter={openEnc} onClose={() => setOpenEnc(null)} useObs={useObs} />
      <NoteSheet note={openNote} onClose={() => setOpenNote(null)} kicker={openNote?.when} />
    </AppShell>
  );
}

export default function VisitsScreen({ patientUuid }: { patientUuid: string }) {
  const { patient, isLoading } = usePatient(patientUuid);
  return (
    <VisitsView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      activeVisit={useActiveVisit(patientUuid).data}
      visits={usePatientVisitSummaries(patientUuid)}
    />
  );
}
