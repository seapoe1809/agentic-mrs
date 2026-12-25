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
import { useNotePeople } from '../components/note-people.component';
import { EmptyNote, Section, SectionError, SectionNoAccess, SectionSkeleton } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { List, ListRow } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { NOTE_SECTIONS, SECTION_HEADINGS, notePreview, parseNoteText } from '../resources/clinical-note.resource';
import type { VisitNoteRow } from '../resources/notes.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatClinicalDateTime } from '../utils/format';
import { isPermissionDenied } from '../utils/errors';
import styles from './summary-edit.scss';

// Notes timeline on the summary (TASK-0022): newest first (whatever order the server sends, sorted again here),
// tap a note to read it in full in a sheet. Read only: writing stays on the Notes tab (TASK-0023).

/**
 * TASK-0036 #17: the next clinician wants the conclusion. Assessment and Plan first, from a structured note (headings
 * on their own lines) or from inline "Assessment: …" / "Plan: …" lines; else the start of the text.
 */
export function summaryNotePreview(text: string, max = 140): { structured: boolean; preview: string } {
  const base = notePreview(text, max);
  const parsed = parseNoteText(text);
  const pick = (key: 'assessment' | 'plan'): string | undefined => {
    if (parsed.structured && parsed.sections[key]) {
      return parsed.sections[key];
    }
    // a line that starts with the heading, else the heading after a sentence end ("… no complaints. Plan: …")
    const line = text.match(new RegExp(`^\\s*${SECTION_HEADINGS[key]}\\s*:\\s*(.+)$`, 'im'))?.[1];
    if (line) {
      return line;
    }
    const others = Object.values(SECTION_HEADINGS).join('|');
    return text.match(new RegExp(`(?:^|[.!?]\\s+)${SECTION_HEADINGS[key]}\\s*:\\s*(.+?)(?=\\s+(?:${others})\\s*:|$)`, 'is'))?.[1];
  };
  const parts = (['assessment', 'plan'] as const)
    .map((k) => {
      const body = pick(k)?.replace(/\s+/g, ' ').trim();
      return body ? `${SECTION_HEADINGS[k]}: ${body}` : '';
    })
    .filter(Boolean);
  if (!parts.length) {
    return base;
  }
  const flat = parts.join(' · ');
  return { structured: base.structured, preview: flat.length > max ? `${flat.slice(0, max - 1)}…` : flat };
}

export function sortNewestFirst(notes: Array<VisitNoteRow>): Array<VisitNoteRow> {
  return [...notes].sort((a, b) => new Date(b.datetime).getTime() - new Date(a.datetime).getTime());
}

export function NoteReader({ note, onClose }: { note: VisitNoteRow | null; onClose: () => void }) {
  const { t } = useTranslation();
  const parsed = note ? parseNoteText(note.text) : null;
  const notePeople = useNotePeople();
  const people = note ? notePeople(note) : undefined;
  return (
    <Sheet
      open={Boolean(note)}
      onClose={onClose}
      kicker={note ? [formatClinicalDateTime(note.datetime, t), people?.by, note.visitType].filter(Boolean).join(' · ') : undefined}
      title={parsed?.structured ? t('clinicianNote', 'Clinician note') : t('visitNote', 'Visit note')}
      footer={
        <Button variant="primary" onClick={onClose} style={{ gridColumn: '1 / -1' }}>
          {t('close', 'Close')}
        </Button>
      }
    >
      {people?.supervisor ? <p className={kitStyles.small}>{people.supervisor}</p> : null}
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
  /** TASK-0036 #9: "Write" in the section head (note.write): the note composer. Absent = no button. */
  onWrite?: () => void;
}

export default function NotesTimelineSection({ result, shown = 5, savedAtStamp, onAll, onWrite }: Props) {
  const { t } = useTranslation();
  const [reading, setReading] = useState<VisitNoteRow | null>(null);
  const notePeople = useNotePeople();
  const { data, error, isLoading, retry } = result;
  let content: React.ReactNode;
  let bare = false;
  if (error && isPermissionDenied(error)) {
    content = <SectionNoAccess />; // TASK-0057 (patient-summary.md): refused for this role, not a load error
  } else if (error) {
    content = <SectionError message={t('notesFailed', "Notes didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton lines={2} label={t('loadingNotes', 'Loading notes')} />;
  } else if (data.length === 0) {
    content = <EmptyNote>{t('noNotesYet', 'No visit notes yet for this patient.')}</EmptyNote>;
  } else {
    bare = true;
    const notes = sortNewestFirst(data);
    content = (
      <>
        <List label={t('notesNewestFirst', 'Notes, newest first')}>
          {notes.slice(0, shown).map((n) => {
            const { structured, preview } = summaryNotePreview(n.text, 140);
            const when = formatClinicalDateTime(n.datetime, t);
            const { by } = notePeople(n);
            return (
              <ListRow
                key={n.uuid}
                title={[when, by].filter(Boolean).join(' · ')}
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
                  t('readNoteFrom', 'Read note from {{when}}', { when: [when, by].filter(Boolean).join(', ') }),
                  n.aiAssisted ? t('aiDraftedSpoken', 'drafted with AI assistant') : '',
                ]
                  .filter(Boolean)
                  .join(', ')}
              />
            );
          })}
        </List>
        {onAll && notes.length > shown ? (
          <div className={styles.actions}>
            <Button variant="ghost" size="sm" onClick={onAll}>
              {t('allNotesN', 'All {{count}} notes', { defaultValue_one: 'All {{count}} note', count: notes.length })}
            </Button>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <Section
      id="amrs-notes"
      title={t('notes', 'Notes')}
      count={data?.length || undefined}
      savedAtStamp={savedAtStamp}
      bare={bare}
      action={
        onWrite ? (
          <Button variant="secondary" size="sm" onClick={onWrite} aria-label={t('writeNote', 'Write note')}>
            {t('write', 'Write')}
          </Button>
        ) : onAll && data?.length ? (
          <Button variant="ghost" size="sm" onClick={onAll}>
            {t('allNotes', 'Open notes')}
          </Button>
        ) : undefined
      }
    >
      {content}
      <NoteReader note={reading} onClose={() => setReading(null)} />
    </Section>
  );
}
