/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import type { Episode } from '../resources/episodes.resource';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { PATIENT_UUID, testConfig } from '../test-utils/fixtures';
import { NotesListView } from './notes.component';

// TASK-0036 follow-ups: Notes honours `?episode=<uuid>` (summary Episodes section) and opens the destination group
// after "Move note". Synthetic data only.
const EP_A: Episode = { uuid: 'ep-a', title: 'Chest pain', start: '2026-11-01', end: '2026-11-20', open: false };
const EP_B: Episode = { uuid: 'ep-b', title: 'Diabetes review', start: '2026-12-01', open: true };
const notes = [
  { uuid: 'enc-b', datetime: '2026-12-03T09:00:00Z', text: 'Sugar review.', author: 'Dr Test' },
  { uuid: 'enc-a', datetime: '2026-11-10T09:00:00Z', text: 'Chest pain follow-up.', author: 'Dr Test' },
];
const props = {
  patientUuid: PATIENT_UUID,
  patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' },
  visit: ok(null),
  allergies: ok([]),
  notes: ok(notes),
  episodes: ok([EP_A, EP_B]),
  episodeLinks: [],
};
const scrollIntoView = jest.fn();

beforeEach(() => {
  (openmrsFetch as jest.Mock).mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
});

const head = (name: RegExp) => screen.getByRole('button', { name });

describe('Notes ?episode=', () => {
  it('without it: the most recent group is open, nothing scrolls', () => {
    renderInApp(<NotesListView {...props} />, `/patient/${PATIENT_UUID}/notes`);
    expect(head(/^Diabetes review/)).toHaveAttribute('aria-expanded', 'true');
    expect(head(/^Chest pain/)).toHaveAttribute('aria-expanded', 'false');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('opens that episode only, scrolls it to the top and focuses its head', async () => {
    renderInApp(<NotesListView {...props} />, `/patient/${PATIENT_UUID}/notes?episode=ep-a`);
    const a = head(/^Chest pain/);
    expect(a).toHaveAttribute('aria-expanded', 'true');
    expect(head(/^Diabetes review/)).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Chest pain follow-up.')).toBeInTheDocument();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.instances[0]).toBe(a.closest('li'));
    expect(a).toHaveFocus();
  });

  it('a closed episode with no notes still shows its group ("No notes in this episode yet.")', () => {
    const empty: Episode = { uuid: 'ep-c', title: 'Back pain', start: '2025-01-01', end: '2025-02-01', open: false };
    renderInApp(<NotesListView {...props} episodes={ok([EP_A, EP_B, empty])} />, `/patient/${PATIENT_UUID}/notes?episode=ep-c`);
    expect(head(/^Back pain/)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('No notes in this episode yet.')).toBeInTheDocument();
  });

  it('an unknown episode id falls back to the default (most recent open), no scroll', async () => {
    renderInApp(<NotesListView {...props} />, `/patient/${PATIENT_UUID}/notes?episode=nope`);
    expect(head(/^Diabetes review/)).toHaveAttribute('aria-expanded', 'true');
    await new Promise((r) => setTimeout(r, 120));
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('after Move note', () => {
  it('the destination group opens', async () => {
    const onMoveNote = jest.fn(() => Promise.resolve());
    renderInApp(<NotesListView {...props} onMoveNote={onMoveNote} />, `/patient/${PATIENT_UUID}/notes`);
    expect(head(/^Chest pain/)).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(screen.getByRole('button', { name: /^Move note from .* to another episode$/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Move note to another episode' });
    await userEvent.click(within(dlg).getByRole('radio', { name: /Chest pain/ }));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Move note' }));
    expect(onMoveNote).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'enc-b' }), 'ep-a');
    await waitFor(() => expect(head(/^Chest pain/)).toHaveAttribute('aria-expanded', 'true'));
  });
});
