/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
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

export function MoveNoteSheet({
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
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'forbidden'>('idle');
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
      setState(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    }
  };

  return (
    <Sheet
      open={Boolean(note)}
      onClose={onClose}
      kicker={note ? [formatClinicalDateTime(note.datetime, t), note.author].filter(Boolean).join(' · ') : undefined}
      title={t('moveNoteTitle', 'Move note to another episode')}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            {t('cancel', 'Cancel')}
          </Button>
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
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('moveNoteFailed', 'Note not moved. The server did not respond. Try again.')} /> : null}
        {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('noAccessSave', "You don't have access to change this. Ask your clinic admin.")} /> : null}
      </div>
    </Sheet>
  );
}
