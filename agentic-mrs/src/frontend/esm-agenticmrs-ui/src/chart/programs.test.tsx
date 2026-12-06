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
import { ProgramsView, type ProgramsViewProps } from './programs.component';
import {
  type EnrolmentRow,
  type ProgramOption,
  availablePrograms,
  buildEnrolPayload,
  mapEnrolments,
  mapPrograms,
  nextStates,
} from '../resources/programs.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const NOW = new Date('2026-12-05T12:00:00Z');
const wf = (uuid: string, name: string, states: Array<[string, string, boolean]>) => ({
  uuid,
  concept: { display: name },
  states: states.map(([u, n, initial]) => ({ uuid: u, concept: { display: n }, initial, terminal: false })),
});
const hiv = {
  uuid: 'prog-hiv',
  display: 'HIV Care and Treatment',
  allWorkflows: [wf('wf-tx', 'Treatment status', [['s-on', 'On ART', true], ['s-off', 'Stopped ART', false]])],
};
const tb = { uuid: 'prog-tb', display: 'TB Program', allWorkflows: [wf('wf-tb', 'TB status', [['s-tb1', 'Intensive phase', true]])] };
const old = { uuid: 'prog-old', display: 'Retired program', retired: true, allWorkflows: [] };
const programs: Array<ProgramOption> = mapPrograms({ results: [tb, hiv, old] });

const enrolments: Array<EnrolmentRow> = mapEnrolments({
  results: [
    {
      uuid: 'e-past',
      dateEnrolled: '2025-01-01T00:00:00.000+0000',
      dateCompleted: '2025-06-01T00:00:00.000+0000',
      program: tb,
      location: { display: 'OPD' },
      states: [],
    },
    {
      uuid: 'e-hiv',
      dateEnrolled: '2026-11-01T00:00:00.000+0000',
      program: hiv,
      location: { display: 'OPD' },
      states: [
        { uuid: 'ps1', startDate: '2026-11-01T00:00:00.000+0000', endDate: null, state: { uuid: 's-on', concept: { display: 'On ART' }, programWorkflow: { uuid: 'wf-tx' } } },
      ],
    },
    { uuid: 'e-void', voided: true, dateEnrolled: '2026-01-01', program: tb },
  ],
});

const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };

function setup(over: Partial<ProgramsViewProps> = {}) {
  const props: ProgramsViewProps = {
    patientUuid: 'p1',
    patient,
    enrolments: ok(enrolments),
    usePrograms: () => ok(programs),
    online: true,
    locationName: 'Outpatient Clinic',
    can: { enrol: true, complete: true, changeState: true },
    onEnrol: jest.fn(() => Promise.resolve()),
    onComplete: jest.fn(() => Promise.resolve()),
    onChangeState: jest.fn(() => Promise.resolve()),
    now: NOW,
    ...over,
  };
  const r = renderInApp(<ProgramsView {...props} />, '/patient/p1/programs');
  return { props, ...r };
}

describe('Programs (TASK-0026 P3)', () => {
  it('mapping: retired programs dropped, voided enrolments dropped, active first, open state per workflow; enrol payload', () => {
    expect(programs.map((p) => p.name)).toEqual(['HIV Care and Treatment', 'TB Program']);
    expect(enrolments.map((e) => e.uuid)).toEqual(['e-hiv', 'e-past']);
    expect(enrolments[0].current).toEqual([
      { workflowUuid: 'wf-tx', workflowName: 'Treatment status', stateUuid: 's-on', stateName: 'On ART', since: '2026-11-01T00:00:00.000+0000' },
    ]);
    // already active in HIV -> only TB offered (the past TB enrolment is completed)
    expect(availablePrograms(programs, enrolments).map((p) => p.uuid)).toEqual(['prog-tb']);
    expect(nextStates(enrolments[0], 'wf-tx').map((s) => s.uuid)).toEqual(['s-off']);
    expect(buildEnrolPayload('p1', { programUuid: 'prog-tb', dateEnrolled: '2026-12-05', locationUuid: 'loc', states: [{ stateUuid: 's-tb1' }] })).toEqual({
      patient: 'p1',
      program: 'prog-tb',
      dateEnrolled: '2026-12-05',
      location: 'loc',
      states: [{ state: 's-tb1', startDate: '2026-12-05' }],
    });
  });

  it('lists active and past programs with status; past ones have no actions', () => {
    setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Programs' })).toBeInTheDocument();
    const active = screen.getByRole('heading', { name: /Active programs/ }).closest('section')!;
    expect(within(active).getByText('HIV Care and Treatment')).toBeInTheDocument();
    expect(within(active).getByText('Treatment status')).toBeInTheDocument();
    expect(within(active).getByText(/On ART/)).toBeInTheDocument();
    const past = screen.getByRole('heading', { name: /Past programs/ }).closest('section')!;
    expect(within(past).getByText(/completed 1 Jun 2025/)).toBeInTheDocument();
    expect(within(past).queryByRole('button')).not.toBeInTheDocument();
  });

  it('enrol: only programs not active now; first status optional; one write on Enrol', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Enrol in a program' }));
    const sheet = screen.getByRole('dialog', { name: 'Enrol in a program' });
    expect(within(sheet).queryByRole('radio', { name: /HIV Care/ })).not.toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Enrol' }));
    expect(within(sheet).getByText('Choose a program.')).toBeInTheDocument();
    expect(props.onEnrol).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole('radio', { name: 'TB Program' }));
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Intensive phase' }));
    expect(within(sheet).getByText('Enrolled at Outpatient Clinic')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Enrol' }));
    expect(props.onEnrol).toHaveBeenCalledTimes(1);
    expect(props.onEnrol).toHaveBeenCalledWith({ programUuid: 'prog-tb', dateEnrolled: '2026-12-05', states: [{ stateUuid: 's-tb1' }] });
  });

  it('change status and complete: date checks, one write each', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Change status, HIV Care and Treatment' }));
    let sheet = screen.getByRole('dialog', { name: 'Change status' });
    expect(within(sheet).getByText(/Now: Treatment status: On ART/)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('radio', { name: /Stopped ART/ }));
    const from = within(sheet).getByLabelText('From');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-10-01');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Change status' }));
    expect(within(sheet).getByText("The date can't be before 1 Nov 2026.")).toBeInTheDocument();
    expect(props.onChangeState).not.toHaveBeenCalled();
    await userEvent.clear(from);
    await userEvent.type(from, '2026-12-01');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Change status' }));
    expect(props.onChangeState).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'e-hiv' }), 's-off', '2026-12-01');

    await userEvent.click(screen.getByRole('button', { name: 'Complete, HIV Care and Treatment' }));
    sheet = screen.getByRole('dialog', { name: 'Complete HIV Care and Treatment?' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Complete program' }));
    expect(props.onComplete).toHaveBeenCalledTimes(1);
    expect(props.onComplete).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'e-hiv' }), '2026-12-05');
  });

  it('save error keeps the sheet open with the reason; offline blocks the write', async () => {
    const err = Object.assign(new Error('x'), { response: { status: 403 } });
    setup({ onComplete: jest.fn(() => Promise.reject(err)) });
    await userEvent.click(screen.getByRole('button', { name: 'Complete, HIV Care and Treatment' }));
    const sheet = screen.getByRole('dialog', { name: /^Complete/ });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Complete program' }));
    expect(await within(sheet).findByText(/You don't have access to manage programs/)).toBeInTheDocument();
  });

  it('buttons hidden per persona (0); loading, empty, error, offline', async () => {
    const a = setup({ can: { enrol: false, complete: false, changeState: false } });
    expect(screen.queryByRole('button', { name: /Enrol|Complete|Change status/ })).not.toBeInTheDocument();
    a.unmount();
    const b = setup({ enrolments: loading() });
    expect(screen.getByLabelText('Loading programs')).toBeInTheDocument();
    b.unmount();
    const c = setup({ enrolments: ok([]) });
    expect(screen.getByText('Not enrolled in any program.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enrol in a program' })).toBeInTheDocument();
    c.unmount();
    const enr = { ...failed<Array<EnrolmentRow>>(), retry: jest.fn() };
    const d = setup({ enrolments: enr });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(enr.retry).toHaveBeenCalled();
    d.unmount();
    const onEnrol = jest.fn();
    setup({ online: false, onEnrol });
    await userEvent.click(screen.getByRole('button', { name: 'Enrol in a program' }));
    const sheet = screen.getByRole('dialog', { name: 'Enrol in a program' });
    expect(within(sheet).getByText('Offline. Connect to change programs.')).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Enrol' })).toBeDisabled();
  });
});
