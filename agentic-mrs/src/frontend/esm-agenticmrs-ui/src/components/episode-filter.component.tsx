/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { ChipFilter } from '../kit/collections.component';
import type { Episode, EpisodeFilterKey } from '../resources/episodes.resource';
import { formatDisplayDate } from '../utils/format';

// TASK-0034: "Episode" chips on Results and Orders (same rule as the notes: an explicit link wins, else the dates).
// Shown only when the patient has at least one episode of care. "All" is the default, so nothing is hidden on arrival.

export function EpisodeFilter({ episodes, value, onChange }: { episodes: Array<Episode>; value: EpisodeFilterKey; onChange: (k: EpisodeFilterKey) => void }) {
  const { t } = useTranslation();
  if (!episodes.length) {
    return null;
  }
  return (
    <ChipFilter<EpisodeFilterKey>
      label={t('filterByEpisode', 'Episode of care')}
      value={value}
      onChange={onChange}
      options={[
        { key: 'all', label: t('allEpisodes', 'All episodes') },
        ...episodes.map((e) => {
          // an untitled episode is named by its start date, so two of them never look the same
          const title = e.title || t('episodeFrom', 'Episode from {{date}}', { date: formatDisplayDate(e.start) });
          return { key: e.uuid, label: e.open ? t('episodeOpenChip', '{{title}} (open)', { title }) : title };
        }),
        { key: 'none', label: t('notInEpisode', 'Not in an episode') },
      ]}
    />
  );
}
