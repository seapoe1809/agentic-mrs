/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useTranslation } from '../utils/i18n';
import type { VisitNoteRow } from '../resources/notes.resource';

/**
 * BUG-0400: who a note is by, the same words wherever notes are listed or read. `by` = the author; when the record does
 * not say who wrote it, "Recorded by <who saved it>", else nothing. `supervisor` is labelled, never mixed with the author.
 */
export function useNotePeople() {
  const { t } = useTranslation();
  return (n: Pick<VisitNoteRow, 'author' | 'recordedBy' | 'supervisor'>) => ({
    by: n.author ?? (n.recordedBy ? t('labRecordedBy', 'Recorded by {{who}}', { who: n.recordedBy, interpolation: { escapeValue: false } }) : undefined),
    supervisor: n.supervisor
      ? t('noteSupervisor', 'Supervising doctor: {{name}}', { name: n.supervisor, interpolation: { escapeValue: false } })
      : undefined,
  });
}
