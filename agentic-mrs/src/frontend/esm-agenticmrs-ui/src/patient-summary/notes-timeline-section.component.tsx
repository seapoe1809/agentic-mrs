/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { AiSignedLine } from '../components/ai-signed.component';
import { EmptyLine, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { Button } from '../kit/primitives.component';
import { List, ListRow } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { NOTE_SECTIONS, SECTION_HEADINGS, notePreview, parseNoteText } from '../resources/clinical-note.resource';
import type { VisitNoteRow } from '../resources/notes.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatClinicalDateTime } from '../utils/format';
import { httpStatus } from '../utils/errors';
import styles from './summary-edit.scss';

// Notes timeline on the summary (TASK-0022): newest first (whatever order the server sends, sorted again here),
// tap a note to read it in full in a sheet. Read only: writing stays on the Notes tab (TASK-0023).

export function sortNewestFirst(notes: Array<VisitNoteRow>): Array<VisitNoteRow> {
  return [...notes].sort((a, b) => new Date(b.datetime).getTime() - new Date(a.datetime).getTime());
}

export function NoteReader({ note, onClose }: { note: VisitNoteRow | null; onClose: () => void }) {
  const { t } = useTranslation();
  const parsed = note ? parseNoteText(note.text) : null;
  return (
    <Sheet
      open={Boolean(note)}
      onClose={onClose}
      kicker={note ? [formatClinicalDateTime(note.datetime, t), note.author, note.visitType].filter(Boolean).join(' · ') : undefined}
      title={parsed?.structured ? t('clinicianNote', 'Clinician note') : t('visitNote', 'Visit note')}
      footer={
        <Button variant="primary" onClick={onClose} style={{ gridColumn: '1 / -1' }}>
          {t('close', 'Close')}
        </Button>
      }
    >
      {note?.aiAssisted ? <AiSignedLine author={note.author} /> : null}
      {note && parsed ? (
        <div className={styles.noteBody}>
          {parsed.structured ? (
            NOTE_SECTIONS.filter((k) => parsed.sections[k]).map((k) => (
              <section key={k} aria-label={SECTION_HEADINGS[k]}>
                <h3>{SECTION_HEADINGS[k]}</h3>
                <p>{parsed.sections[k]}</p>
              </section>
            ))
          ) : (
            <p>{note.text}</p>
          )}
        </div>
      ) : null}
    </Sheet>
  );
}

interface Props {
  result: TrackedResult<Array<VisitNoteRow>>;
  shown?: number;
  savedAtStamp?: Date;
  /** "All notes": the Notes tab. */
  onAll?: () => void;
}

export default function NotesTimelineSection({ result, shown = 5, savedAtStamp, onAll }: Props) {
  const { t } = useTranslation();
  const [reading, setReading] = useState<VisitNoteRow | null>(null);
  const { data, error, isLoading, retry } = result;
  let content: React.ReactNode;
  let bare = false;
  if (error && httpStatus(error) === 403) {
    return null; // no access to notes: section hidden (patient-summary.md)
  } else if (error) {
    content = <SectionError message={t('notesFailed', "Notes didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton lines={2} label={t('loadingNotes', 'Loading notes')} />;
  } else if (data.length === 0) {
    content = <EmptyLine>{t('noNotesYet', 'No visit notes yet for this patient.')}</EmptyLine>;
  } else {
    bare = true;
    const notes = sortNewestFirst(data);
    content = (
      <>
        <List label={t('notesNewestFirst', 'Notes, newest first')}>
          {notes.slice(0, shown).map((n) => {
            const { structured, preview } = notePreview(n.text, 110);
            const when = formatClinicalDateTime(n.datetime, t);
            return (
              <ListRow
                key={n.uuid}
                title={[when, n.author].filter(Boolean).join(' · ')}
                subtitle={preview}
                extra={
                  structured || n.aiAssisted ? (
                    <>
                      {structured ? <AlertBadge level="neutral">{t('clinicianNote', 'Clinician note')}</AlertBadge> : null}
                      {n.aiAssisted ? <AiSignedLine author={n.author} /> : null}
                    </>
                  ) : undefined
                }
                onClick={() => setReading(n)}
                ariaLabel={[
                  t('readNoteFrom', 'Read note from {{when}}', { when: [when, n.author].filter(Boolean).join(', ') }),
                  n.aiAssisted ? t('aiDraftedSpoken', 'drafted with AI assistant') : '',
                ]
                  .filter(Boolean)
                  .join(', ')}
              />
            );
          })}
        </List>
        {onAll ? (
          <div className={styles.actions}>
            <Button variant="ghost" size="sm" onClick={onAll}>
              {notes.length > shown ? t('allNotesN', 'All {{count}} notes', { count: notes.length }) : t('allNotes', 'Open notes')}
            </Button>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <Section id="amrs-notes" title={t('notes', 'Notes')} savedAtStamp={savedAtStamp} bare={bare}>
      {content}
      <NoteReader note={reading} onClose={() => setReading(null)} />
    </Section>
  );
}
