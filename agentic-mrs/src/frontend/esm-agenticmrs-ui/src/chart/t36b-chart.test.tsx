/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0036 Lane B: Allergies screen rows (#15), visit diagnoses in the note (#16), read-only assistant chips (#19),
// read-only procedures (#20). Synthetic data only.
import React from 'react';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { AllergiesView, ProblemsView, hasProcedureResource, mapProcedures, useProcedures } from './allergies-problems.component';
import { mapAllergyRecords } from '../resources/allergies.resource';
import { NoteComposeView } from '../screens/notes.component';
import { addDiagnosis, makePrimary, removeDiagnosis, visitDiagnosesPayload } from '../screens/visit-diagnoses-field.component';
import { useSuggestions } from '../assistant/assistant-sheet.component';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});
const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };

describe('TASK-0036 #15: Allergies screen rows', () => {
  const cfg = { allergySeverityConceptUuids: { mild: 'sev-mild', moderate: 'sev-mod', severe: 'sev-sev' } } as never;
  const records = mapAllergyRecords(
    {
      results: [
        { uuid: 'a-mold', allergen: { allergenType: 'ENVIRONMENT', codedAllergen: { uuid: 'm', display: 'Mold' } }, reactions: [] },
        { uuid: 'a-food', allergen: { allergenType: 'FOOD', codedAllergen: { uuid: 'nut', display: 'Peanut' } }, severity: { uuid: 'sev-mild' }, reactions: [{ reaction: { uuid: 'h', display: 'Hives' } }] },
        {
          uuid: 'a-bee',
          allergen: { allergenType: 'ENVIRONMENT', codedAllergen: { uuid: 'bee', display: 'Bee stings' } },
          severity: { uuid: 'sev-sev' },
          comment: 'Carries adrenaline pen',
          reactions: [{ reaction: { uuid: 'ana', display: 'Anaphylaxis' } }, { reaction: { uuid: 'other', display: 'Other' }, reactionNonCoded: 'Throat swelling' }],
        },
      ],
    },
    cfg,
  );

  it('severe first; severity as word + badge (never colour only); reactions (typed "Other" words shown), comment, category', () => {
    renderInApp(
      <AllergiesView
        patientUuid="p1"
        patient={patient}
        online
        records={ok(records)}
        can={{ add: false, edit: false, delete: false }}
        useOptions={() => ({ allergens: ok([]), reactions: ok([]) })}
        onAdd={jest.fn()}
        onUpdate={jest.fn()}
        onDelete={jest.fn()}
      />,
      '/patient/p1/allergies',
    );
    const rows = within(screen.getByRole('list', { name: 'Allergies' })).getAllByRole('button', { name: /^Open / });
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
      'Open Bee stings, Severe reaction, Anaphylaxis, Throat swelling, Carries adrenaline pen',
      'Open Peanut, Mild, Hives',
      'Open Mold, Severity not recorded',
    ]);
    expect(screen.getByText('Reactions: Anaphylaxis, Throat swelling')).toBeInTheDocument();
    expect(screen.getByText('Carries adrenaline pen')).toBeInTheDocument();
    expect(screen.getByText('Reactions not recorded')).toBeInTheDocument();
    expect(screen.getByText('Severe reaction')).toBeInTheDocument();
  });
});

describe('TASK-0036 #20: Procedures (read only)', () => {
  it('capability check first: no Procedure resource -> no request, no group, no error', async () => {
    expect(hasProcedureResource({ rest: [{ resource: [{ type: 'Condition' }] }] })).toBe(false);
    expect(hasProcedureResource({ rest: [{ resource: [{ type: 'Procedure' }] }] })).toBe(true);
    fetchMock.mockResolvedValue({ data: { rest: [{ resource: [{ type: 'Condition' }] }] } });
    const { result } = renderHook(() => useProcedures('p1'));
    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/metadata');
  });

  it('listed newest first with the date; none = no group', () => {
    const list = mapProcedures({
      entry: [
        { resource: { id: 'x1', status: 'completed', code: { text: 'Appendectomy' }, performedDateTime: '2019-04-02T00:00:00Z' } },
        { resource: { id: 'x2', status: 'completed', code: { coding: [{ display: 'Knee arthroscopy' }] }, performedPeriod: { start: '2023-01-10T00:00:00Z' } } },
        { resource: { id: 'x3', status: 'entered-in-error', code: { text: 'Wrong' } } },
      ],
    } as never);
    expect(list.map((p) => p.name)).toEqual(['Knee arthroscopy', 'Appendectomy']);
    const common = {
      patientUuid: 'p1',
      patient,
      online: true,
      records: ok([]),
      can: { add: false, edit: false, delete: false },
      onResolve: jest.fn(),
      onReactivate: jest.fn(),
      onDelete: jest.fn(),
      onAddClick: jest.fn(),
    };
    const { unmount } = renderInApp(<ProblemsView {...common} procedures={ok(list)} />, '/patient/p1/problems');
    const group = screen.getByRole('list', { name: 'Procedures' });
    expect(within(group).getByText('Knee arthroscopy')).toBeInTheDocument();
    expect(within(group).getByText('2 Apr 2019')).toBeInTheDocument();
    unmount();
    renderInApp(<ProblemsView {...common} procedures={ok([])} />, '/patient/p1/problems');
    expect(screen.queryByRole('list', { name: 'Procedures' })).not.toBeInTheDocument();
  });
});

describe('TASK-0036 #16: diagnoses for this visit, in the note encounter', () => {
  it('first = primary; make primary swaps; removing the primary promotes the next; payload = encounter diagnoses', () => {
    let l = addDiagnosis([], { uuid: 'htn', display: 'Hypertension' });
    l = addDiagnosis(l, { uuid: 'dm', display: 'Diabetes' });
    l = addDiagnosis(l, { uuid: 'dm', display: 'Diabetes' });
    expect(l.map((d) => [d.uuid, d.rank])).toEqual([
      ['htn', 1],
      ['dm', 2],
    ]);
    expect(makePrimary(l, 'dm').map((d) => d.rank)).toEqual([2, 1]);
    expect(removeDiagnosis(l, 'htn')).toEqual([{ uuid: 'dm', display: 'Diabetes', rank: 1, certainty: 'PROVISIONAL' }]);
    expect(visitDiagnosesPayload('p1', l)).toEqual([
      { patient: 'p1', diagnosis: { coded: 'htn' }, certainty: 'PROVISIONAL', rank: 1 },
      { patient: 'p1', diagnosis: { coded: 'dm' }, certainty: 'PROVISIONAL', rank: 2 },
    ]);
  });

  it('search -> pick (primary) -> confirm -> Save passes them with the note (one save); nothing before Save', async () => {
    const onSaveClinical = jest.fn((..._a: Array<unknown>) => Promise.resolve());
    renderInApp(
      <NoteComposeView
        patientUuid="p1"
        patient={patient}
        visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-07T08:00:00Z' })}
        allergies={ok([])}
        chartBasePath=""
        online
        onSave={jest.fn()}
        onSaveClinical={onSaveClinical}
        useDxSearch={(q) => (q.trim().length >= 2 ? ok([{ uuid: 'htn', display: 'Hypertension' }]) : ok([]))}
      />,
      '/patient/p1/notes/new',
    );
    await userEvent.type(screen.getByLabelText('Assessment'), 'BP high');
    await userEvent.type(screen.getByLabelText('Search diagnoses'), 'hyper');
    await userEvent.click(screen.getByRole('radio', { name: 'Hypertension' }));
    const picked = screen.getByRole('list', { name: 'Diagnoses for this visit' });
    expect(within(picked).getByText('Primary')).toBeInTheDocument();
    await userEvent.click(within(picked).getByRole('button', { name: 'Mark Hypertension confirmed' }));
    expect(onSaveClinical).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.filter((c) => (c[1]?.method ?? 'GET') !== 'GET')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(onSaveClinical).toHaveBeenCalledTimes(1);
    expect(onSaveClinical.mock.calls[0][4]).toEqual([{ uuid: 'htn', display: 'Hypertension', rank: 1, certainty: 'CONFIRMED' }]);
  });
});

describe('TASK-0036 #19: read-only assistant chips in a chart', () => {
  it('chart: two read chips first, each opening this patient\'s own list; outside a chart: none', () => {
    const { result } = renderHook(() => useSuggestions({ screen: 'summary', patientUuid: 'p 1' } as never));
    expect(result.current.slice(0, 2)).toEqual([
      { label: 'New since the last visit', open: '/patient/p%201/results?new=1' },
      { label: 'Review the latest labs', open: '/patient/p%201/results?flagged=1' },
    ]);
    const other = renderHook(() => useSuggestions({ screen: 'today' } as never));
    expect(other.result.current.some((s) => s.open)).toBe(false);
  });
});
