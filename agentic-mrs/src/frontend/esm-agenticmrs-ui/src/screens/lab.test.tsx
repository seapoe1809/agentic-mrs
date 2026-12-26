/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LabView, type LabViewProps } from './lab.component';
import {
  type LabTestDefinition,
  LabStatusNotSaved,
  applyRanges,
  buildLabResultsPayload,
  fieldProblem,
  mapLabConcept,
  mapLabOrder,
  sortWorklist,
} from '../resources/lab-worklist.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const NOW = new Date('2026-12-05T12:00:00Z');
const order = (uuid: string, test: string, status: string | null, at: string, urgency = 'ROUTINE') => ({
  uuid,
  orderNumber: `ORD-${uuid}`,
  dateActivated: at,
  fulfillerStatus: status,
  urgency,
  patient: { uuid: `pt-${uuid}`, display: `TEST-${uuid} - Asha Example` },
  concept: { uuid: test === 'Complete blood count' ? 'cbc' : 'wbc', display: test },
  encounter: { uuid: `enc-${uuid}` },
  orderer: { display: 'P-1 - Dr Test' },
});
const rows = sortWorklist(
  [
    order('1', 'White blood cells', null, '2026-12-05T08:00:00.000+0000'),
    order('2', 'Complete blood count', null, '2026-12-05T09:00:00.000+0000', 'STAT'),
    order('3', 'White blood cells', 'IN_PROGRESS', '2026-12-04T08:00:00.000+0000'),
    order('4', 'White blood cells', 'COMPLETED', '2026-12-03T08:00:00.000+0000'),
    { ...order('5', 'White blood cells', 'DECLINED', '2026-12-03T08:00:00.000+0000'), fulfillerComment: 'Sample haemolysed' },
  ].map(mapLabOrder),
);

const wbc = mapLabConcept({
  uuid: 'wbc',
  display: 'White blood cells',
  datatype: { display: 'Numeric' },
  units: '10^3/uL',
  hiNormal: 11,
  lowNormal: 4,
  lowAbsolute: 0,
  hiAbsolute: null,
  allowDecimal: true,
});
const panel: LabTestDefinition = mapLabConcept({
  uuid: 'cbc',
  display: 'Complete blood count',
  set: true,
  setMembers: [
    { uuid: 'hb', display: 'Haemoglobin', datatype: { display: 'Numeric' }, units: 'g/dL', allowDecimal: true, lowAbsolute: 0, hiAbsolute: 30 },
    { uuid: 'plt', display: 'Platelets', datatype: { display: 'Numeric' }, units: '10^3/mL', allowDecimal: false },
    { uuid: 'smear', display: 'Smear', datatype: { display: 'Text' } },
    { uuid: 'mal', display: 'Malaria', datatype: { display: 'Coded' }, answers: [{ uuid: 'pos', display: 'Positive' }, { uuid: 'neg', display: 'Negative' }] },
    { uuid: 'na', display: 'Not entered here', datatype: { display: 'N/A' } },
  ],
});

const chip = (name: string) => within(screen.getByRole('group', { name: 'Lab request status' })).getByRole('button', { name: new RegExp(`^${name}`) });

function setup(over: Partial<LabViewProps> = {}) {
  const props: LabViewProps = {
    worklist: ok(rows),
    days: 7,
    online: true,
    can: { start: true, decline: true, enterResults: true },
    useDefinition: (c) => ok(c === 'cbc' ? panel : wbc),
    onStart: jest.fn(() => Promise.resolve()),
    onDecline: jest.fn(() => Promise.resolve()),
    onSaveResults: jest.fn(() => Promise.resolve()),
    onMarkDone: jest.fn(() => Promise.resolve()),
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<LabView {...props} />, '/lab') };
}

describe('Laboratory worklist (TASK-0026 P4)', () => {
  it('mapping: status buckets, patient name/ID split, STAT first then oldest; fields, ranges, entry checks, payload', () => {
    expect(rows.map((r) => [r.uuid, r.status])).toEqual([
      ['2', 'todo'],
      ['4', 'done'],
      ['5', 'declined'],
      ['3', 'inProgress'],
      ['1', 'todo'],
    ]);
    expect(rows[0]).toMatchObject({ patientName: 'Asha Example', patientId: 'TEST-2', orderer: 'Dr Test' });
    expect(panel.panel).toBe(true);
    expect(panel.fields.map((f) => f.kind)).toEqual(['numeric', 'numeric', 'text', 'coded']); // N/A dropped
    // server (knowledgebase) ranges replace the concept's own
    const ranged = applyRanges(wbc, [{ concept: 'wbc', lowNormal: 4, hiNormal: 11, lowAbsolute: 0, hiAbsolute: 500 }]);
    expect(ranged.fields[0].absolute).toEqual({ low: 0, high: 500 });
    const plt = panel.fields[1];
    expect(fieldProblem(plt, '150.5')).toBe('notWhole');
    expect(fieldProblem(plt, 'abc')).toBe('notNumber');
    expect(fieldProblem(panel.fields[0], '31')).toBe('aboveAbsolute');
    expect(fieldProblem(panel.fields[0], '12.5')).toBeNull();
    expect(buildLabResultsPayload(wbc, { wbc: ' 7.2 ' }, 'o1')).toEqual({
      obs: [{ concept: { uuid: 'wbc' }, value: 7.2, status: 'FINAL', order: { uuid: 'o1' } }],
    });
    expect(buildLabResultsPayload(panel, { hb: '12.5', mal: 'neg', smear: '' }, 'o2')).toEqual({
      obs: [
        {
          concept: { uuid: 'cbc' },
          status: 'FINAL',
          order: { uuid: 'o2' },
          groupMembers: [
            { concept: { uuid: 'hb' }, value: 12.5, status: 'FINAL', order: { uuid: 'o2' } },
            { concept: { uuid: 'mal' }, value: { uuid: 'neg' }, status: 'FINAL', order: { uuid: 'o2' } },
          ],
        },
      ],
    });
  });

  it('tabs with counts; To do: STAT badge; Start is one write', async () => {
    const { props } = setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Laboratory' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'To do' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('STAT')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open White blood cells for Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'White blood cells' });
    expect(within(sheet).getByText('Dr Test')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Start test' }));
    expect(props.onStart).toHaveBeenCalledTimes(1);
    expect(props.onStart).toHaveBeenCalledWith(expect.objectContaining({ uuid: '1' }), expect.any(Function));
  });

  it('Decline needs a reason, then one write', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open White blood cells for Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'White blood cells' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Decline' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Decline request' }));
    expect(within(sheet).getByText(/Enter the reason/)).toBeInTheDocument();
    expect(props.onDecline).not.toHaveBeenCalled();
    await userEvent.type(within(sheet).getByLabelText('Why is it declined?'), 'Sample haemolysed', expect.any(Function));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Decline request' }));
    expect(props.onDecline).toHaveBeenCalledWith(expect.objectContaining({ uuid: '1' }), 'Sample haemolysed', expect.any(Function));
  });

  it('In progress → Enter results: normal range hint from the server, entry checks, one Save', async () => {
    const { props } = setup();
    await userEvent.click(chip('In progress'));
    await userEvent.click(screen.getByRole('button', { name: 'Open White blood cells for Asha Example' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'White blood cells' })).getByRole('button', { name: 'Enter results' }));
    const sheet = screen.getByRole('dialog', { name: 'Results: White blood cells' });
    expect(within(sheet).getByText('Normal 4–11 10^3/uL')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
    expect(within(sheet).getByText('Enter at least one result.')).toBeInTheDocument();
    const input = within(sheet).getByLabelText('White blood cells');
    // let the sheet's open-focus timer (30 ms) run first, or it can land mid-typing when the whole file runs
    await act(() => new Promise((r) => setTimeout(r, 60)));
    await userEvent.clear(input);
    await userEvent.type(input, '-1');
    expect(input).toHaveValue('-1');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
    expect(await within(sheet).findByText(/Check the value. The system accepts ≥ 0 10\^3\/uL./)).toBeInTheDocument();
    expect(props.onSaveResults).not.toHaveBeenCalled();
    await userEvent.clear(input);
    await userEvent.type(input, '7.2');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
    expect(props.onSaveResults).toHaveBeenCalledTimes(1);
    expect(props.onSaveResults).toHaveBeenCalledWith(expect.objectContaining({ uuid: '3' }), wbc, { wbc: '7.2' });
  });

  it('results saved but status failed: Mark done retries only the status', async () => {
    const onSaveResults = jest.fn(() => Promise.reject(new LabStatusNotSaved(new Error('x'))));
    const { props } = setup({ onSaveResults });
    await userEvent.click(chip('In progress'));
    await userEvent.click(screen.getByRole('button', { name: 'Open White blood cells for Asha Example' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enter results' }));
    const sheet = screen.getByRole('dialog', { name: 'Results: White blood cells' });
    await act(() => new Promise((r) => setTimeout(r, 60))); // sheet open-focus timer first (see the test above)
    await userEvent.type(within(sheet).getByLabelText('White blood cells'), '7.2');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
    expect(await within(sheet).findByText(/Results saved. The request is not marked done yet/, undefined, { timeout: 3000 })).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Mark done' }));
    expect(props.onMarkDone).toHaveBeenCalledTimes(1);
    expect(onSaveResults).toHaveBeenCalledTimes(1);
  });

  it('done and declined: read only; persona 0 hides actions; loading, empty, error, offline', async () => {
    const a = setup();
    await userEvent.click(chip('Declined'));
    await userEvent.click(screen.getByRole('button', { name: 'Open White blood cells for Asha Example' }));
    expect(screen.getByText('Sample haemolysed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Start test|Decline|Enter results)$/ })).not.toBeInTheDocument();
    a.unmount();
    const b = setup({ can: { start: false, decline: false, enterResults: false } });
    await userEvent.click(screen.getByRole('button', { name: 'Open White blood cells for Asha Example' }));
    expect(screen.queryByRole('button', { name: /^(Start test|Decline)$/ })).not.toBeInTheDocument();
    b.unmount();
    const c = setup({ worklist: loading() });
    expect(screen.getByLabelText('Loading lab requests')).toBeInTheDocument();
    c.unmount();
    const d = setup({ worklist: ok([]) });
    expect(screen.getByText('No test requests waiting from the last 7 days.')).toBeInTheDocument();
    d.unmount();
    const err = { ...failed<typeof rows>(), retry: jest.fn() };
    const e = setup({ worklist: err });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(err.retry).toHaveBeenCalled();
    e.unmount();
    const { props } = setup({ online: false });
    await userEvent.click(screen.getByRole('button', { name: 'Open White blood cells for Asha Example' }));
    expect(screen.getByText('Offline. Connect to update lab requests.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start test' })).toBeDisabled();
    expect(props.onStart).not.toHaveBeenCalled();
  });
});
