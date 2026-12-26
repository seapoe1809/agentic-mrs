/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { useNotePeople } from '../components/note-people.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { type Episode, type EpisodeLink, episodeByDate, episodeIdsFor } from '../resources/episodes.resource';
import type { VisitNoteRow } from '../resources/notes.resource';
import { httpStatus } from '../utils/errors';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';

// TASK-0034: move an existing note to another episode of care (or out of every episode) from the Notes screen.
// Choose where -> read what will change -> ONE confirm tap ("Move note"). Explicit links only; the old link is voided,
// not deleted, so the history stays.

const NONE = 'none';

function MoveNoteSheetBody({
  note,
  episodes,
  links,
  online,
  onClose,
  onMove,
}: {
  note: VisitNoteRow | null;
  episodes: Array<Episode>;
  links: Array<EpisodeLink>;
  online: boolean;
  onClose: () => void;
  /** target = episode uuid, or null = not in an episode. Called only from the confirm tap. */
  onMove: (note: VisitNoteRow, target: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const notePeople = useNotePeople();
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden'>('idle');
  useEffect(() => {
    setTarget(undefined);
    setState('idle');
  }, [note]);

  const title = (e: Episode) => e.title || t('episodeOfCare', 'Episode of care');
  const dates = (e: Episode) =>
    e.open ? t('openSince', 'Open since {{date}}', { date: formatDisplayDate(e.start) }) : `${formatDisplayDate(e.start)} – ${formatDisplayDate(e.end)}`;
  const current = note ? episodeIdsFor(note.uuid, note.datetime, episodes, links) : [];
  const currentNames = current.map((id) => episodes.find((e) => e.uuid === id)).filter(Boolean).map((e) => title(e!));
  // without any link, the date rule would put the note back in this episode: "Not in an episode" is offered only when none
  const byDate = note ? episodeByDate(note.datetime, episodes) : undefined;
  const options = [
    ...episodes.filter((e) => !current.includes(e.uuid)).map((e) => ({ key: e.uuid, label: title(e), sub: dates(e) })),
    ...(current.length && !byDate ? [{ key: NONE, label: t('notInEpisode', 'Not in an episode'), sub: t('notInEpisodeSub', 'Notes outside any episode') }] : []),
  ];
  const to = target === NONE ? t('notInEpisode', 'Not in an episode') : episodes.find((e) => e.uuid === target) ? title(episodes.find((e) => e.uuid === target)!) : '';
  const from = currentNames.length ? currentNames.join(', ') : t('notInEpisode', 'Not in an episode');
  const saving = state === 'saving';

  const move = async () => {
    if (!note || !target || saving || !online) {
      return;
    }
    setState('saving');
    try {
      await onMove(note, target === NONE ? null : target);
      onClose();
    } catch (e) {
      setState(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    }
  };

  return (
    <Sheet
      open={Boolean(note)}
      onClose={onClose}
      kicker={note ? [formatClinicalDateTime(note.datetime, t), notePeople(note).by].filter(Boolean).join(' · ') : undefined}
      title={t('moveNoteTitle', 'Move note to another episode')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={move} disabled={saving || !target || !online}>
            {saving ? t('saving', 'Saving…') : t('moveNote', 'Move note')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 12 }}>
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('noteNowIn', 'Now in: {{from}}', { from })}
        </p>
        {options.length ? (
          <ChoiceList<string> label={t('moveTo', 'Move to')} value={target} onChange={setTarget} options={options} />
        ) : (
          <p className={kitStyles.small}>{t('noOtherEpisode', 'There is no other episode to move this note to. Start one from the summary.')}</p>
        )}
        {current.length && byDate ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('dateKeepsInEpisode', 'Its date is inside "{{episode}}", so it can only be moved to another episode, not out of all of them.', { episode: title(byDate) })}
          </p>
        ) : null}
        {target ? (
          <p style={{ margin: 0 }}>
            {t('moveNotePreview', 'The note moves from {{from}} to {{to}}. The note itself does not change; the old link is kept in the history.', { from, to })}
          </p>
        ) : null}
        {!online ? <p className={kitStyles.small}>{t('offlineSave', 'Offline. Connect to save.')}</p> : null}
        {state === 'unknown' ? <NotConfirmed /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('moveNoteFailed', 'Note not moved. The server did not respond. Try again.')} /> : null}
        {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('noAccessSave', "You don't have access to change this. Ask your clinic admin.")} /> : null}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const MoveNoteSheet = perOpening(MoveNoteSheetBody, (p) => ({ open: Boolean(p.note), item: p.note?.uuid }));

// ---------------- TASK-0038 #16: move history (read-only) ----------------

/** One past move of a note, newest first: "Moved from Diabetes care to Pregnancy · 5 Dec 2026, Dr X". */
export interface NoteMove {
  from?: string;
  /** undefined = taken out of every episode. */
  to?: string;
  when?: string;
  by?: string;
}

export interface RawLinkHistory {
  uuid: string;
  voided?: boolean;
  dateVoided?: string | null;
  voidReason?: string | null;
  voidedBy?: { person?: { display?: string } } | null;
  dateCreated?: string | null;
  episode?: { uuid?: string };
  encounter?: { uuid?: string };
}

/**
 * Moves per note (encounter uuid), newest first, from the link history (voided links = where a note WAS). Works only
 * when the episode-link API returns voided links (includeAll=true; handoff to schema, TASK-0038 #16): today it returns
 * none, so this returns an empty map and nothing is shown.
 */
export function noteMoves(raw: Array<RawLinkHistory> | undefined, episodes: Array<Episode>): Record<string, Array<NoteMove>> {
  const title = (id?: string) => episodes.find((e) => e.uuid === id)?.title || (id ? 'Episode of care' : undefined);
  const out: Record<string, Array<NoteMove>> = {};
  const rows = (raw ?? []).filter((l) => l.encounter?.uuid && l.episode?.uuid);
  for (const v of rows.filter((l) => l.voided && l.dateVoided)) {
    const enc = v.encounter!.uuid!;
    const at = new Date(v.dateVoided!).getTime();
    // where it went: the link to this note created closest to the void (same move), else none (taken out)
    const next = rows
      .filter((l) => l.encounter!.uuid === enc && l.uuid !== v.uuid && l.dateCreated && Math.abs(new Date(l.dateCreated).getTime() - at) <= 5 * 60_000)
      .sort((a, b) => Math.abs(new Date(a.dateCreated!).getTime() - at) - Math.abs(new Date(b.dateCreated!).getTime() - at))[0];
    // fallbacks when no link was created with the void (the note was already in the target): the reason the phone
    // sends ("moved to <episode>"), else the note's active link
    const reasonTo = /^moved to (?!another episode$)(.+)$/i.exec(v.voidReason?.trim() ?? '')?.[1];
    const active = rows.find((l) => l.encounter!.uuid === enc && !l.voided && l.episode!.uuid !== v.episode!.uuid);
    const to = next ? title(next.episode!.uuid) : reasonTo || (active ? title(active.episode!.uuid) : undefined);
    (out[enc] ??= []).push({ from: title(v.episode!.uuid), to, when: v.dateVoided!, by: v.voidedBy?.person?.display });
  }
  for (const k of Object.keys(out)) {
    out[k].sort((a, b) => (b.when ?? '').localeCompare(a.when ?? ''));
  }
  return out;
}

/** "Moved from X to Y on 5 Dec 2026 by Dr X" / "Taken out of X on …" (read-only line under the note). */
export function NoteMoveLine({ moves }: { moves?: Array<NoteMove> }) {
  const { t } = useTranslation();
  const m = moves?.[0];
  if (!m) {
    return null;
  }
  // plain sentence: "Moved from Diabetes care to Pregnancy on 5 Dec 2026 by Dr Test"
  const when = m.when ? formatDisplayDate(m.when) : '';
  const vars = { from: m.from, to: m.to, when, by: m.by, interpolation: { escapeValue: false } };
  const what = m.to ? t('noteMovedFromTo', 'Moved from {{from}} to {{to}}', vars) : t('noteTakenOutOf', 'Taken out of {{from}}', vars);
  const on = when ? ` ${t('noteMoveOn', 'on {{when}}', vars)}` : '';
  const by = m.by ? ` ${t('noteMoveBy', 'by {{by}}', vars)}` : '';
  return (
    <p className={kitStyles.small} data-testid="note-move-line">
      {what}
      {on}
      {by}
      {moves!.length > 1 ? ` · ${t('noteMovesMore', '{{count}} earlier moves', { count: moves!.length - 1 })}` : ''}
    </p>
  );
}
