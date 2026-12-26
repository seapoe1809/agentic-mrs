/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { LeaveButton } from '../components/leave-button.component';
import { perOpening } from '../hooks/per-opening';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { NoneText, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { EncounterLite } from '../resources/care-team.resource';
import { type Episode, type EpisodeGroup, isEnrollmentConflict } from '../resources/episodes.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus, isOpenEnrollmentExists } from '../utils/errors';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';
import { todayIso } from './care-plan-section.component';
import styles from './patient-chart.scss';

// Episode of care (TASK-0029 on TASK-0031 H1/H2): one open episode at a time (core rule). Start date defaults to today
// and can be changed (not in the future). Notes and tests are grouped under the episode by link, or by its dates.

export const episodeName = (e: Episode, t: (k: string, d: string) => string) => e.title || t('episodeOfCare', 'Episode of care');

/** Header badge: "Episode: Chest pain work-up · since 3 Dec 2026". */
export function EpisodeBadge({ episode }: { episode?: Episode }) {
  const { t } = useTranslation();
  if (!episode) {
    return null;
  }
  return (
    <AlertBadge level="info">
      {t('episodeBadge', 'Episode: {{name}} · since {{date}}', { name: episodeName(episode, t), date: formatDisplayDate(episode.start) })}
    </AlertBadge>
  );
}

export interface EpisodeSheetProps {
  open: boolean;
  onClose: () => void;
  episodes: TrackedResult<Array<Episode>>;
  /** Encounters grouped by episode (for "In this episode"). */
  groups?: Array<EpisodeGroup<EncounterLite>>;
  online: boolean;
  canStart: boolean;
  canEnd: boolean;
  /** Start an episode. `replacing` = the open episode the user saw (it is ended first). The caller re-checks the server
   * right before writing and throws EnrollmentConflictError if the open episodes changed (BUG-0017). */
  onStart: (d: { date: string; title: string; replacing?: Episode }) => Promise<void>;
  onChangeStart: (e: Episode, date: string) => Promise<void>;
  onEnd: (e: Episode, date: string) => Promise<void>;
  /**
   * TASK-0037: opened by the chart assistant ("start an episode for antenatal care" / "end the episode"): opens on the
   * Start form with the name filled in, or on End for the open episode. The Start / End tap is still the only write.
   */
  preset?: { action: 'start' | 'end'; name?: string };
  /**
   * BUG-0104 (TASK-0052): the client uuid the Start form holds. An open episode with that uuid is this form's own start
   * whose reply was lost: the Start form does not treat it as "still open, it ends ..." (the next tap reads it back).
   */
  pendingUuid?: string;
}

type Mode = 'view' | 'start' | 'end';

function EpisodeSheetBody({ open, onClose, episodes, groups, online, canStart, canEnd, onStart, onChangeStart, onEnd, preset, pendingUuid }: EpisodeSheetProps) {
  const { t } = useTranslation();
  const ended = useEnded(episodes.readAt); // BUG-0478
  // BUG-0017: every open episode is shown (core allows overlaps; made on the desktop or another phone), each with End.
  const openEps = (episodes.data ?? []).filter((e) => e.open);
  const current = openEps[0];
  const others = openEps.slice(1);
  // BUG-0104: what the Start form must end first = the open episodes other than its own lost-reply start
  const startOpen = pendingUuid ? openEps.filter((e) => e.uuid !== pendingUuid) : openEps;
  const startCurrent = startOpen[0];
  const startOthers = startOpen.slice(1);
  const past = (episodes.data ?? []).filter((e) => !e.open);
  const [mode, setMode] = useState<Mode>('view');
  const [endTarget, setEndTarget] = useState<Episode | undefined>();
  const [date, setDate] = useState(todayIso());
  const [startDate, setStartDate] = useState('');
  const [title, setTitle] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden' | 'overlap' | 'changed'>('idle');
  const busy = useRef(false);
  useEffect(() => {
    if (open) {
      const endNow = preset?.action === 'end' && current;
      setMode(preset?.action === 'start' ? 'start' : endNow ? 'end' : current ? 'view' : 'start');
      setDate(todayIso());
      setStartDate(current?.start ?? '');
      setTitle(preset?.action === 'start' ? (preset.name?.trim().slice(0, 255) ?? '') : '');
      setEndTarget(endNow ? current : undefined);
      setState('idle');
    }
    // reset when the sheet opens only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open && mode === 'view' && current) {
      setStartDate(current.start);
    } else if (open && mode === 'view' && !current && episodes.data) {
      setMode('start');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.uuid, current?.start, episodes.data]);

  const today = todayIso();
  const run = async (fn: () => Promise<void>, close = true) => {
    if (busy.current) {
      return; // a second tap before React re-renders the disabled button
    }
    busy.current = true;
    setState('saving');
    try {
      await fn();
      setState('idle');
      if (close) {
        onClose();
      }
    } catch (e) {
      if (isEnrollmentConflict(e) || isOpenEnrollmentExists(e)) {
        // ours (fresh re-check) or the server's guard (400 agenticmrsepisodes.error.openEnrollmentExists): nothing new was opened
        // the open episodes changed on the server since the sheet opened: nothing was written; show the fresh list
        setMode('view');
        setState('changed');
      } else {
        const s = httpStatus(e);
        setState(s === 403 ? 'forbidden' : s === 400 ? 'overlap' : isNotConfirmed(e) ? 'unknown' : 'failed');
      }
    } finally {
      busy.current = false;
    }
  };
  const saving = state === 'saving';
  const future = date > today;
  const target = endTarget ?? current;
  const endBeforeStart = mode === 'end' && target ? date < target.start : false;
  // a new episode after an open one starts on or after the open one's start (it ends that day)
  const beforeCurrent = mode === 'start' && startCurrent ? date < startCurrent.start : false;
  const badStart = startDate > today;
  const inThis = current ? groups?.find((g) => g.episode?.uuid === current.uuid)?.items ?? [] : [];

  let footer: React.ReactNode;
  if (mode === 'start') {
    footer = (
      <>
        <LeaveButton saving={saving} onLeave={onClose} onClick={current ? () => setMode('view') : undefined}>
          {current ? t('back', 'Back') : t('cancel', 'Cancel')}
        </LeaveButton>
        <Button
          variant="primary"
          disabled={saving || !online || !date || future || beforeCurrent || startOthers.length > 0}
          // one open episode at a time: the caller re-reads the server, ends the open one on this date, then starts
          onClick={() => run(() => onStart({ date, title, replacing: startCurrent }))}
        >
          {saving ? t('saving', 'Saving…') : startCurrent ? t('endAndStart', 'End current and start') : t('startEpisode', 'Start episode')}
        </Button>
      </>
    );
  } else if (mode === 'end' && target) {
    footer = (
      <>
        <LeaveButton saving={saving} onLeave={onClose} onClick={() => (setEndTarget(undefined), setMode('view'))}>
          {t('back', 'Back')}
        </LeaveButton>
        <Button variant="danger" disabled={saving || !online || future || endBeforeStart} onClick={() => run(() => onEnd(target, date))}>
          {saving ? t('saving', 'Saving…') : t('endEpisode', 'End episode')}
        </Button>
      </>
    );
  } else {
    footer = <Button onClick={onClose}>{t('done', 'Done')}</Button>;
  }

  return (
    <Sheet open={open} onClose={onClose} title={t('episodeOfCare', 'Episode of care')} footer={footer}>
      <div className={styles.formGrid}>
        {preset && mode !== 'view' ? (
          <Alert level="info" role="status" title={t('draftFromAssistant', 'Draft from Assistant: review before saving')}>
            {mode === 'end'
              ? t('episodeEndDraftBody', 'Nothing changes until you tap End episode.')
              : startCurrent
                ? t('episodeReplaceDraftBody', 'Nothing is saved until you tap End current and start.')
                : t('episodeStartDraftBody', 'Nothing is saved until you tap Start episode.')}
          </Alert>
        ) : null}
        {episodes.error && !episodes.data ? (
          <SectionError message={t('episodesFailed', "Episodes didn't load. Try again.")} onRetry={episodes.retry} error={episodes.error} />
        ) : !episodes.data ? (
          <SkeletonList rows={2} label={t('loadingEpisodes', 'Loading episodes')} />
        ) : mode === 'start' ? (
          <>
            <p className={kitStyles.small}>
              {startCurrent
                ? t('startNewEpisodeNote', '"{{name}}" is still open. It ends on the start date of the new one.', { name: episodeName(startCurrent, t) })
                : t('episodeNote', 'An episode groups the notes and tests for one problem, e.g. a pregnancy or a cancer treatment.')}
            </p>
            <Field label={t('episodeTitle', 'Name (optional)')} value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} placeholder={t('episodeTitlePh', 'e.g. Chest pain work-up')} disabled={saving} />
            <Field
              label={t('startDate', 'Start date')}
              type="date"
              value={date}
              max={today}
              onChange={(e) => setDate(e.target.value)}
              hint={t('startDateHint', 'Today unless the episode began earlier.')}
              error={
                future
                  ? t('noFutureDate', 'The start date cannot be in the future.')
                  : beforeCurrent
                    ? t('newBeforeCurrent', 'Choose a date on or after {{date}}, when the open episode started.', { date: formatDisplayDate(startCurrent!.start) })
                    : undefined
              }
              disabled={saving}
            />
          </>
        ) : mode === 'end' && target ? (
          <>
            <p>{t('endEpisodeQ', 'End "{{name}}"?', { name: episodeName(target, t) })}</p>
            <Field
              label={t('endDate', 'End date')}
              type="date"
              value={date}
              min={target.start}
              max={today}
              onChange={(e) => setDate(e.target.value)}
              error={future ? t('noFutureEndDate', 'The end date cannot be in the future.') : endBeforeStart ? t('endBeforeStart', 'The end date is before the start date.') : undefined}
              disabled={saving}
            />
            <p className={kitStyles.small}>{t('endEpisodeNote', 'Notes and tests stay in the chart. Nothing is deleted.')}</p>
          </>
        ) : current ? (
          <>
            <p>
              <b>{episodeName(current, t)}</b>{' '}
              <AlertBadge level="info">{t('openSince', 'Open since {{date}}', { date: formatDisplayDate(current.start) })}</AlertBadge>
            </p>
            {canStart ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, alignItems: 'end' }}>
                <Field
                  label={t('startDate', 'Start date')}
                  type="date"
                  value={startDate}
                  max={today}
                  onChange={(e) => setStartDate(e.target.value)}
                  error={badStart ? t('noFutureDate', 'The start date cannot be in the future.') : undefined}
                  disabled={saving}
                />
                <Button
                  variant="secondary"
                  disabled={saving || !online || !startDate || badStart || startDate === current.start}
                  onClick={() => run(() => onChangeStart(current, startDate), false)}
                >
                  {t('saveDate', 'Save date')}
                </Button>
              </div>
            ) : null}
            <div className={styles.photoActions}>
              {ended(current.uuid) ? (
                <RowWaitBadge wait="saved" />
              ) : canEnd ? (
                <Button
                  variant="ghost"
                  onClick={() => (setDate(today), setEndTarget(current), setMode('end'))}
                  disabled={saving}
                  aria-label={others.length ? t('endEpisodeName', 'End {{name}}', { name: episodeName(current, t) }) : undefined}
                >
                  {t('endEpisode', 'End episode')}
                </Button>
              ) : null}
              {canStart && !others.length ? (
                <Button variant="ghost" onClick={() => (setDate(today), setMode('start'))} disabled={saving}>
                  {t('startNewEpisode', 'Start a new episode')}
                </Button>
              ) : null}
            </div>
            <div>
              <h3 className={styles.groupTitle}>{t('inThisEpisode', 'In this episode ({{count}})', { count: inThis.length })}</h3>
              {inThis.length ? (
                <ul className={styles.lines}>
                  {inThis.slice(0, 8).map((e) => (
                    <li key={e.uuid} className={styles.line}>
                      {e.type} <span className={styles.lineSub}>· {formatClinicalDateTime(e.datetime, t)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={kitStyles.small}><NoneText>{t('nothingInEpisode', 'No notes or tests since the start date yet.')}</NoneText></p>
              )}
            </div>
            {others.length ? (
              <div>
                <h3 className={styles.groupTitle}>{t('otherOpenEpisodes', 'Also open ({{count}})', { count: others.length })}</h3>
                <ul className={styles.lines}>
                  {others.map((e) => (
                    <li key={e.uuid} className={styles.line}>
                      <b>{episodeName(e, t)}</b>{' '}
                      <AlertBadge level="info">{t('openSince', 'Open since {{date}}', { date: formatDisplayDate(e.start) })}</AlertBadge>
                      {ended(e.uuid) ? (
                        <RowWaitBadge wait="saved" />
                      ) : canEnd ? (
                        <div>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => (setDate(today), setEndTarget(e), setMode('end'))}
                            disabled={saving}
                            aria-label={t('endEpisodeName', 'End {{name}}', { name: episodeName(e, t) })}
                          >
                            {t('endEpisode', 'End episode')}
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
        {mode !== 'start' && past.length ? (
          <div>
            <h3 className={styles.groupTitle}>{t('pastEpisodes', 'Past episodes')}</h3>
            <ul className={styles.lines}>
              {past.slice(0, 5).map((e) => (
                <li key={e.uuid} className={styles.line}>
                  {episodeName(e, t)} <span className={styles.lineSub}>· {formatDisplayDate(e.start)} – {formatDisplayDate(e.end)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {!online ? <p className={kitStyles.small}>{t('offlineSave', 'Offline. Connect to save.')}</p> : null}
        {mode === 'view' && others.length ? (
          <Alert
            level="warning"
            role="status"
            title={t('severalOpenEpisodes', '{{count}} episodes are open. Only one should be. End the ones that are finished before starting a new one.', { count: openEps.length })}
          />
        ) : null}
        {state === 'changed' ? (
          <Alert
            level="warning"
            role="alert"
            title={t('episodesChanged', 'Not saved: this patient already has an open episode of care (started on another device). The list is updated. Check it, then try again.')}
          />
        ) : null}
        {state === 'overlap' ? (
          <Alert level="warning" role="alert" title={t('episodeOverlap', 'The server did not accept these dates: they overlap another episode. Choose another date.')} />
        ) : null}
        {state === 'unknown' ? <NotConfirmed safeAgain={mode === 'start'} /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('notSavedTryAgain', 'Not saved. The server did not respond. Try again.')} /> : null}
        {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('noAccessSave', "You don't have access to change this. Ask your clinic admin.")} /> : null}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const EpisodeSheet = perOpening(EpisodeSheetBody, (p) => ({ open: p.open }));
