/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VisitsView } from './visits.component';
import { type VisitPages, mapEncounterObs, mapVisit } from '../resources/visits-history.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const patient = {
  name: [{ given: ['Asha'], family: 'Example' }],
  gender: 'female',
  birthDate: '1991-02-14',
  identifier: [{ value: 'TEST-000123' }],
};
const pages = (over: Partial<VisitPages> = {}): VisitPages => ({
  data: [],
  error: undefined,
  isLoading: false,
  loadingMore: false,
  hasMore: false,
  loadMore: jest.fn(),
  retry: jest.fn(),
  ...over,
});
const visits = [
  mapVisit({
    uuid: 'v2',
    visitType: { display: 'Facility Visit' },
    startDatetime: '2026-12-04T08:00:00.000+0000',
    stopDatetime: null,
    location: { display: 'OPD' },
    encounters: [
      {
        uuid: 'e3',
        encounterDatetime: '2026-12-04T08:10:00.000+0000',
        encounterType: { display: 'Vitals' },
        encounterProviders: [{ provider: { display: 'P-1 - Dr Test' } }],
      },
    ],
  }),
  mapVisit({
    uuid: 'v1',
    visitType: { display: 'Facility Visit' },
    startDatetime: '2026-01-20T20:26:19.000+0000',
    stopDatetime: '2026-01-20T21:31:19.000+0000',
    location: { display: 'OPD' },
    encounters: [
      { uuid: 'e1', encounterDatetime: '2026-01-20T20:30:00.000+0000', encounterType: { display: 'Visit Note' } },
      {
        uuid: 'e0',
        encounterDatetime: '2026-01-20T20:27:00.000+0000',
        encounterType: { display: 'Removed' },
        voided: true,
      },
    ],
  }),
];

function setup(v: VisitPages, obs = ok([] as ReturnType<typeof mapEncounterObs>)) {
  const useObs = jest.fn(() => obs);
  const r = renderInApp(
    <VisitsView patientUuid="p1" patient={patient} visits={v} useObs={useObs} now={new Date('2026-12-04T12:00:00Z')} />,
    '/patient/p1/visits',
  );
  return { useObs, unmount: r.unmount };
}

describe('Visits (TASK-0026 P1)', () => {
  it('mapping: provider names without the identifier; voided encounters dropped', () => {
    expect(visits[0].encounters[0].providers).toEqual(['Dr Test']);
    expect(visits[1].encounters.map((e) => e.type)).toEqual(['Visit Note']);
    expect(
      mapEncounterObs({
        obs: [
          { uuid: 'o1', concept: { display: 'Pulse' }, display: 'Pulse: 72', value: 72 },
          {
            uuid: 'o2',
            concept: { display: 'GCS' },
            groupMembers: [{ concept: { display: 'Eye' }, display: 'Eye: 4', value: 4 }],
          },
          { uuid: 'o3', concept: { display: 'Old' }, display: 'Old: 1', value: 1, voided: true },
        ],
      }),
    ).toEqual([
      { uuid: 'o2', name: 'GCS', value: '', members: [{ name: 'Eye', value: '4' }] },
      { uuid: 'o1', name: 'Pulse', value: '72', members: undefined },
    ]);
  });

  it('lists visits (active marked, duration for closed ones) with their encounters', () => {
    setup(pages({ data: visits }));
    expect(screen.getByRole('heading', { level: 1, name: 'Visits' })).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/1 h 5 min · OPD/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Open Visit Note/ })).toBeInTheDocument();
    expect(screen.queryByText('Removed')).not.toBeInTheDocument();
  });

  it('tapping an encounter opens its recorded values (read only); groups nested', async () => {
    const { useObs } = setup(
      pages({ data: visits }),
      ok([
        { uuid: 'o2', name: 'GCS', value: '', members: [{ name: 'Eye', value: '4' }] },
        { uuid: 'o1', name: 'Pulse', value: '72' },
      ]),
    );
    await userEvent.click(screen.getByRole('button', { name: /^Open Vitals/ }));
    const sheet = screen.getByRole('dialog', { name: 'Vitals' });
    expect(within(sheet).getByText('Pulse')).toBeInTheDocument();
    expect(within(sheet).getByText('72')).toBeInTheDocument();
    expect(within(sheet).getByText('Eye')).toBeInTheDocument();
    expect(within(sheet).getByText(/Dr Test/)).toBeInTheDocument();
    expect(useObs).toHaveBeenLastCalledWith('e3');
  });

  it('show older visits; loading, empty and error states', async () => {
    const loadMore = jest.fn();
    const { unmount } = renderInAppOnce(pages({ data: visits, hasMore: true, loadMore }));
    await userEvent.click(screen.getByRole('button', { name: 'Show older visits' }));
    expect(loadMore).toHaveBeenCalled();
    unmount();
    const a = renderInAppOnce(pages({ data: undefined, isLoading: true }));
    expect(screen.getByLabelText('Loading visits')).toBeInTheDocument();
    a.unmount();
    const b = renderInAppOnce(pages({ data: [] }));
    expect(screen.getByText('No visits recorded for this patient yet.')).toBeInTheDocument();
    b.unmount();
    const retry = jest.fn();
    renderInAppOnce(pages({ data: undefined, error: new Error('x'), retry }));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('encounter sheet: loading and error', async () => {
    const first = setup(pages({ data: visits }), failed());
    await userEvent.click(screen.getByRole('button', { name: /^Open Vitals/ }));
    expect(screen.getByText("This encounter didn't load. Try again.")).toBeInTheDocument();
    first.unmount();
    setup(pages({ data: visits }), loading());
    await userEvent.click(screen.getByRole('button', { name: /^Open Vitals/ }));
    expect(screen.getByLabelText('Loading encounter')).toBeInTheDocument();
  });
});

function renderInAppOnce(v: VisitPages) {
  return renderInApp(
    <VisitsView patientUuid="p1" patient={patient} visits={v} useObs={() => ok([])} />,
    '/patient/p1/visits',
  );
}
