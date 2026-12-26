/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { EmptyNote, Section, SectionError, SectionNoAccess, SectionSkeleton } from '../components/section.component';
import { isPermissionDenied } from '../utils/errors';
import { List, ListRow } from '../kit/collections.component';
import { Button } from '../kit/primitives.component';
import type { EncounterLite } from '../resources/care-team.resource';
import type { Episode, EpisodeGroup } from '../resources/episodes.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatDisplayDate } from '../utils/format';
import { episodeName } from './episode-sheet.component';
import editStyles from './summary-edit.scss';

// TASK-0036 #12: Episodes of care on the summary. Open episodes first (name, since, what is in it), past ones behind
// "n past episodes". Tap = Notes for that episode. Head action: Start (no open episode) or Manage (end, change date),
// both open the existing episode sheet; nothing is written from this section.

export interface EpisodeCounts {
  notes: number;
  tests: number;
  other: number;
}

/** What is in an episode, by encounter type name (display only; e.g. "Visit Note", "Lab Results"). */
export function countEncounters(items: Array<EncounterLite>): EpisodeCounts {
  const c: EpisodeCounts = { notes: 0, tests: 0, other: 0 };
  for (const e of items) {
    if (/note/i.test(e.type)) {
      c.notes += 1;
    } else if (/lab|result|test/i.test(e.type)) {
      c.tests += 1;
    } else {
      c.other += 1;
    }
  }
  return c;
}

export default function EpisodesSection({
  episodes,
  groups,
  onOpen,
  onStart,
  onManage,
}: {
  episodes: TrackedResult<Array<Episode>>;
  /** Encounters grouped by episode (same data as the episode sheet). */
  groups?: Array<EpisodeGroup<EncounterLite>>;
  /** Tap an episode: its notes. */
  onOpen: (e: Episode) => void;
  /** No open episode: "Start" (episode.start). Absent = no button. */
  onStart?: () => void;
  /** An open episode: "Manage" (end it, change its start date). Absent = no button. */
  onManage?: () => void;
}) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const [showPast, setShowPast] = useState(false);
  const list = episodes.data;
  const open = (list ?? []).filter((e) => e.open);
  const past = (list ?? []).filter((e) => !e.open).sort((a, b) => (b.end ?? b.start).localeCompare(a.end ?? a.start));

  const line = (e: Episode) => {
    const items = groups?.find((g) => g.episode?.uuid === e.uuid)?.items ?? [];
    const c = countEncounters(items);
    const what = [
      c.notes === 1 ? t('oneNote', '1 note') : c.notes ? t('nNotes', '{{count}} notes', { defaultValue_one: '{{count}} note', count: c.notes }) : '',
      c.tests === 1 ? t('oneTest', '1 test') : c.tests ? t('nTests', '{{count}} tests', { defaultValue_one: '{{count}} test', count: c.tests }) : '',
      c.other ? t('nOther', '{{count}} other', { count: c.other }) : '',
    ].filter(Boolean);
    const when = e.open
      ? t('sinceDate', 'Since {{date}}', { date: formatDisplayDate(e.start) })
      : t('fromTo', '{{from}} to {{to}}', { from: formatDisplayDate(e.start), to: formatDisplayDate(e.end) });
    return [when, groups ? (what.length ? what.join(' · ') : none.say(t('nothingRecordedYet', 'Nothing recorded yet'))) : ''].filter(Boolean).join(' · ');
  };
  const row = (e: Episode) => (
    <ListRow
      key={e.uuid}
      title={episodeName(e, t)}
      subtitle={line(e)}
      extra={e.open ? <AlertBadge level="info">{t('episodeOpen', 'Open')}</AlertBadge> : <AlertBadge level="neutral">{t('episodeClosed', 'Closed')}</AlertBadge>}
      onClick={() => onOpen(e)}
      ariaLabel={t('openEpisodeNotes', '{{name}}, {{state}}, {{line}}. Open its notes', {
        name: episodeName(e, t),
        state: e.open ? t('episodeOpen', 'Open') : t('episodeClosed', 'Closed'),
        line: line(e),
        interpolation: { escapeValue: false },
      })}
    />
  );

  let content: React.ReactNode;
  let bare = false;
  if (episodes.error && !list && isPermissionDenied(episodes.error)) {
    content = <SectionNoAccess />; // TASK-0057: refused for this role, not a load error
  } else if (episodes.error && !list) {
    content = <SectionError message={t('episodesFailed', "Episodes didn't load. Try again.")} onRetry={episodes.retry} error={episodes.error} />;
  } else if (!list) {
    content = <SectionSkeleton lines={2} label={t('loadingEpisodes', 'Loading episodes')} />;
  } else if (!list.length) {
    content = <EmptyNote>{t('noEpisodes', 'No episodes of care.')}</EmptyNote>;
  } else {
    bare = true;
    content = (
      <>
        {open.length ? <List label={t('openEpisodes', 'Open episodes')}>{open.map(row)}</List> : <EmptyNote>{t('noOpenEpisode', 'No open episode.')}</EmptyNote>}
        {past.length ? (
          <div className={editStyles.actions}>
            <Button variant="ghost" size="sm" onClick={() => setShowPast((x) => !x)} aria-expanded={showPast}>
              {showPast
                ? t('hidePastEpisodes', 'Hide past episodes')
                : past.length === 1
                  ? t('onePastEpisode', '1 past episode')
                  : t('nPastEpisodes', '{{count}} past episodes', { count: past.length })}
            </Button>
          </div>
        ) : null}
        {showPast && past.length ? <List label={t('pastEpisodes', 'Past episodes')}>{past.map(row)}</List> : null}
      </>
    );
  }
  const action = open.length ? (
    onManage ? (
      <Button variant="ghost" size="sm" onClick={onManage} aria-haspopup="dialog" aria-label={t('manageEpisode', 'Manage episode of care')}>
        {t('manage', 'Manage')}
      </Button>
    ) : undefined
  ) : list && onStart ? (
    <Button variant="secondary" size="sm" onClick={onStart} aria-haspopup="dialog" aria-label={t('startEpisode', 'Start episode of care')}>
      {t('start', 'Start')}
    </Button>
  ) : undefined;
  return (
    <Section id="amrs-episodes" title={t('episodesOfCare', 'Episodes of care')} count={list?.length || undefined} bare={bare} action={action}>
      {content}
    </Section>
  );
}
